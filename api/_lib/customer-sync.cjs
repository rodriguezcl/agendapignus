const crypto = require('node:crypto')
const HOUR = 3600000
const LEASE = 20 * 60000
const fail = (statusCode, message, code) => { throw Object.assign(new Error(message), { statusCode, code }) }
const hash = token => crypto.createHash('sha256').update(token).digest('hex')
const active = state => ['pending', 'running'].includes(state.job?.status)
const online = (state, now) => Boolean(state.lastSeen && now - state.lastSeen < 180000)

function event(state, type, at, extra = {}) {
  state.events = [{ type, at, ...extra }, ...(state.events || [])].slice(0, 20)
}

function clearPresence(state) {
  delete state.lastReport
  state.presenceEnabled = false
}

function recordOutcome(state, now) {
  const j = state.job
  if (j.status === 'error') {
    state.failure = { code: j.code, at: now, since: state.failure?.since || now, imported: Boolean(j.importedAt) }
    clearPresence(state)
  }
  const recovered = j.status === 'completed' && Boolean(state.failure || (state.lastSuccess && now - state.lastSuccess.at >= 2 * HOUR))
  if (j.status === 'completed') delete state.failure
  event(state, j.status, now, {
    automatic: j.requestedBy === 'automatic', recovered, code: j.code, count: j.count, result: j.result,
    startedAt: j.startedAt, importedAt: j.importedAt
  })
}

function expire(state, now) {
  const job = state.job
  const code = job?.status === 'running' && now - job.startedAt > LEASE ? 'WORKER_TIMEOUT'
    : job?.status === 'pending' && now - job.createdAt > HOUR ? 'REQUEST_EXPIRED' : null
  if (!code) return
  const finishedAt = code === 'WORKER_TIMEOUT' ? job.startedAt + LEASE : job.createdAt + HOUR
  state.job = { ...job, status: 'error', finishedAt, code }
  recordOutcome(state, finishedAt)
}
function request(state, now, actor) {
  expire(state, now)
  if (!active(state)) state.job = { id: crypto.randomUUID(), status: 'pending', createdAt: now, requestedBy: actor }
  return state.job
}
function worker(state, body, now) {
  expire(state, now)
  state.lastSeen = now
  if (body.action === 'poll') {
    if (!active(state) && (!state.nextAutomaticAt || now >= state.nextAutomaticAt)) request(state, now, 'automatic')
    if (state.job?.status !== 'pending') return { job: null }
    state.job = { ...state.job, status: 'running', startedAt: now }
    state.nextAutomaticAt = now + HOUR
    return { job: { id: state.job.id } }
  }
  if (!['heartbeat', 'finish'].includes(body.action)) fail(400, 'Acción inválida.')
  if (!state.job || state.job.id !== body.jobId || state.job.status !== 'running') fail(409, 'La ejecución ya no está activa.')
  if (body.action === 'finish') {
    if (!['imported', 'unchanged', 'error'].includes(body.status)) fail(400, 'Resultado inválido.')
    const count = Number(body.count)
    state.job = { ...state.job, status: body.status === 'error' ? 'error' : 'completed', result: body.status, finishedAt: now,
      count: Number.isInteger(count) && count >= 0 && count < 10000000 ? count : null,
      code: body.status === 'error' ? String(body.code || 'WORKER_ERROR').replace(/[^A-Z_]/g, '').slice(0, 64) : null }
    recordOutcome(state, now)
    if (body.status !== 'error') {
      state.lastSuccess = { at: now, count: state.job.count }
      state.recoveryAttempts = 0
    } else if (['IMPORT_RETRY', 'RECOVERY_UNAVAILABLE', 'WORKER_INTERRUPTED'].includes(state.job.code)) {
      state.recoveryAttempts = (state.recoveryAttempts || 0) + 1
      // Bounded quick retries; prolonged outages fall back to the hourly schedule.
      if (state.recoveryAttempts <= 3) state.nextAutomaticAt = now + 5 * 60000
    }
  }
  return { ok: true }
}
// Only the report payload fingerprint is retained for replay detection, never the accounts in the UI.
function finishDigest(body) {
  return hash(JSON.stringify([body.jobId, body.status, body.count, body.code, body.report?.version, body.report?.accounts]))
}

