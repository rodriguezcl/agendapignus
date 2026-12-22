const crypto = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { fetchWeather } = require('./_lib/weather.cjs')
const { employeeOnly, applyEmployeeOperation } = require('./_lib/employee-operation.cjs')
const { isOperator, operatorRouteAllowed } = require('./_lib/operator-access.cjs')
const { canPerformTechnicalServices } = require('./_lib/technical-capability.cjs')
const { isGranular, can: canPermission, permissionSnapshot } = require('./_lib/permission-catalog.cjs')
const granularRead = require('./_lib/granular-read-policy.cjs')
const granularWrite = require('./_lib/granular-write-policy.cjs')
const endpointPolicy = require('./_lib/endpoint-policy.cjs')
const { retirementClientLabel } = require('./_lib/retirement-label.cjs')
const { completeExpiredMonthlyMeetings } = require('./_lib/monthly-meeting-completion.cjs')
let lastMeetingCompletionScan = 0
let meetingCompletionScan = null

async function processExpiredMonthlyMeetings(sql, loadedHistory) {
  if (meetingCompletionScan) return meetingCompletionScan
  // Meeting maintenance must not prevent users from reading the agenda revision.
  meetingCompletionScan = scanExpiredMonthlyMeetings(sql, loadedHistory).catch(error => {
    console.error('No se pudo completar la revisión de reuniones mensuales', error?.code || 'UNKNOWN')
  })
  try { return await meetingCompletionScan } finally { meetingCompletionScan = null }
}

async function scanExpiredMonthlyMeetings(sql, loadedHistory) {
  const scanTime = Date.now()
  if (scanTime - lastMeetingCompletionScan < 60000) return
  lastMeetingCompletionScan = scanTime
  const history = (await loadedHistory?.()) ?? await require('./_lib/meeting-candidates.cjs').readMeetingCandidates(sql)
  if (!completeExpiredMonthlyMeetings({ history }).changes.length) return
  return sql.begin(async transaction => {
    await transaction`set local lock_timeout = '5s'`
    await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
    await transaction`select value from pignus_preferences where key = 'state_revision' for update`
    const current = await readState(transaction)
    const result = completeExpiredMonthlyMeetings(current)
    if (!result.changes.length) return true // A concurrent writer already handled the candidate.
    await persistStateCollections(transaction, current, result.state, Number(current.revision || 0) + 1)
    const actor = { id: 'system', name: 'Sistema', role: 'Sistema' }
    await appendAudit(transaction, result.changes.map(({ previous, next }) => auditEntry(actor, 'Completó automáticamente al finalizar la jornada', 'Servicio / historial', String(next.id), previous, next)))
    return true
  })
}
const { writeProfessionalPdf } = require('../scripts/professional-pdf.cjs')
const { installationReportTable } = require('./_lib/subscription-report.cjs')
const { isAlarmInstallationSale } = require('../shared/installation-sale.cjs')
const { createContactResolver, completionContacts } = require('../shared/installation-address.cjs')
const { readModuleState } = require('./_lib/module-read-state.cjs')
const { database, readAuditSummaries, replaceCollections } = require('./_lib/database.cjs')
const { readApplicationRevision: readRevision, readApplicationState: readState, readApplicationTechnicianState } = require('./_lib/storage-router.cjs')
const { coordinateStateWrite } = require('./_lib/state-write-coordinator.cjs')
const saveSnapshots = require('./_lib/save-snapshot-cache.cjs').createSaveSnapshotCache()
let recentNormalizedProjection = null
const { appendOperationalAudit: appendAudit, deleteServicePhoto, setAuxiliaryPreference, upsertServicePhoto, upsertVehicleControlPhoto, upsertVehicleInsuranceDocument } = require('./_lib/operational-storage.cjs')
const { fetchNationalHolidays, validHolidayYear } = require('./_lib/holidays.cjs')
const { vehicleControlIsOpen, vehicleControlWindowLabel } = require('./_lib/vehicle-control-window.cjs')
const { startServiceEarly, resolveServiceAdvance, synchronizeAgendaAdvance } = require('./_lib/service-advance.cjs')
const { startTechnicianServiceRecord, assertTechnicianServiceStarted } = require('./_lib/technician-service-start.cjs')
const { stateForOperationComparison } = require('./_lib/legacy-estimated-minutes.cjs')
const { stateWriteError } = require('./_lib/state-write-error.cjs')

function prepareServiceJourneys(next, current) {
  require('./_lib/journey-identity.cjs').synchronizeJourneyIdentity(next, current)
  require('./_lib/service-journeys.cjs').validateServiceJourneys(next, current)
}

async function persistStateCollections(transaction, current, next, nextRevision, prepared, policyOptions) {
  require('./_lib/completed-service-policy.cjs').assertCompletedServices(next, current, policyOptions)
  if (!policyOptions?.unchangedJourneys && !policyOptions?.journeysPrepared) prepareServiceJourneys(next, current)
  if (!policyOptions?.saleCorrectionIds?.length) {
    const ticketStore = require('./_lib/tickets-http.cjs').storeFor(transaction, 'sql')
    const ticketSchema = policyOptions?.queueSchema ?? (await transaction`select to_regclass('public.pignus_ticket_notifications') as relation`)[0]
    if (!ticketSchema?.relation) await ticketStore.ensure()
    if (policyOptions?.ticketReportRecordId) await ticketStore.syncLegacy({ ...next, history: next.history.filter(record => String(record.id) === String(policyOptions.ticketReportRecordId)) }, { connection: transaction })
    await require('./_lib/service-completion-effects.cjs').syncServiceEffects(ticketStore, current, next, { connection: transaction, user: policyOptions?.ticketActor, reportRecordId: policyOptions?.ticketReportRecordId, staffingOnly: policyOptions?.staffingOnly, queueSchema: policyOptions?.queueSchema }, 'sql')
  }
  const versionedNext = { ...next, revision: Number(nextRevision) }
  return coordinateStateWrite(transaction, current, versionedNext, {
    mode: 'controlled',
    prepared,
    membershipDay: policyOptions?.membershipDay,
    serviceCreation: policyOptions?.serviceCreation,
    serviceEdit: Boolean(policyOptions?.servicePatch),
    writeLegacy: async (sql, state, previous) => {
      const saved = await replaceCollections(sql, state, previous, { ...policyOptions, writeMembershipRevision: Boolean(policyOptions?.staffingOnly || policyOptions?.servicePatch) })
      if (!saved?.revisionWritten) await sql`update pignus_preferences set value = ${String(state.revision)}, updated_at = now() where key = 'state_revision'`
    }
  })
}
const { concurrentStateChanged, mergeConcurrentState } = require('./_lib/state-merge.cjs')
const { applyStateOperations } = require('./_lib/state-operations.cjs')
const { logStateConcurrencyEvent } = require('./_lib/concurrency-observability.cjs')
const { applyServiceCatalogOperation } = require('./_lib/service-catalog-operation.cjs')
const { applyVehicleOperation } = require('./_lib/vehicle-operation.cjs')
const { synchronizeAgendaHistoryRecord } = require('./_lib/history-record-operation.cjs')
const { removeHistoryRecord } = require('./_lib/history-record-removal.cjs')
const { customerImportChanges, normalizeImportedCustomers, preserveCustomerTrackingFlags, restoreCustomerImportBackup, validateImportedCustomers, validateIncrementalCustomerImport } = require('./_lib/customer-import.cjs')
const {
  assertNoAccidentalHistoryWipe, assertServiceCanBeCompleted, auditChanges, auditSafe, authorizeIncomingState, compareReportRecords, hashPassword,
  legacyRoleCode, normalizedServiceName, normalizeRetirementCustomers, normalizeStateForSave, professionalExcelHtml,
  reportDate, secureEmployees, statePersistenceChanged, userCan, userForEmployee, validateState, verifyPassword,
  technicianSafeRecord, visibleStateForUser
} = require('./_lib/core.cjs')

const SESSION_IDLE_TIMEOUT_MS = 60 * 60 * 1000
const TECHNICIAN_SESSION_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000
const LOGIN_WINDOW = 15 * 60 * 1000
const LOGIN_MAX_ATTEMPTS = 5
const AUDIT_LOG_LIMIT = 100
const PASSWORD_RESET_REQUESTS_KEY = 'password_reset_requests'
const PASSWORD_RESET_REQUESTS_LIMIT = 50
const CUSTOMER_IMPORT_BACKUP_KEY = 'last_customer_import_backup'

function productionSecretsAreValid() {
  return ['PIGNUS_SESSION_SECRET', 'PIGNUS_RATE_LIMIT_SECRET'].every(name => String(process.env[name] || '').length >= 32)
}

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
}

function send(res, status, data) {
  securityHeaders(res)
  return res.status(status).json(data)
}

async function handleVehicleControlPhoto(req, res, sql, user, recordId) {
  await sql`create table if not exists pignus_vehicle_control_photos (record_id text primary key, vehicle_id text not null, mime_type text not null, photo_data bytea not null, created_at timestamptz not null default now())`
  await sql`alter table pignus_vehicle_control_photos enable row level security`
  await sql`revoke all on table pignus_vehicle_control_photos from anon, authenticated`
  const rows = await sql`
    select photo.mime_type, photo.photo_data, history.data as record
    from pignus_vehicle_control_photos photo
    join pignus_work_history history on history.id = photo.record_id
    where photo.record_id = ${String(recordId)}
  `
  const row = rows[0]
  if (!row) return send(res, 404, { error: 'La foto no existe.' })
  const allowed = isGranular(user) ? granularRead.serviceReadable(row.record, user, await readState(sql)) : isOperator(user) || user.roleCode === 'administrator' || (user.roleCode !== 'supervisor' && userCan(user, 'history')) || row.record?.technicianIds?.some(id => String(id) === String(user.id))
  if (!allowed) return send(res, 403, { error: 'No tenés permiso para ver esta foto.' })
  securityHeaders(res)
  res.setHeader('Content-Type', row.mime_type)
  res.setHeader('Content-Length', row.photo_data.length)
  return res.status(200).send(row.photo_data)
}

function cookies(header = '') {
  return Object.fromEntries(header.split(';').map(part => part.trim().split('=').map(decodeURIComponent)).filter(([key]) => key))
}

function tokenHash(token) {
  return crypto.createHmac('sha256', process.env.PIGNUS_SESSION_SECRET || 'development-only').update(String(token)).digest('hex')
}

function requestFingerprint(req) {
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()
  const address = forwarded || req.socket?.remoteAddress || 'unknown'
  return crypto.createHmac('sha256', process.env.PIGNUS_RATE_LIMIT_SECRET || process.env.PIGNUS_SESSION_SECRET || 'development-only').update(address).digest('hex')
}

function routePath(req) {
  const rewritten = req.query?.path
  if (Array.isArray(rewritten)) return `/${rewritten.join('/')}`
  if (rewritten != null && String(rewritten)) return `/${String(rewritten).replace(/^\/+/, '')}`
  return new URL(req.url, 'https://pignus.local').pathname.replace(/^\/api(?:\/index)?\/?/, '/')
}

function requestBody(req) {
  if (req.body && typeof req.body === 'object') return req.body
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body || '{}') } catch { throw new Error('Datos inválidos.') }
  }
  return {}
}

function auditEntry(user, action, entity, entityId, before, after) {
  return { id: crypto.randomUUID(), at: new Date().toISOString(), user: { id: user.id, name: user.name, email: user.email, role: user.role }, action, entity, entityId, before: auditSafe(before), after: auditSafe(after) }
}

// The membership command retains references for untouched dates and settings.
// Keep the original audit shape for history recovery, with only the affected plans.
function membershipAgendaAudit(before, after, day) {
  const keys = new Set([day, ...Object.keys(before.weekly || {}), ...Object.keys(after.weekly || {})])
  const changed = [...keys].filter(key => key === day || before.weekly?.[key] !== after.weekly?.[key])
  const snapshot = agenda => ({
    ...(agenda.date === day ? { date: day, teams: agenda.teams } : {}),
    weekly: Object.fromEntries(changed.filter(key => Object.hasOwn(agenda.weekly || {}, key)).map(key => [key, agenda.weekly[key]]))
  })
  return [snapshot(before), snapshot(after)]
}

const staffingFields = new Set(['technicianIds', 'technicians', 'teamId', 'team'])
function onlyStaffingChanged({ before, after }) {
  if (!before || !after) return false
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...keys].every(key => staffingFields.has(key) || isDeepStrictEqual(before[key], after[key]))
}

async function sessionContext(req, sql = database()) {
  const token = cookies(req.headers.cookie).pignus_session
  if (!token) return null
  const hash = tokenHash(token)
  const sessions = await sql`
    select
      active_session.employee_id,
      active_session.expires_at,
      (select data from pignus_employees where id = active_session.employee_id) as employee,
      coalesce((select jsonb_agg(data) filter (where data is not null) from pignus_roles), '[]'::jsonb) as roles
    from pignus_sessions as active_session
    where active_session.token_hash = ${hash}
      and active_session.token_hash = (
        select newest.token_hash
        from pignus_sessions as newest
        where newest.employee_id = active_session.employee_id
        order by newest.created_at desc, newest.token_hash desc
        limit 1
      )
  `
  const session = sessions[0]
  if (!session || new Date(session.expires_at).getTime() <= Date.now()) {
    if (session) await sql`delete from pignus_sessions where token_hash = ${hash}`
    return null
  }
  const employee = session.employee
  if (!employee || employee.status !== 'Activo') {
    await sql`delete from pignus_sessions where token_hash = ${hash}`
    return null
  }
  const user = userForEmployee(employee, session.roles)
  if (!user) {
    await sql`delete from pignus_sessions where token_hash = ${hash}`
    return null
  }
  return { token, hash, user, expiresAt: new Date(session.expires_at) }
}

async function requireSession(req, res, sql = database()) {
  const session = await sessionContext(req, sql)
  if (!session) send(res, 401, { code: 'SESSION_ENDED', error: 'Esta sesión ya no está activa. La cuenta pudo haberse abierto en otro dispositivo o la sesión pudo haber vencido.' })
  return session
}

async function ensureServicePhotoSchema(sql) {
  return require('./_lib/schema-readiness.cjs').ensureCommittedSchema(sql, 'service-photos', async transaction => {
    await transaction`create table if not exists pignus_service_photos (
      record_id text primary key references pignus_work_history(id) on delete cascade,
      mime_type text not null, photo_data bytea not null, created_at timestamptz not null default now(),
      uploaded_by_id text, uploaded_by_name text
    )`
    await transaction`alter table pignus_service_photos enable row level security`
    await transaction`revoke all on table pignus_service_photos from anon, authenticated`
  })
}

