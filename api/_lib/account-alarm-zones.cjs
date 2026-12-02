const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const policy = require('./permission-catalog.cjs')
const read = require('./granular-read-policy.cjs')
const agenda = require('./technician-agenda-gate.cjs')
const { canPerformTechnicalServices } = require('./technical-capability.cjs')
const { ensureCommittedSchema } = require('./schema-readiness.cjs')
const { sqlParameters } = require('./ticket-mail-store.cjs')
const { alarmService, reportAvailable, validateZones, zoneHasData } = require('./alarm-zones.cjs')

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pignus_account_alarm_zone_changes (
    id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, previous_version TEXT NOT NULL, position INTEGER NOT NULL,
    data TEXT NOT NULL, confirmed_at TEXT, confirmed_by TEXT,
    UNIQUE(customer_id, previous_version), UNIQUE(customer_id, position)
  )`,
  'CREATE INDEX IF NOT EXISTS pignus_alarm_zone_changes_pending ON pignus_account_alarm_zone_changes(customer_id) WHERE confirmed_at IS NULL'
]
const same = (a, b) => a != null && b != null && String(a) === String(b)
const fail = (message, statusCode = 403) => { throw Object.assign(new Error(message), { statusCode }) }
const admin = user => policy.roleCode(user) === 'administrator'
const subscriber = customer => customer && (customer.kind === 'subscriber' || /^PIG-/i.test(customer.account || ''))

function accountAccess(state, user, input, write) {
  if (input.recordId) {
    const record = (state.history || []).find(item => same(item.id, input.recordId))
    if (!alarmService(record) || !(record.technicianIds || []).some(id => same(id, user.id)) ||
      !canPerformTechnicalServices(user) || !policy.can(user, 'service.documents.read') ||
      record.awaitingConfirmation || !read.serviceReadable(record, user, state) ||
      !agenda.visible(record, agenda.cutoff(state.history, user, undefined, state.agenda?.weekly))) {
      fail('Las zonas están disponibles desde un servicio de alarma asignado y visible.')
    }
    const customer = read.customerForRecord(record, state)
    if (!subscriber(customer)) fail('El servicio debe estar vinculado a un abonado.', 404)
    const canEdit = !agenda.resolved(record) && read.serviceWritable(record, user, state) &&
      (policy.can(user, 'technical.complete') || policy.can(user, 'technical.progress'))
    if (write && !canEdit) fail('Este servicio ya no admite cambios en las zonas.')
    return { customer, record, canEdit }
  }
  const customer = (state.customers || []).find(item => same(item.customerId, input.customerId))
  if (!subscriber(customer)) fail('Abonado no disponible.', 404)
  if (!policy.can(user, 'accounts.view') || !policy.can(user, 'service.documents.read') ||
    !read.customerReadable(customer, user, state) || (write && !admin(user))) fail('No tenés permiso para gestionar las zonas de este abonado.')
  return { customer, canEdit: admin(user) }
}

function profileFor(state, customer, changes) {
  const latest = changes[0]
  const installation = (state.history || []).filter(record => reportAvailable(record) && read.customerForRecord(record, state) === customer)
    .sort((left, right) => String(right.alarmZones.reportedAt).localeCompare(String(left.alarmZones.reportedAt)))[0]
  const report = installation?.alarmZones
  if (report && (!latest || String(report.reportedAt) > latest.updatedAt)) return {
    version: `installation:${installation.id}:${report.reportedAt || ''}`,
    zones: report.zones, updatedAt: report.reportedAt, updatedBy: report.reportedByName,
    source: 'installation', sourceRecordId: String(installation.id)
  }
  if (latest) return { version: latest.id, zones: latest.zones, updatedAt: latest.updatedAt, updatedBy: latest.updatedBy, source: 'account' }
  return { version: '', zones: [], source: '' }
}

function changedZones(before, after) {
  const previous = new Map(before.map(zone => [zone.number, zone]))
  const next = new Map(after.map(zone => [zone.number, zone]))
  return [...new Set([...previous.keys(), ...next.keys()])].sort((a, b) => a - b)
    .filter(number => !isDeepStrictEqual(previous.get(number), next.get(number)))
    .map(number => ({ number, before: previous.get(number) || null, after: next.get(number) || null }))
}

const sqliteReady = new WeakSet()
async function ensure(connection, postgres) {
  if (postgres) return ensureCommittedSchema(connection, 'account-alarm-zone-changes', async tx => {
    await tx.unsafe("SELECT pg_advisory_xact_lock(hashtext('pignus-account-alarm-zone-changes'))")
    for (const statement of SCHEMA) await tx.unsafe(statement)
    await tx.unsafe('ALTER TABLE pignus_account_alarm_zone_changes ENABLE ROW LEVEL SECURITY')
    await tx.unsafe('REVOKE ALL ON pignus_account_alarm_zone_changes FROM PUBLIC, anon, authenticated')
  })
  if (!sqliteReady.has(connection)) {
    for (const statement of SCHEMA) connection.exec(statement)
    sqliteReady.add(connection)
  }
}

async function accountAlarmZonesRequest({ connection, kind, user, state, method, input }) {
  if (!user?.id || user.status === 'Inactivo') fail('Ingresá con una cuenta activa.')
  if (!input || typeof input !== 'object') fail('La consulta de zonas no es válida.', 400)
  if (!['GET', 'POST'].includes(method)) fail('Método no disponible.', 405)
  const postgres = kind === 'sql'
  await ensure(connection, postgres)
  if (postgres && method === 'POST' && input.action === 'save') {
    return connection.begin(async transaction => {
      await transaction.unsafe("SET LOCAL lock_timeout = '5s'")
      // Hold the same revision row used by agenda writes while verifying assignment.
      await transaction.unsafe("SELECT value FROM pignus_preferences WHERE key='state_revision' FOR SHARE")
      return executeRequest(transaction, postgres, user, () => state(transaction), method, input)
    })
  }
  return executeRequest(connection, postgres, user, () => state(connection), method, input)
}

async function executeRequest(connection, postgres, user, state, method, input) {
  const query = (sql, params = []) => postgres ? connection.unsafe(sqlParameters(sql), params) : connection.prepare(sql).all(...params)
  const parse = row => ({ ...JSON.parse(row.data), confirmedAt: row.confirmed_at, confirmedBy: row.confirmed_by })
  const notices = input.view === 'notifications'
  const review = input.view === 'change'
  const confirm = input.action === 'confirm'
  if ((notices || review || confirm) && !admin(user)) fail('Los cambios pendientes se gestionan desde Administración.')
  if ((notices || review) && method !== 'GET' || confirm && method !== 'POST') fail('Método no disponible.', 405)
  const currentState = notices || review || confirm ? null : await state()
  const scope = currentState && accountAccess(currentState, user, input, method === 'POST')
  if (method === 'GET' && notices) {
    const changes = await query("SELECT data FROM pignus_account_alarm_zone_changes WHERE confirmed_at IS NULL ORDER BY " +
      (postgres ? "data::jsonb->>'updatedAt'" : "json_extract(data, '$.updatedAt')") + ' DESC, id')
    return { notifications: changes.map(row => {
      const change = JSON.parse(row.data)
      return { id: `alarm-zones-change:${change.id}`, title: 'Zonas de alarma actualizadas',
        detail: `${change.account} · ${change.customerName} · ${change.updatedBy}`,
        target: { type: 'alarm-zones-change', id: change.id } }
    }) }
  }
  if ((method === 'GET' && review) || (method === 'POST' && confirm)) {
    const [row] = await query('SELECT data,confirmed_at,confirmed_by FROM pignus_account_alarm_zone_changes WHERE id=?', [String(input.id || '')])
    if (!row) fail('Cambio de zonas no disponible.', 404)
    if (method === 'GET' || row.confirmed_at) return { change: parse(row) }
    const [saved] = await query('UPDATE pignus_account_alarm_zone_changes SET confirmed_at=?,confirmed_by=? WHERE id=? AND confirmed_at IS NULL RETURNING data,confirmed_at,confirmed_by', [new Date().toISOString(), user.name || 'Administración', input.id])
    return { change: parse(saved || (await query('SELECT data,confirmed_at,confirmed_by FROM pignus_account_alarm_zone_changes WHERE id=?', [input.id]))[0]) }
  }
  const { customer, record, canEdit } = scope
  const customerId = String(customer.customerId)
  const rows = await query('SELECT position,data,confirmed_at,confirmed_by FROM pignus_account_alarm_zone_changes WHERE customer_id=? ORDER BY position DESC' +
    (record || method === 'POST' ? ' LIMIT 1' : ''), [customerId])
  const changes = rows.map(parse)
  const profile = profileFor(currentState, customer, changes)
  if (method === 'GET') return { profile, canEdit, ...(record ? {} : { changes }) }
  if (input.action !== 'save' || typeof input.expectedVersion !== 'string') fail('La edición de zonas no es válida.', 400)
  const zones = validateZones(input.zones, false).filter(zoneHasData)
  const differences = changedZones(profile.zones, zones)
  if (!differences.length) return { profile, canEdit }
  if (input.expectedVersion !== profile.version) fail('Las zonas cambiaron en otra sesión. Actualizá la ficha antes de guardar.', 409)
  const id = randomUUID()
  const change = { id, account: customer.account, customerName: customer.name, zones, differences,
    recordId: record ? String(record.id) : null, service: record?.service || '', serviceDate: record?.date || '',
    updatedAt: new Date().toISOString(), updatedById: String(user.id), updatedBy: user.name || 'Usuario' }
  const position = Number(rows[0]?.position || 0) + 1
  const inserted = await query('INSERT INTO pignus_account_alarm_zone_changes(id,customer_id,previous_version,position,data) VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING id', [id, customerId, profile.version, position, JSON.stringify(change)])
  if (!inserted.length) fail('Las zonas cambiaron en otra sesión. Actualizá la ficha antes de guardar.', 409)
  return { profile: { version: id, zones, updatedAt: change.updatedAt, updatedBy: change.updatedBy, source: 'account' }, canEdit }
}

module.exports = { accountAlarmZonesRequest }