async function attachReceipt(sql, state) {
  // Only jobs issued to a compatible worker have a server-generated import ID.
  const job = state.job
  if (!state.operationId || !job || job.importedAt) return
  // A commit can reach the DB after the agent lost its HTTP response.
  const late = job.status === 'error' && Date.now() - job.finishedAt < LEASE
  if (job.status !== 'running' && !late) return
  // The receipt table is provisioned by the first import, never by a status read.
  const [schema] = await sql`select to_regclass('pignus_customer_import_operations') is not null as available`
  if (!schema.available) return
  const [receipt] = await sql`select created_at from pignus_customer_import_operations
    where id = ${state.operationId} and status = 'completed'`
  if (!receipt) return
  job.importedAt = new Date(receipt.created_at).getTime()
  if (late && state.failure?.at === job.finishedAt) {
    state.failure.imported = true
    const event = state.events?.find(item => item.type === 'error' && item.at === job.finishedAt)
    if (event) event.importedAt = job.importedAt
  }
}

function publicStatus(state, configured, now) {
  const alerts = []
  const seen = state.lastSeen || state.pairedAt || state.lastSuccess?.at
  const success = state.lastSuccess?.at || state.pairedAt
  const rejected = state.lastRejectedAt > (state.lastSeen || 0) && now - state.lastRejectedAt < HOUR
  if (configured) {
    if (rejected && !online(state, now)) alerts.push('AUTH_SIGNAL')
    else if (!seen || now - seen >= 600000) alerts.push('OFFLINE')
    if (!success || now - success >= 2 * HOUR) alerts.push('STALE')
    if (state.failure || state.job?.status === 'error') alerts.push('FAILED')
  }
  return {
    configured, presenceEnabled: state.presenceEnabled === true, nextAutomaticAt: state.nextAutomaticAt || null,
    online: online(state, now), lastSeen: state.lastSeen || null, lastSuccess: state.lastSuccess || null,
    job: state.job || null, checkedAt: now, alerts, events: state.events || [],
    pairedAt: state.pairedAt || null, lastRejectedAt: state.lastRejectedAt || null, failure: state.failure || null
  }
}

// Never associate an unauthenticated request with a device or let it change the
// job, valid contact, or credentials. Coalesce the anonymous signal in SQL.
async function rejected(sql, now) {
  await sql`update pignus_customer_sync set state = jsonb_set(state, '{lastRejectedAt}', to_jsonb(${now}::bigint))
    where id = 1 and token_hash is not null
    and coalesce((state->>'lastRejectedAt')::bigint, 0) < ${now - 60000}`
}

function finishError(statusCode, code, message) {
  return { rejection: { statusCode, code, message } }
}

function rejectReport(state, now, code, status) {
  const j = state.job
  state.job = { ...j, status: 'error', code, finishedAt: now }
  recordOutcome(state, now)
  return finishError(status, code, 'Informe rechazado. Revisá el resultado de la sincronización.')
}