async function handleServicePhoto(req, res, sql, user, recordId) {
  await ensureServicePhotoSchema(sql)
  const records = await sql`select data from pignus_work_history where id = ${String(recordId)}`
  const record = records[0]?.data
  if (!record || record.vehicleControl) return send(res, 404, { error: 'El servicio no existe.' })
  const accessState = isGranular(user) ? await readState(sql) : null
  if (isGranular(user) && req.method === 'GET') {
    try { endpointPolicy.assertLegacyPhoto(user, record, accessState, 'GET') } catch (error) { return send(res, error.statusCode || 403, { error: error.message }) }
  }
  if (req.method === 'GET') {
    let allowed = isGranular(user) || user.roleCode === 'administrator' || user.roleCode !== 'technician' || record.technicianIds?.some(id => String(id) === String(user.id))
    if (!isGranular(user) && user.roleCode === 'supervisor') {
      const state = await readState(sql)
      allowed = visibleStateForUser(state, user).history.some(item => String(item.id) === String(recordId))
    }
    if (!allowed) return send(res, 403, { error: 'No tenés permiso para ver esta foto.' })
    const photos = await sql`select mime_type, photo_data, uploaded_by_id from pignus_service_photos where record_id = ${String(recordId)}`
    if (!photos[0]) return send(res, 404, { error: 'La foto no existe.' })
    if (String(req.query?.metadata || '') === '1') return send(res, 200, { exists: true, uploadedBy: photos[0].uploaded_by_id || null, canDelete: isGranular(user) ? granularRead.serviceWritable(record, user, accessState) && (canPermission(user, 'service.documents.deleteAny') || canPermission(user, 'service.documents.deleteOwn') && String(photos[0].uploaded_by_id) === String(user.id)) : !['technician', 'supervisor', 'operator'].includes(user.roleCode) })
    securityHeaders(res)
    res.setHeader('Content-Type', photos[0].mime_type)
    res.setHeader('Content-Length', photos[0].photo_data.length)
    return res.status(200).send(photos[0].photo_data)
  }
  if (!isGranular(user) && (user.roleCode === 'technician' || user.roleCode === 'supervisor')) return send(res, 403, { error: 'Sólo Administración y usuarios pueden modificar la foto del servicio.' })
  const mutate = action => sql.begin(async transaction => {
    const current = (await transaction`select data from pignus_work_history where id = ${String(recordId)} for update`)[0]?.data
    if (!current) throw Object.assign(new Error('El servicio no existe.'), { statusCode: 404 })
    if (isGranular(user)) {
      const state = await readState(transaction)
      endpointPolicy.assertServiceAccess(user, current, state, { write: true })
      const existing = (await transaction`select uploaded_by_id from pignus_service_photos where record_id = ${String(recordId)}`)[0]
      if (req.method === 'POST') endpointPolicy.assertLegacyPhoto(user, current, state, 'POST')
      else granularWrite.requireAny(user, ['service.documents.deleteOwn', 'service.documents.deleteAny'])
      // Replacing the legacy single-photo slot removes the previous file too.
      if (existing) endpointPolicy.assertLegacyPhoto(user, current, state, 'DELETE', existing.uploaded_by_id)
    }
    return action(transaction)
  })
  if (req.method === 'DELETE') {
    await mutate(transaction => deleteServicePhoto(transaction, recordId))
    return send(res, 200, { ok: true })
  }
  const match = String(requestBody(req).photo || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/=]+)$/i)
  const data = match ? Buffer.from(match[2], 'base64') : null
  if (!data?.length || data.length > 1_000_000) return send(res, 400, { error: 'Seleccioná una foto válida de hasta 1 MB.' })
  const createdAt = new Date().toISOString()
  await mutate(transaction => upsertServicePhoto(transaction, { recordId, mimeType: match[1].toLowerCase(), data, createdAt, uploadedById: user.id, uploadedByName: user.name || user.email }))
  return send(res, 200, { ok: true, url: `/api/service-photo/${encodeURIComponent(String(recordId))}`, createdAt })
}

const sessionIdleTimeoutFor = user => user?.roleCode === 'technician' ? TECHNICIAN_SESSION_IDLE_TIMEOUT_MS : SESSION_IDLE_TIMEOUT_MS

async function ensureVehicleInsuranceSchema(sql) {
  return require('./_lib/schema-readiness.cjs').ensureCommittedSchema(sql, 'vehicle-insurance', async transaction => {
    await transaction`create table if not exists pignus_vehicle_insurance_documents (vehicle_id text primary key, file_name text not null, pdf_data bytea not null, uploaded_at timestamptz not null default now())`
    await transaction`alter table pignus_vehicle_insurance_documents enable row level security`
    await transaction`revoke all on table pignus_vehicle_insurance_documents from anon, authenticated`
  })
}

async function handleVehicleInsurance(req, res, sql, user, vehicleId) {
  await ensureVehicleInsuranceSchema(sql)
  if (req.method === 'GET') {
    const state = await readState(sql)
    if (!(state.vehicles || []).some(vehicle => String(vehicle.id) === String(vehicleId))) return send(res, 404, { error: 'El vehículo no existe.' })
    if (isGranular(user) && !granularRead.vehicleReadable(state.vehicles.find(vehicle => String(vehicle.id) === String(vehicleId)), user, state)) return send(res, 403, { error: 'El vehículo no está incluido en tu alcance.' })
    if (!isGranular(user) && !canPerformTechnicalServices(user) && !userCan(user, 'vehicles')) return send(res, 403, { error: 'No tenés permiso para descargar este seguro.' })
    const rows = await sql`select file_name, pdf_data from pignus_vehicle_insurance_documents where vehicle_id = ${String(vehicleId)}`
    if (!rows[0]) return send(res, 404, { error: 'El seguro no está cargado.' })
    securityHeaders(res)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${String(rows[0].file_name || 'seguro.pdf').replace(/["\r\n]/g, '')}"`)
    return res.status(200).send(rows[0].pdf_data)
  }
  if (!isGranular(user) && user.roleCode !== 'administrator') return send(res, 403, { error: 'Solamente un administrador puede cargar seguros.' })
  const { fileName, pdf, vehicle: incomingVehicle, insuranceExpiresOn, revision: incomingRevision } = requestBody(req)
  const match = String(pdf || '').match(/^data:application\/pdf;base64,([a-z0-9+/=]+)$/i)
  const data = match ? Buffer.from(match[1], 'base64') : null
  if (!data?.length || data.length > 3_000_000 || data.subarray(0, 5).toString() !== '%PDF-') return send(res, 400, { error: 'Seleccioná un PDF válido de hasta 3 MB.' })
  const safeName = String(fileName || 'seguro.pdf').trim().slice(0, 180)
  const uploadedAt = new Date().toISOString()
  try {
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '15s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const revisionRows = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const currentRevision = Number(revisionRows[0]?.value || 0)
      if (incomingRevision != null && Number(incomingRevision) !== currentRevision) {
        const error = new Error('Los datos cambiaron en otra sesión. Recargá la página antes de volver a cargar el seguro.')
        error.statusCode = 409
        throw error
      }
      const current = await readState(transaction)
      const previousVehicle = current.vehicles.find(vehicle => String(vehicle.id) === String(vehicleId))
      const submittedVehicle = incomingVehicle && typeof incomingVehicle === 'object' ? incomingVehicle : previousVehicle
      if (!submittedVehicle || String(submittedVehicle.id) !== String(vehicleId)) {
        const error = new Error('El vehículo no existe o sus datos no coinciden.')
        error.statusCode = 404
        throw error
      }
      const expiresOn = String(insuranceExpiresOn || submittedVehicle.insuranceExpiresOn || '')
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) throw new Error('Indicá una fecha de vencimiento válida para el seguro.')
      const documentUrl = `/api/vehicle-insurance/${encodeURIComponent(String(vehicleId))}`
      const nextVehicle = { ...previousVehicle, ...submittedVehicle, id: vehicleId, insuranceExpiresOn: expiresOn, insuranceFileName: safeName, insuranceUploadedAt: uploadedAt, insuranceDocumentUrl: documentUrl }
        if (isGranular(user)) granularWrite.assertCatalogChange('vehicles', previousVehicle, nextVehicle, user)
      const nextVehicles = previousVehicle
        ? current.vehicles.map(vehicle => String(vehicle.id) === String(vehicleId) ? nextVehicle : vehicle)
        : [...current.vehicles, nextVehicle]
      const next = { ...current, vehicles: nextVehicles }
      validateState(next, current)
      const entries = [auditEntry(user, 'Cargó seguro', 'Vehículo', String(vehicleId), previousVehicle || null, nextVehicle)]
      const revision = currentRevision + 1
      await persistStateCollections(transaction, current, next, revision)
      await upsertVehicleInsuranceDocument(transaction, { vehicleId, fileName: safeName, data, uploadedAt })
      await appendAudit(transaction, entries)
      return { vehicle: isGranular(user) ? granularRead.sanitizeVehicle(nextVehicle, user) : nextVehicle, revision, fileName: safeName, uploadedAt, documentUrl }
    })
    return send(res, 200, result)
  } catch (error) {
    return send(res, error.statusCode || 400, { error: error.message || 'No se pudo cargar el seguro.' })
  }
}

async function handleLogin(req, res, sql) {
  const fingerprint = requestFingerprint(req)
  const { email, password, includeState } = requestBody(req)
  // One snapshot for the rate limit and the matching account. Keep password
  // verification, role validation and session replacement in their original order.
  const [lookup] = await sql`
    select a.attempts, a.blocked_until, e.data as employee,
      case when e.id is not null then (select json_agg(data) from pignus_roles) end as roles
    from (select ${fingerprint}::text as fingerprint) input
    left join pignus_login_attempts a on a.fingerprint = input.fingerprint
    left join pignus_employees e on e.email = ${String(email || '').trim().toLowerCase()}
    limit 1`
  if (lookup.attempts >= LOGIN_MAX_ATTEMPTS && new Date(lookup.blocked_until).getTime() > Date.now()) return send(res, 429, { error: 'Demasiados intentos. Esperá 15 minutos antes de volver a intentar.' })
  const employee = lookup.employee
  if (!employee) {
    await sql`insert into pignus_login_attempts (fingerprint, attempts, blocked_until, updated_at) values (${fingerprint}, 1, ${new Date(Date.now() + LOGIN_WINDOW)}, now()) on conflict (fingerprint) do update set attempts = case when pignus_login_attempts.blocked_until > now() then pignus_login_attempts.attempts + 1 else 1 end, blocked_until = ${new Date(Date.now() + LOGIN_WINDOW)}, updated_at = now()`
    return send(res, 404, { error: 'El correo ingresado no está dado de alta en el sistema. Ponete en contacto con un Administrador.' })
  }
  const legacy = Buffer.from(String(employee?.password || ''))
  const supplied = Buffer.from(String(password || ''))
  const legacyValid = legacy.length === supplied.length && legacy.length > 0 && crypto.timingSafeEqual(legacy, supplied)
  const valid = employee?.status === 'Activo' && (employee.passwordHash ? verifyPassword(password, employee.passwordHash) : legacyValid)
  if (!valid) {
    await sql`insert into pignus_login_attempts (fingerprint, attempts, blocked_until, updated_at) values (${fingerprint}, 1, ${new Date(Date.now() + LOGIN_WINDOW)}, now()) on conflict (fingerprint) do update set attempts = case when pignus_login_attempts.blocked_until > now() then pignus_login_attempts.attempts + 1 else 1 end, blocked_until = ${new Date(Date.now() + LOGIN_WINDOW)}, updated_at = now()`
    return send(res, 401, { error: 'Usuario o contraseña incorrectos.' })
  }
  if (!employee.passwordHash) {
    employee.passwordHash = hashPassword(employee.password)
    delete employee.password
    await sql`update pignus_employees set data = ${sql.json(employee)} where id = ${String(employee.id)}`
  }
  const user = userForEmployee(employee, lookup.roles || [])
  if (!user) return send(res, 401, { error: 'El usuario no tiene un rol válido.' })
  const token = crypto.randomBytes(32).toString('hex')
  const sessionIdleTimeoutMs = sessionIdleTimeoutFor(user)
  const expiresAt = new Date(Date.now() + sessionIdleTimeoutMs)
  await sql.begin(async transaction => {
    await transaction`
      with cleared as (delete from pignus_login_attempts where fingerprint = ${fingerprint}),
           expired as (delete from pignus_sessions where expires_at <= now())
      select id from pignus_employees where id = ${String(user.id)} for update`
    // Una identidad sólo puede conservar una sesión activa. El último ingreso
    // invalida los tokens anteriores del mismo empleado en cualquier dispositivo.
    const revoked = await transaction`delete from pignus_sessions where employee_id = ${String(user.id)} returning token_hash`
    for (const previousSession of revoked) await require('./_lib/web-push.cjs').revokeSession(transaction, previousSession.token_hash)
    await transaction`insert into pignus_sessions (token_hash, employee_id, expires_at) values (${tokenHash(token)}, ${String(user.id)}, ${expiresAt})`
    await appendAudit(transaction, [auditEntry(user, 'Inició sesión', 'Sesión', String(user.id), null, { sessionExpiresAt: expiresAt.toISOString(), replacedSessions: revoked.length })])
  })
  res.setHeader('Set-Cookie', `pignus_session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${sessionIdleTimeoutMs / 1000}`)
  if (includeState === false) return send(res, 200, { user })
  return send(res, 200, { user, state: visibleStateForUser(await saveSnapshots.forRequest(sql), user) })
}

function parsePasswordResetRequests(value) {
  try {
    const requests = JSON.parse(value || '[]')
    return Array.isArray(requests) ? requests.filter(item => item?.id && item?.email && item?.requestedAt) : []
  } catch {
    return []
  }
}

async function handlePasswordResetRequest(req, res, sql) {
  const email = String(requestBody(req).email || '').trim().toLowerCase()
  if (!/^\S+@\S+\.\S+$/.test(email)) return send(res, 400, { error: 'Ingresá un correo electrónico válido.' })
  const employees = await sql`select id, data from pignus_employees where email = ${email}`
  const employee = employees[0]?.data
  if (!employee) return send(res, 404, { error: 'El correo ingresado no está dado de alta en el sistema. Ponete en contacto con un Administrador.' })
  await sql.begin(async transaction => {
    await transaction`insert into pignus_preferences (key, value) values (${PASSWORD_RESET_REQUESTS_KEY}, '[]') on conflict (key) do nothing`
    const rows = await transaction`select value from pignus_preferences where key = ${PASSWORD_RESET_REQUESTS_KEY} for update`
    const requests = parsePasswordResetRequests(rows[0]?.value)
    const existing = requests.find(item => item.email === email)
    const request = { id: existing?.id || crypto.randomUUID(), employeeId: String(employee.id), email, requestedAt: new Date().toISOString() }
    const next = [request, ...requests.filter(item => item.email !== email)].slice(0, PASSWORD_RESET_REQUESTS_LIMIT)
    await setAuxiliaryPreference(transaction, PASSWORD_RESET_REQUESTS_KEY, JSON.stringify(next))
  })
  return send(res, 200, { ok: true, message: 'La solicitud fue enviada al Administrador.' })
}

async function readPasswordResetRequests(sql) {
  const rows = await sql`select value from pignus_preferences where key = ${PASSWORD_RESET_REQUESTS_KEY}`
  return parsePasswordResetRequests(rows[0]?.value).sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)))
}

async function resolvePasswordResetRequest(req, res, sql, user) {
  const id = String(requestBody(req).id || '')
  if (!id) return send(res, 400, { error: 'La solicitud no es válida.' })
  let resolved = null
  await sql.begin(async transaction => {
    await transaction`insert into pignus_preferences (key, value) values (${PASSWORD_RESET_REQUESTS_KEY}, '[]') on conflict (key) do nothing`
    const rows = await transaction`select value from pignus_preferences where key = ${PASSWORD_RESET_REQUESTS_KEY} for update`
    const requests = parsePasswordResetRequests(rows[0]?.value)
    resolved = requests.find(item => item.id === id) || null
    await setAuxiliaryPreference(transaction, PASSWORD_RESET_REQUESTS_KEY, JSON.stringify(requests.filter(item => item.id !== id)))
    if (resolved) await appendAudit(transaction, [auditEntry(user, 'Resolvió', 'Solicitud de contraseña', id, resolved, null)])
  })
  return resolved ? send(res, 200, { ok: true }) : send(res, 404, { error: 'La solicitud ya no está pendiente.' })
}

async function handleLogout(req, res, sql) {
  res.setHeader('Set-Cookie', 'pignus_session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0')
  const token = cookies(req.headers.cookie).pignus_session
  if (!token) return send(res, 200, { ok: true })

  await require('./_lib/web-push.cjs').revokeSession(sql, tokenHash(token))

  // El cierre no necesita reconstruir toda la sesión mediante varias consultas.
  // Primero revoca el token y obtiene en el mismo viaje los datos mínimos para
  // conservar la trazabilidad de auditoría.
  const rows = await sql`
    with deleted as (
      delete from pignus_sessions
      where token_hash = ${tokenHash(token)}
      returning employee_id, expires_at
    )
    select
      deleted.employee_id,
      deleted.expires_at,
      (select data from pignus_employees where id = deleted.employee_id) as employee,
      coalesce((select jsonb_agg(data) filter (where data is not null) from pignus_roles), '[]'::jsonb) as roles
    from deleted
  `
  const session = rows[0]
  const user = session?.employee ? userForEmployee(session.employee, session.roles || []) : null
  // Ignorar también el antiguo discardDailyAgenda enviado por clientes anteriores.
  // Cerrar una sesión nunca debe borrar información operativa compartida.
  if (user) await appendAudit(sql, [auditEntry(user, 'Cerró sesión', 'Sesión', String(user.id), { sessionExpiresAt: new Date(session.expires_at).toISOString() }, null)])
  return send(res, 200, { ok: true })
}

async function handleSaveState(req, res, sql, user) {
  const timing = require('./_lib/save-timing.cjs').saveTiming()
  const incoming = requestBody(req)
  try {
    const { retryPreparedWrite, assertPreparedRevision } = require('./_lib/prepared-state-write.cjs')
    const { assertSaveActor, serviceCreationReceipt, assertCreationReplay } = require('./_lib/service-creation-receipt.cjs')
    assertSaveActor(incoming, user)
    const receipt = req.method === 'PATCH' && serviceCreationReceipt(incoming.operations, user)
    const result = await retryPreparedWrite(() => sql.begin(async transaction => {
      // Agenda writes update the legacy and normalized models atomically. A
      // short wait incorrectly reported normal serialization as a busy DB.
      await transaction`
        with settings as (
          select set_config('lock_timeout', '15s', true),
                 set_config('statement_timeout', '40s', true)
        )
        insert into pignus_preferences (key, value)
        select 'state_revision', '0' from settings
        on conflict (key) do nothing`
      // Preparation is concurrent; only the atomic projection commit is serialized.
      // Stale preparations retry outside the lock, never overwrite another save.
      const current = await saveSnapshots.read(transaction)
      const normalizedSnapshot = require('./_lib/storage-router.cjs').preparedSnapshots.has(current)
      timing.mark('read_state')
      const currentRevision = Number(current.revision)
      let staffingOnly = false
      let servicePatch
      const verifyRevision = async () => {
        // Check the queue schema in the same round trip as the revision lock.
        // No readiness decision is reused outside this transaction.
        const revisionRows = staffingOnly || receipt || servicePatch ? await transaction`
          with locked as (select value from pignus_preferences where key = 'state_revision' for update),
          ready as (
            select t.oid from pg_class t
            where t.oid in (to_regclass('pignus_appointment_whatsapp'), to_regclass('pignus_installation_experience_mail'))
              and t.relrowsecurity
              and exists (select 1 from pg_index where indrelid=t.oid and indisvalid
                and indexrelid = case when t.oid=to_regclass('pignus_appointment_whatsapp')
                  then to_regclass('appointment_whatsapp_pending') else to_regclass('installation_experience_pending') end)
              and not exists (select 1 from aclexplode(coalesce(t.relacl, acldefault('r',t.relowner))) a
                where a.grantee=0 or a.grantee in (select oid from pg_roles where rolname in ('anon','authenticated')))
          )
          select value, to_regclass('public.pignus_ticket_notifications') as relation,
            exists(select 1 from ready where oid=to_regclass('pignus_appointment_whatsapp')) as whatsapp,
            exists(select 1 from ready where oid=to_regclass('pignus_installation_experience_mail')) as email
          from locked` : await transaction`select value from pignus_preferences where key = 'state_revision' for update`
        timing.mark('lock_wait')
        assertPreparedRevision(currentRevision, Number(revisionRows[0]?.value || 0))
        if (staffingOnly || receipt || servicePatch) return revisionRows[0]
      }
      if (receipt) {
        const [stored] = await transaction`select value from pignus_preferences where key = ${receipt.key}`
        if (stored) {
          await verifyRevision()
          assertCreationReplay(receipt, stored.value, current.history)
          return { revision: currentRevision, state: current, previous: current, merged: false, normalized: normalizedSnapshot }
        }
      }
      const individual = req.method === 'PATCH'
      const employeeCommand = individual && employeeOnly(incoming.operations)
      const planningClick = individual && !employeeCommand && require('./_lib/planning-click-operation.cjs').preparePlanningClick(current, incoming.operations, user, { canonical: normalizedSnapshot })
      const operationState = individual && !planningClick && !employeeCommand ? stateForOperationComparison(current) : null
      const visibleOperations = operationState && visibleStateForUser(operationState, user)
      // The browser compares migrated legacy durations. Reuse its authorized
      // baseline for the delta only when that migration changed no data.
      const deltaBase = visibleOperations && operationState.history === current.history &&
        operationState.agenda.teams === current.agenda?.teams && operationState.agenda.weekly === current.agenda?.weekly
        ? visibleOperations : null
      let next = planningClick ? planningClick.state : employeeCommand ? applyEmployeeOperation(current, incoming.operations, user) : authorizeIncomingState(individual ? applyStateOperations(visibleOperations, incoming.operations) : incoming, current, user)
      const base = incoming.base && typeof incoming.base === 'object' ? incoming.base : null
      const merged = Boolean(base && concurrentStateChanged(base, current))
      if (!individual && base) next = mergeConcurrentState(base, current, next)
      else if (!individual && (!Number.isInteger(Number(incoming.revision)) || Number(incoming.revision) !== currentRevision)) {
        const error = new Error('Los datos cambiaron en otra sesión. Recargá la página antes de volver a guardar.')
        error.statusCode = 409
        throw error
      }
      if (!employeeCommand && !planningClick) {
        if (individual) next = require('./_lib/weekly-service-creation-mirror.cjs').mirrorWeeklyServiceCreations(next, current, incoming.operations)
        const delivery = require('./_lib/service-materials.cjs').prepareServiceMaterials(next, current)
        next = delivery.apply(delivery.needsCatalog ? await require('./_lib/product-store.cjs').postgresProductOverrides(transaction) : [])
        next = normalizeStateForSave(next, current, { allowEarlyCompletion: isGranular(user) ? canPermission(user, 'history.completeEarly') : user.roleCode === 'administrator' })
        next.employees = secureEmployees(next.employees, current.employees)
        validateState(next, current)
      }
      assertNoAccidentalHistoryWipe(current.history, next.history)
      timing.mark('validation')
      // Un estado idéntico no es una nueva versión. Esto permite que dos
      // sesiones se hidraten simultáneamente sin generarse conflictos entre sí.
      if (planningClick ? current.history === next.history && current.agenda === next.agenda : !statePersistenceChanged(current, next)) {
        await verifyRevision()
        return { revision: currentRevision, state: current, previous: current, merged, normalized: normalizedSnapshot }
      }
      // Membership and preparation only edit records in place. A removal
      // supplies the deleted record explicitly so a shifted row is never
      // audited as an edit of its former neighbour.
      const changedHistory = planningClick?.changedHistory ?? (planningClick
        ? current.history.flatMap((before, index) => before === next.history[index] ? [] : [{ before, after: next.history[index] }])
        : null)
      const entries = [
        ...(!planningClick ? [
        ...auditChanges(current.roles, next.roles, 'id', 'Rol', user),
        ...auditChanges(current.employees, next.employees, 'id', 'Empleado', user),
        ...auditChanges(current.services, next.services, 'id', 'Tipo de servicio', user),
        ...auditChanges(current.vehicles, next.vehicles, 'id', 'Vehículo', user),
        ...auditChanges(current.customers, next.customers, 'customerId', 'Abonado / Cliente', user),
        ...auditChanges(current.reviews, next.reviews, 'id', 'Reseña', user)
        ] : []),
        ...auditChanges(changedHistory ? changedHistory.map(change => change.before) : current.history, changedHistory ? changedHistory.map(change => change.after).filter(Boolean) : next.history, 'id', 'Servicio / historial', user),
      ]
      const agendaChanged = current.agenda !== next.agenda && (Boolean(planningClick) || JSON.stringify(current.agenda) !== JSON.stringify(next.agenda))
      const membershipDay = ['team_membership', 'empty_team_removal', 'cancelled_card_removal'].includes(planningClick?.kind) ? planningClick.day : undefined
      if (agendaChanged) {
        if (individual && !membershipDay && entries.some(entry => entry.entity === 'Servicio / historial')) {
          servicePatch = require('./_lib/service-agenda-patch.cjs').serviceAgendaPatch(current.agenda, next.agenda)
        }
        const snapshots = membershipDay ? membershipAgendaAudit(current.agenda, next.agenda, membershipDay)
          : servicePatch?.snapshots || [current.agenda, next.agenda]
        entries.push(auditEntry(user, 'Modificó', 'Agenda técnica', 'agenda-actual', ...snapshots))
      }
      const unchangedJourneys = Boolean(normalizedSnapshot && membershipDay && changedHistory.every(({ before, after }) => before && after && !before.serviceJourney && !after.serviceJourney))
      staffingOnly = Boolean(membershipDay && changedHistory.every(onlyStaffingChanged))
      const nextRevision = currentRevision + 1
      timing.mark('prepare_audit')
      let prepared
      if (normalizedSnapshot || await require('./_lib/operational-storage.cjs').normalizedShadowIsPrepared(transaction)) {
        if (!unchangedJourneys) prepareServiceJourneys(next, current)
        prepared = require('./_lib/normalized-state-repository.cjs').prepareNormalizedStateWrite(current, { ...next, revision: nextRevision }, recentNormalizedProjection, membershipDay, { deltaOnly: true })
        recentNormalizedProjection = prepared.next
      }
      timing.mark('prepare_projection')
      const queueSchema = await verifyRevision()
      const persisted = await persistStateCollections(transaction, current, next, nextRevision, prepared, { ticketActor: user, membershipDay, servicePatch, serviceCreation: Boolean(receipt), unchangedJourneys, journeysPrepared: Boolean(prepared), staffingOnly, queueSchema })
      if (receipt) await setAuxiliaryPreference(transaction, receipt.key, receipt.digest, { shadowPrepared: persisted.shadowWritten })
      timing.mark('persist')
      if (current.customers !== next.customers && JSON.stringify(current.customers) !== JSON.stringify(next.customers)) await setAuxiliaryPreference(transaction, CUSTOMER_IMPORT_BACKUP_KEY, null)
      await appendAudit(transaction, entries, { shadowPrepared: Boolean(prepared) })
      timing.mark('audit')
      return { revision: nextRevision, state: { ...next, revision: nextRevision }, previous: current, merged, deltaBase, deltaInputs: planningClick?.deltaInputs, normalized: normalizedSnapshot }
    }))
    if (result.merged) logStateConcurrencyEvent('state_write_merged', {
      actorRole: user.roleCode,
      expectedRevision: incoming.revision,
      currentRevision: result.revision
    })
    timing.mark('commit')
    if (result.normalized) saveSnapshots.remember(result.state)
    const response = { ok: true, revision: result.revision, merged: result.merged }
    if (incoming.responseMode === 'delta-v1' && Number(incoming.revision) === Number(result.previous.revision)) {
      const { stateDelta } = await import('../src/domain/shared/state-delta.mjs')
      if (result.state === result.previous) response.delta = { baseRevision: result.revision, revision: result.revision, changes: {} }
      else if (result.deltaInputs) response.delta = stateDelta(...result.deltaInputs(result.revision))
      else response.delta = stateDelta(result.deltaBase || visibleStateForUser(result.previous, user), visibleStateForUser(result.state, user))
    } else response.state = visibleStateForUser(result.state, user)
    timing.mark('response_projection')
    timing.finish(res, 'success')
    return send(res, 200, response)
  } catch (error) {
    console.error('No se pudo guardar el estado:', error.message)
    timing.finish(res, 'error')
    const publicError = stateWriteError(error)
    const status = publicError.status
    const payload = { error: publicError.message, ...(publicError.code ? { code: publicError.code } : {}) }
    if (status === 409) {
      payload.code = publicError.code || 'STATE_REVISION_CONFLICT'
      if (error.conflictPath) payload.conflictPath = error.conflictPath
      try { payload.revision = await readRevision(sql) } catch { /* El mensaje funcional sigue siendo suficiente. */ }
      logStateConcurrencyEvent('state_write_conflict', {
        actorRole: user.roleCode,
        code: payload.code,
        expectedRevision: incoming.revision,
        currentRevision: payload.revision,
        conflictPath: payload.conflictPath
      })
    }
    return send(res, status, payload)
  }
}

function serviceOperationForRequest(method, route) {
  if (method === 'POST' && route === '/services') return { operation: 'create', serviceId: '' }
  const match = route.match(/^\/services\/([^/]+)(\/status)?$/)
  if (!match) return null
  if (method === 'PUT' && !match[2]) return { operation: 'update', serviceId: decodeURIComponent(match[1]) }
  if (method === 'PATCH' && match[2]) return { operation: 'toggle-status', serviceId: decodeURIComponent(match[1]) }
  if (method === 'DELETE' && !match[2]) return { operation: 'delete', serviceId: decodeURIComponent(match[1]) }
  return null
}

async function handleServiceCatalog(req, res, sql, user, requestOperation) {
  if (!userCan(user, 'services')) return send(res, 403, { error: 'No tenés permiso para administrar tipos de servicio.' })
  const incoming = requestBody(req)
  try {
    const result = await require('./_lib/prepared-catalog-write.cjs').executePreparedCatalogWrite(sql, {
      snapshots: saveSnapshots, persist: persistStateCollections, audit: appendAudit,
      prepare: current => {
        const operation = applyServiceCatalogOperation(current, { ...endpointPolicy.catalogInput('services', current, incoming, requestOperation, user), ...requestOperation })
        if (isGranular(user)) granularWrite.assertCatalogChange('services', current.services.find(item => String(item.id) === String(requestOperation.serviceId)), operation.service, user)
        const next = normalizeStateForSave({ ...current, services: operation.services }, current)
        next.employees = secureEmployees(next.employees, current.employees)
        validateState(next, current)
        const entries = [
          ...auditChanges(current.services, next.services, 'id', 'Tipo de servicio', user),
          ...auditChanges(current.history, next.history, 'id', 'Servicio / historial', user)
        ]
        if (JSON.stringify(current.agenda) !== JSON.stringify(next.agenda)) entries.push(auditEntry(user, 'Modificó', 'Agenda técnica', 'agenda-actual', current.agenda, next.agenda))
        const persistedService = operation.service ? next.services.find(service => String(service.id) === String(operation.service.id)) || operation.service : null
        return { next, entries, response: { services: next.services, service: persistedService, outcome: operation.outcome } }
      }
    })
    return send(res, 200, result)
  } catch (error) {
    const status = error.statusCode || 400
    return send(res, status, { error: error.message || 'No se pudo guardar el tipo de servicio.', ...(error.code ? { code: error.code } : {}) })
  }
}

function vehicleOperationForRequest(method, route) {
  if (method === 'POST' && route === '/vehicles') return { operation: 'create', vehicleId: '' }
  const match = route.match(/^\/vehicles\/([^/]+)$/)
  if (!match) return null
  if (method === 'PUT') return { operation: 'update', vehicleId: decodeURIComponent(match[1]) }
  if (method === 'DELETE') return { operation: 'delete', vehicleId: decodeURIComponent(match[1]) }
  return null
}

async function handleVehicles(req, res, sql, user, requestOperation) {
  if (!userCan(user, 'vehicles')) return send(res, 403, { error: 'No tenés permiso para administrar vehículos.' })
  const incoming = requestBody(req)
  try {
    const result = await require('./_lib/prepared-catalog-write.cjs').executePreparedCatalogWrite(sql, {
      snapshots: saveSnapshots, persist: persistStateCollections, audit: appendAudit,
      prepare: current => {
        const operation = applyVehicleOperation(current, { ...endpointPolicy.catalogInput('vehicles', current, incoming, requestOperation, user), ...requestOperation })
        if (isGranular(user)) granularWrite.assertCatalogChange('vehicles', current.vehicles.find(item => String(item.id) === String(requestOperation.vehicleId)), operation.vehicle, user)
        const next = normalizeStateForSave({ ...current, vehicles: operation.vehicles }, current)
        next.employees = secureEmployees(next.employees, current.employees)
        validateState(next, current)
        const persistedVehicle = operation.vehicle ? next.vehicles.find(vehicle => String(vehicle.id) === String(operation.vehicle.id)) || operation.vehicle : null
        return {
          next, entries: auditChanges(current.vehicles, next.vehicles, 'id', 'Vehículo', user),
          response: { vehicles: isGranular(user) ? next.vehicles.filter(vehicle => granularRead.vehicleReadable(vehicle, user, next)).map(vehicle => granularRead.sanitizeVehicle(vehicle, user)) : next.vehicles, vehicle: persistedVehicle && isGranular(user) ? granularRead.sanitizeVehicle(persistedVehicle, user) : persistedVehicle, outcome: operation.outcome }
        }
      }
    })
    return send(res, 200, result)
  } catch (error) {
    const status = error.statusCode || 400
    return send(res, status, { error: error.message || 'No se pudo guardar el vehículo.', ...(error.code ? { code: error.code } : {}) })
  }
}

function alarmCategory(record) {
  if (record.installationZone) return record.installationZone
  const address = `${record.address || ''} ${record.client || ''}`.toLowerCase()
  if (address.includes('docta')) return 'docta'
  if (address.includes('nobu')) return 'nobu-town'
  return 'residencial'
}

async function handleExport(req, res, sql, user) {
  if (isGranular(user)) user = permissionSnapshot(user)
  const month = String(req.query.month || new Date().toISOString().slice(0, 7))
  const category = String(req.query.category || 'residencial')
  const format = String(req.query.format || 'excel')
  const isRetirement = category === 'retirements'
  const state = isGranular(user) ? await readState(sql) : await require('./_lib/export-state.cjs').readApplicationExportState(sql, { month, technicianId: user.roleCode === 'technician' ? user.id : null, recoverAddresses: !isRetirement, includePhone: !isRetirement })
  const resolveContact = createContactResolver(state.customers)
  const records = state.history.filter(record => {
    if (isGranular(user) && !granularRead.serviceExportable(record, user, state)) return false
    if (record.status !== 'Completado') return false
    if (!record.date?.startsWith(month) || (!isGranular(user) && user.roleCode === 'technician' && !record.technicianIds?.some(id => String(id) === String(user.id)))) return false
    if (isRetirement) return record.status === 'Completado' && normalizedServiceName(record.service).includes('retiro de equipo')
    return !record.subscriberReservation && isAlarmInstallationSale(record, state.services)
  }).map(record => isRetirement ? record : resolveContact(record)).filter(record => {
    if (isRetirement) return true
    const installationCategory = alarmCategory(record)
    return installationCategory !== 'no-monitoreada' && (category === 'all' || installationCategory === category)
  }).sort(compareReportRecords).map(record => isGranular(user) ? granularRead.sanitizeService(record, user) : record)
  const monthLabel = new Date(`${month}-01T12:00:00`).toLocaleDateString('es-AR', { month: 'long', year: 'numeric' })
  const generatedAt = new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date())
  const label = { docta: 'Docta Urbanización', 'nobu-town': 'Nobu Town', residencial: 'Residenciales', all: 'Todas las instalaciones de alarma' }[category] || 'Instalaciones de alarma'
  const includeSubscription = (!isGranular(user) || canPermission(user, 'records.financial')) && !['docta', 'nobu-town'].includes(category)
  const { headers, rows, pdfWidths, excelWidths } = isRetirement ? {
    headers: ['Fecha', 'Cliente', 'Servicio', 'Dirección', 'Contacto', 'Técnicos asignados'],
    rows: records.map(record => [record.date, retirementClientLabel(record), record.service, record.address, record.phone, record.technicians?.join(' / ')]),
    pdfWidths: [58, 170, 95, 190, 100, 156], excelWidths: ['9%', '22%', '13%', '24%', '13%', '19%']
  } : installationReportTable(records, { includeSubscription, roleCode: user.roleCode, zoneOf: alarmCategory })
  const title = isRetirement ? 'Bajas de servicio' : `Altas de servicio · ${label}`
  const description = isRetirement ? 'Retiros de equipos de alarma completados durante el período seleccionado.' : 'Instalaciones de alarma registradas durante el período seleccionado.'
  const fileBase = isRetirement ? `bajas-servicio-${month}` : `instalaciones-alarma-${category}-${month}`
  securityHeaders(res)
  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.pdf"`)
    return writeProfessionalPdf(res, { title, description, monthLabel, generatedAt, headers, rows: rows.map(row => [reportDate(row[0]), ...row.slice(1)]), widths: pdfWidths, fileName: `${fileBase}.pdf` })
  }
  const html = professionalExcelHtml({ title, description, month, headers, rows, widths: excelWidths })
  res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8')
  res.setHeader('Content-Disposition', `attachment; filename="${fileBase}.xls"`)
  return res.status(200).send(`\ufeff${html}`)
}

async function handleTechnicianStart(req, res, sql, user) {
  if (!canPerformTechnicalServices(user)) return send(res, 403, { error: 'La cuenta no está habilitada para realizar servicios técnicos.' })
  const { recordId } = requestBody(req)
  try {
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '15s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const revisionRows = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const currentRevision = Number(revisionRows[0]?.value || 0)
      const rows = await transaction`select data from pignus_work_history where id = ${String(recordId || '')} for update`
      const previous = rows[0]?.data
      const currentState = await saveSnapshots.read(transaction)
      endpointPolicy.assertTechnicalAction(user, previous, currentState, 'start')
      const next = startTechnicianServiceRecord(previous, user)
      if (next === previous) return { record: previous, revision: currentRevision }
      const nextState = structuredClone(currentState)
      nextState.history = nextState.history.map(item => String(item.id) === String(next.id) ? next : item)
      await persistStateCollections(transaction, currentState, nextState, currentRevision + 1)
      await appendAudit(transaction, [auditEntry(user, 'Inició servicio técnico', 'Servicio / historial', String(next.id), previous, next)])
      return { record: next, revision: currentRevision + 1 }
    })
    return send(res, 200, { record: isGranular(user) ? granularRead.sanitizeService(result.record, user) : technicianSafeRecord(result.record, user), revision: result.revision })
  } catch (error) {
    const databaseBusy = error.code === '55P03' || error.code === '57014'
    return send(res, databaseBusy ? 503 : (error.statusCode || 400), { error: databaseBusy ? 'La base de datos está ocupada. Intentá nuevamente.' : (error.message || 'No se pudo iniciar el servicio.') })
  }
}