async function acceptWorker(tx, state, body, now, reconcileReport) {
  if (body.action === 'poll') {
    const result = worker(state, body, now)
    if (result.job) {
      delete state.operationId
      if (body.protocol === 2) {
        state.operationId = crypto.randomUUID()
        result.job.operationId = state.operationId
      }
    }
    return result
  }
  if (body.action !== 'finish') return worker(state, body, now)
  if (!state.job || state.job.id !== body.jobId || state.job.status !== 'running') {
    if (state.lastFinish && state.lastFinish.id === body.jobId && state.lastFinish.digest === finishDigest(body)) {
      return finishError(409, 'ALREADY_RECORDED', 'Este resultado ya quedó registrado.')
    }
    return finishError(409, 'JOB_INACTIVE', 'El intento no está activo. Conservá el resultado para revisión.')
  }
  const successful = ['imported', 'unchanged'].includes(body.status)
  if (!successful && body.status !== 'error') return rejectReport(state, now, 'INVALID_REPORT', 400)
  if (body.status === 'imported' && state.operationId && !state.job.importedAt) {
    return rejectReport(state, now, 'RECEIPT_MISSING', 409)
  }
  let report
  try {
    report = successful && require('./softguard-presence.cjs').validatePresenceReport(body, state.lastReport)
  } catch (error) {
    if (![400, 409].includes(error.statusCode)) throw error
    return rejectReport(state, now, error.statusCode === 409 ? 'REPORT_DROP' : 'INVALID_REPORT', error.statusCode)
  }
  if (state.operationId && successful && !report) return rejectReport(state, now, 'INVALID_REPORT', 400)
  if (report && reconcileReport) {
    try { await reconcileReport(tx, report, state.lastReport, new Date(now).toISOString()) }
    catch (error) {
      // Only this pre-write validation is terminal. All storage errors must roll back.
      if (error.code !== 'REPORT_DROP') throw error
      return rejectReport(state, now, 'REPORT_DROP', 409)
    }
    state.lastReport = report
    state.presenceEnabled = true
  } else clearPresence(state)
  const result = worker(state, body, now)
  state.lastFinish = { id: body.jobId, digest: finishDigest(body) }
  return { ...result, jobId: body.jobId }
}
async function ensure(sql) {
  return require('./schema-readiness.cjs').ensureCommittedSchema(sql, 'customer-sync', async sql => {
  await sql`create table if not exists pignus_customer_sync (id integer primary key check (id = 1), token_hash text, state jsonb not null default '{}'::jsonb)`
  await sql`alter table pignus_customer_sync enable row level security`
  await sql`revoke all on pignus_customer_sync from anon, authenticated`
  await sql`insert into pignus_customer_sync (id) values (1) on conflict do nothing`
  })
}
async function handle({ sql, mode, body = {}, bearer = '', user, reconcileReport }) {
  if (mode === 'status') {
    let row
    try {
      ;[row] = await sql`select coalesce(token_hash,'') <> '' as configured,
        state - 'lastReport' - 'lastFinish' as state from pignus_customer_sync where id = 1`
    } catch (error) {
      if (error.code !== '42P01') throw error
    }
    const state = { ...row?.state }
    await attachReceipt(sql, state)
    const now = Date.now()
    expire(state, now)
    return publicStatus(state, Boolean(row?.configured), now)
  }
  if (mode === 'worker' && !/^[a-f0-9]{64}$/.test(bearer)) fail(401, 'Conector no autorizado.')
  if (['token', 'cancel'].includes(mode) && user?.roleCode !== 'administrator') fail(403, 'Se requiere Administración.')
  await ensure(sql)
  const outcome = await sql.begin(async tx => {
    const [row] = await tx`select token_hash, state from pignus_customer_sync where id = 1 for update`
    const state = row.state || {}
    const now = Date.now()
    let result, tokenHash = row.token_hash
    if (mode === 'worker' && (!tokenHash || !crypto.timingSafeEqual(Buffer.from(hash(bearer)), Buffer.from(tokenHash)))) {
      if (tokenHash && now - (state.lastRejectedAt || 0) > 60000) await rejected(tx, now)
      return finishError(401, 'UNAUTHORIZED', 'Conector no autorizado.')
    }
    if (mode !== 'worker' || body.action !== 'heartbeat' || now - state.job?.startedAt > LEASE) await attachReceipt(tx, state)
    expire(state, now)
    if (mode === 'worker') {
      if (state.lastRejectedAt > (state.lastSeen || 0) || now - (state.lastSeen || now) >= 600000) {
        event(state, 'reconnected', now)
      }
      state.lastSeen = now
      result = await acceptWorker(tx, state, body, now, reconcileReport)
    } else if (mode === 'cancel') {
      if (state.job?.status !== 'pending' || state.job.id !== body.jobId) fail(409, 'La solicitud ya cambió. Actualizá el estado.')
      state.job = { ...state.job, status: 'cancelled', finishedAt: now }
      event(state, 'cancelled', now, { actor: String(user.id) })
    } else if (mode === 'token') {
      if (active(state)) fail(409, 'Cancelá el pedido pendiente o esperá a que termine la ejecución.')
      const token = crypto.randomBytes(32).toString('hex')
      tokenHash = hash(token)
      state.lastSeen = null
      state.pairedAt = now
      delete state.lastRejectedAt
      clearPresence(state)
      event(state, 'paired', now, { actor: String(user.id) })
      result = { token }
    } else if (mode === 'request') {
      if (!tokenHash) fail(409, 'Primero conectá la PC de sincronización.')
      if (!active(state) && !online(state, now)) fail(409, 'La PC no tiene conexión reciente. Revisá Estado antes de sincronizar.')
      request(state, now, String(user.id))
    } else fail(405, 'Método no permitido.')
    await tx`update pignus_customer_sync set token_hash = ${tokenHash}, state = ${tx.json(state)} where id = 1`
    return result || publicStatus(state, Boolean(tokenHash), now)
  })
  // Commit terminal diagnostics first. Never turn a rolled-back transaction into an acknowledgement.
  if (outcome.rejection) {
    const { statusCode, code, message } = outcome.rejection
    fail(statusCode, message, code)
  }
  return outcome
}
module.exports = { handle, request, worker, publicStatus, expire }