async function handleTechnicianStatus(req, res, sql, user) {
  if (!canPerformTechnicalServices(user)) return send(res, 403, { error: 'La cuenta no está habilitada para realizar servicios técnicos.' })
  const { recordId, type, observation, vehicleMileage, vehiclePhoto, followup, ticketResolution, alarmZones, workResults, visit } = requestBody(req)
  const allowed = ['Completado', 'Avance registrado', 'Cancelado', 'Reprogramación solicitada']
  if (!allowed.includes(type)) return send(res, 400, { error: 'No se puede actualizar este servicio.' })
  try {
    const updated = await sql.begin(async transaction => {
      // Todos los escritores toman primero la revisión global. Mantener el mismo
      // orden evita esperas circulares con el guardado general de la agenda.
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '15s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const revisionRows = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const currentRevision = Number(revisionRows[0]?.value || 0)
      const rows = await transaction`select data from pignus_work_history where id = ${String(recordId)} for update`
      const record = rows[0]?.data
      if (!record) { const error = new Error('El servicio no existe.'); error.statusCode = 404; throw error }
      if (!record.technicianIds?.some(id => String(id) === String(user.id))) { const error = new Error('El servicio no está asignado al técnico autenticado.'); error.statusCode = 403; throw error }
      if (record.vehicleControl && type !== 'Completado') { const error = new Error('El control vehicular debe completarse con foto y kilometraje; no admite cancelación ni reprogramación.'); error.statusCode = 400; throw error }
      const technicianDayRecords = record.vehicleControl
        ? (await transaction`select data from pignus_work_history where work_date = ${String(record.date || '')}`).map(row => row.data).filter(item => item?.technicianIds?.some(id => String(id) === String(user.id)))
        : []
      if (record.vehicleControl && !vehicleControlIsOpen(record, Date.now(), technicianDayRecords)) { const error = new Error(`El control vehicular se habilita el ${vehicleControlWindowLabel(record)}.`); error.statusCode = 409; throw error }
      require('./_lib/technician-report-visit.cjs').assertReportVisit(record, visit)
      // Si el primer envío se guardó pero el teléfono perdió la respuesta, el
      // reintento devuelve el mismo resultado sin duplicar auditoría ni cambios.
      if (record.technicalStatus) {
        if ((record.technicalStatus === type || type === 'Completado' && record.workCompletion) && String(record.technicalReportedById) === String(user.id)) return record
        const error = new Error('Este servicio ya fue informado desde otra sesión.'); error.statusCode = 409; throw error
      }
      const completingVehicleControl = Boolean(record.vehicleControl && type === 'Completado')
      require('./_lib/technician-service-start.cjs').assertAdvanceNotPending(record)
      require('./_lib/service-confirmation.cjs').assertServiceConfirmed(record)
      let vehicleChange = null
      let photo = null
      const currentState = await readState(transaction)
      endpointPolicy.assertTechnicalAction(user, record, currentState, type)
      require('./_lib/service-journeys.cjs').assertJourneyReport(record, type, currentState.history)
      const workingState = structuredClone(currentState)
      if (completingVehicleControl) {
        const mileage = Number(vehicleMileage)
        if (!Number.isInteger(mileage) || mileage < 1 || mileage > 99999999) throw new Error('Ingresá un kilometraje válido.')
        const photoMatch = String(vehiclePhoto || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/=]+)$/i)
        const photoBuffer = photoMatch ? Buffer.from(photoMatch[2], 'base64') : null
        if (!photoBuffer?.length || photoBuffer.length > 1_000_000) throw new Error('Cargá una foto válida del interior del vehículo.')
        const vehicles = structuredClone(currentState.vehicles || [])
        const vehicleIndex = vehicles.findIndex(vehicle => String(vehicle.id) === String(record.vehicleId))
        if (vehicleIndex < 0) { const error = new Error('El vehículo asignado ya no existe.'); error.statusCode = 409; throw error }
        const previousVehicle = vehicles[vehicleIndex]
        const currentMileage = Number(previousVehicle.mileage || 0)
        if (mileage <= currentMileage) { const error = new Error(`El kilometraje debe ser superior a ${currentMileage.toLocaleString('es-AR')} km.`); error.statusCode = 409; error.code = 'VEHICLE_MILEAGE_CONFLICT'; error.currentMileage = currentMileage; throw error }
        const nextVehicle = { ...previousVehicle, mileage, mileageUpdatedAt: new Date().toISOString(), mileageUpdatedById: user.id, mileageUpdatedByName: user.name || user.email || 'Técnico' }
        vehicles[vehicleIndex] = nextVehicle
        await transaction`create table if not exists pignus_vehicle_control_photos (record_id text primary key, vehicle_id text not null, mime_type text not null, photo_data bytea not null, created_at timestamptz not null default now())`
        await transaction`alter table pignus_vehicle_control_photos enable row level security`
        await transaction`revoke all on table pignus_vehicle_control_photos from anon, authenticated`
        vehicleChange = { before: previousVehicle, after: nextVehicle, mileage }
        photo = { recordId: record.id, vehicleId: record.vehicleId, mimeType: photoMatch[1].toLowerCase(), data: photoBuffer, createdAt: new Date().toISOString() }
        workingState.vehicles = vehicles
      } else if (!String(observation || '').trim()) throw new Error('La observación es obligatoria para informar el servicio.')
      if (['Completado', 'Avance registrado'].includes(type) && !record.vehicleControl) {
        assertTechnicianServiceStarted(record)
        assertServiceCanBeCompleted(record)
      }
      const now = new Date().toISOString()
      const next = { ...record, technicalStatus: type, technicalObservation: String(observation || '').trim() || (completingVehicleControl ? 'Control semanal del vehículo informado.' : ''), technicalReportedAt: now, technicalReportedById: user.id, technicalReportedByName: user.name || user.email || 'Técnico', completedAt: type === 'Completado' ? now : record.completedAt, status: ['Completado', 'Avance registrado', 'Cancelado'].includes(type) ? type : 'Requiere revisión', technicianRequest: ['Completado', 'Avance registrado', 'Cancelado'].includes(type) ? '' : type, ...(vehicleChange ? { vehicleMileage: vehicleChange.mileage, vehiclePhotoUrl: `/api/vehicle-control/photo/${encodeURIComponent(String(record.id))}`, vehicleControlReportedAt: now } : {}) }
      if (type === 'Completado') require('./_lib/work-completion.cjs').applyResults(record, next, workResults, user, now)
      if (type === 'Completado') Object.assign(next, completionContacts(currentState)(next, record))
      Object.assign(next, require('./_lib/alarm-zones.cjs').reportZones(next, type === 'Completado' && next.status !== 'Completado' ? 'Avance registrado' : type, alarmZones, user, now))
      if (followup != null) next.followup = require('./_lib/followups.cjs').createFollowup(record, followup, user, currentState, now)
      if (next.workCompletion?.items.some(item => item.status === 'pending') && ticketResolution?.resolved) throw new Error('El reclamo no puede resolverse mientras haya trabajos pendientes.')
      if (ticketResolution != null) next.ticketResolution = require('./_lib/ticket-service-lifecycle.cjs').resolutionEvidence(ticketResolution, next, user, now, next.followup)
      const entries = [auditEntry(user, 'Informó estado técnico', 'Servicio / historial', String(record.id), record, next)]
      if (vehicleChange) entries.push(auditEntry(user, 'Actualizó kilometraje por control semanal', 'Vehículo', String(record.vehicleId), vehicleChange.before, vehicleChange.after))
      workingState.history = require('./_lib/work-completion.cjs').applyToHistory(workingState.history, record, next)
      if ((record.serviceJourney || next.workCompletion || type === 'Cancelado') && workingState.agenda) workingState.agenda = synchronizeAgendaHistoryRecord(workingState.agenda, record, next)
      let nextState = workingState
      if (next.status === 'Completado' && normalizedServiceName(next.service).includes('retiro de equipo')) {
        const normalized = normalizeRetirementCustomers(nextState, currentState)
        if (normalized.conversions.length) {
          nextState = normalized.state
          normalized.conversions.forEach(({ before, after }) => entries.push(auditEntry(user, after.kind === 'subscriber' ? 'Restituyó abonado al corregir retiro' : 'Convirtió abonado en cliente por baja', 'Abonado / Cliente', String(after.customerId), before, after)))
        }
      }
      await persistStateCollections(transaction, currentState, nextState, currentRevision + 1, undefined, { followupRecordId: record.id, ticketActor: user, ticketReportRecordId: record.id, alarmZonesWriteId: record.id, workCompletionWriteId: record.id, collectionCorrectionIds: next.collectionReview && record.serviceJourney ? nextState.history.filter(item => item.serviceJourney?.id === record.serviceJourney.id).map(item => item.id) : [] })
      if (photo) await upsertVehicleControlPhoto(transaction, photo)
      await appendAudit(transaction, entries)
      return next
    })
    return send(res, 200, { record: isGranular(user) ? granularRead.sanitizeService(updated, user) : technicianSafeRecord(updated, user) })
  } catch (error) {
    const databaseBusy = error.code === '55P03' || error.code === '57014'
    return send(res, databaseBusy ? 503 : (error.statusCode || 400), { error: databaseBusy ? 'La base de datos está ocupada. El sistema volverá a intentarlo automáticamente.' : (error.message || 'No se pudo informar el estado.'), ...(error.code === 'VEHICLE_MILEAGE_CONFLICT' ? { code: error.code, currentMileage: error.currentMileage } : {}) })
  }
}

async function clearDailyAgenda(sql, user) {
  return sql.begin(async transaction => {
    await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
    const revisionRows = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
    const currentRevision = Number(revisionRows[0]?.value || 0)
    await transaction`select id from pignus_agendas where id = 'current' for update`
    const current = await saveSnapshots.read(transaction)
    const previous = current.agenda || {}
    const date = new Date().toISOString().slice(0, 10)
    const teamId = `team-${crypto.createHash('sha256').update(`${date.slice(0, 7)}:0`).digest('hex').slice(0, 20)}`
    const next = { ...previous, date, teams: [{ teamId, memberIds: [], members: [], tasks: [] }] }
    if (isGranular(user)) granularWrite.assertAgendaChange(previous, next, user, current)
    await persistStateCollections(transaction, current, { ...current, agenda: next }, currentRevision + 1)
    await appendAudit(transaction, [auditEntry(user, 'Limpió', 'Agenda del día', 'agenda-diaria', previous, next)])
    return currentRevision + 1
  })
}

function managedHistoryRecord(current, proposed, user, now, accessState) {
  proposed = endpointPolicy.restoreServiceProposal(current, proposed, user, accessState)
  require('./_lib/guard-assignment-policy.cjs').assertGuardServiceAssignment({ ...current, ...proposed }, current, accessState)
  require('./_lib/vehicle-control-schedule-policy.cjs').assertVehicleControlSchedule({ ...current, ...proposed }, current, accessState?.agenda?.weekly)
  if (isGranular(user)) granularWrite.assertServiceChange(current, { ...current, ...proposed }, user, accessState)
  require('./_lib/completed-service-policy.cjs').assertCompletedServiceChange(current, proposed)
  require('./_lib/service-confirmation.cjs').assertServiceConfirmationChange(current, { ...current, ...proposed }, now)
  const allowedStatuses = ['Pendiente', 'Completado', 'Avance registrado', 'Cancelado', 'Reprogramado', 'Requiere revisión']
  if (!allowedStatuses.includes(proposed.status || 'Pendiente')) throw new Error('El estado solicitado no es válido.')
  let next = { ...current, ...proposed, id: current.id, status: proposed.status || 'Pendiente' }
  if (next.status === 'Avance registrado' && current.status !== 'Avance registrado') {
    if (isGranular(user) ? !canPermission(user, 'history.completeEarly') : user.roleCode !== 'administrator') assertServiceCanBeCompleted(next, now)
    next = { ...next, journeyClosedAt: now }
  } else if (next.status !== 'Avance registrado') delete next.journeyClosedAt
  if (next.status === 'Completado' && current.status !== 'Completado') {
    if (isGranular(user) ? !canPermission(user, 'history.completeEarly') : user.roleCode !== 'administrator') assertServiceCanBeCompleted(next, now)
    next = { ...next, completedAt: next.completedAt || now }
  } else if (next.status !== 'Completado') {
    const { completedAt: _discardedCompletion, ...withoutCompletion } = next
    next = withoutCompletion
  }
  next = completionContacts(accessState)(next, current)
  return require('./_lib/installation-sale.cjs').applyHistorySale(next, current, accessState)
}

async function handleCategoryCorrection(req, res, sql, user, completing = false, correctingSale = false) {
  const kind = correctingSale ? 'sale' : completing ? 'completion' : 'category'
  if (!isGranular(user) && (user.roleCode !== 'administrator' || !userCan(user, 'historyManage'))) return send(res, 403, { error: 'Sólo Administración puede realizar esta corrección.' })
  try {
    const input = requestBody(req)
    if (correctingSale && input.expectedActorId != null && String(input.expectedActorId) !== String(user.id)) {
      return send(res, 409, { error: 'La sesión cambió. Volvé a abrir la instalación.' })
    }
    const result = await sql.begin(async transaction => {
      await transaction`with settings as (
        select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '30s', true)
      ) insert into pignus_preferences (key, value)
        select 'state_revision', '0' from settings on conflict (key) do nothing`
      const locked = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const revision = Number(locked[0]?.value || 0) + 1
      const current = correctingSale ? await saveSnapshots.read(transaction) : await readState(transaction)
      const correction = kind === 'sale' ? require('./_lib/installation-sale.cjs').prepareHistorySaleCorrection(current, input, user)
        : kind === 'completion' ? require('./_lib/completion-correction.cjs').prepareCompletionCorrection(current, input, user)
        : require('./_lib/category-correction.cjs').prepareCategoryCorrection(current, input, user, (await import('../src/domain/history/category-correction.mjs')).correctServiceCategory)
      endpointPolicy.assertServiceAccess(user, correction.before, current, { write: true, permission: { sale: 'history.edit', completion: 'history.complete', category: 'history.category' }[kind] })
      const state = { ...correction.state, revision }
      const normalized = correctingSale && require('./_lib/storage-router.cjs').preparedSnapshots.has(current)
      const prepared = normalized ? require('./_lib/normalized-state-repository.cjs').prepareNormalizedStateWrite(current, state, recentNormalizedProjection) : undefined
      const persisted = await persistStateCollections(transaction, current, state, revision, prepared, correction.policyOptions)
      await appendAudit(transaction, [auditEntry(user, { sale: 'Actualizó datos comerciales', completion: 'Corrigió resultado técnico', category: 'Corrigió categoría' }[kind], 'Servicio / historial', String(correction.before.id), correction.before, correction.after), ...correction.conversions.map(({ before, after }) => auditEntry(user, after.kind === 'subscriber' ? 'Restituyó abonado al corregir retiro' : 'Convirtió abonado en cliente por baja', 'Abonado / Cliente', String(after.customerId), before, after))], { shadowPrepared: persisted.shadowWritten })
      return { revision, state, previous: current, prepared }
    })
    if (result.prepared) {
      recentNormalizedProjection = result.prepared.next
      saveSnapshots.remember(result.state)
    }
    const visible = visibleStateForUser(result.state, user)
    if (correctingSale && input.responseMode === 'delta-v1' && input.revision === result.previous.revision) {
      const { stateDelta } = await import('../src/domain/shared/state-delta.mjs')
      return send(res, 200, { ok: true, revision: result.revision, delta: stateDelta(visibleStateForUser(result.previous, user), visible) })
    }
    return send(res, 200, { ok: true, revision: result.revision, state: visible })
  } catch (error) {
    const busy = ['55P03', '57014'].includes(error.code)
    return send(res, busy ? 503 : (error.statusCode || 400), { error: busy ? 'La base de datos está ocupada. Intentá nuevamente.' : error.message })
  }
}

async function handleSupervisorContact(req, res, sql, user) {
  try {
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '30s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const locked = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const currentState = await readState(transaction)
      const change = require('./_lib/supervisor-contact.cjs').setSupervisorContact(currentState, user, requestBody(req))
      const revision = Number(locked[0]?.value || 0) + 1
      await persistStateCollections(transaction, currentState, change.state, revision)
      await appendAudit(transaction, [auditEntry(user, 'Actualizó Contactado OK', 'Servicio / historial', String(change.next.id), change.current, change.next)])
      return { state: change.state, revision }
    })
    return send(res, 200, { ok: true, revision: result.revision, state: visibleStateForUser({ ...result.state, revision: result.revision }, user) })
  } catch (error) {
    const busy = error.code === '55P03' || error.code === '57014'
    return send(res, busy ? 503 : (error.statusCode || 400), { error: busy ? 'La base de datos está ocupada. Intentá nuevamente.' : error.message })
  }
}

async function handleHistoryRecordUpdate(req, res, sql, user, recordId) {
  if (!isGranular(user) && !userCan(user, 'historyManage')) return send(res, 403, { error: 'No tenés permiso para gestionar el historial.' })
  const { base, record: proposed } = requestBody(req)
  if (!base || !proposed || String(base.id || '') !== String(recordId) || String(proposed.id || '') !== String(recordId)) return send(res, 400, { error: 'El servicio solicitado no es válido.' })
  try {
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '30s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const lockedRevision = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const currentRevision = Number(lockedRevision[0]?.value || 0)
      const rows = await transaction`select data from pignus_work_history where id = ${String(recordId)} for update`
      const current = rows[0]?.data
      if (!current) { const error = new Error('El servicio ya no existe.'); error.statusCode = 404; throw error }
      if (!endpointPolicy.recordBaseMatches(current, base, user)) { const error = new Error('Este servicio cambió desde otra sesión. Recargá la página y revisá su versión actual.'); error.statusCode = 409; error.code = 'HISTORY_RECORD_CONFLICT'; throw error }
      const now = new Date().toISOString()
      await transaction`select id from pignus_agendas where id = 'current' for update`
      const currentState = await saveSnapshots.read(transaction)
      const next = managedHistoryRecord(current, proposed, user, now, currentState)
      let nextState = structuredClone(currentState)
      nextState.history = nextState.history.map(item => String(item.id) === String(recordId) ? next : item)
      if (nextState.agenda) nextState.agenda = synchronizeAgendaHistoryRecord(nextState.agenda, current, next)
      const entries = [auditEntry(user, 'Modificó', 'Servicio / historial', String(recordId), current, next)]
      if (normalizedServiceName(next.service).includes('retiro de equipo') || normalizedServiceName(current.service).includes('retiro de equipo')) {
        const normalized = normalizeRetirementCustomers(nextState, currentState)
        if (normalized.conversions.length) {
          nextState = normalized.state
          normalized.conversions.forEach(({ before, after }) => entries.push(auditEntry(user, after.kind === 'subscriber' ? 'Restituyó abonado al corregir retiro' : 'Convirtió abonado en cliente por baja', 'Abonado / Cliente', String(after.customerId), before, after)))
        }
      }
      await persistStateCollections(transaction, currentState, nextState, currentRevision + 1)
      await appendAudit(transaction, entries)
      return { revision: currentRevision + 1, state: nextState }
    })
    return send(res, 200, { ok: true, revision: result.revision, state: visibleStateForUser({ ...result.state, revision: result.revision }, user) })
  } catch (error) {
    const databaseBusy = error.code === '55P03' || error.code === '57014'
    return send(res, databaseBusy ? 503 : (error.statusCode || 400), { code: error.code, error: databaseBusy ? 'La base de datos está ocupada. Intentá nuevamente.' : (error.message || 'No se pudo actualizar el servicio.') })
  }
}

async function handleHistoryRecordsBulkUpdate(req, res, sql, user) {
  if (!isGranular(user) && !userCan(user, 'historyManage')) return send(res, 403, { error: 'No tenés permiso para gestionar el historial.' })
  const updates = requestBody(req).updates
  if (!Array.isArray(updates) || !updates.length || updates.length > 100) return send(res, 400, { error: 'Seleccioná entre 1 y 100 servicios válidos.' })
  const identifiers = updates.map(update => String(update?.record?.id || ''))
  if (identifiers.some(id => !id) || new Set(identifiers).size !== identifiers.length || updates.some((update, index) => !update?.base || String(update.base.id || '') !== identifiers[index])) return send(res, 400, { error: 'La selección contiene servicios inválidos o repetidos.' })
  try {
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '30s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const lockedRevision = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const currentRevision = Number(lockedRevision[0]?.value || 0)
      const currentById = await require('./_lib/history-batch.cjs').lockHistoryBatch(transaction, identifiers)
      for (const update of updates) {
        const current = currentById.get(String(update.record.id))
        if (!endpointPolicy.recordBaseMatches(current, update.base, user)) { const error = new Error('Uno de los servicios cambió desde otra sesión. Recargá la página y revisá la selección.'); error.statusCode = 409; error.code = 'HISTORY_RECORD_CONFLICT'; throw error }
      }
      await transaction`select id from pignus_agendas where id = 'current' for update`
      const currentState = await saveSnapshots.read(transaction)
      let nextState = structuredClone(currentState)
      const entries = []
      const replacements = new Map()
      const now = new Date().toISOString()
      for (const update of updates) {
        const recordId = String(update.record.id)
        const current = currentById.get(recordId)
        const next = managedHistoryRecord(current, update.record, user, now, currentState)
        replacements.set(recordId, next)
        if (nextState.agenda) nextState.agenda = synchronizeAgendaHistoryRecord(nextState.agenda, current, next)
        entries.push(auditEntry(user, 'Modificó', 'Servicio / historial', recordId, current, next))
      }
      nextState.history = nextState.history.map(record => replacements.get(String(record.id)) || record)
      const normalized = normalizeRetirementCustomers(nextState, currentState)
      nextState = normalized.state
      normalized.conversions.forEach(({ before, after }) => entries.push(auditEntry(user, after.kind === 'subscriber' ? 'Restituyó abonado al corregir retiro' : 'Convirtió abonado en cliente por baja', 'Abonado / Cliente', String(after.customerId), before, after)))
      await persistStateCollections(transaction, currentState, nextState, currentRevision + 1)
      await appendAudit(transaction, entries)
      return { revision: currentRevision + 1, state: nextState }
    })
    return send(res, 200, { ok: true, revision: result.revision, state: visibleStateForUser({ ...result.state, revision: result.revision }, user) })
  } catch (error) {
    const databaseBusy = error.code === '55P03' || error.code === '57014'
    return send(res, databaseBusy ? 503 : (error.statusCode || 400), { code: error.code, error: databaseBusy ? 'La base de datos está ocupada. Intentá nuevamente.' : (error.message || 'No se pudieron actualizar los servicios seleccionados.') })
  }
}

async function handleHistoryRecordRemoval(req, res, sql, user, recordId) {
  if (!isGranular(user) && !userCan(user, 'historyManage')) return send(res, 403, { error: 'No tenés permiso para eliminar servicios del historial.' })
  const { base } = requestBody(req)
  if (!base || String(base.id || '') !== String(recordId)) return send(res, 400, { error: 'El servicio solicitado no es válido.' })
  try {
    const result = await sql.begin(async transaction => {
      await transaction`with settings as (
        select set_config('lock_timeout', '5s', true), set_config('statement_timeout', '15s', true)
      ) insert into pignus_preferences (key, value)
        select 'state_revision', '0' from settings on conflict (key) do nothing`
      const revisionRows = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const currentRevision = Number(revisionRows[0]?.value || 0)
      await transaction`select id from pignus_work_history where id = ${String(recordId)} for update`
      await transaction`select id from pignus_agendas where id = 'current' for update`
      const currentState = await readState(transaction)
      const current = (currentState.history || []).find(record => String(record.id) === String(recordId))
      if (!current) return { revision: currentRevision, state: currentState, deleted: null }
      if (isGranular(user)) granularWrite.assertServiceChange(current, null, user, currentState)
      if (current.vehicleControl) {
        if (isGranular(user) ? !canPermission(user, 'vehicle.controls.delete') : user.roleCode !== 'administrator') { const error = new Error('No tenés permiso para eliminar un control vehicular.'); error.statusCode = 403; throw error }
        if (!base.vehicleControl) { const error = new Error('El control vehicular solicitado no coincide con la versión actual.'); error.statusCode = 409; error.code = 'HISTORY_RECORD_CONFLICT'; throw error }
      } else if (!endpointPolicy.recordBaseMatches(current, base, user)) {
        const error = new Error('Este servicio cambió desde otra sesión. Recargá la página y revisá su versión actual.'); error.statusCode = 409; error.code = 'HISTORY_RECORD_CONFLICT'; throw error
      }
      const removed = removeHistoryRecord(currentState, recordId)
      const persisted = await persistStateCollections(transaction, currentState, removed.state, currentRevision + 1)
      await appendAudit(transaction, [auditEntry(user, 'Eliminó', 'Servicio / historial', String(recordId), current, null)], { shadowPrepared: persisted.shadowWritten })
      return { revision: currentRevision + 1, state: removed.state, deleted: current }
    })
    return send(res, 200, { ok: true, revision: result.revision, state: visibleStateForUser({ ...result.state, revision: result.revision }, user), deleted: Boolean(result.deleted) })
  } catch (error) {
    const databaseBusy = error.code === '55P03' || error.code === '57014'
    return send(res, databaseBusy ? 503 : (error.statusCode || 400), { code: error.code, error: databaseBusy ? 'La base de datos está ocupada. Intentá nuevamente.' : (error.message || 'No se pudo eliminar el servicio.') })
  }
}

async function handleServiceAdvance(req, res, sql, user, decision = '') {
  const { recordId } = requestBody(req)
  const administratorDecision = Boolean(decision)
  if (administratorDecision && user.roleCode !== 'administrator') return send(res, 403, { error: 'Esta decisión es exclusiva del rol Administrador.' })
  if (!administratorDecision && !canPerformTechnicalServices(user)) return send(res, 403, { error: 'La cuenta no está habilitada para realizar servicios técnicos.' })
  try {
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '15s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const revisionRows = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const currentRevision = Number(revisionRows[0]?.value || 0)
      const rows = await transaction`select data from pignus_work_history where id = ${String(recordId || '')} for update`
      const previous = rows[0]?.data
      const authorizedState = isGranular(user) && !administratorDecision ? await saveSnapshots.read(transaction) : null
      if (authorizedState) endpointPolicy.assertTechnicalAction(user, previous, authorizedState, 'advance')
      const next = administratorDecision ? resolveServiceAdvance(previous, user, decision) : startServiceEarly(previous, user)
      if (next === previous) return { record: previous, revision: await readRevision(transaction) }
      await transaction`select id from pignus_agendas where id = 'current' for update`
      const currentState = authorizedState || await saveSnapshots.read(transaction)
      const nextState = structuredClone(currentState)
      nextState.history = nextState.history.map(item => String(item.id) === String(next.id) ? next : item)
      if (nextState.agenda) nextState.agenda = synchronizeAgendaAdvance(nextState.agenda, next)
      const action = administratorDecision ? (decision === 'approved' ? 'Aprobó adelanto de servicio' : 'Denegó adelanto de servicio') : 'Adelantó e inició servicio'
      await persistStateCollections(transaction, currentState, nextState, currentRevision + 1)
      await appendAudit(transaction, [auditEntry(user, action, 'Servicio / historial', String(next.id), previous, next)])
      return { record: next, revision: currentRevision + 1 }
    })
    return send(res, 200, { record: isGranular(user) ? granularRead.sanitizeService(result.record, user) : user.roleCode === 'technician' ? technicianSafeRecord(result.record, user) : result.record, revision: result.revision })
  } catch (error) {
    const databaseBusy = error.code === '55P03' || error.code === '57014'
    return send(res, databaseBusy ? 503 : (error.statusCode || 400), { error: databaseBusy ? 'La base de datos está ocupada. Intentá nuevamente.' : (error.message || 'No se pudo procesar la solicitud de adelanto.') })
  }
}

async function handleClearAgenda(req, res, sql, user) {
  if (!userCan(user, 'agenda')) return send(res, 403, { error: 'No tenés permiso para limpiar la agenda del día.' })
  const revision = await clearDailyAgenda(sql, user)
  return send(res, 200, { ok: true, revision })
}

async function handleCollectionManagement(req, res, sql, user) {
  if ((!isGranular(user) && user.roleCode === 'technician') || !userCan(user, 'collectionsManage')) return send(res, 403, { error: 'No tenés permiso para gestionar cobranzas.' })
  try {
    const collectionDomain = await import('../src/domain/collections/collections.mjs')
    const { manageCollection, collectionBase } = collectionDomain
    if (req.method === 'GET') {
      return send(res, 200, endpointPolicy.collectionResponsibleOptions(await saveSnapshots.forRequest(sql), req.query.recordId, user, collectionDomain))
    }
    const input = requestBody(req)
    if (Buffer.byteLength(typeof req.body === 'string' ? req.body : JSON.stringify(input), 'utf8') > 4_100_000) throw Object.assign(new Error('La solicitud supera el tamaño permitido. Seleccioná un comprobante de menor tamaño.'), { statusCode: 413 })
    const { prepareCollectionReceipt } = require('./_lib/collection-receipts.cjs')
    const { postgresCollectionReceiptStore } = require('./_lib/collection-receipt-store.cjs')
    if (input.action !== 'assign') await postgresCollectionReceiptStore(sql).ensure()
    if (input.action === 'stageReceipt') {
      const { stageReceipt } = require('./_lib/collection-receipts.cjs')
      return send(res, 200, await stageReceipt(await saveSnapshots.forRequest(sql), input, user, postgresCollectionReceiptStore(sql)))
    }
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '25s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const locked = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const current = await saveSnapshots.read(transaction)
      endpointPolicy.assertCollectionAction(user, current, input, collectionDomain)
      const command = endpointPolicy.collectionInput(current, input, user, collectionBase)
      const store = postgresCollectionReceiptStore(transaction)
      const now = new Date().toISOString()
      const receipt = input.action === 'assign' ? {} : await prepareCollectionReceipt(current, command, user, store, now)
      const correction = manageCollection(current, command, user, now, receipt)
      if (receipt.file) await store.put(correction.before.id, receipt.file)
      for (const file of receipt.files || []) await store.put(correction.before.id, file)
      const revision = Number(locked[0]?.value || 0) + 1
      await persistStateCollections(transaction, current, correction.state, revision, undefined, { collectionCorrectionIds: correction.recordIds })
      await appendAudit(transaction, [auditEntry(user, collectionDomain.collectionAuditAction(input.action), 'Servicio / historial', String(correction.before.id), correction.before, correction.after)])
      return { revision, state: correction.state }
    })
    return send(res, 200, { ok: true, revision: result.revision, state: visibleStateForUser({ ...result.state, revision: result.revision }, user) })
  } catch (error) {
    const busy = ['55P03', '57014'].includes(error.code)
    return send(res, busy ? 503 : error.statusCode || 400, { error: busy ? 'La base de datos está ocupada. Intentá nuevamente.' : error.message || 'No se pudo guardar la cobranza.' })
  }
}

async function handleFollowups(req, res, sql, user) {
  try {
    const domain = require('./_lib/followups.cjs')
    if (req.method === 'GET') return send(res, 200, { cases: domain.listFollowups(await readState(sql), user) })
    const input = requestBody(req)
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '25s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const locked = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const current = await readState(transaction)
      const change = domain.manageFollowup(current, input, user)
      const revision = Number(locked[0]?.value || 0) + (change.unchanged ? 0 : 1)
      if (!change.unchanged) {
        await persistStateCollections(transaction, current, change.state, revision, undefined, { followupRecordId: change.before.id })
        await appendAudit(transaction, [auditEntry(user, 'Gestionó seguimiento', 'Servicio / historial', String(change.before.id), change.before.followup, change.after.followup)])
      }
      return { revision }
    })
    return send(res, 200, { ok: true, ...result })
  } catch (error) { return send(res, error.statusCode || 400, { error: error.message || 'No se pudo gestionar el seguimiento.' }) }
}

async function handleCctvRequirement(req, res, sql, user) {
  const { applyCctvAccountEdit } = require('./_lib/cctv-account-edit.cjs')
  const { presentCctvCustomer } = require('./_lib/cctv-access.cjs')
  try {
    const input = requestBody(req)
    const result = await require('./_lib/prepared-catalog-write.cjs').executePreparedCatalogWrite(sql, {
      snapshots: saveSnapshots, audit: appendAudit,
      prepare: current => {
        const { before, after, state, auditFields, auditAction } = applyCctvAccountEdit(current, input, user)
        const entries = before === after ? [] : [auditEntry(user, auditAction, 'Abonado / Cliente', String(after.customerId), auditFields(before), auditFields(after))]
        return { next: state, entries, response: { customer: presentCctvCustomer(after, user), state } }
      },
      persist: async (transaction, current, next, revision, projection) => {
        await persistStateCollections(transaction, current, next, revision, projection)
        await setAuxiliaryPreference(transaction, CUSTOMER_IMPORT_BACKUP_KEY, null)
      }
    })
    const { customer, revision, state } = result
    return send(res, 200, { ok: true, customer, revision, state: visibleStateForUser({ ...state, revision }, user) })
  } catch (error) {
    const failure = require('./_lib/cctv-http.cjs').cctvError(error)
    return send(res, failure.status, failure.body)
  }
}

async function handleSoftguardRetirement(req, res, sql, user) {
  try {
    const input = requestBody(req)
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '25s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const locked = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const current = await readState(transaction)
      require('./_lib/softguard-retirement-policy.cjs').assertSoftguardRetirementAccess(current, input, user)
      const resolution = require('./_lib/softguard-retirement.cjs').resolveSoftguardRetirement(current, input, user)
      const revision = Number(locked[0]?.value || 0) + 1
      await persistStateCollections(transaction, current, resolution.state, revision)
      await appendAudit(transaction, [auditEntry(user, 'Registró baja realizada en SoftGuard', 'Abonado / Cliente', String(resolution.before.customerId), resolution.before, resolution.after)])
      return { revision }
    })
    return send(res, 200, { ok: true, revision: result.revision })
  } catch (error) {
    const busy = ['55P03', '57014'].includes(error.code)
    return send(res, busy ? 503 : error.statusCode || 400, { error: busy ? 'La base de datos está ocupada. Intentá nuevamente.' : error.message || 'No se pudo registrar la baja en SoftGuard.' })
  }
}

async function handleAlarmZones(req, res, sql, user) {
  const zones = require('./_lib/alarm-zones-policy.cjs')
  try {
    if (req.method === 'GET') {
      const params = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams)
      return send(res, 200, { reports: zones.reportsFor(await saveSnapshots.forRequest(sql), params, user).map(zones.present) })
    }
    const input = requestBody(req)
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '25s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const locked = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const current = await readState(transaction)
      const change = zones.confirmLoaded(current, input, user)
      const revision = Number(locked[0]?.value || 0) + 1
      if (change.before !== change.after) {
        await persistStateCollections(transaction, current, change.state, revision, undefined, { alarmZonesWriteId: change.before.id })
        await appendAudit(transaction, [auditEntry(user, 'Confirmó zonas cargadas en SoftGuard', 'Servicio / historial', String(change.before.id), change.before, change.after)])
      }
      return { report: zones.present(change.after) }
    })
    return send(res, 200, result)
  } catch (error) { return send(res, error.statusCode || 400, { error: error.message || 'No se pudieron consultar las zonas.' }) }
}

async function handleSubscriptionCorrection(req, res, sql, user) {
  if ((!isGranular(user) && user.roleCode === 'technician') || !userCan(user, 'accountsEdit')) return send(res, 403, { error: 'No tenés permiso para corregir datos del abono.' })
  try {
    const input = requestBody(req)
    const { correctSubscription, subscriptionCorrectionBase } = await import('../src/domain/customers/subscription-correction.mjs')
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '5s'`
      await transaction`set local statement_timeout = '25s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const locked = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const current = await readState(transaction)
      const correction = correctSubscription(current, endpointPolicy.subscriptionInput(current, input, user, subscriptionCorrectionBase), user)
      endpointPolicy.assertServiceAccess(user, correction.before, current, { write: true, permission: 'subscriptions.correct' })
      const revision = Number(locked[0]?.value || 0) + 1
      await persistStateCollections(transaction, current, correction.state, revision, undefined, { subscriptionCorrectionId: correction.before.id })
      await appendAudit(transaction, [auditEntry(user, 'Corrigió datos del abono', 'Servicio / historial', String(correction.before.id), correction.before, correction.after)])
      return { revision, state: correction.state }
    })
    return send(res, 200, { ok: true, revision: result.revision, state: visibleStateForUser({ ...result.state, revision: result.revision }, user) })
  } catch (error) {
    const busy = ['55P03', '57014'].includes(error.code)
    return send(res, busy ? 503 : error.statusCode || 400, { error: busy ? 'La base de datos está ocupada. Intentá nuevamente.' : error.message || 'No se pudo corregir el abono.' })
  }
}

async function handleCustomerImport(req, res, sql, user) {
  if (req.method === 'GET') {
    if (!isGranular(user) && user.roleCode !== 'administrator') return send(res, 403, { error: 'Solamente un administrador puede consultar importaciones reversibles.' })
    const rows = await sql`select octet_length(value) > 0 as available from pignus_preferences where key = ${CUSTOMER_IMPORT_BACKUP_KEY}`
    return send(res, 200, { canUndo: Boolean(rows[0]?.available) })
  }
  const undo = req.method === 'DELETE'
  let responseMode = ''
  if (!isGranular(user) && (undo ? user.roleCode !== 'administrator' : !userCan(user, 'accountsImport'))) return send(res, 403, { error: undo ? 'Solamente un administrador puede deshacer una importación.' : 'No tenés permiso para importar abonados.' })
  try {
    const body = undo ? {} : requestBody(req)
    const recovery = require('./_lib/customer-import-recovery.cjs')
    if (body.checkRecovery || body.operationId || body.resolveOperation) await recovery.ensure(sql)
    if (body.checkRecovery === true) return send(res, 200, { recoveryProtocol: 1 })
    const result = await sql.begin(async transaction => {
      await transaction`set local lock_timeout = '10s'`
      await transaction`set local statement_timeout = '50s'`
      await transaction`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
      const revisionRows = await transaction`select value from pignus_preferences where key = 'state_revision' for update`
      const currentRevision = Number(revisionRows[0]?.value || 0)
      const recovered = await recovery.prepare(transaction, user, body)
      if (recovered) return recovered
      const currentState = await readState(transaction)
      const currentCustomers = currentState.customers || []
      let nextCustomers
      if (undo) {
        const backupRows = await transaction`select value from pignus_preferences where key = ${CUSTOMER_IMPORT_BACKUP_KEY} for update`
        if (!backupRows[0]?.value) { const error = new Error('No hay una importación pendiente para deshacer.'); error.statusCode = 409; throw error }
        let backup
        try { backup = JSON.parse(backupRows[0].value) } catch { backup = null }
        nextCustomers = restoreCustomerImportBackup(currentCustomers, backup)
      } else {
        responseMode = String(body.responseMode || '')
        if (!Number.isInteger(Number(body.revision)) || Number(body.revision) !== currentRevision) { const error = new Error('Los datos cambiaron en otra sesión. Recargá la página antes de importar.'); error.statusCode = 409; throw error }
        if (!Array.isArray(body.customers)) throw new Error('La importación no contiene una lista válida de abonados.')
        nextCustomers = require('./_lib/address-change.cjs').captureImportedAddresses(preserveCustomerTrackingFlags(currentCustomers, normalizeImportedCustomers(body.customers)), body.importedAccounts, new Date().toISOString(), currentState.history)
      }
      endpointPolicy.assertImportScope(user, currentState, nextCustomers)
      validateImportedCustomers(nextCustomers)
      if (!undo) validateIncrementalCustomerImport(currentCustomers, nextCustomers)
      const changes = customerImportChanges(currentCustomers, nextCustomers)
      if (!undo) {
        const backup = { ...changes.backup, importedAt: new Date().toISOString(), importedBy: { id: user.id, name: user.name, email: user.email } }
        await setAuxiliaryPreference(transaction, CUSTOMER_IMPORT_BACKUP_KEY, JSON.stringify(backup))
      }
      if (undo) await setAuxiliaryPreference(transaction, CUSTOMER_IMPORT_BACKUP_KEY, null)
      const nextRevision = currentRevision + 1
      await persistStateCollections(transaction, currentState, { ...currentState, customers: nextCustomers }, nextRevision)
      await appendAudit(transaction, [auditEntry(user, undo ? 'Deshizo importación' : 'Importó', 'Abonados / Clientes', 'importacion-maestra', { total: currentCustomers.length }, { total: nextCustomers.length, modified: changes.upsert.length, removed: changes.remove.length })])
      // Las pestañas nuevas ya conservan localmente la colección validada y no
      // necesitan descargarla otra vez. Las anteriores siguen recibiéndola para
      // no interpretar una respuesta compacta como una colección vacía.
      const response = responseMode === 'compact-v1' && !undo
        ? { revision: nextRevision, customerCount: nextCustomers.length, canUndo: true, addressVerifications: nextCustomers.filter(customer => customer.softguardAddress).map(customer => isGranular(user) ? granularRead.sanitizeCustomer(customer, user) : customer).filter(customer => customer.softguardAddress).map(customer => ({ customerId: customer.customerId, softguardAddress: customer.softguardAddress })) }
        : { revision: nextRevision, customers: isGranular(user) ? nextCustomers.filter(customer => granularRead.customerReadable(customer, user, { ...currentState, customers: nextCustomers })).map(customer => granularRead.sanitizeCustomer(customer, user)) : nextCustomers, canUndo: !undo }
      return recovery.complete(transaction, user, body, response)
    })
    return send(res, 200, result)
  } catch (error) {
    if (error.code === '55P03') return send(res, 503, { error: 'Hay otra operación guardándose en este momento. Esperá unos segundos y volvé a confirmar una sola vez.' })
    if (error.code === '57014') return send(res, 503, { error: 'La importación excedió el tiempo de procesamiento. No se aplicaron cambios; volvé a intentarlo una sola vez.' })
    return send(res, error.statusCode || 400, { error: error.message || 'No se pudo procesar la importación.' })
  }
}


async function handleNativeRegistration(req,res,sql,user=null,sales=false) {
  const http=require('./_lib/native-registration-http.cjs')
  try {
    http.headers(req,res)
    const result=await require(sales?'./_lib/sales-booking.cjs':'./_lib/native-registration.cjs').handle({connection:sql,kind:'sql',user,method:req.method,input:req.method==='POST'?requestBody(req):{},query:Object.fromEntries(new URL(req.url,'http://localhost').searchParams),publicRequest:!user,ip:req.headers['x-forwarded-for']?.split(',')[0]||req.socket?.remoteAddress,formState:{
      read:(tx,summary,form)=>summary||form ? require('./_lib/registration-read-state.cjs').readRegistrationState(tx,user,form,summary,sql) : saveSnapshots.read(tx),
      load:async tx=>{await tx`insert into pignus_preferences (key,value) values ('state_revision','0') on conflict do nothing`;await tx`select value from pignus_preferences where key='state_revision' for update`;return readState(tx)},
      save:async(tx,current,next,event)=>{
        await persistStateCollections(tx,current,next,Number(current.revision||0)+1)
        await appendAudit(tx,[auditEntry(user||{id:'public-form',name:'Formulario del cliente'},event.action,'Formulario de alta',event.id,{}, {version:event.version})])
      }
    }})
    return send(res,200,result)
  }catch(error){return send(res,error.statusCode||500,http.errorBody(error))}
}

module.exports = async function handler(req, res) {
  try {
    if (process.env.VERCEL && !productionSecretsAreValid()) return send(res, 500, { error: 'La API no tiene configurados secretos de seguridad válidos.' })
    const sql = database()
    const route = routePath(req)
    if (route === '/appointments/whatsapp/receipt') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido.' })
      const whatsapp = require('./_lib/appointment-whatsapp.cjs')
      try { return send(res, 200, await whatsapp.receiveReceipt({ store: whatsapp.createStore({ sql }), input: requestBody(req) })) }
      catch (error) { return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo registrar la confirmación.' }) }
    }
    if(route === '/registration/public')return handleNativeRegistration(req,res,sql)
    if (route === '/push/process') {
      const push = require('./_lib/web-push.cjs')
      if (!push.workerAuthorized(req)) return send(res, 401, { error: 'Acceso no autorizado.' })
      if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido.' })
      try { return send(res, 200, await push.processPush({ sql, readState })) }
      catch { return send(res, 500, { error: 'No se pudo procesar el envío de notificaciones.' }) }
    }
    if (route === '/customers/sync/worker') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido.' })
      try { return send(res, 200, await require('./_lib/customer-sync.cjs').handle({ sql, mode: 'worker', body: requestBody(req), bearer: String(req.headers.authorization || '').replace(/^Bearer /, ''), reconcileReport: async (tx, report, previous, now) => {
        await tx`set local lock_timeout = '10s'`
        await tx`insert into pignus_preferences (key,value) values ('state_revision','0') on conflict do nothing`
        await tx`select value from pignus_preferences where key = 'state_revision' for update`
        const current = await readState(tx)
        const activePigs=(current.customers||[]).filter(c=>/^PIG-\d+$/.test(c.account)&&c.kind!=='client'&&c.softguardPresence?.status!=='inactive').length
        if(report.accounts.length<activePigs*0.9) throw Object.assign(new Error('Disminución de cuentas excesiva; requiere revisión.'),{statusCode:409,code:'REPORT_DROP'})
        const customers = require('./_lib/softguard-presence.cjs').reconcilePresence(current.customers || [], report, previous, now)
        const changes = customerImportChanges(current.customers || [], customers)
        if(changes.upsert.length) {
          await persistStateCollections(tx,current,{...current,customers},Number(current.revision||0)+1)
          await appendAudit(tx,[auditEntry({id:'softguard-sync',name:'Sincronización SoftGuard'},'Actualizó presencia en SoftGuard','Abonados / Clientes','softguard-presence',{}, {modified:changes.upsert.length})])
        }
      } })) }
      catch (error) { return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo procesar la sincronización.', code: error.statusCode ? error.code : undefined }) }
    }
    if (route === '/tickets/mail/process') {
      const { createMailService, workerAuthorized } = require('./_lib/ticket-mail-service.cjs')
      if (!workerAuthorized(req)) return send(res, 401, { error: 'Acceso no autorizado al proceso de correo.' })
      if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido.' })
      try {
        const ticketStore = require('./_lib/tickets-http.cjs').storeFor(sql, 'sql')
        return send(res, 200, await createMailService({ sql, ticketStore }).process())
      } catch (error) { return send(res, error.statusCode || 500, { error: require('./_lib/ticket-mail.cjs').safeMailError(error).message }) }
    }
    if (req.method === 'POST' && route === '/auth/login') return await handleLogin(req, res, sql)
    if (req.method === 'POST' && route === '/auth/password-reset-requests') return await handlePasswordResetRequest(req, res, sql)
    if (req.method === 'POST' && route === '/auth/logout') return await handleLogout(req, res, sql)
    if (req.method === 'GET' && route === '/auth/session') {
      const session = await sessionContext(req, sql)
      const hadSessionCookie = Boolean(cookies(req.headers.cookie).pignus_session)
      return session
        ? send(res, 200, { user: session.user })
        : send(res, 401, hadSessionCookie
          ? { code: 'SESSION_ENDED', error: 'Esta sesión ya no está activa. La cuenta pudo haberse abierto en otro dispositivo o la sesión pudo haber vencido.' }
          : { code: 'SESSION_REQUIRED', error: 'Sin sesión activa.' })
    }
    const session = await requireSession(req, res, sql)
    if (!session) return
    if (route === '/push/subscription') {
      if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `https://${req.headers.host}` && !(process.env.VERCEL === undefined && req.headers.origin === `http://${req.headers.host}`)) return send(res, 403, { error: 'Origen no permitido.' })
      try { return send(res, 200, await require('./_lib/web-push.cjs').request({ sql, user: session.user, sessionHash: session.hash, method: req.method, input: requestBody(req), readState })) }
      catch (error) { return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo configurar este dispositivo.' }) }
    }
    if (['/customers/sync', '/customers/sync/token', '/customers/sync/cancel'].includes(route)) {
      if (!(isGranular(session.user) ? canPermission(session.user, 'customers.import') : userCan(session.user, 'accountsImport'))) return send(res, 403, { error: 'No tenés permiso para sincronizar abonados.' })
      const mode = route === '/customers/sync' ? (req.method === 'GET' ? 'status' : req.method === 'POST' ? 'request' : '')
        : req.method === 'POST' ? route.split('/').pop() : ''
      try { return send(res, 200, await require('./_lib/customer-sync.cjs').handle({ sql, mode, user: session.user, body: mode === 'cancel' ? requestBody(req) : {} })) }
      catch (error) { return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo procesar la sincronización.' }) }
    }
    try { endpointPolicy.assertEndpointPermission(session.user, req.method, route) } catch (error) { return send(res, error.statusCode || 403, { error: error.message, code: error.code, permission: error.permission }) }
    if (isOperator(session.user) && !operatorRouteAllowed(req.method, route)) return send(res, 403, { error: 'Operador sólo puede consultar la Agenda semanal.' })
    if (route === '/metrics/weekly-service-save') {
      res.setHeader('Cache-Control', 'private, no-store')
      // Preview deployments can share a database with production.
      if (['preview', 'development'].includes(process.env.VERCEL_ENV)) return send(res, 404, { error: 'Medición deshabilitada en esta vista.' })
      const { weeklyServiceSaveMetrics } = require('./_lib/weekly-service-save-metrics.cjs')
      try {
        const result = await weeklyServiceSaveMetrics({ operation: new URL(req.url, 'http://localhost').searchParams.get('operation'), connection: sql, kind: 'sql', user: session.user, method: req.method, input: requestBody(req) })
        return send(res, 200, result)
      } catch (error) {
        return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo procesar la medición.' })
      }
    }
    if(route === '/sales/bookings')return handleNativeRegistration(req,res,sql,session.user,true)
    if(route === '/registration/forms')return handleNativeRegistration(req,res,sql,session.user)
    if (route === '/inventory') {
      res.setHeader('Cache-Control', 'private, no-store')
      const query = new URL(req.url, 'http://localhost').searchParams
      try {
        const readNoticeState = ids => require('./_lib/material-notice-agenda.cjs').readMaterialNoticeAgenda(sql, 'sql', ids)
        if (req.method === 'GET' && query.get('notice') === '1' && query.get('materials') === '1') {
          const { combinedMaterialNotices } = require('./_lib/inventory-notices.cjs')
          return send(res, 200, await combinedMaterialNotices({ connection: sql, kind: 'sql', user: session.user, readState: readNoticeState }))
        }
        const { inventoryRequest } = require('./_lib/inventory.cjs')
        const result = await inventoryRequest({ connection: sql, kind: 'sql', method: req.method, user: session.user,
          readBalances: () => require('./_lib/module-read-state.cjs').readBalanceSnapshot(sql, session.user),
          readState: (tx = sql) => req.method === 'GET' && query.get('view') === 'balances' && !query.get('installedFor')
            ? readModuleState(tx, 'balances', session.user, () => saveSnapshots.read(tx))
            : saveSnapshots.read(tx), readNoticeState, serviceId: query.get('service') || undefined,
          beforeAt: query.get('beforeAt'), beforeId: query.get('beforeId'), view: query.get('view') || undefined, installedFor: query.get('installedFor') || undefined, installedId: query.get('id') || undefined,
          notice: query.get('notice') === '1', input: req.method === 'POST' ? requestBody(req) : undefined })
        return send(res, 200, result)
      } catch (error) {
        return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo gestionar el inventario.' })
      }
    }
    if (route === '/material-orders') {
      res.setHeader('Cache-Control', 'private, no-store')
      const { materialOrdersRequest } = require('./_lib/material-orders.cjs')
      try {
        const query = new URL(req.url, 'http://localhost').searchParams
        const result = await materialOrdersRequest({ connection: sql, kind: 'sql', method: req.method, user: session.user,
          readNoticeState: () => require('./_lib/material-notice-agenda.cjs').readMaterialNoticeAgenda(sql, 'sql'),
          readState: () => saveSnapshots.forRequest(sql), input: req.method === 'POST' ? requestBody(req) : undefined,
          service: query.get('service'), notice: query.get('notice') === '1', availability: query.get('availability') === '1' })
        return send(res, 200, result)
      } catch (error) { return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo gestionar el pedido de materiales.' }) }
    }
    if (route === '/budgets' || route.startsWith('/budgets/')) {
      const { budgetRequest, budgetError, attachmentHeaders } = require('./_lib/budgets-http.cjs')
      res.setHeader('Cache-Control', 'private, no-store')
      try {
        const state = options => require('./_lib/budget-directory.cjs').readBudgetDirectory(sql, 'sql', session.user, options, () => readState(sql))
        const result = await budgetRequest({ connection: sql, kind: 'sql', user: session.user, state, method: req.method,
          route, query: Object.fromEntries(new URL(req.url, 'http://localhost').searchParams), input: req.method === 'POST' ? requestBody(req) : {} })
        if (result.file) {
          securityHeaders(res)
          for (const [key, value] of Object.entries(attachmentHeaders(result.file))) res.setHeader(key, value)
          return res.status(200).send(result.file.data)
        }
        return send(res, 200, result.body)
      } catch (error) { const failure = budgetError(error); return send(res, failure.status, failure.body) }
    }
    if (route === '/products' || route === '/products/photo') {
      const { productRequest, productError, photoHeaders } = require('./_lib/product-http.cjs')
      try {
        const result = await productRequest({ connection: sql, kind: 'sql', method: req.method, route, user: session.user,
          query: Object.fromEntries(new URL(req.url, 'http://localhost').searchParams), input: req.method === 'POST' ? requestBody(req) : undefined })
        if (result.file) {
          securityHeaders(res)
          for (const [key, value] of Object.entries(photoHeaders(result.file))) res.setHeader(key, value)
          return res.status(200).send(result.file.data)
        }
        return send(res, 200, result.body)
      } catch (error) { const failure = productError(error); return send(res, failure.status, failure.body) }
    }
    const receiptRoute = /^\/collections\/([^/]+)\/receipts\/([^/]+)$/.exec(route)
    if (receiptRoute) {
      try {
        return await require('./_lib/collection-receipts.cjs').handleCollectionReceipt({
          req, res, user: session.user, state: await saveSnapshots.forRequest(sql),
          recordId: decodeURIComponent(receiptRoute[1]), receiptId: decodeURIComponent(receiptRoute[2]),
          store: require('./_lib/collection-receipt-store.cjs').postgresCollectionReceiptStore(sql)
        })
      } catch (error) { return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo consultar el comprobante.' }) }
    }
    if (route.startsWith('/attachments/')) {
      const parts = route.split('/').slice(2).map(decodeURIComponent)
      if (parts.length < 2 || parts.length > 3) return send(res, 400, { error: 'Ruta de adjuntos inválida.' })
      const [scope, entityId, attachmentId] = parts
      let entity
      if (scope === 'service') {
        entity = (await sql`select data from pignus_work_history where id = ${entityId}`)[0]?.data
        if (entity && session.user.roleCode === 'supervisor') entity = { ...entity, supervisorVisible: visibleStateForUser(await saveSnapshots.forRequest(sql), session.user).history.some(record => String(record.id) === entityId) }
      } else if (scope === 'vehicle') {
        const value = (await sql`select value from pignus_preferences where key = 'vehicles'`)[0]?.value
        const vehicles = typeof value === 'string' ? JSON.parse(value) : value
        entity = (vehicles || []).find(vehicle => String(vehicle.id) === entityId)
      }
      try { return await require('./_lib/attachments.cjs').handleAttachments({ req, res, body: req.method === 'POST' ? requestBody(req) : null, user: session.user, scope, entityId, attachmentId, entity, state: isGranular(session.user) ? await readState(sql) : undefined, store: require('./_lib/attachment-store.cjs').postgresAttachmentStore(sql) }) } catch (error) { return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo completar la operación de adjuntos.' }) }
    }
    if (req.method === 'GET' && route === '/auth/session-status') {
      let revision
      if (req.query?.revision === '1') {
        try {
          await processExpiredMonthlyMeetings(sql)
          revision = await readRevision(sql)
        } catch { /* Client can still check the revision independently. */ }
      }
      return send(res, 200, { active: true, expiresAt: session.expiresAt.toISOString(), sessionUser: session.user, revision })
    }
    if (req.method === 'POST' && route === '/auth/activity') {
      const sessionIdleTimeoutMs = sessionIdleTimeoutFor(session.user)
      const expiresAt = new Date(Date.now() + sessionIdleTimeoutMs)
      const renewed = await sql`update pignus_sessions set expires_at = ${expiresAt} where token_hash = ${session.hash} returning token_hash`
      if (!renewed.length) return send(res, 401, { code: 'SESSION_ENDED', error: 'Esta sesión ya no está activa. La cuenta pudo haberse abierto en otro dispositivo o la sesión pudo haber vencido.' })
      res.setHeader('Set-Cookie', `pignus_session=${session.token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${sessionIdleTimeoutMs / 1000}`)
      return send(res, 200, { active: true, expiresAt: expiresAt.toISOString() })
    }
    if (route === '/auth/password-reset-requests') {
      if (!isGranular(session.user) && session.user.roleCode !== 'administrator') return send(res, 403, { error: 'Las solicitudes de contraseña son exclusivas del rol Administrador.' })
      if (req.method === 'GET') return send(res, 200, { requests: await readPasswordResetRequests(sql) })
      if (req.method === 'DELETE') return await resolvePasswordResetRequest(req, res, sql, session.user)
    }
    if (req.method === 'GET' && route === '/state/revision') {
      await processExpiredMonthlyMeetings(sql)
      return send(res, 200, { revision: await readRevision(sql) })
    }
    if (route === '/technician/agenda-notices') {
      res.setHeader('Cache-Control', 'private, no-store')
      const { handleAgendaNotices } = require('./_lib/technician-agenda-notices.cjs')
      try { return send(res, 200, await handleAgendaNotices(sql, 'sql', session.user, req.method, req.method === 'POST' ? requestBody(req) : null)) }
      catch (error) { return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudieron consultar los avisos de tu agenda.' }) }
    }
    if (req.method === 'GET' && route === '/technician/state') {
      if (!canPerformTechnicalServices(session.user)) return send(res, 403, { error: 'La cuenta no está habilitada para realizar servicios técnicos.' })
      const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date())
      const revision = await readRevision(sql)
      if (require('./_lib/conditional-technician-state.cjs').technicianStateUnchanged(req.query, revision, today)) return send(res, 200, { unchanged: true, revision, day: today })
      const state = isGranular(session.user) ? await saveSnapshots.forRequest(sql) : await readApplicationTechnicianState(sql, session.user.id, today)
      return send(res, 200, require('./_lib/core.cjs').visibleTechnicianStateForUser(state, session.user))
    }
    if (req.method === 'GET' && route === '/state') {
      const technical = !isGranular(session.user) && session.user.roleCode === 'technician'
      const read = technical
        ? () => readApplicationTechnicianState(sql, session.user.id, new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date()))
        : () => saveSnapshots.forRequest(sql)
      const snapshot = read()
      const maintenance = processExpiredMonthlyMeetings(sql, async () => {
        const state = await snapshot
        // Legacy technician reads only contain related visits, so use the global candidate query for them.
        return !technical || require('./_lib/storage-router.cjs').preparedSnapshots.has(state) ? state.history : undefined
      })
      const [state, changed] = await Promise.all([snapshot, maintenance])
      return send(res, 200, visibleStateForUser(changed ? await read() : state, session.user))
    }
    const serviceOperation = serviceOperationForRequest(req.method, route)
    if (serviceOperation) return await handleServiceCatalog(req, res, sql, session.user, serviceOperation)
    const vehicleOperation = vehicleOperationForRequest(req.method, route)
    if (vehicleOperation) return await handleVehicles(req, res, sql, session.user, vehicleOperation)
    if (req.method === 'GET' && route === '/weather') {
      return send(res, 200, await fetchWeather())
    }
    if (req.method === 'GET' && route === '/holidays') {
      const year = validHolidayYear(req.query.year)
      if (!year) return send(res, 400, { error: 'El año solicitado no es válido.' })
      try {
        return send(res, 200, { year, holidays: await fetchNationalHolidays(year) })
      } catch (error) {
        console.error('No se pudieron consultar los feriados:', error.message)
        return send(res, 503, { error: error.message })
      }
    }
    if (['PUT', 'PATCH'].includes(req.method) && route === '/state') {
      if (!isGranular(session.user) && (session.user.roleCode === 'technician' || session.user.roleCode === 'supervisor')) return send(res, 403, { error: 'Este rol tiene acceso de solo lectura.' })
      return await handleSaveState(req, res, sql, session.user)
    }
    if (req.method === 'GET' && route === '/history/export') {
      if (req.query.category === 'installations-by-agent') {
        const { agentInstallationsExportOptions, writeAgentInstallationsExport } = require('./_lib/agent-installations-export.cjs')
        const options = agentInstallationsExportOptions(session.user, req.query.month, req.query.format || 'excel')
        securityHeaders(res)
        return await writeAgentInstallationsExport(res, await saveSnapshots.forRequest(sql), options)
      }
      if (!isGranular(session.user) && (session.user.roleCode === 'supervisor' || (session.user.roleCode !== 'technician' && !userCan(session.user, 'history')))) return send(res, 403, { error: 'No tenés permiso para exportar el historial.' })
      return await handleExport(req, res, sql, session.user)
    }
    if (req.method === 'POST' && route === '/history/work-continuation') {
      const { continuationCalendar, continueWork } = require('./_lib/work-continuation.cjs')
      const input = requestBody(req), actor = session.user
      const holidays = await continuationCalendar(input, actor)
      const result = await sql.begin(async tx => {
        await tx`set local lock_timeout = '5s'`
        await tx`insert into pignus_preferences (key, value) values ('state_revision', '0') on conflict (key) do nothing`
        await tx`select value from pignus_preferences where key='state_revision' for update`
        const current = await readState(tx)
        const { state, changed } = await continueWork(current, input, actor, holidays)
        const revision = Number(current.revision) + Number(changed.length > 0)
        if (changed.length) {
          // The dedicated operation already validated the whole regrouped journey.
          await persistStateCollections(tx, current, state, revision, undefined, { unchangedJourneys: true })
          await appendAudit(tx, changed.map(row => auditEntry(actor, 'Vinculó jornada al trabajo original', 'Servicio / historial',
            String(row.id), current.history.find(old => old.id === row.id)?.serviceJourney || null, row.serviceJourney)))
        }
        return { ok: true, revision, state: visibleStateForUser({ ...state, revision }, actor) }
      })
      return send(res, 200, result)
    }
    if (['GET', 'POST'].includes(req.method) && route === '/history/reschedule-assignment') {
      const { assignmentDetails, setRescheduleAssignment } = require('./_lib/reschedule-assignment.cjs')
      if (req.method === 'GET') return send(res, 200, assignmentDetails(await saveSnapshots.forRequest(sql), req.query.recordId, session.user))
      const result = await sql.begin(async tx => {
        await tx`set local lock_timeout = '5s'`
        await tx`select value from pignus_preferences where key = 'state_revision' for update`
        const current = await saveSnapshots.read(tx)
        const change = setRescheduleAssignment(current, requestBody(req), session.user)
        let revision = Number(current.revision)
        if (change.before !== change.after) {
          revision += 1
          await persistStateCollections(tx, current, change.state, revision, undefined, { unchangedJourneys: true })
          await appendAudit(tx, [auditEntry(session.user, 'Cambió el responsable de reprogramación', 'Servicio / historial', String(change.after.id), change.before.rescheduleAssignment, change.after.rescheduleAssignment)])
        }
        return { ok: true, assignment: change.assignment, revision, state: visibleStateForUser({ ...change.state, revision }, session.user) }
      })
      return send(res, 200, result)
    }
    if (req.method === 'POST' && route === '/history/contacted') return await handleSupervisorContact(req, res, sql, session.user)
    if (req.method === 'POST' && route === '/history/sale-correction') {
      return await handleCategoryCorrection(req, res, sql, session.user, false, true)
    }
    if (req.method === 'PATCH' && route === '/history/bulk') return await handleHistoryRecordsBulkUpdate(req, res, sql, session.user)
    if (req.method === 'PATCH' && route.startsWith('/history/')) return await handleHistoryRecordUpdate(req, res, sql, session.user, decodeURIComponent(route.slice('/history/'.length)))
    if (req.method === 'DELETE' && route.startsWith('/history/')) return await handleHistoryRecordRemoval(req, res, sql, session.user, decodeURIComponent(route.slice('/history/'.length)))
    if (req.method === 'GET' && route === '/audit') {
      if (!isGranular(session.user) && session.user.roleCode !== 'administrator') return send(res, 403, { error: 'La auditoría es exclusiva del rol Administrador.' })
      const limit = Math.min(Math.max(Number(req.query.limit) || AUDIT_LOG_LIMIT, 1), AUDIT_LOG_LIMIT)
      const rows = await readAuditSummaries(sql, limit)
      return send(res, 200, { records: rows.map(row => { const { before, after, ...summary } = row.data; return isGranular(session.user) ? granularRead.sanitizeAudit(summary, session.user) : summary }) })
    }
    if (req.method === 'GET' && route.startsWith('/audit/')) {
      if (!isGranular(session.user) && session.user.roleCode !== 'administrator') return send(res, 403, { error: 'La auditoría es exclusiva del rol Administrador.' })
      const id = decodeURIComponent(route.slice('/audit/'.length))
      const rows = await sql`select data from pignus_audit_log where id = ${id}`
      return rows[0] ? send(res, 200, { record: isGranular(session.user) ? granularRead.sanitizeAudit(rows[0].data, session.user) : rows[0].data }) : send(res, 404, { error: 'El registro de auditoría no existe.' })
    }
    if (req.method === 'POST' && route === '/technician/start') return await handleTechnicianStart(req, res, sql, session.user)
    if (req.method === 'POST' && route === '/technician/status') return await handleTechnicianStatus(req, res, sql, session.user)
    if (req.method === 'POST' && route === '/technician/advance-request') return await handleServiceAdvance(req, res, sql, session.user)
    if (req.method === 'POST' && route === '/admin/advance-request/approve') return await handleServiceAdvance(req, res, sql, session.user, 'approved')
    if (req.method === 'POST' && route === '/admin/advance-request/deny') return await handleServiceAdvance(req, res, sql, session.user, 'denied')
    if (req.method === 'POST' && route === '/history/work-completion') {
      const input = requestBody(req)
      const result = await sql.begin(async tx => {
        await tx`set local lock_timeout = '5s'`
        await tx`select value from pignus_preferences where key='state_revision' for update`
        const current = await readState(tx)
        const change = require('./_lib/work-completion-management.cjs').manageWorkCompletion(current, input, session.user)
        await persistStateCollections(tx, current, change.state, Number(current.revision) + 1, undefined, { workCompletionWriteId: change.before.id })
        await appendAudit(tx, [auditEntry(session.user, 'Gestionó trabajos pendientes de la visita', 'Servicio / historial', String(change.before.id), change.before.workCompletion, change.after.workCompletion)])
        return (isGranular(session.user) ? granularRead.sanitizeService(change.after, session.user, change.state) : change.after).workCompletion
      })
      return send(res, 200, { report: result })
    }
    if (req.method === 'POST' && route === '/history/completion-correction') return await handleCategoryCorrection(req, res, sql, session.user, true)
    if (req.method === 'POST' && route === '/history/category-correction') return await handleCategoryCorrection(req, res, sql, session.user)
    if (req.method === 'POST' && route === '/cctv/requirement') return await handleCctvRequirement(req, res, sql, session.user)
    if (route === '/cctv' || route === '/cctv/attachments') {
      const { cctvRequest, cctvError, attachmentHeaders } = require('./_lib/cctv-http.cjs')
      try {
        const query = Object.fromEntries(new URL(req.url, 'http://localhost').searchParams)
        const state = req.method === 'GET' && route === '/cctv' && query.serviceIds == null
          ? await readModuleState(sql, 'cctv', session.user, () => saveSnapshots.forRequest(sql), query.customerId)
          : await saveSnapshots.forRequest(sql)
        const result = await cctvRequest({ connection: sql, kind: 'sql', user: session.user, state, method: req.method, route, query, input: req.method === 'POST' ? requestBody(req) : {} })
        if (result.file) { securityHeaders(res); for (const [key, value] of Object.entries(attachmentHeaders(result.file))) res.setHeader(key, value); return res.status(200).send(result.file.data) }
        return send(res, 200, result.body)
      } catch (error) { const failure = cctvError(error); return send(res, failure.status, failure.body) }
    }
    if (route === '/tickets' || route.startsWith('/tickets/')) {
      const { ticketRequest, ticketError, attachmentHeaders } = require('./_lib/tickets-http.cjs')
      try {
        const result = await ticketRequest({ connection: sql, kind: 'sql', user: session.user, state: () => saveSnapshots.forRequest(sql), method: req.method, route, query: req.query, input: requestBody(req), formState: {
          load: async tx => { await tx`select value from pignus_preferences where key = 'state_revision' for update`; return readState(tx) },
          save: async (tx, current, next, before, after) => {
            await persistStateCollections(tx,current,next,Number(current.revision||0)+1)
            await appendAudit(tx,[auditEntry(session.user,'Aplicó formulario de alta','Servicio / historial',String(after.id),before,after)])
          }
        } })
        if (result.file) { securityHeaders(res); for (const [key, value] of Object.entries(attachmentHeaders(result.file))) res.setHeader(key, value); return res.status(200).send(result.file.data) }
        return send(res, 200, result.body)
      } catch (error) { const failure = ticketError(error); return send(res, failure.status, failure.body) }
    }
    if (['GET', 'POST'].includes(req.method) && route === '/followups') return send(res, 410, { error: 'Los seguimientos se gestionan desde Tickets. Actualizá la plataforma.' })
    if (['GET', 'POST'].includes(req.method) && route === '/collections/manage') return await handleCollectionManagement(req, res, sql, session.user)
    if (['GET','POST'].includes(req.method) && route === '/customers/experience-mail') {
      try { return send(res, 200, await require('./_lib/installation-experience-http.cjs').experienceRequest({connection:sql,kind:'sql',loadState:()=>saveSnapshots.forRequest(sql),user:session.user,method:req.method,input:req.method==='POST'?requestBody(req):{},query:Object.fromEntries(new URL(req.url,'http://localhost').searchParams)})) }
      catch(error) { return send(res,error.statusCode||500,{error:error.statusCode?error.message:'No se pudo consultar el correo de experiencia.'}) }
    }
    if (route === '/customers/alarm-zone-profile') {
      const { accountAlarmZonesRequest } = require('./_lib/account-alarm-zones.cjs')
      res.setHeader('Cache-Control', 'private, no-store')
      const input = req.method === 'POST' ? requestBody(req) : Object.fromEntries(new URL(req.url, 'http://localhost').searchParams)
      try { return send(res, 200, await accountAlarmZonesRequest({ connection: sql, kind: 'sql', user: session.user, state: tx => tx === sql ? saveSnapshots.forRequest(sql) : saveSnapshots.read(tx), method: req.method, input })) }
      catch (error) { return send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudieron gestionar las zonas del abonado.' }) }
    }
    if (['GET','POST'].includes(req.method) && route === '/customers/alarm-zones') return await handleAlarmZones(req, res, sql, session.user)
    if (req.method === 'POST' && route === '/customers/softguard-retirement') return await handleSoftguardRetirement(req, res, sql, session.user)
    if (req.method === 'POST' && route === '/customers/subscription-correction') return await handleSubscriptionCorrection(req, res, sql, session.user)
    if (['GET', 'POST', 'DELETE'].includes(req.method) && route === '/customers/import') return await handleCustomerImport(req, res, sql, session.user)
    if (req.method === 'GET' && route.startsWith('/vehicle-control/photo/')) return await handleVehicleControlPhoto(req, res, sql, session.user, decodeURIComponent(route.slice('/vehicle-control/photo/'.length)))
    if (['GET', 'POST', 'DELETE'].includes(req.method) && route.startsWith('/service-photo/')) return await handleServicePhoto(req, res, sql, session.user, decodeURIComponent(route.slice('/service-photo/'.length)))
    if (['GET', 'POST'].includes(req.method) && route.startsWith('/vehicle-insurance/')) return await handleVehicleInsurance(req, res, sql, session.user, decodeURIComponent(route.slice('/vehicle-insurance/'.length)))
    if (req.method === 'POST' && route === '/agenda/daily/clear') return await handleClearAgenda(req, res, sql, session.user)
    return send(res, 404, { error: 'Ruta no encontrada.' })
  } catch (error) {
    console.error('Error de API:', error)
    if (error.statusCode >= 400 && error.statusCode < 500) return send(res, error.statusCode, { error: error.message, ...(error.code ? { code: error.code } : {}) })
    return send(res, 500, { error: 'No se pudo completar la operación.' })
  }
}
