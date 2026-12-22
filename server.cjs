const { serviceIsCompleted, assertServiceCanBeCompleted, normalizeHistoryCompletionTimes } = require('./api/_lib/service-completion.cjs')
const { userCan, assertVehicleControlOmissionAuthorized } = require('./api/_lib/access-policy.cjs')
const { publicEmployee, auditSafe, hashPassword, verifyPassword } = require('./api/_lib/employee-credentials.cjs')
const { reportDate, compareReportRecords: compareReportRecordFields, professionalExcelHtml } = require('./api/_lib/report-formatting.cjs')
const http = require('node:http')
const { fetchWeather } = require('./api/_lib/weather.cjs')
const { isOperator, operatorRouteAllowed, operatorState } = require('./api/_lib/operator-access.cjs')
const { retirementClientLabel } = require('./api/_lib/retirement-label.cjs')
const path = require('node:path')
const fs = require('node:fs')
const { validateChangedAgendaSchedules } = require('./api/_lib/scheduling-validation.cjs')
const crypto = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { normalizeScheduling } = require('./scripts/normalize-scheduling.cjs')
const { rebuildWeeklyFromHistory, dedupeAgendaTeams } = require('./scripts/rebuild-weekly-from-history.cjs')
const { writeProfessionalPdf } = require('./scripts/professional-pdf.cjs')
const { installationReportTable } = require('./api/_lib/subscription-report.cjs')
const { isAlarmInstallationSale } = require('./shared/installation-sale.cjs')
const { createContactResolver, completionContacts } = require('./shared/installation-address.cjs')
const { fetchNationalHolidays, validHolidayYear } = require('./api/_lib/holidays.cjs')
const { vehicleControlIsOpen, vehicleControlWindowLabel } = require('./api/_lib/vehicle-control-window.cjs')
const { ensureVehicleControlService } = require('./api/_lib/vehicle-control-service.cjs')
const { assertNoPastWeeklyServiceAdditions } = require('./api/_lib/past-agenda.cjs')
const { applyServiceCatalogOperation } = require('./api/_lib/service-catalog-operation.cjs')
const { applyVehicleOperation } = require('./api/_lib/vehicle-operation.cjs')
const { synchronizeAgendaHistoryRecord } = require('./api/_lib/history-record-operation.cjs')
const { removeHistoryRecord } = require('./api/_lib/history-record-removal.cjs')
const { applyStateOperations } = require('./api/_lib/state-operations.cjs')
const { migrateLegacyEstimatedMinutes, stateForOperationComparison } = require('./api/_lib/legacy-estimated-minutes.cjs')
const { stateWriteError } = require('./api/_lib/state-write-error.cjs')
const { startServiceEarly, resolveServiceAdvance, synchronizeAgendaAdvance } = require('./api/_lib/service-advance.cjs')
const { startTechnicianServiceRecord, assertTechnicianServiceStarted } = require('./api/_lib/technician-service-start.cjs')
const { deduplicateScheduledTasks } = require('./api/_lib/core.cjs')
const { canPerformTechnicalServices } = require('./api/_lib/technical-capability.cjs')
const { isGranular, can: canPermission, permissionSnapshot } = require('./api/_lib/permission-catalog.cjs')
const granularRead = require('./api/_lib/granular-read-policy.cjs')
const { sanitizeTechnicianFollowup } = require('./api/_lib/technician-followup-access.cjs')
const granularWrite = require('./api/_lib/granular-write-policy.cjs')
const endpointPolicy = require('./api/_lib/endpoint-policy.cjs')
const { customerImportChanges, normalizeImportedCustomers, preserveCustomerTrackingFlags, restoreCustomerImportBackup, validateImportedCustomers, validateIncrementalCustomerImport } = require('./api/_lib/customer-import.cjs')
const { concurrentStateChanged, mergeConcurrentState } = require('./api/_lib/state-merge.cjs')
const { logStateConcurrencyEvent } = require('./api/_lib/concurrency-observability.cjs')
const { replaceSqliteRows } = require('./api/_lib/sqlite-collections.cjs')

// API local: Vite reenvía las rutas /api a este proceso durante el desarrollo.
const port = Number(process.env.PIGNUS_PORT || 3001)
const host = process.env.PIGNUS_HOST || '127.0.0.1'
const dataDir = process.env.PIGNUS_DATA_DIR ? path.resolve(process.env.PIGNUS_DATA_DIR) : path.join(__dirname, 'data')
const publicDir = process.env.PIGNUS_PUBLIC_DIR ? path.resolve(process.env.PIGNUS_PUBLIC_DIR) : path.join(__dirname, 'dist')
const secureCookies = /^(1|true|yes)$/i.test(process.env.PIGNUS_SECURE_COOKIE || '')
fs.mkdirSync(dataDir, { recursive: true })
const db = new DatabaseSync(path.join(dataDir, 'agenda-tecnica.db'))

// Las sesiones viven sólo en memoria: al cerrar el servidor se invalidan todas.
// La cookie contiene un identificador aleatorio, nunca la contraseña ni datos del usuario.
const sessions = new Map()
const loginAttempts = new Map()
const SESSION_IDLE_TIMEOUT_MS = 60 * 60 * 1000
const TECHNICIAN_SESSION_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000
const sessionIdleTimeoutFor = user => user?.roleCode === 'technician' ? TECHNICIAN_SESSION_IDLE_TIMEOUT_MS : SESSION_IDLE_TIMEOUT_MS
const LOGIN_WINDOW = 15 * 60 * 1000
const LOGIN_MAX_ATTEMPTS = 5
const AUDIT_LOG_LIMIT = 100
const PASSWORD_RESET_REQUESTS_KEY = 'password_reset_requests'
const PASSWORD_RESET_REQUESTS_LIMIT = 50
const CUSTOMER_IMPORT_BACKUP_KEY = 'last_customer_import_backup'

// Esquema idempotente: permite iniciar el sistema en una instalación nueva.
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS roles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS employees (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS services (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS work_history (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS customers (account TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS agendas (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS audit_log (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS reviews (id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS vehicle_control_photos (record_id TEXT PRIMARY KEY, vehicle_id TEXT NOT NULL, mime_type TEXT NOT NULL, photo_data BLOB NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS service_photos (record_id TEXT PRIMARY KEY, mime_type TEXT NOT NULL, photo_data BLOB NOT NULL, created_at TEXT NOT NULL, uploaded_by_id TEXT, uploaded_by_name TEXT);
  CREATE TABLE IF NOT EXISTS vehicle_insurance_documents (vehicle_id TEXT PRIMARY KEY, file_name TEXT NOT NULL, pdf_data BLOB NOT NULL, uploaded_at TEXT NOT NULL);
`)

const historicalImportPath = path.join(dataDir, 'historical-import.json')

// Los archivos históricos usaban sólo el primer nombre. Esta normalización
// preserva la trazabilidad al asociarlos con los empleados reales del sistema.
const HISTORICAL_TECHNICIAN_NAMES = {
  Santos: 'Santos Diaz',
  Mariano: 'Mariano Diaz Tillard',
  Pascual: 'Pascual Gonzalez',
  Rodrigo: 'Rodrigo Gonzalez',
  Leonardo: 'Leonardo Rivadero',
  Gonzalo: 'Gonzalo Rivadero'
}

function normalizeHistoryTechnicians(records = []) {
  return records.map(record => {
    const technicians = (record.technicians || []).map(name => HISTORICAL_TECHNICIAN_NAMES[name] || name)
    const changed = technicians.some((name, index) => name !== record.technicians?.[index])
    return changed ? { ...record, technicians } : record
  })
}

// Una agenda puede haberse importado históricamente y luego guardarse desde la
// operación diaria. Para evitar duplicados, la versión operativa (con equipo y
// horario) prevalece sobre la copia de importación del mismo cliente, fecha y servicio.
function historyAccountKey(record = {}) {
  return String(record.clientAccount || record.account || String(record.client || '').trim().split(' ')[0] || '').trim().toUpperCase()
}

function historyServiceKey(record = {}) {
  return String(record.service || '').toLowerCase().replace(/nueva/g, '').replace(/\s+/g, ' ').trim()
}

function removeImportedHistoryDuplicates() {
  const records = rows('work_history')
  const operationalKeys = new Set(records.filter(record => !String(record.id || '').startsWith('import-')).map(record => `${record.date}|${historyAccountKey(record)}|${historyServiceKey(record)}`))
  const redundantIds = records
    .filter(record => String(record.id || '').startsWith('import-'))
    .filter(record => {
      const account = historyAccountKey(record)
      return account && operationalKeys.has(`${record.date}|${account}|${historyServiceKey(record)}`)
    })
    .map(record => String(record.id))

  const remove = db.prepare('DELETE FROM work_history WHERE id = ?')
  redundantIds.forEach(id => remove.run(id))
  return redundantIds.length
}

if (fs.existsSync(historicalImportPath)) {
  db.exec("DELETE FROM work_history WHERE id LIKE 'import-%'")
  const insertHistory = db.prepare('INSERT INTO work_history (id, data) VALUES (?, ?)')
  for (const record of normalizeHistoryTechnicians(JSON.parse(fs.readFileSync(historicalImportPath, 'utf8')))) {
    record.status ||= 'Completado'
    insertHistory.run(String(record.id), JSON.stringify(record))
  }
}

removeImportedHistoryDuplicates()

function rows(table) {
  return db.prepare(`SELECT data FROM ${table} ORDER BY rowid`).all().map(row => JSON.parse(row.data))
}

function recentAuditRows(limit) {
  const records = []
  const auditRows = db.prepare(`SELECT id,
    CASE WHEN json_valid(data) THEN json_remove(data, '$.before', '$.after') ELSE data END AS data
    FROM audit_log ORDER BY rowid DESC LIMIT ?`).all(limit)

  for (const row of auditRows) {
    try {
      const value = JSON.parse(row.data)
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      records.push({ ...value, id: value.id || String(row.id) })
    } catch (error) {
      console.warn(`Registro de auditoría inválido (${row.id}): ${error.message}`)
    }
  }

  return records
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
    .map(({ before, after, ...summary }) => summary)
}

function auditRow(id) {
  const row = db.prepare('SELECT id, data FROM audit_log WHERE id = ?').get(String(id))
  if (!row) return null
  try {
    const value = JSON.parse(row.data)
    return value && typeof value === 'object' && !Array.isArray(value) ? { ...value, id: value.id || String(row.id) } : null
  } catch (error) {
    console.warn(`Registro de auditoría inválido (${row.id}): ${error.message}`)
    return null
  }
}

function trimAuditLog() {
  db.prepare('DELETE FROM audit_log WHERE rowid NOT IN (SELECT rowid FROM audit_log ORDER BY rowid DESC LIMIT ?)').run(AUDIT_LOG_LIMIT)
}

trimAuditLog()

// Migra registros históricos que guardaban nombre y apellido en un único campo.
// `name` se conserva como valor derivado para compatibilidad con agendas e historial.
function migrateEmployeeNameParts() {
  const update = db.prepare('UPDATE employees SET data = ? WHERE id = ?')
  for (const employee of rows('employees')) {
    if (employee.firstName && employee.lastName) continue
    const [firstName = '', ...lastNameParts] = String(employee.name || '').trim().split(/\s+/)
    const lastName = lastNameParts.join(' ')
    if (!firstName || !lastName) continue
    update.run(JSON.stringify({ ...employee, firstName, lastName, name: `${firstName} ${lastName}` }), String(employee.id))
  }
}

migrateEmployeeNameParts()

function normalizedRoleName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
}

function legacyRoleCode(role) {
  const name = normalizedRoleName(role.name)
  if (name === 'administrador') return 'administrator'
  if (name === 'tecnico') return 'technician'
  if (name === 'coordinador') return 'coordinator'
  if (name === 'usuario') return 'user'
  if (name === 'supervisor') return 'supervisor'
  if (name === 'operador') return 'operator'
  return `role-${role.id}`
}

// Los nombres pueden editarse. El vínculo y el comportamiento del sistema se
// apoyan en `roleId` y `code`, que permanecen estables aunque cambie la etiqueta.
function migrateRoleReferences() {
  const roles = rows('roles')
  const updateRole = db.prepare('UPDATE roles SET data = ? WHERE id = ?')
  const normalizedRoles = roles.map(role => {
    const next = { ...role, code: role.code || legacyRoleCode(role) }
    if (JSON.stringify(next) !== JSON.stringify(role)) updateRole.run(JSON.stringify(next), String(role.id))
    return next
  })
  const roleByName = new Map(normalizedRoles.map(role => [normalizedRoleName(role.name), role]))
  const roleById = new Map(normalizedRoles.map(role => [String(role.id), role]))
  const updateEmployee = db.prepare('UPDATE employees SET data = ? WHERE id = ?')
  for (const employee of rows('employees')) {
    const matchedRole = roleById.get(String(employee.roleId ?? '')) || roleByName.get(normalizedRoleName(employee.role))
    if (!matchedRole) continue
    const next = { ...employee, roleId: matchedRole.id, role: matchedRole.name }
    if (JSON.stringify(next) !== JSON.stringify(employee)) updateEmployee.run(JSON.stringify(next), String(employee.id))
  }
}

migrateRoleReferences()

function normalizedServiceName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
}

function legacyServiceCode(service) {
  return normalizedServiceName(service.name) === 'instalacion de alarma' ? 'alarm-installation' : `service-${service.id}`
}

const normalizeServiceEstimatedMinutes = value => {
  const minutes = Number(value)
  return Number.isInteger(minutes) && minutes >= 15 && minutes <= 720 ? minutes : 60
}

function migrateServiceReferences() {
  const services = rows('services')
  const updateService = db.prepare('UPDATE services SET data = ? WHERE id = ?')
  const normalizedServices = services.map(service => {
    const next = { ...service, code: service.code || legacyServiceCode(service), category: service.category || (normalizedServiceName(service.name).startsWith('instalacion') ? 'installation' : 'service'), estimatedMinutes: normalizeServiceEstimatedMinutes(service.estimatedMinutes) }
    if (JSON.stringify(next) !== JSON.stringify(service)) updateService.run(JSON.stringify(next), String(service.id))
    return next
  })
  const byId = new Map(normalizedServices.map(service => [String(service.id), service]))
  const byName = new Map(normalizedServices.map(service => [normalizedServiceName(service.name), service]))
  const serviceByTerms = terms => normalizedServices.find(service => terms.every(term => normalizedServiceName(service.name).includes(term)))
  const legacyService = value => {
    const name = normalizedServiceName(value)
    if (name.includes('instalacion nueva') && name.includes('camara')) return serviceByTerms(['instalacion', 'camara'])
    if (name.includes('instalacion nueva') && name.includes('cerco')) return serviceByTerms(['instalacion', 'cerco'])
    if (name.includes('service / reparacion') && name.includes('alarma')) return serviceByTerms(['service', 'alarma'])
    if (name.includes('service / reparacion') && name.includes('camara')) return serviceByTerms(['service', 'camara'])
    if (name.includes('service / reparacion') && name.includes('cerco')) return serviceByTerms(['service', 'cerco'])
    if (name.includes('otro') || name.includes('ampliacion / mejora')) return serviceByTerms(['otro'])
    return null
  }
  const normalizeReference = item => {
    const matched = byId.get(String(item.serviceId ?? '')) || byName.get(normalizedServiceName(item.service)) || legacyService(item.service)
    if (!matched) return item
    const migrated = migrateLegacyEstimatedMinutes({ history: [item], agenda: {} }).state.history[0]
    return { ...migrated, serviceId: matched.id, service: matched.name }
  }
  const normalizeTeams = teams => (teams || []).map(team => ({ ...team, tasks: (team.tasks || []).map(normalizeReference) }))

  const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  if (agendaRow) {
    const agenda = JSON.parse(agendaRow.data)
    const weekly = Object.fromEntries(Object.entries(agenda.weekly || {}).map(([key, value]) => [key, key.startsWith('_') ? value : { ...value, teams: normalizeTeams(value?.teams) }]))
    const nextAgenda = { ...agenda, teams: normalizeTeams(agenda.teams), weekly }
    if (JSON.stringify(nextAgenda) !== JSON.stringify(agenda)) db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(nextAgenda), 'current')
  }

  const updateHistory = db.prepare('UPDATE work_history SET data = ? WHERE id = ?')
  for (const record of rows('work_history')) {
    const next = normalizeReference(record)
    if (JSON.stringify(next) !== JSON.stringify(record)) updateHistory.run(JSON.stringify(next), String(record.id))
  }
}

migrateServiceReferences()
require('./scripts/migrate-alarm-addition.cjs').migrateSqliteAlarmCatalog(db)

function normalizedCustomerValue(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase().replace(/\s+/g, ' ')
}

function legacyCustomerId(customer) {
  const source = String(customer.account || customer.name || crypto.randomUUID()).trim().toUpperCase()
  return `customer-${crypto.createHash('sha256').update(source).digest('hex').slice(0, 24)}`
}

function customerKind(customer) {
  if (customer.kind === 'subscriber' || customer.kind === 'client') return customer.kind
  return String(customer.account || '').toUpperCase().startsWith('PIG-') ? 'subscriber' : 'client'
}

// Los registros anteriores a la validación obligatoria pueden carecer de una
// dirección utilizable. Se reparan una sola vez al iniciar para que no bloqueen
// el resto del estado; las nuevas altas de clientes sí se rechazan incompletas.
function migrateRequiredCustomerFields() {
  const update = db.prepare('UPDATE customers SET data = ? WHERE account = ?')
  for (const customer of rows('customers')) {
    const name = String(customer.name || '').trim() || '-'
    const street = String(customer.street || customer.address || '').trim() || '-'
    const address = String(customer.address || '').trim() || [street, customer.locality, customer.province].filter(Boolean).join(', ')
    const phone = String(customer.phone || '').trim() || '-'
    const next = { ...customer, name, street, address, phone }
    if (JSON.stringify(next) !== JSON.stringify(customer)) update.run(JSON.stringify(next), String(customer.account))
  }
}

migrateRequiredCustomerFields()

function customerCodeFromText(value) {
  const match = String(value || '').toUpperCase().match(/\b(PIG|CLI)[ -]?(\d+)\b/)
  return match ? `${match[1]}-${match[2]}` : ''
}

// PIG identifica a un Abonado; CLI a un Cliente sin abono. La relación real se
// sostiene mediante customerId, que no cambia si se corrige el código o el nombre.
function migrateCustomerReferences() {
  let customers = rows('customers')
  const updateCustomer = db.prepare('UPDATE customers SET data = ? WHERE account = ?')
  let normalizedCustomers = customers.map(customer => {
    const next = { ...customer, customerId: customer.customerId || legacyCustomerId(customer), kind: customerKind(customer) }
    if (JSON.stringify(next) !== JSON.stringify(customer)) updateCustomer.run(JSON.stringify(next), String(customer.account))
    return next
  })
  const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  const agenda = agendaRow ? JSON.parse(agendaRow.data) : null
  const references = [...rows('work_history')]
  const collectTeams = teams => (teams || []).forEach(team => references.push(...(team.tasks || [])))
  collectTeams(agenda?.teams)
  Object.entries(agenda?.weekly || {}).filter(([key]) => !key.startsWith('_')).forEach(([, plan]) => collectTeams(plan?.teams))

  const rebuildIndexes = () => {
    const byId = new Map(normalizedCustomers.map(customer => [String(customer.customerId), customer]))
    const byAccount = new Map()
    normalizedCustomers.forEach(customer => {
      byAccount.set(String(customer.account).trim().toUpperCase(), customer)
      // Una baja cambia PIG por CLI, pero agendas e históricos anteriores pueden
      // seguir usando el código original. Ese código permanece como alias estable.
      if (customer.convertedFromAccount) byAccount.set(String(customer.convertedFromAccount).trim().toUpperCase(), customer)
    })
    const byName = new Map()
    normalizedCustomers.forEach(customer => {
      const key = normalizedCustomerValue(customer.name)
      byName.set(key, byName.has(key) ? null : customer)
    })
    return { byId, byAccount, byName }
  }
  let indexes = rebuildIndexes()
  const corroboratesEmbeddedAccount = (item, target) => {
    const withoutCode = String(item.clientNameAtService || item.client || '').replace(/\bPIG[ -]?\d+\b/i, '').replace(/^[\s\-–—]+/, '')
    const sameName = normalizedCustomerValue(withoutCode) === normalizedCustomerValue(target.name)
    const itemAddress = normalizedCustomerValue(item.address)
    const targetStreet = normalizedCustomerValue(target.street || target.address)
    return sameName || Boolean(itemAddress && targetStreet && (itemAddress.includes(targetStreet) || targetStreet.includes(itemAddress)))
  }
  const matchCustomer = item => {
    if (item?.subscriberReservation) return null
    const account = String(item.clientAccount || item.account || customerCodeFromText(item.client)).trim().toUpperCase()
    const clientText = normalizedCustomerValue(item.client)
    const embeddedAccount = customerCodeFromText(item.client)
    const embeddedTarget = embeddedAccount.startsWith('PIG-') ? indexes.byAccount.get(embeddedAccount) : null
    if (embeddedTarget && corroboratesEmbeddedAccount(item, embeddedTarget)) return embeddedTarget
    return indexes.byId.get(String(item.customerId || '')) || indexes.byAccount.get(account) ||
      normalizedCustomers.find(customer => normalizedCustomerValue(`${customer.account} ${customer.name}`) === clientText) ||
      indexes.byName.get(normalizedCustomerValue(item.clientNameAtService || item.client))
  }

  // Todo destinatario de un servicio debe existir como entidad. Los registros
  // históricos sin PIG se incorporan como clientes CLI y dejan de depender del texto.
  let nextClientNumber = Math.max(0, ...normalizedCustomers.map(customer => Number(String(customer.account || '').match(/^CLI-(\d+)$/i)?.[1]) || 0)) + 1
  const insertCustomer = db.prepare('INSERT INTO customers (account, data) VALUES (?, ?)')
  const pendingByName = new Map()
  references.forEach(item => {
    if (item?.subscriberReservation) return
    if (matchCustomer(item)) return
    const name = String(item.clientNameAtService || item.client || '').replace(/^CLI-\d+\s+/i, '').trim()
    const key = normalizedCustomerValue(name)
    if (!key || key === 'disponible' || pendingByName.has(key)) return
    pendingByName.set(key, item)
  })
  pendingByName.forEach((item, key) => {
    const account = `CLI-${String(nextClientNumber++).padStart(4, '0')}`
    const name = String(item.clientNameAtService || item.client).replace(/^(?:PIG|CLI)-\d+\s+/i, '').trim()
    const address = String(item.address || '').trim()
    const customer = { customerId: legacyCustomerId({ account }), kind: 'client', account, name, type: 'Cliente de servicio', street: address, locality: '', province: '', phone: String(item.phone || '').trim(), address, fields: {} }
    insertCustomer.run(account, JSON.stringify(customer))
    normalizedCustomers.push(customer)
  })
  indexes = rebuildIndexes()
  const normalizeReference = item => {
    const matched = matchCustomer(item)
    const previous = indexes.byId.get(String(item.customerId || ''))
    const reassigned = previous && String(previous.customerId) !== String(matched?.customerId)
    const legacySpacedCode = /\bPIG \d+\b/i.test(String(item.client || '')) && corroboratesEmbeddedAccount(item, matched || {})
    const referencedAccount = String(item.clientAccount || item.account || customerCodeFromText(item.client)).trim().toUpperCase()
    const resolvedAlias = referencedAccount && referencedAccount !== String(matched?.account || '').trim().toUpperCase()
    return matched ? { ...item, customerId: matched.customerId, clientAccount: matched.account, ...(reassigned || legacySpacedCode || resolvedAlias ? { client: `${matched.account} - ${matched.name}`, clientNameAtService: matched.name } : {}) } : item
  }
  const normalizeTeams = teams => (teams || []).map(team => ({ ...team, tasks: (team.tasks || []).map(normalizeReference) }))

  if (agendaRow) {
    const weekly = Object.fromEntries(Object.entries(agenda.weekly || {}).map(([key, value]) => [key, key.startsWith('_') ? value : { ...value, teams: normalizeTeams(value?.teams) }]))
    const nextAgenda = { ...agenda, teams: normalizeTeams(agenda.teams), weekly }
    if (JSON.stringify(nextAgenda) !== JSON.stringify(agenda)) db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(nextAgenda), 'current')
  }
  const updateHistory = db.prepare('UPDATE work_history SET data = ? WHERE id = ?')
  for (const record of rows('work_history')) {
    const next = normalizeReference(record)
    if (JSON.stringify(next) !== JSON.stringify(record)) updateHistory.run(JSON.stringify(next), String(record.id))
  }
  const updateReview = db.prepare('UPDATE reviews SET data = ? WHERE id = ?')
  for (const review of rows('reviews')) {
    const next = normalizeReference(review)
    if (JSON.stringify(next) !== JSON.stringify(review)) updateReview.run(JSON.stringify(next), String(review.id))
  }

  // Consolida clientes CLI creados desde textos históricos que en realidad
  // contienen un código PIG. Para evitar fusiones peligrosas, además del código
  // se exige coincidencia del titular o de la calle registrada.
  const refreshedAgendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  const referencedCustomerIds = new Set(rows('work_history').map(item => String(item.customerId || '')))
  rows('reviews').forEach(item => item.customerId && referencedCustomerIds.add(String(item.customerId)))
  if (refreshedAgendaRow) {
    const refreshedAgenda = JSON.parse(refreshedAgendaRow.data)
    const collect = teams => (teams || []).forEach(team => (team.tasks || []).forEach(task => task.customerId && referencedCustomerIds.add(String(task.customerId))))
    collect(refreshedAgenda.teams)
    Object.entries(refreshedAgenda.weekly || {}).filter(([key]) => !key.startsWith('_')).forEach(([, plan]) => collect(plan?.teams))
  }
  const subscriberByAccount = new Map(normalizedCustomers.filter(customer => customer.kind === 'subscriber').map(customer => [String(customer.account).toUpperCase(), customer]))
  const removeDuplicate = db.prepare('DELETE FROM customers WHERE account = ?')
  normalizedCustomers.filter(customer => customer.kind === 'client').forEach(customer => {
    const embeddedAccount = customerCodeFromText(customer.name)
    if (!embeddedAccount.startsWith('PIG-')) return
    const subscriber = subscriberByAccount.get(embeddedAccount)
    if (!subscriber) return
    const withoutCode = String(customer.name || '').replace(/\bPIG[ -]?\d+\b/i, '').replace(/^[\s\-–—]+/, '')
    const sameName = normalizedCustomerValue(withoutCode) === normalizedCustomerValue(subscriber.name)
    const clientAddress = normalizedCustomerValue(customer.address)
    const subscriberStreet = normalizedCustomerValue(subscriber.street || subscriber.address)
    const sameAddress = Boolean(clientAddress && subscriberStreet && (clientAddress.includes(subscriberStreet) || subscriberStreet.includes(clientAddress)))
    if ((sameName || sameAddress) && !referencedCustomerIds.has(String(customer.customerId))) removeDuplicate.run(String(customer.account))
  })
}

migrateCustomerReferences()

function mergeDuplicateCliCustomers() {
  const clients = rows('customers').filter(customer => customer.kind === 'client')
  const cleanName = value => normalizedCustomerValue(value)
    .replace(/\b(?:pig|cli)[ -]?\d+\b/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim().replace(/\s+/g, ' ')
  const cleanAddress = value => {
    const normalized = normalizedCustomerValue(value).replace(/[^a-z0-9ñ]+/g, ' ').trim().replace(/\s+/g, ' ')
    return normalized === '-' || normalized.length < 5 ? '' : normalized
  }
  const parent = new Map(clients.map(customer => [String(customer.customerId), String(customer.customerId)]))
  const root = id => { const current = parent.get(id); if (current !== id) parent.set(id, root(current)); return parent.get(id) }
  const join = (left, right) => { const a = root(left), b = root(right); if (a !== b) parent.set(b, a) }
  clients.forEach((left, index) => clients.slice(index + 1).forEach(right => {
    const leftName = cleanName(left.name), rightName = cleanName(right.name)
    const leftAddress = cleanAddress(left.address), rightAddress = cleanAddress(right.address)
    const sameBaseName = leftName && leftName === rightName
    const containedName = leftName.length >= 5 && rightName.length >= 5 && (leftName.includes(rightName) || rightName.includes(leftName))
    const wordDifference = Math.abs(leftName.split(' ').length - rightName.split(' ').length)
    const distinctiveContainedName = containedName && Math.min(leftName.split(' ').length, rightName.split(' ').length) >= 2 && wordDifference <= 1
    const sameAddressAndContainedName = leftAddress && leftAddress === rightAddress && containedName
    if (sameBaseName || distinctiveContainedName || sameAddressAndContainedName) join(String(left.customerId), String(right.customerId))
  }))
  const groups = new Map()
  clients.forEach(customer => { const key = root(String(customer.customerId)); groups.set(key, [...(groups.get(key) || []), customer]) })
  const duplicateGroups = [...groups.values()].filter(group => group.length > 1)
  if (!duplicateGroups.length) return

  const score = customer => (cleanAddress(customer.address) ? 100 : 0) + (String(customer.phone || '').trim() ? 50 : 0) + (!/[()]/.test(customer.name) ? 20 : 0) + (!/\s-\s/.test(customer.name) ? 10 : 0) + String(customer.name || '').length / 100
  const redirects = new Map()
  const updateCustomer = db.prepare('UPDATE customers SET data = ? WHERE account = ?')
  duplicateGroups.forEach(group => {
    const canonical = [...group].sort((a, b) => score(b) - score(a))[0]
    const richestAddress = [...group].sort((a, b) => cleanAddress(b.address).length - cleanAddress(a.address).length)[0]
    const richestPhone = group.find(customer => String(customer.phone || '').trim())
    const merged = { ...canonical, address: cleanAddress(canonical.address) ? canonical.address : richestAddress.address, street: canonical.street || richestAddress.street || richestAddress.address, phone: canonical.phone || richestPhone?.phone || '' }
    updateCustomer.run(JSON.stringify(merged), String(canonical.account))
    group.filter(customer => customer !== canonical).forEach(customer => redirects.set(String(customer.customerId), { target: merged, sourceAccount: customer.account }))
  })
  const redirectReference = item => {
    const target = redirects.get(String(item.customerId || ''))?.target
    return target ? { ...item, customerId: target.customerId, clientAccount: target.account, clientNameAtService: target.name, client: `${target.account} - ${target.name}` } : item
  }
  const redirectTeams = teams => (teams || []).map(team => ({ ...team, tasks: (team.tasks || []).map(redirectReference) }))
  const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  if (agendaRow) {
    const agenda = JSON.parse(agendaRow.data)
    const weekly = Object.fromEntries(Object.entries(agenda.weekly || {}).map(([key, value]) => [key, key.startsWith('_') ? value : { ...value, teams: redirectTeams(value?.teams) }]))
    db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify({ ...agenda, teams: redirectTeams(agenda.teams), weekly }), 'current')
  }
  const updateHistory = db.prepare('UPDATE work_history SET data = ? WHERE id = ?')
  rows('work_history').forEach(record => { const next = redirectReference(record); if (next !== record) updateHistory.run(JSON.stringify(next), String(record.id)) })
  const updateReview = db.prepare('UPDATE reviews SET data = ? WHERE id = ?')
  rows('reviews').forEach(review => { const next = redirectReference(review); if (next !== review) updateReview.run(JSON.stringify(next), String(review.id)) })
  const removeCustomer = db.prepare('DELETE FROM customers WHERE account = ?')
  redirects.forEach(({ sourceAccount }) => removeCustomer.run(String(sourceAccount)))
}

mergeDuplicateCliCustomers()

function mergeCliCustomersIntoUniqueSubscribers() {
  const customers = rows('customers')
  const baseName = value => normalizedCustomerValue(value)
    .replace(/\b(?:pig|cli)[ -]?\d+\b/g, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/[^a-z0-9ñ]+/g, ' ')
    .trim().replace(/\s+/g, ' ')
  const comparableAddress = value => normalizedCustomerValue(value)
    .replace(/\b(?:cordoba|capital|argentina)\b/g, '')
    .replace(/[^a-z0-9]+/g, '')
  const subscribersByName = new Map()
  customers.filter(customer => customer.kind === 'subscriber').forEach(customer => {
    const key = baseName(customer.name)
    subscribersByName.set(key, [...(subscribersByName.get(key) || []), customer])
  })
  const redirects = new Map()
  customers.filter(customer => customer.kind === 'client').forEach(customer => {
    let matches = subscribersByName.get(baseName(customer.name)) || []
    if (!matches.length && comparableAddress(customer.address)) {
      const clientName = baseName(customer.name)
      matches = customers.filter(subscriber => subscriber.kind === 'subscriber' && comparableAddress(subscriber.address) === comparableAddress(customer.address) && (baseName(subscriber.name).includes(clientName) || clientName.includes(baseName(subscriber.name))))
    }
    if (matches.length === 1) redirects.set(String(customer.customerId), { target: matches[0], sourceAccount: customer.account })
  })
  if (!redirects.size) return
  const redirectReference = item => {
    const target = redirects.get(String(item.customerId || ''))?.target
    return target ? { ...item, customerId: target.customerId, clientAccount: target.account, clientNameAtService: target.name, client: `${target.account} - ${target.name}` } : item
  }
  const redirectTeams = teams => (teams || []).map(team => ({ ...team, tasks: (team.tasks || []).map(redirectReference) }))
  const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  if (agendaRow) {
    const agenda = JSON.parse(agendaRow.data)
    const weekly = Object.fromEntries(Object.entries(agenda.weekly || {}).map(([key, value]) => [key, key.startsWith('_') ? value : { ...value, teams: redirectTeams(value?.teams) }]))
    db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify({ ...agenda, teams: redirectTeams(agenda.teams), weekly }), 'current')
  }
  const updateHistory = db.prepare('UPDATE work_history SET data = ? WHERE id = ?')
  rows('work_history').forEach(record => { const next = redirectReference(record); if (next !== record) updateHistory.run(JSON.stringify(next), String(record.id)) })
  const updateReview = db.prepare('UPDATE reviews SET data = ? WHERE id = ?')
  rows('reviews').forEach(review => { const next = redirectReference(review); if (next !== review) updateReview.run(JSON.stringify(next), String(review.id)) })
  const removeCustomer = db.prepare('DELETE FROM customers WHERE account = ?')
  redirects.forEach(({ sourceAccount }) => removeCustomer.run(String(sourceAccount)))
}

mergeCliCustomersIntoUniqueSubscribers()

function mergeConfirmedCliAliases() {
  const customers = rows('customers')
  const byAccount = new Map(customers.map(customer => [String(customer.account), customer]))
  const confirmedAliases = [
    ['CLI-0004', 'PIG-6302'], // Edificio Canvas / Totem Edificio Canvas, mismo domicilio
    ['CLI-0025', 'PIG-6699'], // Enrique Lascano / Enrique Lascano Allende, mismo domicilio
    ['CLI-0018', 'CLI-0052'], // Totem/Edificio Monviso, misma ubicación
    ['CLI-0056', 'CLI-0032'], // Hugo Wast / La Cuadra, mismo sitio y trabajo
    ['CLI-0035', 'CLI-0058'], // Totem Okra incluido en el registro operativo conjunto
    ['CLI-0059', 'CLI-0047']  // Mantenimiento de cámaras de Costa Verde
  ]
  const redirects = new Map()
  confirmedAliases.forEach(([sourceAccount, targetAccount]) => {
    const source = byAccount.get(sourceAccount), target = byAccount.get(targetAccount)
    if (source && target) redirects.set(String(source.customerId), { target, sourceAccount })
  })
  const confirmedNameAliases = [
    ['HUGO WAST', 'CLI-0032'],
    ['MANTENIMIENTO DE CAMARAS', 'CLI-0047']
  ]
  confirmedNameAliases.forEach(([sourceName, targetAccount]) => {
    const target = byAccount.get(targetAccount)
    customers.filter(customer => customerKind(customer) === 'client' && normalizedCustomerValue(customer.name) === normalizedCustomerValue(sourceName) && customer.account !== targetAccount)
      .forEach(source => { if (target) redirects.set(String(source.customerId), { target, sourceAccount: source.account }) })
  })
  if (!redirects.size) return
  const redirectReference = item => {
    const target = redirects.get(String(item.customerId || ''))?.target
    return target ? { ...item, customerId: target.customerId, clientAccount: target.account, clientNameAtService: target.name, client: `${target.account} - ${target.name}` } : item
  }
  const redirectTeams = teams => (teams || []).map(team => ({ ...team, tasks: (team.tasks || []).map(redirectReference) }))
  const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  if (agendaRow) {
    const agenda = JSON.parse(agendaRow.data)
    const weekly = Object.fromEntries(Object.entries(agenda.weekly || {}).map(([key, value]) => [key, key.startsWith('_') ? value : { ...value, teams: redirectTeams(value?.teams) }]))
    db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify({ ...agenda, teams: redirectTeams(agenda.teams), weekly }), 'current')
  }
  const updateHistory = db.prepare('UPDATE work_history SET data = ? WHERE id = ?')
  rows('work_history').forEach(record => { const next = redirectReference(record); if (next !== record) updateHistory.run(JSON.stringify(next), String(record.id)) })
  const updateReview = db.prepare('UPDATE reviews SET data = ? WHERE id = ?')
  rows('reviews').forEach(review => { const next = redirectReference(review); if (next !== review) updateReview.run(JSON.stringify(next), String(review.id)) })
  const removeCustomer = db.prepare('DELETE FROM customers WHERE account = ?')
  redirects.forEach(({ sourceAccount }) => removeCustomer.run(String(sourceAccount)))
}

mergeConfirmedCliAliases()
migrateCustomerReferences()

function convertCompletedRetirementSubscriber(record) {
  if (record.status !== 'Completado' || !normalizedServiceName(record.service).includes('retiro de equipo')) return null
  const customers = rows('customers')
  const customer = customers.find(item => String(item.customerId || '') === String(record.customerId || '')) || customers.find(item => String(item.account || '').toUpperCase() === String(record.clientAccount || '').toUpperCase())
  if (!customer || customerKind(customer) !== 'subscriber') return null
  const nextNumber = Math.max(0, ...customers.map(item => Number(String(item.account || '').match(/^CLI-(\d+)$/i)?.[1]) || 0)) + 1
  const nextAccount = `CLI-${String(nextNumber).padStart(4, '0')}`
  const converted = { ...customer, kind: 'client', account: nextAccount, type: 'Cliente de servicio', convertedFromAccount: customer.account, convertedFromType: customer.type, subscriptionEndedAt: new Date().toISOString() }
  delete converted.softguardRetirementResolution
  const redirect = item => String(item.customerId || '') === String(customer.customerId) ? { ...item, customerId: customer.customerId, clientAccount: nextAccount, clientNameAtService: converted.name, client: `${nextAccount} ${converted.name}` } : item
  const redirectTeams = teams => (teams || []).map(team => ({ ...team, tasks: (team.tasks || []).map(redirect) }))
  const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  if (agendaRow) {
    const agenda = JSON.parse(agendaRow.data)
    const weekly = Object.fromEntries(Object.entries(agenda.weekly || {}).map(([key, value]) => [key, key.startsWith('_') ? value : { ...value, teams: redirectTeams(value?.teams) }]))
    db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify({ ...agenda, teams: redirectTeams(agenda.teams), weekly }), 'current')
  }
  const updateHistory = db.prepare('UPDATE work_history SET data = ? WHERE id = ?')
  rows('work_history').forEach(item => { const next = redirect(item); if (next !== item) updateHistory.run(JSON.stringify(next), String(item.id)) })
  const updateReview = db.prepare('UPDATE reviews SET data = ? WHERE id = ?')
  rows('reviews').forEach(item => { const next = redirect(item); if (next !== item) updateReview.run(JSON.stringify(next), String(item.id)) })
  db.prepare('DELETE FROM customers WHERE account = ?').run(String(customer.account))
  db.prepare('INSERT INTO customers (account, data) VALUES (?, ?)').run(nextAccount, JSON.stringify(converted))
  return converted
}

function stableTeamId(month, index) {
  return `team-${crypto.createHash('sha256').update(`${month}:${index}`).digest('hex').slice(0, 20)}`
}

// Called inside the history transaction, after all selected records were saved.
function reconcileRetirementCustomers(previousHistory, user) {
  const result = require('./api/_lib/core.cjs').normalizeRetirementCustomers(readState(), { history: previousHistory })
  if (!result.conversions.length) return
  for (const { before, after } of result.conversions) {
    db.prepare('DELETE FROM customers WHERE account = ?').run(String(before.account))
    db.prepare('INSERT INTO customers (account, data) VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET data = excluded.data').run(after.account, JSON.stringify(after))
    writeAudit(user, after.kind === 'subscriber' ? 'Restituyó abonado al corregir retiro' : 'Convirtió abonado en cliente por baja', 'Abonado / Cliente', String(after.customerId), before, after)
  }
  for (const record of result.state.history) db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(record), String(record.id))
  for (const review of result.state.reviews || []) db.prepare('UPDATE reviews SET data = ? WHERE id = ?').run(JSON.stringify(review), String(review.id))
  if (result.state.agenda) db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(result.state.agenda), 'current')
}

function migrateTeamAndTechnicianReferences() {
  const employees = rows('employees')
  const employeeById = new Map(employees.map(employee => [String(employee.id), employee]))
  const employeeByName = new Map(employees.map(employee => [normalizedCustomerValue(employee.name), employee]))
  const normalizeMembers = team => {
    const matched = (team.memberIds || []).map(id => employeeById.get(String(id))).filter(Boolean)
    const fromNames = (team.members || []).map(name => employeeByName.get(normalizedCustomerValue(name))).filter(Boolean)
    const assigned = [...new Map([...matched, ...fromNames].map(employee => [String(employee.id), employee])).values()]
    return { ...team, memberIds: assigned.map(employee => employee.id), members: assigned.map(employee => employee.name) }
  }
  const normalizeTeams = (teams, month) => (teams || []).map((team, index) => ({ ...normalizeMembers(team), teamId: team.teamId || stableTeamId(month, index) }))
  const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  if (agendaRow) {
    const agenda = JSON.parse(agendaRow.data)
    const weekly = { ...(agenda.weekly || {}) }
    weekly._monthlyTeams = Object.fromEntries(Object.entries(weekly._monthlyTeams || {}).map(([month, config]) => [month, { ...config, teams: normalizeTeams(config?.teams, month) }]))
    Object.entries(weekly).filter(([key]) => !key.startsWith('_')).forEach(([day, plan]) => { weekly[day] = { ...plan, teams: normalizeTeams(plan?.teams, day.slice(0, 7)) } })
    const nextAgenda = { ...agenda, teams: normalizeTeams(agenda.teams, String(agenda.date || '').slice(0, 7)), weekly }
    if (JSON.stringify(nextAgenda) !== JSON.stringify(agenda)) db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(nextAgenda), 'current')
  }
  const updateHistory = db.prepare('UPDATE work_history SET data = ? WHERE id = ?')
  for (const record of rows('work_history')) {
    const technicians = (record.technicianIds || []).map(id => employeeById.get(String(id))).filter(Boolean)
    const named = (record.technicians || []).map(name => employeeByName.get(normalizedCustomerValue(name))).filter(Boolean)
    const assigned = [...new Map((technicians.length ? technicians : named).map(employee => [String(employee.id), employee])).values()]
    const teamIndex = Number(String(record.team || '').match(/\d+/)?.[0]) - 1
    const teamId = record.teamId ?? (teamIndex >= 0 && record.date ? stableTeamId(String(record.date).slice(0, 7), teamIndex) : null)
    const next = { ...record, teamId, technicianIds: assigned.map(employee => employee.id), technicians: assigned.map(employee => employee.name) }
    if (JSON.stringify(next) !== JSON.stringify(record)) updateHistory.run(JSON.stringify(next), String(record.id))
  }
}

migrateTeamAndTechnicianReferences()
normalizeScheduling(db)
rebuildWeeklyFromHistory(db)

const agendaAfterRebuild = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
if (agendaAfterRebuild) {
  const agenda = JSON.parse(agendaAfterRebuild.data)
  const teams = dedupeAgendaTeams(agenda.teams)
  if (JSON.stringify(teams) !== JSON.stringify(agenda.teams)) db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify({ ...agenda, teams }), 'current')
}

function writeAudit(user, action, entity, entityId, before, after, weekly) {
  const entry = { id: crypto.randomUUID(), at: new Date().toISOString(), user: { id: user.id, name: user.name, email: user.email, role: user.role }, action, entity, entityId, before: auditSafe(before), after: auditSafe(after) }
  db.prepare('INSERT INTO audit_log (id, data) VALUES (?, ?)').run(entry.id, JSON.stringify(entry))
  const changes = require('./api/_lib/technician-agenda-changes.cjs').agendaChangesForAudit([entry])
  if (changes.length) {
    const paused = changes[0].vehicleControl && (weekly
      ? require('./api/_lib/vehicle-controls-pause.cjs').vehicleControlsPaused(weekly)
      : db.prepare("SELECT json_extract(data, '$.weekly._vehicleControls.paused') AS paused FROM agendas WHERE id='current'").get()?.paused)
    if (!paused) require('./api/_lib/technician-agenda-notices.cjs').persistLocalAgendaChanges(db, changes)
  }
  trimAuditLog()
}

function passwordResetRequests() {
  const row = db.prepare('SELECT value FROM preferences WHERE key = ?').get(PASSWORD_RESET_REQUESTS_KEY)
  try {
    const requests = JSON.parse(row?.value || '[]')
    return Array.isArray(requests) ? requests.filter(item => item?.id && item?.email && item?.requestedAt) : []
  } catch {
    return []
  }
}

function savePasswordResetRequests(requests) {
  db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run(PASSWORD_RESET_REQUESTS_KEY, JSON.stringify(requests.slice(0, PASSWORD_RESET_REQUESTS_LIMIT)))
}

function auditChanges(table, records, key, entity, user, weekly) {
  const storedRecords = Array.isArray(table) ? table : rows(table)
  const previous = new Map(storedRecords.map(record => [String(record[key]), record]))
  const incoming = new Map((records || []).map(record => [String(record[key]), record]))
  for (const [id, record] of incoming) {
    const old = previous.get(id)
    if (!old) writeAudit(user, 'Creó', entity, id, null, record, weekly)
    else if (JSON.stringify(auditSafe(old)) !== JSON.stringify(auditSafe(record))) writeAudit(user, 'Modificó', entity, id, old, record, weekly)
  }
  for (const [id, record] of previous) if (!incoming.has(id)) writeAudit(user, 'Eliminó', entity, id, record, null, weekly)
}

/** Devuelve el estado completo que consume la interfaz React al iniciar. */
function readState() {
  const agenda = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  const theme = db.prepare('SELECT value FROM preferences WHERE key = ?').get('theme')
  const storedVehicles = db.prepare('SELECT value FROM preferences WHERE key = ?').get('vehicles')
  let vehicles = []
  try { const parsed = JSON.parse(storedVehicles?.value || '[]'); vehicles = Array.isArray(parsed) ? parsed : [] } catch { vehicles = [] }
  return {
    revision: currentStateRevision(),
    roles: rows('roles'),
    // Nunca se exponen hashes ni contraseñas a la interfaz.
    employees: sanitizeEmployeesForRead(),
    services: rows('services'),
    vehicles,
    history: rows('work_history'),
    customers: rows('customers'),
    reviews: rows('reviews'),
    agenda: agenda ? JSON.parse(agenda.data) : null,
    preferences: theme ? { theme: theme.value } : {}
  }
}

function technicianSafeRecord(record = {}, user = { roleCode: 'technician' }) {
  return require('./api/_lib/core.cjs').technicianSafeRecord(record, user)
}

function internalPlanningIsValid(record = {}) {
  const checklist = record.internalChecklist
  return String(record.internalNote || '').length <= 5000 &&
    (checklist == null || (Array.isArray(checklist) && checklist.length <= 30 && checklist.every(item => item && typeof item === 'object' && String(item.text || '').length <= 500 && typeof item.completed === 'boolean')))
}

function readTechnicianState(user) {
  const technicianId = String(user.id)
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date())
  const journeyHistory = rows('work_history')
  const gate = require('./api/_lib/technician-agenda-gate.cjs')
  const weekly = readState().agenda?.weekly || {}
  const cutoff = gate.cutoff(journeyHistory, user, undefined, weekly)
  const history = journeyHistory.filter(record => record.awaitingConfirmation !== true && !require('./api/_lib/vehicle-controls-pause.cjs').pausedVehicleControl(record, weekly) && gate.visible(record, cutoff))
  const assignedHistory = history.filter(record => record.technicianIds?.some(id => String(id) === technicianId))
  const activeAssigned = assignedHistory.filter(record => String(record.date || '') >= today && !record.technicalStatus && !['Completado', 'Avance registrado', 'Cancelado', 'Reprogramado'].includes(record.status))
  const activeCustomerIds = new Set(activeAssigned.map(record => String(record.customerId || '')).filter(Boolean))
  const activeCustomerAccounts = new Set(activeAssigned.map(record => String(record.clientAccount || String(record.client || '').trim().split(/\s+/)[0] || '').trim().toUpperCase()).filter(Boolean))
  return {
    revision: currentStateRevision(),
    roles: [], employees: [], services: [], vehicles: readState().vehicles || [], customers: [], agenda: weekly._vehicleControls ? { weekly: { _vehicleControls: weekly._vehicleControls } } : null, preferences: {},
    // El nombre es solamente una etiqueta visible. El acceso se decide siempre
    // mediante el identificador inmutable del empleado autenticado.
    history: history.filter(record => {
      if (record.technicianIds?.some(id => String(id) === technicianId)) return true
      const customerId = String(record.customerId || '')
      const account = String(record.clientAccount || String(record.client || '').trim().split(/\s+/)[0] || '').trim().toUpperCase()
      return (customerId && activeCustomerIds.has(customerId)) || (account && activeCustomerAccounts.has(account))
    }).map(record => technicianSafeRecord(record.serviceJourney ? { ...record, journeyActiveIndexes: require('./api/_lib/service-journeys.cjs').activeJourneyIndexes(record, journeyHistory) } : record, user))
  }
}

function readStateForUser(user, state = readState()) {
  const sessionUser = require('./api/_lib/core.cjs').stateSessionUser(state, user)
  return { ...localStateProjection(state, sessionUser), sessionUser }
}

function localStateProjection(state, user) {
  if (require('./api/_lib/permission-catalog.cjs').isGranular(user)) return require('./api/_lib/granular-read-policy.cjs').granularVisibleState(state, user)
  if (isOperator(user)) return operatorState(state)
  if (user.roleCode === 'technician') return readTechnicianState(user)
  const { reviews: retiredReviews, ...visibleState } = state
  if (user.roleCode === 'administrator') return { ...visibleState, services: ensureVehicleControlService(state.services) }
  if (user.roleCode === 'supervisor' || normalizedRoleName(user.role) === 'supervisor') {
    const trackedCustomers = state.customers.filter(customer => customer?.cctvService === true)
    const customerIds = new Set(trackedCustomers.map(customer => String(customer.customerId || '')).filter(Boolean))
    const accounts = new Set(trackedCustomers.map(customer => String(customer.account || '').trim().toUpperCase()).filter(Boolean))
    const history = state.history.filter(record => {
      const customerId = String(record.customerId || '')
      const account = String(record.clientAccount || String(record.client || '').trim().split(/\s+/)[0] || '').trim().toUpperCase()
      return (customerId && customerIds.has(customerId)) || (account && accounts.has(account))
    }).map(record => {
      const { serviceCharges: _serviceCharges, collectionReview: _collectionReview, collectionCancellation: _collectionCancellation, collection: _collection, internalNote: _internalNote, internalChecklist: _internalChecklist, paymentMethod: _paymentMethod, amount: _amount, monthlyFee: _monthlyFee, form: _form, formEmail: _formEmail, ...visible } = record
      if (visible.workCompletion) visible.workCompletion = { items: visible.workCompletion.items, at: visible.workCompletion.at, byName: visible.workCompletion.byName }
      return visible
    })
    return { revision: state.revision, roles: [], employees: [], services: [], vehicles: [], customers: trackedCustomers, history, agenda: null, preferences: {} }
  }
  const canPlan = userCan(user, 'agenda') || userCan(user, 'weekly')
  return {
    ...visibleState,
    employees: userCan(user, 'employees') ? state.employees : state.employees.map(({ id, firstName, lastName, name, roleId, role, status, technicalEnabled, canReceiveCash }) => ({ id, firstName, lastName, name, roleId, role, status, technicalEnabled: technicalEnabled === true, canReceiveCash: canReceiveCash === true })),
    services: userCan(user, 'services') || canPlan || userCan(user, 'history') ? ensureVehicleControlService(state.services) : [],
    vehicles: userCan(user, 'vehicles') || userCan(user, 'weeklyVehicles') ? state.vehicles : [],
    customers: userCan(user, 'accounts') || canPlan || userCan(user, 'history') ? state.customers : userCan(user, 'map') ? (state.customers || []).map(require('./api/_lib/subscriber-map-access.cjs').mapCustomer) : [],
    history: userCan(user, 'history') || userCan(user, 'accounts') || userCan(user, 'collections') ? state.history : [],
    agenda: canPlan ? state.agenda : userCan(user, 'vehicles') || state.agenda?.weekly?._vehicleControls ? { weekly: { ...(state.agenda?.weekly?._vehicleControls ? { _vehicleControls: state.agenda.weekly._vehicleControls } : {}) } } : null
  }
}

function currentStateRevision() {
  return Number(db.prepare('SELECT value FROM preferences WHERE key = ?').get('state_revision')?.value || 0)
}

function roleForEmployee(employee) {
  return rows('roles').find(role => String(role.id) === String(employee?.roleId)) ||
    rows('roles').find(role => normalizedRoleName(role.name) === normalizedRoleName(employee?.role))
}

function planningHistoryForAgenda(incomingHistory = [], currentHistory = [], agenda = {}) {
  const linked = new Set()
  const removed = new Set()
  const inspectPlan = plan => {
    ;(plan?.removedTaskIds || []).forEach(id => removed.add(String(id)))
    ;(plan?.teams || []).forEach(team => (team.tasks || []).forEach(task => {
      if (task.historyId) linked.add(String(task.historyId))
      if (task.taskId) linked.add(String(task.taskId))
    }))
  }
  inspectPlan({ teams: agenda.teams || [] })
  Object.entries(agenda.weekly || {}).forEach(([key, value]) => { if (!key.startsWith('_')) inspectPlan(value) })
  const incomingById = new Map(incomingHistory.map(record => [String(record.id), record]))
  const protectedFields = ['journeyClosedAt', 'status', 'technicalStatus', 'technicalObservation', 'alarmZones', 'technicalReportedAt', 'technicalReportedById', 'technicalReportedByName', 'completedAt', 'startedAt', 'startedById', 'startedByName', 'advanceRequest', 'originalScheduledTime']
  const result = []
  for (const previous of currentHistory) {
    const id = String(previous.id)
    const sourceTaskId = String(previous.sourceTaskId || '')
    const proposed = incomingById.get(id)
    const closed = ['Completado', 'Avance registrado', 'Cancelado', 'Reprogramado'].includes(previous.status) || Boolean(previous.technicalStatus)
    if (!proposed) {
      if (!closed && (removed.has(id) || (sourceTaskId && removed.has(sourceTaskId)))) continue
      result.push(previous)
      continue
    }
    incomingById.delete(id)
    if (closed || (!linked.has(id) && !(sourceTaskId && linked.has(sourceTaskId)))) { result.push(previous); continue }
    const next = { ...proposed }
    protectedFields.forEach(field => {
      if (previous[field] == null || previous[field] === '') delete next[field]
      else next[field] = previous[field]
    })
    next.status = previous.status || 'Pendiente'
    result.push(next)
  }
  for (const proposed of incomingById.values()) {
    const id = String(proposed.id)
    const sourceTaskId = String(proposed.sourceTaskId || '')
    if (!linked.has(id) && !(sourceTaskId && linked.has(sourceTaskId))) continue
    const next = { ...proposed, status: 'Pendiente' }
    protectedFields.filter(field => field !== 'status').forEach(field => { delete next[field] })
    result.push(next)
  }
  return result
}

// La interfaz conserva un estado amplio, pero el servidor nunca acepta cambios
// sobre colecciones para las que el rol autenticado no tiene permiso.
function authorizedIncomingState(state, user, current = readState()) {
  const retirementPolicy = require('./api/_lib/softguard-retirement-policy.cjs')
  state = retirementPolicy.protectSoftguardRetirementInput(state, current)
  if (require('./api/_lib/permission-catalog.cjs').isGranular(user)) return retirementPolicy.assertSoftguardRetirementDeletion(current, require('./api/_lib/granular-write-policy.cjs').authorizeGranularState(state, current, user))
  const administrator = user?.roleCode === 'administrator'
  const canPlan = userCan(user, 'agenda') || userCan(user, 'weekly')
  assertVehicleControlOmissionAuthorized(state, current, user)
  let employees = current.employees
  if (administrator || userCan(user, 'employees')) {
    const previousById = new Map(current.employees.map(employee => [String(employee.id), employee]))
    for (const employee of state.employees || []) require('./api/_lib/budget-eligibility.cjs').assertBudgetEmployeeChange(previousById.get(String(employee.id)), employee, user)
  }
  if (administrator) employees = state.employees
  else if (userCan(user, 'employees')) {
    const previousById = new Map(current.employees.map(employee => [String(employee.id), employee]))
    const administratorRoleIds = new Set(current.roles.filter(role => (role.code || legacyRoleCode(role)) === 'administrator').map(role => String(role.id)))
    employees = (state.employees || []).map(employee => {
      const previous = previousById.get(String(employee.id))
      if (previous && administratorRoleIds.has(String(previous.roleId))) return previous
      if (!previous && administratorRoleIds.has(String(employee.roleId))) {
        const error = new Error('Solamente un administrador puede crear o asignar cuentas administrativas.')
        error.statusCode = 403
        throw error
      }
      return previous ? { ...employee, roleId: previous.roleId, role: previous.role, technicalEnabled: previous.technicalEnabled === true } : { ...employee, technicalEnabled: false }
    })
    current.employees.filter(employee => administratorRoleIds.has(String(employee.roleId)) && !employees.some(item => String(item.id) === String(employee.id))).forEach(employee => employees.push(employee))
  }
  const currentAgenda = current.agenda || {}
  const incomingAgenda = state.agenda || {}
  const { _vehicleControls: ignoredVehicleControls, _holidayOverrides: ignoredHolidayOverrides, _annualGuards: ignoredAnnualGuards, _monthlyTeams: ignoredMonthlyTeams, ...incomingWeeklyWithoutProtectedConfiguration } = incomingAgenda.weekly || {}
  const currentMonthly = currentAgenda.weekly?._monthlyTeams || {}
  const incomingMonthly = incomingAgenda.weekly?._monthlyTeams || {}
  const protectedMonthly = Object.fromEntries([...new Set([...Object.keys(currentMonthly), ...Object.keys(incomingMonthly)])].map(month => {
    const previous = currentMonthly[month] || {}
    const proposed = incomingMonthly[month] || {}
    const canConfigureAnything = ['weeklyTeams', 'weeklyHours', 'weeklyVehicles'].some(permission => userCan(user, permission))
    return [month, {
      ...previous,
      ...(userCan(user, 'weeklyTeams') ? { teams: proposed.teams ?? previous.teams } : {}),
      ...(userCan(user, 'weeklyHours') ? { defaultTimes: proposed.defaultTimes ?? previous.defaultTimes, defaultTimePeriods: proposed.defaultTimePeriods ?? previous.defaultTimePeriods } : {}),
      ...(userCan(user, 'weeklyVehicles') ? { vehicleAssignments: proposed.vehicleAssignments ?? previous.vehicleAssignments } : {}),
      ...(canConfigureAnything && proposed.configurationHistory ? { configurationHistory: proposed.configurationHistory } : {})
    }]
  }))
  const vehicleControls = userCan(user, 'vehicles') ? incomingAgenda.weekly?._vehicleControls ?? currentAgenda.weekly?._vehicleControls : currentAgenda.weekly?._vehicleControls
  if (vehicleControls && (typeof vehicleControls.paused !== 'boolean' || Object.keys(vehicleControls).some(field => field !== 'paused'))) throw new Error('Configuración de controles vehiculares inválida.')
  const protectedWeekly = administrator ? { ...incomingAgenda.weekly, ...(vehicleControls ? { _vehicleControls: vehicleControls } : {}) } : {
    ...incomingWeeklyWithoutProtectedConfiguration,
    ...(vehicleControls ? { _vehicleControls: vehicleControls } : {}),
    ...(currentAgenda.weekly?._holidayOverrides ? { _holidayOverrides: currentAgenda.weekly._holidayOverrides } : {}),
    ...(userCan(user, 'weeklyGuards') ? (incomingAgenda.weekly?._annualGuards ? { _annualGuards: incomingAgenda.weekly._annualGuards } : {}) : (currentAgenda.weekly?._annualGuards ? { _annualGuards: currentAgenda.weekly._annualGuards } : {})),
    ...(Object.keys(protectedMonthly).length ? { _monthlyTeams: protectedMonthly } : {})
  }
  const agenda = {
    ...currentAgenda,
    ...(userCan(user, 'agenda') ? { date: incomingAgenda.date, teams: incomingAgenda.teams } : {}),
    ...(userCan(user, 'weekly') ? { weekly: protectedWeekly } : vehicleControls ? { weekly: { ...currentAgenda.weekly, _vehicleControls: vehicleControls } } : {})
  }
  const existingCustomerIds = new Set((current.customers || []).map(customer => String(customer.customerId)))
  const planningCustomers = canPlan ? [...(current.customers || []), ...(state.customers || []).filter(customer => !existingCustomerIds.has(String(customer.customerId)) && customerKind(customer) === 'client')] : current.customers
  let customers = planningCustomers
  if (userCan(user, 'accountsEdit')) {
    const proposedById = new Map((state.customers || []).map(customer => [String(customer.customerId), customer]))
    customers = (current.customers || []).map(customer => proposedById.get(String(customer.customerId)) || customer)
    ;(state.customers || []).filter(customer => !existingCustomerIds.has(String(customer.customerId))).forEach(customer => customers.push(customer))
  }
  if (userCan(user, 'accountsDelete')) {
    const incomingIds = new Set((state.customers || []).map(customer => String(customer.customerId)))
    customers = customers.filter(customer => !existingCustomerIds.has(String(customer.customerId)) || incomingIds.has(String(customer.customerId)))
  }
  const planningHistory = canPlan ? planningHistoryForAgenda(state.history || [], current.history || [], incomingAgenda) : current.history
  return retirementPolicy.assertSoftguardRetirementDeletion(current, {
    ...state,
    roles: administrator ? state.roles : current.roles,
    employees,
    services: userCan(user, 'services') ? state.services : current.services,
    vehicles: userCan(user, 'vehicles') && Array.isArray(state.vehicles) ? state.vehicles : current.vehicles,
    history: userCan(user, 'historyManage') ? state.history : planningHistory,
    customers,
    // El módulo fue retirado. Sus registros históricos se conservan internamente
    // y nunca se reemplazan con datos provenientes de la interfaz.
    reviews: current.reviews,
    agenda
  })
}

function replaceRows(table, records, key, previous = null) {
  replaceSqliteRows(db, table, records, key, previous, table === 'customers' ? 'customerId' : key)
}

/** Guarda todas las entidades dentro de una transacción para evitar estados parciales. */
function validateState(state, previousState = null) {
  for (const record of state?.history || []) require('./api/_lib/address-change.cjs').validateAddressChange(record)
  if(previousState) require('./api/_lib/softguard-presence.cjs').assertPresenceUnchanged(previousState.customers,state?.customers)
  const priorRecords=new Map((previousState?.history||[]).map(r=>[String(r.id),r]))
  for (const record of state?.history || []) {
    const before = priorRecords.get(String(record.id))
    if (previousState) require('./api/_lib/reschedule-assignment.cjs').assertAssignmentUnchanged(before, record)
    require('./api/_lib/softguard-presence.cjs').assertActiveService(before, record, previousState?.customers || state.customers)
  }
  granularWrite.validateGranularRoles(state || {}, previousState)
  require('./api/_lib/completed-service-policy.cjs').assertCompletedServices(state, previousState)
  require('./api/_lib/journey-identity.cjs').synchronizeJourneyIdentity(state, previousState)
  require('./api/_lib/service-journeys.cjs').validateServiceJourneys(state, previousState)
  const previousConfirmationRecords = new Map((previousState?.history || []).map(record => [String(record.id), record]))
  for (const record of state?.history || []) require('./api/_lib/service-confirmation.cjs').assertServiceConfirmationChange(previousConfirmationRecords.get(String(record.id)), record)
  if (!state || typeof state !== 'object') throw new Error('El estado recibido no es válido.')

  const collections = ['roles', 'employees', 'services', 'vehicles', 'customers', 'history']
  collections.forEach(name => {
    if (!Array.isArray(state[name])) throw new Error(`La colección ${name} no es válida.`)
  })

  for (const customer of state.customers) require('./api/_lib/cctv-requirement.cjs').validateCctvRequirementDetail(customer)

  const ensureUnique = (items, key, label) => {
    const values = new Set()
    items.forEach((item, index) => {
      const value = String(item?.[key] ?? '').trim()
      if (!value) throw new Error(`${label} ${index + 1}: falta ${key}.`)
      const normalized = value.toLocaleLowerCase('es-AR')
      if (values.has(normalized)) throw new Error(`No puede haber ${label.toLowerCase()}s duplicados.`)
      values.add(normalized)
    })
  }
  const text = (value, limit) => String(value ?? '').trim().length <= limit
  const email = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value ?? '').trim())
  const date = value => !value || /^\d{4}-\d{2}-\d{2}$/.test(String(value))
  const time = value => !value || /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value))

  ensureUnique(state.roles, 'id', 'Rol')
  ensureUnique(state.roles, 'code', 'Código de rol')
  ensureUnique(state.employees, 'id', 'Empleado')
  ensureUnique(state.services, 'id', 'Tipo de servicio')
  ensureUnique(state.services, 'code', 'Código de servicio')
  ensureUnique(state.vehicles, 'id', 'Vehículo')
  ensureUnique(state.vehicles, 'plate', 'Matrícula')
  ensureUnique(state.customers, 'customerId', 'Cliente')
  ensureUnique(state.customers, 'account', 'Cliente')
  ensureUnique(state.history, 'id', 'Registro de historial')

  const roleIds = new Set(state.roles.map(role => String(role.id)))
  const employeeIds = new Set(state.employees.map(employee => String(employee.id)))
  const serviceIds = new Set(state.services.map(service => String(service.id)))
  const serviceById = new Map(state.services.map(service => [String(service.id), service]))
  const customerIds = new Set(state.customers.map(customer => String(customer.customerId)))
  const previousHistoryById = new Map((previousState?.history || []).map(item => [String(item.id), item]))
  const reservationUsesAlarmInstallation = record => {
    const service = serviceById.get(String(record.serviceId || ''))
    return service?.code === 'alarm-installation' || normalizedServiceName(service?.name || record.service) === 'instalacion de alarma'
  }
  state.roles.forEach((role, index) => {
    if (!String(role.name ?? '').trim() || !text(role.name, 80) || !String(role.code ?? '').trim() || !text(role.code, 80) || typeof role.permissions !== 'object' || !role.permissions) throw new Error(`Rol ${index + 1}: datos incompletos.`)
  })
  state.employees.forEach((employee, index) => {
    if (!String(employee.firstName ?? '').trim() || !text(employee.firstName, 80)) throw new Error(`Empleado ${index + 1}: el nombre es obligatorio.`)
    if (!String(employee.lastName ?? '').trim() || !text(employee.lastName, 120)) throw new Error(`Empleado ${index + 1}: el apellido es obligatorio.`)
    if (`${employee.firstName} ${employee.lastName}`.trim() !== String(employee.name || '').trim() || !text(employee.name, 200)) throw new Error(`Empleado ${index + 1}: el nombre completo no coincide.`)
    if (!email(employee.email) || !text(employee.email, 160)) throw new Error(`Empleado ${index + 1}: el correo electrónico no es válido.`)
    if (!roleIds.has(String(employee.roleId ?? ''))) throw new Error(`Empleado ${index + 1}: debe tener un rol válido.`)
    if (!['Activo', 'Inactivo'].includes(employee.status)) throw new Error(`Empleado ${index + 1}: el estado no es válido.`)
    if (!text(employee.phone, 50)) throw new Error(`Empleado ${index + 1}: el teléfono es demasiado extenso.`)
  })
  ensureUnique(state.employees.map(employee => ({ email: employee.email })), 'email', 'Correo electrónico')
  state.services.forEach((service, index) => {
    if (!String(service.name ?? '').trim() || !text(service.name, 120) || !String(service.code ?? '').trim() || !text(service.code, 120)) throw new Error(`Tipo de servicio ${index + 1}: nombre o código inválido.`)
    if (!text(service.description, 500)) throw new Error(`Tipo de servicio ${index + 1}: la descripción es demasiado extensa.`)
    if (!Number.isInteger(Number(service.estimatedMinutes)) || Number(service.estimatedMinutes) < 15 || Number(service.estimatedMinutes) > 720) throw new Error(`Tipo de servicio ${index + 1}: el tiempo estimado debe estar entre 15 minutos y 12 horas.`)
    if (!['Activo', 'Inactivo'].includes(service.status)) throw new Error(`Tipo de servicio ${index + 1}: el estado no es válido.`)
  })
  const maximumVehicleYear = new Date().getFullYear() + 1
  state.vehicles.forEach((vehicle, index) => {
    if (!String(vehicle.brand ?? '').trim() || !text(vehicle.brand, 80)) throw new Error(`Vehículo ${index + 1}: la marca es obligatoria o demasiado extensa.`)
    if (!String(vehicle.model ?? '').trim() || !text(vehicle.model, 120)) throw new Error(`Vehículo ${index + 1}: el modelo es obligatorio o demasiado extenso.`)
    if (!Number.isInteger(Number(vehicle.year)) || Number(vehicle.year) < 1886 || Number(vehicle.year) > maximumVehicleYear) throw new Error(`Vehículo ${index + 1}: el año no es válido.`)
    if (vehicle.mileage != null && (!Number.isInteger(Number(vehicle.mileage)) || Number(vehicle.mileage) < 0 || Number(vehicle.mileage) > 99999999)) throw new Error(`Vehículo ${index + 1}: el kilometraje no es válido.`)
    if (!String(vehicle.plate ?? '').trim() || !text(vehicle.plate, 20)) throw new Error(`Vehículo ${index + 1}: la matrícula es obligatoria o demasiado extensa.`)
    if (vehicle.insuranceExpiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(String(vehicle.insuranceExpiresOn))) throw new Error(`Vehículo ${index + 1}: la fecha de vencimiento del seguro no es válida.`)
    if (!text(vehicle.insuranceFileName, 180)) throw new Error(`Vehículo ${index + 1}: el nombre del archivo de seguro es demasiado extenso.`)
  })
  state.customers.forEach((customer, index) => {
    if (!String(customer.name ?? '').trim() || !text(customer.name, 180)) throw new Error(`Cliente ${index + 1}: el titular es obligatorio.`)
    if (!String(customer.address ?? '').trim() || !String(customer.street ?? '').trim()) throw new Error(`Cliente ${index + 1}: la dirección es obligatoria.`)
    if (!String(customer.phone ?? '').trim()) throw new Error(`Cliente ${index + 1}: el contacto es obligatorio.`)
    if (!['subscriber', 'client'].includes(customer.kind)) throw new Error(`Cliente ${index + 1}: la condición no es válida.`)
    const expectedPrefix = customer.kind === 'subscriber' ? 'PIG-' : 'CLI-'
    if (!String(customer.account || '').toUpperCase().startsWith(expectedPrefix)) throw new Error(`Cliente ${index + 1}: el código debe comenzar con ${expectedPrefix}`)
    if (!text(customer.account, 80) || !text(customer.phone, 50) || !text(customer.address, 320) || !text(customer.street, 220) || !text(customer.locality, 120) || !text(customer.province, 120) || !text(customer.type, 120) || JSON.stringify(customer.fields || {}).length > 20_000) throw new Error(`Cliente ${index + 1}: uno de los datos supera el máximo permitido.`)
  })
  state.history.forEach((record, index) => {
    if (!date(record.date) || !time(record.time) || !time(record.scheduledTime)) throw new Error(`Historial ${index + 1}: fecha u hora inválida.`)
    if (!text(record.client, 200) || !text(record.service, 160) || !text(record.address, 320) || !text(record.phone, 50) || !text(record.detail, 4000)) throw new Error(`Historial ${index + 1}: uno de los campos es demasiado extenso.`)
    if (!['Pendiente', 'Completado', 'Avance registrado', 'Cancelado', 'Reprogramado', 'Requiere revisión'].includes(record.status)) throw new Error(`Historial ${index + 1}: el estado no es válido.`)
    if (!Array.isArray(record.technicianIds || [])) throw new Error(`Historial ${index + 1}: la asignación de técnicos no es válida.`)
    if (record.serviceId && (!Number.isInteger(Number(record.estimatedMinutes)) || Number(record.estimatedMinutes) < 15 || Number(record.estimatedMinutes) > 720)) throw new Error(`Historial ${index + 1}: el tiempo estimado debe estar entre 15 minutos y 12 horas.`)
    if (!internalPlanningIsValid(record)) throw new Error(`Historial ${index + 1}: la nota o el checklist interno contiene datos no válidos.`)
  })
  state.history.forEach((record, index) => {
    if (String(record.customerId || '').trim() && !customerIds.has(String(record.customerId))) throw new Error(`Historial ${index + 1}: el cliente vinculado no existe.`)
    if (record.subscriberReservation && String(record.customerId || '').trim()) throw new Error(`Historial ${index + 1}: una reserva PIG pendiente no puede estar vinculada a un cliente.`)
    if (record.subscriberReservation && !reservationUsesAlarmInstallation(record)) {
      const previous = previousHistoryById.get(String(record.id))
      const legacyUnchangedReservation = previous?.subscriberReservation && String(previous.serviceId || previous.service || '') === String(record.serviceId || record.service || '')
      if (!legacyUnchangedReservation) throw new Error(`Historial ${index + 1}: Reserva PIG sólo está disponible para Instalación de alarma.`)
    }
    if (record.subscriberReservation && ![record.clientNameAtService || record.client, record.address, record.phone].every(value => String(value || '').trim())) throw new Error(`Historial ${index + 1}: la reserva PIG debe incluir nombre, dirección y contacto provisorios.`)
    if (!serviceIds.has(String(record.serviceId))) throw new Error(`Historial ${index + 1}: el tipo de servicio vinculado no existe.`)
    if ((record.technicianIds || []).some(id => !employeeIds.has(String(id)))) throw new Error(`Historial ${index + 1}: contiene un técnico inexistente.`)
  })
  const agendaTeams = [...(state.agenda?.teams || [])]
  Object.entries(state.agenda?.weekly || {}).forEach(([key, value]) => {
    if (key === '_monthlyTeams') Object.values(value || {}).forEach(config => agendaTeams.push(...(config?.teams || [])))
    else if (!key.startsWith('_')) agendaTeams.push(...(value?.teams || []))
  })
  agendaTeams.forEach((team, teamIndex) => {
    if (!String(team.teamId || '').trim()) throw new Error(`Agenda: el equipo ${teamIndex + 1} no tiene ID.`)
    if (!Array.isArray(team.memberIds || []) || !Array.isArray(team.tasks || [])) throw new Error(`Agenda: el equipo ${teamIndex + 1} tiene una estructura inválida.`)
    if ((team.memberIds || []).some(id => !employeeIds.has(String(id)))) throw new Error(`Agenda: el equipo ${teamIndex + 1} contiene un técnico inexistente.`)
    ;(team.tasks || []).forEach((task, taskIndex) => {
      if (!time(task.time) || !text(task.service, 160) || !text(task.client, 200) || !text(task.address, 320) || !text(task.phone, 50) || !text(task.detail, 4000)) throw new Error(`Agenda: servicio ${taskIndex + 1} del equipo ${teamIndex + 1} contiene datos inválidos.`)
      if (task.serviceId && !serviceIds.has(String(task.serviceId))) throw new Error(`Agenda: servicio ${taskIndex + 1} del equipo ${teamIndex + 1} tiene un tipo inexistente.`)
      if (task.customerId && !customerIds.has(String(task.customerId))) throw new Error(`Agenda: servicio ${taskIndex + 1} del equipo ${teamIndex + 1} tiene un cliente inexistente.`)
      if (!internalPlanningIsValid(task)) throw new Error(`Agenda: la nota o el checklist interno del servicio ${taskIndex + 1} del equipo ${teamIndex + 1} contiene datos no válidos.`)
    })
  })
  validateChangedAgendaSchedules(state, previousState)
  if (previousState) assertNoPastWeeklyServiceAdditions(state.agenda, previousState.agenda)
}

const traceActor = user => ({ id: user.id, name: user.name || user.email || 'Usuario', role: user.role || '', at: new Date().toISOString() })
const traceAliases = record => [record?.taskId && `task:${record.taskId}`, record?.sourceTaskId && `task:${record.sourceTaskId}`, record?.historyId && `history:${record.historyId}`, record?.id && `history:${record.id}`].filter(Boolean)
const serviceRecordHasContent = record => Boolean(record && (record.historyId || record.customerId || record.serviceId || ['client', 'service', 'address', 'phone', 'detail'].some(key => String(record[key] || '').trim())))
function stampStateServiceTrace(state, previousAgenda, previousHistory, user) {
  const previous = new Map()
  const traces = new Map()
  const remember = record => traceAliases(record).forEach(alias => { if (!previous.has(alias)) previous.set(alias, record); if (record.createdBy) traces.set(alias, { createdBy: record.createdBy }) })
  const visitAgenda = (agenda, visit) => {
    ;(agenda?.teams || []).forEach(team => (team.tasks || []).forEach(visit))
    Object.entries(agenda?.weekly || {}).forEach(([key, value]) => key === '_monthlyTeams'
      ? Object.values(value || {}).forEach(config => (config?.teams || []).forEach(team => (team.tasks || []).forEach(visit)))
      : !key.startsWith('_') && (value?.teams || []).forEach(team => (team.tasks || []).forEach(visit)))
  }
  visitAgenda(previousAgenda, remember); (previousHistory || []).forEach(remember)
  const actor = traceActor(user)
  const stamp = record => {
    if (!serviceRecordHasContent(record)) { const { createdBy, lastUpdatedBy, ...empty } = record || {}; return empty }
    const aliases = traceAliases(record)
    const old = aliases.map(alias => previous.get(alias)).find(Boolean)
    const known = aliases.map(alias => traces.get(alias)).find(Boolean) || {}
    const createdBy = old?.createdBy || known.createdBy || (!old ? actor : undefined)
    // Se conserva una marca histórica anterior para no reescribir masivamente
    // la base, pero nunca se crea ni actualiza: la única traza vigente es createdBy.
    const { lastUpdatedBy: _discardedUpdate, ...content } = record
    const next = { ...content, ...(createdBy ? { createdBy } : {}), ...(old?.lastUpdatedBy ? { lastUpdatedBy: old.lastUpdatedBy } : {}) }
    aliases.forEach(alias => traces.set(alias, { createdBy }))
    return next
  }
  const stampTeams = teams => (teams || []).map(team => ({ ...team, tasks: (team.tasks || []).map(stamp) }))
  const agenda = state.agenda || {}
  const weekly = Object.fromEntries(Object.entries(agenda.weekly || {}).map(([key, value]) => key === '_monthlyTeams'
    ? [key, Object.fromEntries(Object.entries(value || {}).map(([month, config]) => [month, { ...config, teams: stampTeams(config?.teams) }]))]
    : [key, key.startsWith('_') ? value : { ...value, teams: stampTeams(value?.teams) }]))
  return { ...state, agenda: { ...agenda, teams: stampTeams(agenda.teams), weekly }, history: (state.history || []).map(stamp) }
}

function managedHistoryRecord(current, proposed, user, now = new Date().toISOString(), accessState) {
  proposed = endpointPolicy.restoreServiceProposal(current, proposed, user, accessState)
  require('./api/_lib/guard-assignment-policy.cjs').assertGuardServiceAssignment({ ...current, ...proposed }, current, accessState)
  require('./api/_lib/vehicle-control-schedule-policy.cjs').assertVehicleControlSchedule({ ...current, ...proposed }, current, (accessState ?? readState()).agenda?.weekly)
  if (isGranular(user)) granularWrite.assertServiceChange(current, { ...current, ...proposed }, user, accessState)
  require('./api/_lib/completed-service-policy.cjs').assertCompletedServiceChange(current, proposed)
  if (current.serviceJourney) {
    const root = db.prepare('SELECT data FROM work_history WHERE id = ?').get(String(current.serviceJourney.id))
    require('./api/_lib/collection-policy.cjs').assertSharedCollection(root?.data ? JSON.parse(root.data) : null, { ...current, ...proposed })
  }
  require('./api/_lib/service-confirmation.cjs').assertServiceConfirmationChange(current, { ...current, ...proposed }, now)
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
  next = require('./api/_lib/installation-sale.cjs').applyHistorySale(next, current, accessState)
  const state = readState()
  const linked = require('./api/_lib/journey-identity.cjs').synchronizeJourneyIdentity({ ...state, history: state.history.map(record => String(record.id) === String(current.id) ? next : record) }, state)
  require('./api/_lib/service-journeys.cjs').validateServiceJourneys(linked, state)
  for (const sibling of linked.history) {
    const before = state.history.find(record => String(record.id) === String(sibling.id))
    if (String(sibling.id) !== String(current.id) && JSON.stringify(before) !== JSON.stringify(sibling)) {
      db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(sibling), String(sibling.id))
      writeAudit(user, 'Actualizó identidad compartida de jornadas', 'Servicio / historial', String(sibling.id), before, sibling)
    }
  }
  return next
}

async function saveState(state, user) {
  const { assertSaveActor, serviceCreationReceipt, assertCreationReplay } = require('./api/_lib/service-creation-receipt.cjs')
  assertSaveActor(state, user)
  const ticketStore = require('./api/_lib/tickets-http.cjs').storeFor(db, 'db')
  await ticketStore.ensure()
  const { employeeOnly, applyEmployeeOperation } = require('./api/_lib/employee-operation.cjs')
  if (employeeOnly(state.operations)) {
    db.exec('BEGIN')
    try {
      // readState is the public projection and deliberately strips credentials.
      // The employee command must compare against the private persisted rows.
      const current = { ...readState(), employees: rows('employees') }
      const next = applyEmployeeOperation(current, state.operations, user)
      auditChanges(current.employees, next.employees, 'id', 'Empleado', user)
      replaceRows('employees', next.employees, 'id', current.employees)
      auditChanges(current.history, next.history, 'id', 'Servicio / historial', user, next.agenda?.weekly)
      for (const record of require('./api/_lib/record-changes.cjs').recordChanges(current.history, next.history).changed) db.prepare('INSERT INTO work_history (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(String(record.id), JSON.stringify(record))
      if (JSON.stringify(current.agenda) !== JSON.stringify(next.agenda)) {
        writeAudit(user, 'Modificó', 'Agenda técnica', 'agenda-actual', current.agenda, next.agenda)
        db.prepare('INSERT INTO agendas (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run('current', JSON.stringify(next.agenda))
      }
      const revision = currentStateRevision() + 1
      db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
      db.exec('COMMIT')
      return { revision, merged: false }
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const previousState = readState()
  const receipt = serviceCreationReceipt(state.operations, user)
  if (receipt) {
    const stored = db.prepare('SELECT value FROM preferences WHERE key = ?').get(receipt.key)
    if (stored) {
      assertCreationReplay(receipt, stored.value, previousState.history)
      return { revision: previousState.revision, merged: false }
    }
  }
  const operations = state.operations
  if (Object.hasOwn(state, 'operations')) state = { ...applyStateOperations(stateForOperationComparison(readStateForUser(user, previousState)), operations), revision: previousState.revision }
  const expectedRevision = Number(state.revision)
  const actualRevision = previousState.revision
  const base = state.base && typeof state.base === 'object' ? state.base : null
  const merged = Boolean(base && concurrentStateChanged(base, previousState))
  state = authorizedIncomingState(state, user, previousState)
  state = require('./api/_lib/weekly-service-creation-mirror.cjs').mirrorWeeklyServiceCreations(state, previousState, operations)
  if (base) state = mergeConcurrentState(base, previousState, state)
  else if (!Number.isInteger(expectedRevision) || expectedRevision !== actualRevision) {
    const error = new Error('Los datos cambiaron en otra sesión. Recargá la página antes de volver a guardar.')
    error.statusCode = 409
    throw error
  }
  const delivery = require('./api/_lib/service-materials.cjs').prepareServiceMaterials(state, previousState)
  state = delivery.apply(delivery.needsCatalog ? require('./api/_lib/product-store.cjs').sqliteProductOverrides(db) : [])
  state = require('./api/_lib/employee-employment-date.cjs').normalizeEmployeeEmploymentDates(state, previousState)
  state = require('./api/_lib/vehicle-controls-resume.cjs').resumeVehicleControls(state, previousState)
  state = require('./api/_lib/inactive-employee-assignments.cjs').removeInactiveAssignments(state)
  state = require('./api/_lib/onboard-technicians.cjs').reconcileNewTechnicians(state, previousState)
  state = require('./api/_lib/team-service-assignments.cjs').synchronizeTeamServiceAssignments(state, previousState)
  require('./api/_lib/multi-service.cjs').validateServiceTypes(state)
  state = require('./api/_lib/service-schedule-sync.cjs').synchronizeServiceSchedules(state, previousState)
  require('./api/_lib/installation-sale.cjs').applyInstallationSales(state, previousState)
  state = require('./api/_lib/core.cjs').normalizeRetirementCustomers(state, previousState).state
  state = migrateLegacyEstimatedMinutes(state).state
  const normalizedRoles = (state.roles || []).map(role => ({ ...role, code: role.code || legacyRoleCode(role) }))
  const roleById = new Map(normalizedRoles.map(role => [String(role.id), role]))
  const roleByName = new Map(normalizedRoles.map(role => [normalizedRoleName(role.name), role]))
  const normalizedEmployees = (state.employees || []).map(employee => {
    const matchedRole = roleById.get(String(employee.roleId ?? '')) || roleByName.get(normalizedRoleName(employee.role))
    return matchedRole ? { ...employee, roleId: matchedRole.id, role: matchedRole.name } : employee
  })
  const employeeById = new Map(normalizedEmployees.map(employee => [String(employee.id), employee]))
  const employeeByName = new Map(normalizedEmployees.map(employee => [normalizedCustomerValue(employee.name), employee]))
  const normalizedServices = ensureVehicleControlService(require('./api/_lib/address-change.cjs').ensureAddressChangeService(state.services || []).map(service => ({ ...service, code: service.code || legacyServiceCode(service), category: service.category || (normalizedServiceName(service.name).startsWith('instalacion') ? 'installation' : 'service'), estimatedMinutes: normalizeServiceEstimatedMinutes(service.estimatedMinutes) })))
  const normalizedVehicles = (state.vehicles || []).map(vehicle => ({ ...vehicle, brand: String(vehicle.brand || '').trim(), model: String(vehicle.model || '').trim(), year: Number(vehicle.year), mileage: vehicle.mileage == null || vehicle.mileage === '' ? null : Number(vehicle.mileage), plate: String(vehicle.plate || '').trim().toLocaleUpperCase('es-AR') }))
  const serviceById = new Map(normalizedServices.map(service => [String(service.id), service]))
  const serviceByName = new Map(normalizedServices.map(service => [normalizedServiceName(service.name), service]))
  const previousServiceById = new Map((previousState.services || []).map(service => [String(service.id), service]))
  const previousServiceByName = new Map((previousState.services || []).map(service => [normalizedServiceName(service.name), service]))
  const normalizeServiceReference = item => {
    const matched = serviceById.get(String(item.serviceId ?? '')) || serviceByName.get(normalizedServiceName(item.service))
    if (!matched) return item
    const previousService = previousServiceById.get(String(item.serviceId ?? '')) || previousServiceByName.get(normalizedServiceName(item.service))
    const previousDefault = normalizeServiceEstimatedMinutes(previousService?.estimatedMinutes, matched.estimatedMinutes)
    const serviceDefaultChanged = Boolean(previousService) && previousDefault !== matched.estimatedMinutes
    const closed = ['Completado', 'Avance registrado', 'Cancelado', 'Reprogramado'].includes(item?.status)
    const customized = item.estimatedMinutesCustomized === true || (item.estimatedMinutesCustomized !== false && item.estimatedMinutes != null && Number(item.estimatedMinutes) !== Number(previousDefault))
    const estimatedMinutes = !previousService || serviceDefaultChanged
      ? (closed || customized ? normalizeServiceEstimatedMinutes(item.estimatedMinutes, matched.estimatedMinutes) : matched.estimatedMinutes)
      : normalizeServiceEstimatedMinutes(item.estimatedMinutes, matched.estimatedMinutes)
    const estimatedMinutesCustomized = closed
      ? (item.estimatedMinutesCustomized ?? true)
      : (!previousService || serviceDefaultChanged ? customized : (item.estimatedMinutesCustomized ?? customized))
    return { ...item, serviceId: matched.id, service: matched.name, estimatedMinutes, estimatedMinutesCustomized }
  }
  const completedRetirementCustomerIds = new Set((state.history || [])
    .filter(record => record.status === 'Completado' && normalizedServiceName(record.service).includes('retiro de equipo'))
    .map(record => String(record.customerId || ''))
    .filter(Boolean))
  let nextClientNumber = Math.max(0, ...(state.customers || []).map(customer => Number(String(customer.account || '').match(/^CLI-(\d+)$/i)?.[1]) || 0)) + 1
  const normalizedCustomers = (state.customers || []).map(customer => {
    const kind = customerKind(customer)
    const rawName = String(customer.name || '').replace(/\s+/g, ' ').trim().toLocaleUpperCase('es-AR')
    const rawStreet = String(customer.street || '').trim()
    const rawPhone = String(customer.phone || '').trim()
    const name = rawName || (kind === 'subscriber' ? '-' : '')
    const street = rawStreet || (kind === 'subscriber' ? String(customer.address || '').trim() || '-' : '')
    const address = String(customer.address || '').trim() || (street ? [street, customer.locality, customer.province].filter(Boolean).join(', ') : '')
    const phone = rawPhone || (kind === 'subscriber' ? '-' : '')
    const normalized = { ...customer, customerId: customer.customerId || legacyCustomerId(customer), kind, cctvService: Boolean(customer.cctvService), name, street, address, phone }
    if (normalized.kind !== 'subscriber' || !completedRetirementCustomerIds.has(String(normalized.customerId))) return normalized
    const converted = { ...normalized, kind: 'client', account: `CLI-${String(nextClientNumber++).padStart(4, '0')}`, type: 'Cliente de servicio', convertedFromAccount: normalized.account, convertedFromType: normalized.type, subscriptionEndedAt: new Date().toISOString() }
    delete converted.softguardRetirementResolution
    return converted
  })
  const customerById = new Map(normalizedCustomers.map(customer => [String(customer.customerId), customer]))
  const customerByAccount = new Map()
  normalizedCustomers.forEach(customer => {
    customerByAccount.set(String(customer.account).trim().toUpperCase(), customer)
    if (customer.convertedFromAccount) customerByAccount.set(String(customer.convertedFromAccount).trim().toUpperCase(), customer)
  })
  const customerByName = new Map()
  const customerByLabel = new Map()
  normalizedCustomers.forEach(customer => {
    const key = normalizedCustomerValue(customer.name)
    customerByName.set(key, customerByName.has(key) ? null : customer)
    const label = normalizedCustomerValue(`${customer.account} ${customer.name}`)
    if (!customerByLabel.has(label)) customerByLabel.set(label, customer)
  })
  const normalizeCustomerReference = item => {
    const clientText = normalizedCustomerValue(item.client)
    const matched = item.subscriberReservation ? null : customerById.get(String(item.customerId || '')) || customerByAccount.get(String(item.clientAccount || item.account || customerCodeFromText(item.client)).trim().toUpperCase()) ||
      customerByLabel.get(clientText) || customerByName.get(clientText)
    return matched ? { ...item, customerId: matched.customerId, clientAccount: matched.account, clientNameAtService: matched.name, client: `${matched.account} ${matched.name}` } : item
  }
  const normalizeReference = item => normalizeCustomerReference(normalizeServiceReference(item))
  const normalizeTeam = (team, index, month) => {
    const byId = (team.memberIds || []).map(id => employeeById.get(String(id))).filter(Boolean)
    const byName = (team.members || []).map(name => employeeByName.get(normalizedCustomerValue(name))).filter(Boolean)
    const members = [...new Map([...byId, ...byName].map(employee => [String(employee.id), employee])).values()]
    return { ...team, teamId: team.teamId || stableTeamId(month || 'current', index), memberIds: members.map(employee => employee.id), members: members.map(employee => employee.name), tasks: (team.tasks || []).map(normalizeReference) }
  }
  const normalizeTeams = (teams, month) => deduplicateScheduledTasks(dedupeAgendaTeams((teams || []).map((team, index) => normalizeTeam(team, index, month))))
  const incomingAgenda = state.agenda || {}
  const normalizedWeekly = Object.fromEntries(Object.entries(incomingAgenda.weekly || {}).map(([key, value]) => {
    if (key === '_monthlyTeams') return [key, Object.fromEntries(Object.entries(value || {}).map(([month, config]) => [month, { ...config, teams: normalizeTeams(config?.teams, month) }]))]
    return [key, key.startsWith('_') ? value : { ...value, teams: normalizeTeams(value?.teams, key.slice(0, 7)) }]
  }))
  const completedHistoryIds = new Set(previousState.history.filter(serviceIsCompleted).map(record => String(record.id)))
  const normalizeHistoryRecord = record => {
    // Closed history is a snapshot, not a projection of today's customer/catalog.
    // Keep submitted values intact so validation still rejects actual edits.
    if (completedHistoryIds.has(String(record.id))) return record
    const base = normalizeReference(record)
    const byId = (base.technicianIds || []).map(id => employeeById.get(String(id))).filter(Boolean)
    const byName = (base.technicians || []).map(name => employeeByName.get(normalizedCustomerValue(name))).filter(Boolean)
    const technicians = [...new Map((byId.length ? byId : byName).map(employee => [String(employee.id), employee])).values()]
    const teamIndex = Number(String(base.team || '').match(/\d+/)?.[0]) - 1
    return { ...base, status: base.status || 'Pendiente', teamId: base.teamId ?? (teamIndex >= 0 ? stableTeamId(String(base.date || '').slice(0, 7), teamIndex) : null), technicianIds: technicians.map(employee => employee.id), technicians: technicians.map(employee => employee.name) }
  }
  const previousHistory = previousState.history
  const normalizedIncomingHistory = normalizeHistoryCompletionTimes((state.history || []).map(normalizeHistoryRecord), previousHistory, new Date().toISOString(), { customers: normalizedCustomers, services: normalizedServices, allowEarlyCompletion: isGranular(user) ? canPermission(user, 'history.completeEarly') : user.roleCode === 'administrator' })
  state = { ...state, roles: normalizedRoles, employees: normalizedEmployees, services: normalizedServices, vehicles: normalizedVehicles, customers: normalizedCustomers, history: normalizedIncomingHistory, agenda: { ...incomingAgenda, teams: normalizeTeams(incomingAgenda.teams, String(incomingAgenda.date || '').slice(0, 7)), weekly: normalizedWeekly } }
  const previousAgenda = previousState.agenda || {}
  state = stampStateServiceTrace(state, previousAgenda, previousHistory, user)
  validateState(state, previousState)
  const previousEmployees = new Map(rows('employees').map(employee => [String(employee.id), employee]))
  const nextAgenda = state.agenda || {}
  // Evita que un cliente con datos anteriores vuelva a guardar abreviaturas históricas.
  const normalizedHistory = normalizeHistoryTechnicians(state.history || [])
  const securedEmployees = (state.employees || []).map(employee => {
    const previous = previousEmployees.get(String(employee.id))
    const next = { ...employee }
    if (next.password?.trim() && (next.password.trim().length < 8 || !/[a-z]/.test(next.password) || !/[A-Z]/.test(next.password) || !/\d/.test(next.password))) throw new Error('Las contraseñas deben tener al menos 8 caracteres, una mayúscula, una minúscula y un número.')
    if (!previous && !next.password?.trim()) throw new Error('Todo empleado nuevo requiere una contraseña.')
    // En una edición sin nueva contraseña se conserva el hash existente.
    if (next.password?.trim()) next.passwordHash = hashPassword(next.password)
    else if (previous?.passwordHash) next.passwordHash = previous.passwordHash
    // Compatibilidad: la primera autenticación convierte automáticamente credenciales antiguas.
    else if (previous?.password) next.passwordHash = hashPassword(previous.password)
    delete next.password
    return next
  })
  db.exec('BEGIN')
  try {
    // El registro se realiza dentro de la misma transacción que los datos:
    // nunca queda una acción auditada que no haya sido guardada (ni al revés).
    await require('./api/_lib/service-completion-effects.cjs').syncServiceEffects(ticketStore, previousState, { ...state, history: normalizedHistory }, { connection: db, user }, 'db')
    auditChanges(previousState.roles, state.roles, 'id', 'Rol', user)
    auditChanges([...previousEmployees.values()], securedEmployees, 'id', 'Empleado', user)
    auditChanges(previousState.services, state.services, 'id', 'Tipo de servicio', user)
    auditChanges(previousState.vehicles, state.vehicles, 'id', 'Vehículo', user)
    auditChanges(previousHistory, normalizedHistory, 'id', 'Servicio / historial', user, nextAgenda.weekly)
    auditChanges(previousState.customers, state.customers, 'customerId', 'Abonado / Cliente', user)
    auditChanges(previousState.reviews, state.reviews, 'id', 'Reseña', user)
    if (JSON.stringify(previousAgenda) !== JSON.stringify(nextAgenda)) writeAudit(user, 'Modificó', 'Agenda técnica', 'agenda-actual', previousAgenda, nextAgenda)
    replaceRows('roles', state.roles, 'id', previousState.roles)
    replaceRows('employees', securedEmployees, 'id', [...previousEmployees.values()])
    replaceRows('services', state.services, 'id', previousState.services)
    const historyDelta = require('./api/_lib/record-changes.cjs').recordChanges(previousHistory, normalizedHistory)
    for (const id of historyDelta.removed) {
      db.prepare('DELETE FROM service_photos WHERE record_id = ?').run(id)
      db.prepare('DELETE FROM work_history WHERE id = ?').run(id)
    }
    for (const record of historyDelta.changed) db.prepare('INSERT INTO work_history (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run(String(record.id), JSON.stringify(record))
    replaceRows('customers', state.customers, 'account', previousState.customers)
    if (JSON.stringify(previousState.customers) !== JSON.stringify(state.customers)) db.prepare('DELETE FROM preferences WHERE key = ?').run(CUSTOMER_IMPORT_BACKUP_KEY)
    replaceRows('reviews', state.reviews, 'id', previousState.reviews)
    if (JSON.stringify(previousAgenda) !== JSON.stringify(nextAgenda)) db.prepare('INSERT INTO agendas (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data').run('current', JSON.stringify(nextAgenda))
    if (JSON.stringify(previousState.preferences) !== JSON.stringify(state.preferences)) db.prepare('INSERT INTO preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('theme', state.preferences?.theme || 'light')
    if (JSON.stringify(previousState.vehicles) !== JSON.stringify(state.vehicles)) db.prepare('INSERT INTO preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run('vehicles', JSON.stringify(state.vehicles || []))
    const nextRevision = actualRevision + 1
    if (receipt) db.prepare('INSERT INTO preferences (key, value) VALUES (?, ?)').run(receipt.key, receipt.digest)
    db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(nextRevision))
    db.exec('COMMIT')
    return { revision: nextRevision, merged }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function serviceOperationForRequest(method, pathname) {
  if (method === 'POST' && pathname === '/api/services') return { operation: 'create', serviceId: '' }
  const match = pathname.match(/^\/api\/services\/([^/]+)(\/status)?$/)
  if (!match) return null
  if (method === 'PUT' && !match[2]) return { operation: 'update', serviceId: decodeURIComponent(match[1]) }
  if (method === 'PATCH' && match[2]) return { operation: 'toggle-status', serviceId: decodeURIComponent(match[1]) }
  if (method === 'DELETE' && !match[2]) return { operation: 'delete', serviceId: decodeURIComponent(match[1]) }
  return null
}

async function saveServiceCatalogOperation(input, requestOperation, user) {
  const current = readState()
  const operation = applyServiceCatalogOperation(current, { ...endpointPolicy.catalogInput('services', current, input, requestOperation, user), ...requestOperation })
  const result = await saveState({ ...current, services: operation.services, revision: current.revision, base: { services: current.services } }, user)
  const persisted = readState()
  return {
    revision: result.revision,
    services: persisted.services,
    service: operation.service ? persisted.services.find(service => String(service.id) === String(operation.service.id)) || operation.service : null,
    outcome: operation.outcome
  }
}

function vehicleOperationForRequest(method, pathname) {
  if (method === 'POST' && pathname === '/api/vehicles') return { operation: 'create', vehicleId: '' }
  const match = pathname.match(/^\/api\/vehicles\/([^/]+)$/)
  if (!match) return null
  if (method === 'PUT') return { operation: 'update', vehicleId: decodeURIComponent(match[1]) }
  if (method === 'DELETE') return { operation: 'delete', vehicleId: decodeURIComponent(match[1]) }
  return null
}

async function saveVehicleOperation(input, requestOperation, user) {
  const current = readState()
  const operation = applyVehicleOperation(current, { ...endpointPolicy.catalogInput('vehicles', current, input, requestOperation, user), ...requestOperation })
  const result = await saveState({ ...current, vehicles: operation.vehicles, revision: current.revision, base: { vehicles: current.vehicles } }, user)
  const persisted = readState()
  const visibleVehicles = isGranular(user) ? granularRead.granularVisibleState(persisted, user).vehicles : persisted.vehicles
  return {
    revision: result.revision,
    vehicles: visibleVehicles,
    vehicle: operation.vehicle ? visibleVehicles.find(vehicle => String(vehicle.id) === String(operation.vehicle.id)) || (isGranular(user) ? granularRead.sanitizeVehicle(operation.vehicle, user) : operation.vehicle) : null,
    outcome: operation.outcome
  }
}

function send(res, status, data) {
  setSecurityHeaders(res)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  if (secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
}

const STATIC_CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2'
}

function setBrowserSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()')
  res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; frame-src https://www.google.com; img-src 'self' data: https:; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'")
  if (secureCookies) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
}

function serveApplication(req, res, pathname) {
  if (!['GET', 'HEAD'].includes(req.method) || !fs.existsSync(path.join(publicDir, 'index.html'))) return false

  let requestedPath
  try { requestedPath = decodeURIComponent(pathname) } catch { requestedPath = '/' }
  const relativePath = requestedPath === '/' ? 'index.html' : requestedPath.replace(/^\/+/, '')
  const candidate = path.resolve(publicDir, relativePath)
  const insidePublicDir = candidate === publicDir || candidate.startsWith(`${publicDir}${path.sep}`)
  const hasExtension = Boolean(path.extname(relativePath))
  const filePath = insidePublicDir && fs.existsSync(candidate) && fs.statSync(candidate).isFile()
    ? candidate
    : (!hasExtension ? path.join(publicDir, 'index.html') : null)

  if (!filePath) return false
  setBrowserSecurityHeaders(res)
  const extension = path.extname(filePath).toLowerCase()
  const isEntryPoint = path.basename(filePath) === 'index.html'
  res.setHeader('Content-Type', STATIC_CONTENT_TYPES[extension] || 'application/octet-stream')
  res.setHeader('Cache-Control', isEntryPoint ? 'no-cache' : 'public, max-age=31536000, immutable')
  res.writeHead(200)
  if (req.method === 'HEAD') { res.end(); return true }
  res.end(fs.readFileSync(filePath))
  return true
}

function parseCookies(header = '') {
  return Object.fromEntries(header.split(';').map(value => value.trim().split('=').map(decodeURIComponent)).filter(([key]) => key))
}

function sanitizeEmployeesForRead() {
  return rows('employees').map(publicEmployee)
}

function sessionUser(req) {
  const token = parseCookies(req.headers.cookie).pignus_session
  const session = token && sessions.get(token)
  if (!session || session.expiresAt < Date.now()) {
    if (token) sessions.delete(token)
    return null
  }
  const employee = rows('employees').find(item => String(item.id) === String(session.user.id))
  if (!employee || employee.status !== 'Activo') {
    sessions.delete(token)
    return null
  }
  const role = roleForEmployee(employee)
  if (!role) {
    sessions.delete(token)
    return null
  }
  const user = require('./api/_lib/core.cjs').userForEmployee(employee, [role])
  session.user = user
  return user
}

function localSessionContext(req) {
  const token = parseCookies(req.headers.cookie).pignus_session
  const user = sessionUser(req)
  const session = token && sessions.get(token)
  return user && session ? { token, user, session } : null
}

function requireSession(req, res) {
  const user = sessionUser(req)
  if (!user) {
    send(res, 401, { code: 'SESSION_ENDED', error: 'Esta sesión ya no está activa. La cuenta pudo haberse abierto en otro dispositivo o la sesión pudo haber vencido.' })
    return null
  }
  if (isOperator(user) && !operatorRouteAllowed(req.method, new URL(req.url, 'http://localhost').pathname.replace(/^\/api/, ''))) {
    send(res, 403, { error: 'Operador sólo puede consultar la Agenda semanal.' })
    return null
  }
  try { endpointPolicy.assertEndpointPermission(user, req.method, new URL(req.url, 'http://localhost').pathname.replace(/^\/api/, '')) } catch (error) {
    send(res, error.statusCode || 403, { error: error.message, code: error.code, permission: error.permission })
    return null
  }
  return user
}

function readJson(req, limit = 50_000) {
  return new Promise((resolve, reject) => {
    let body = ''
    let tooLarge = false
    req.on('data', chunk => {
      if (tooLarge) return
      body += chunk
      if (Buffer.byteLength(body, 'utf8') > limit) { tooLarge = true; body = '' }
    })
    req.on('end', () => {
      if (tooLarge) return reject(new Error('Solicitud demasiado grande.'))
      try { resolve(JSON.parse(body || '{}')) } catch { reject(new Error('Datos inválidos.')) }
    })
    req.on('error', reject)
  })
}

function loginLimited(req) {
  const ip = req.socket.remoteAddress || 'local'
  const attempt = loginAttempts.get(ip)
  if (!attempt || attempt.until < Date.now()) return false
  return attempt.count >= LOGIN_MAX_ATTEMPTS
}

function registerLoginFailure(req) {
  const ip = req.socket.remoteAddress || 'local'
  const current = loginAttempts.get(ip)
  const withinWindow = current?.until > Date.now()
  loginAttempts.set(ip, { count: withinWindow ? current.count + 1 : 1, until: Date.now() + LOGIN_WINDOW })
}

function clearLoginFailures(req) { loginAttempts.delete(req.socket.remoteAddress || 'local') }

function compareReportRecords(left, right) {
  return compareReportRecordFields(left, right)
    || String(left.id || '').localeCompare(String(right.id || ''))
}

function alarmCategory(record) {
  if (record.installationZone) return record.installationZone
  const address = `${record.address || ''} ${record.client || ''}`.toLowerCase()
  if (address.includes('docta')) return 'docta'
  if (address.includes('nobu')) return 'nobu-town'
  return 'residencial'
}

function clearDailyAgenda(user) {
  const stored = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
  const previous = stored ? JSON.parse(stored.data) : {}
  const date = new Date().toISOString().slice(0, 10)
  const next = {
    ...previous,
    date,
    teams: [{ teamId: stableTeamId(date.slice(0, 7), 0), memberIds: [], members: [], tasks: [] }]
  }
  if (isGranular(user)) granularWrite.assertAgendaChange(previous, next, user, readState())
  const revision = currentStateRevision() + 1
  db.exec('BEGIN')
  try {
    db.prepare('INSERT OR REPLACE INTO agendas (id, data) VALUES (?, ?)').run('current', JSON.stringify(next))
    writeAudit(user, 'Limpió', 'Agenda del día', 'agenda-diaria', previous, next)
    db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
    db.exec('COMMIT')
    return revision
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** Genera el reporte Excel compatible solicitado por gerencia, filtrado por ubicación. */
function exportHistory(res, month, category, technicianId = null, format = 'excel', user = null) {
  if (isGranular(user)) user = permissionSnapshot(user)
  const exportState = isGranular(user) ? readState() : null
  const isRetirementExport = category === 'retirements'
  // "all" permite obtener un único reporte mensual sin perder los reportes por ubicación.
  const isAllCategories = category === 'all'
  const services = rows('services')
  const resolveContact = createContactResolver(() => exportState?.customers || rows('customers'))
  const records = rows('work_history').filter(record => {
    if (isGranular(user) && !granularRead.serviceExportable(record, user, exportState)) return false
    if (record.status !== 'Completado') return false
    if (!record.date?.startsWith(month) || (technicianId && !record.technicianIds?.some(id => String(id) === String(technicianId)))) return false
    if (isRetirementExport) return record.status === 'Completado' && normalizedServiceName(record.service).includes('retiro de equipo')
    return !record.subscriberReservation && isAlarmInstallationSale(record, services)
  }).map(record => isRetirementExport ? record : resolveContact(record)).filter(record => {
    if (isRetirementExport) return true
    const installationCategory = alarmCategory(record)
    return installationCategory !== 'no-monitoreada' && (isAllCategories || installationCategory === category)
  }).sort(compareReportRecords).map(record => isGranular(user) ? granularRead.sanitizeService(record, user) : record)
  if (isRetirementExport) {
    const headers = ['Fecha', 'Cliente', 'Servicio', 'Dirección', 'Contacto', 'Técnicos asignados']
    const reportRows = records.map(record => [record.date, retirementClientLabel(record), record.service, record.address, record.phone, record.technicians?.join(' / ')])
    if (format === 'pdf') {
      const monthLabel = new Date(`${month}-01T12:00:00`).toLocaleDateString('es-AR', { month: 'long', year: 'numeric' })
      const generatedAt = new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date())
      setSecurityHeaders(res)
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="bajas-servicio-${month}.pdf"` })
      return writeProfessionalPdf(res, { title: 'Bajas de servicio', description: 'Retiros de equipos de alarma completados durante el período seleccionado.', monthLabel, generatedAt, headers, rows: reportRows.map(row => [reportDate(row[0]), ...row.slice(1)]), widths: [58, 170, 95, 190, 100, 156], fileName: `bajas-servicio-${month}.pdf` })
    }
    const html = professionalExcelHtml({ title: 'Bajas de servicio', description: 'Retiros de equipos de alarma completados durante el período seleccionado.', month, headers, rows: reportRows, widths: ['9%', '22%', '13%', '24%', '13%', '19%'] })
    setSecurityHeaders(res)
    res.writeHead(200, { 'Content-Type': 'application/vnd.ms-excel; charset=utf-8', 'Content-Disposition': `attachment; filename="bajas-servicio-${month}.xls"` })
    return res.end(`\ufeff${html}`)
  }
  const label = { docta: 'Docta Urbanización', 'nobu-town': 'Nobu Town', residencial: 'Residenciales', all: 'Todas las instalaciones de alarma' }[category] || 'Instalaciones de alarma'
  const includeSubscription = (!isGranular(user) || canPermission(user, 'records.financial')) && !['docta', 'nobu-town'].includes(category)
  const { headers, rows: reportRows, pdfWidths, excelWidths } = installationReportTable(records, {
    includeSubscription, roleCode: technicianId ? 'technician' : 'administrator', zoneOf: alarmCategory
  })
  if (format === 'pdf') {
    const monthLabel = new Date(`${month}-01T12:00:00`).toLocaleDateString('es-AR', { month: 'long', year: 'numeric' })
    const generatedAt = new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date())
    setSecurityHeaders(res)
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="instalaciones-alarma-${category}-${month}.pdf"` })
    return writeProfessionalPdf(res, { title: `Altas de servicio · ${label}`, description: 'Instalaciones de alarma registradas durante el período seleccionado.', monthLabel, generatedAt, headers, rows: reportRows.map(row => [reportDate(row[0]), ...row.slice(1)]), widths: pdfWidths, fileName: `instalaciones-alarma-${category}-${month}.pdf` })
  }
  const html = professionalExcelHtml({ title: `Altas de servicio · ${label}`, description: 'Instalaciones de alarma registradas durante el período seleccionado.', month, headers, rows: reportRows, widths: excelWidths })
  setSecurityHeaders(res)
  res.writeHead(200, { 'Content-Type': 'application/vnd.ms-excel; charset=utf-8', 'Content-Disposition': `attachment; filename="instalaciones-alarma-${category}-${month}.xls"` })
  res.end(`\ufeff${html}`)
}

function handleCustomerImport(req, res, user) {
  if (req.method === 'GET') {
    if (!isGranular(user) && user.roleCode !== 'administrator') return send(res, 403, { error: 'Solamente un administrador puede consultar importaciones reversibles.' })
    return send(res, 200, { canUndo: Boolean(db.prepare('SELECT value FROM preferences WHERE key = ?').get(CUSTOMER_IMPORT_BACKUP_KEY)?.value) })
  }
  const undo = req.method === 'DELETE'
  if (!isGranular(user) && (undo ? user.roleCode !== 'administrator' : !userCan(user, 'accountsImport'))) return send(res, 403, { error: undo ? 'Solamente un administrador puede deshacer una importación.' : 'No tenés permiso para importar abonados.' })
  const execute = body => {
    const recovery = require('./api/_lib/customer-import-recovery.cjs')
    recovery.ensureLocal(db)
    if (body.checkRecovery === true) return send(res, 200, { recoveryProtocol: 1 })
    db.exec('BEGIN IMMEDIATE')
    try {
      const recovered = recovery.prepareLocal(db, user, body)
      if (recovered) { db.exec('COMMIT'); return send(res, 200, recovered) }
      const currentCustomers = rows('customers')
      const currentRevision = currentStateRevision()
      let nextCustomers
      if (undo) {
        const stored = db.prepare('SELECT value FROM preferences WHERE key = ?').get(CUSTOMER_IMPORT_BACKUP_KEY)?.value
        if (!stored) { const error = new Error('No hay una importación pendiente para deshacer.'); error.statusCode = 409; throw error }
        let backup
        try { backup = JSON.parse(stored) } catch { backup = null }
        nextCustomers = restoreCustomerImportBackup(currentCustomers, backup)
      } else {
        if (!Number.isInteger(Number(body.revision)) || Number(body.revision) !== currentRevision) { const error = new Error('Los datos cambiaron en otra sesión. Recargá la página antes de importar.'); error.statusCode = 409; throw error }
        if (!Array.isArray(body.customers)) throw new Error('La importación no contiene una lista válida de abonados.')
        nextCustomers = require('./api/_lib/address-change.cjs').captureImportedAddresses(preserveCustomerTrackingFlags(currentCustomers, normalizeImportedCustomers(body.customers)), body.importedAccounts, new Date().toISOString(), readState().history)
      }
      endpointPolicy.assertImportScope(user, isGranular(user) ? readState() : null, nextCustomers)
      validateImportedCustomers(nextCustomers)
      if (!undo) validateIncrementalCustomerImport(currentCustomers, nextCustomers)
      const changes = customerImportChanges(currentCustomers, nextCustomers)
      if (!undo) db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run(CUSTOMER_IMPORT_BACKUP_KEY, JSON.stringify({ ...changes.backup, importedAt: new Date().toISOString(), importedBy: { id: user.id, name: user.name, email: user.email } }))
      const removeCustomer = db.prepare('DELETE FROM customers WHERE account = ?')
      changes.remove.forEach(customer => removeCustomer.run(String(customer.account)))
      const upsertCustomer = db.prepare('INSERT INTO customers (account, data) VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET data = excluded.data')
      changes.upsert.forEach(customer => upsertCustomer.run(String(customer.account), JSON.stringify(customer)))
      if (undo) db.prepare('DELETE FROM preferences WHERE key = ?').run(CUSTOMER_IMPORT_BACKUP_KEY)
      writeAudit(user, undo ? 'Deshizo importación' : 'Importó', 'Abonados / Clientes', 'importacion-maestra', { total: currentCustomers.length }, { total: nextCustomers.length, modified: changes.upsert.length, removed: changes.remove.length })
      const revision = currentRevision + 1
      db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
      const responseState = isGranular(user) ? readState() : null
      const response = recovery.completeLocal(db, user, body, body.responseMode === 'compact-v1' && !undo
        ? { revision, customerCount: nextCustomers.length, canUndo: true, addressVerifications: nextCustomers.filter(customer => customer.softguardAddress).map(customer => isGranular(user) ? granularRead.sanitizeCustomer(customer, user) : customer).filter(customer => customer.softguardAddress).map(customer => ({ customerId: customer.customerId, softguardAddress: customer.softguardAddress })) }
        : { revision, customers: isGranular(user) ? nextCustomers.filter(customer => granularRead.customerReadable(customer, user, responseState)).map(customer => granularRead.sanitizeCustomer(customer, user)) : nextCustomers, canUndo: !undo })
      db.exec('COMMIT')
      return send(res, 200, response)
    } catch (error) {
      db.exec('ROLLBACK')
      return send(res, error.statusCode || 400, { error: error.message || 'No se pudo procesar la importación.' })
    }
  }
  if (undo) return execute({})
  return readJson(req, 15_000_000).then(execute).catch(error => send(res, 400, { error: error.message || 'No se pudo procesar la importación.' }))
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${host}:${port}`)
  if (url.pathname === '/api/appointments/whatsapp/receipt') {
    if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido.' })
    const whatsapp = require('./api/_lib/appointment-whatsapp.cjs')
    return readJson(req, 50_000).then(input => whatsapp.receiveReceipt({ store: whatsapp.createStore({ db }), input })).then(result => send(res, 200, result)).catch(error => send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo registrar la confirmación.' }))
  }
  if (url.pathname === '/api/tickets/mail/process') {
    const { createMailService, workerAuthorized } = require('./api/_lib/ticket-mail-service.cjs')
    if (!workerAuthorized(req)) return send(res, 401, { error: 'Acceso no autorizado al proceso de correo.' })
    if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido.' })
    const ticketStore = require('./api/_lib/tickets-http.cjs').storeFor(db, 'db')
    return createMailService({ db, ticketStore }).process().then(result => send(res, 200, result)).catch(error => send(res, error.statusCode || 500, { error: require('./api/_lib/ticket-mail.cjs').safeMailError(error).message }))
  }
  if (req.method === 'GET' && url.pathname === '/api/auth/session') {
    const user = sessionUser(req)
    const hadSessionCookie = Boolean(parseCookies(req.headers.cookie).pignus_session)
    return user
      ? send(res, 200, { user })
      : send(res, 401, hadSessionCookie
        ? { code: 'SESSION_ENDED', error: 'Esta sesión ya no está activa. La cuenta pudo haberse abierto en otro dispositivo o la sesión pudo haber vencido.' }
        : { code: 'SESSION_REQUIRED', error: 'Sin sesión activa.' })
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/login') {
    if (loginLimited(req)) return send(res, 429, { error: 'Demasiados intentos. Esperá 15 minutos antes de volver a intentar.' })
    return readJson(req).then(({ email, password, includeState }) => {
      const employee = rows('employees').find(item => item.email?.trim().toLowerCase() === String(email || '').trim().toLowerCase())
      if (!employee) {
        registerLoginFailure(req)
        return send(res, 404, { error: 'El correo ingresado no está dado de alta en el sistema. Ponete en contacto con un Administrador.' })
      }
      const legacyPassword = Buffer.from(String(employee?.password || ''))
      const suppliedPassword = Buffer.from(String(password || ''))
      const validLegacyPassword = legacyPassword.length === suppliedPassword.length && crypto.timingSafeEqual(suppliedPassword, legacyPassword)
      const valid = employee.status === 'Activo' && (employee.passwordHash ? verifyPassword(password, employee.passwordHash) : validLegacyPassword)
      if (!valid) {
        registerLoginFailure(req)
        return send(res, 401, { error: 'Usuario o contraseña incorrectos.' })
      }
      // Migra contraseñas creadas antes de esta mejora sin conservar texto plano.
      if (!employee.passwordHash) {
        employee.passwordHash = hashPassword(employee.password)
        delete employee.password
        db.prepare('UPDATE employees SET data = ? WHERE id = ?').run(JSON.stringify(employee), String(employee.id))
      }
      clearLoginFailures(req)
      const assignedRole = rows('roles').find(role => String(role.id) === String(employee.roleId)) || rows('roles').find(role => normalizedRoleName(role.name) === normalizedRoleName(employee.role))
      const user = require('./api/_lib/core.cjs').userForEmployee(employee, assignedRole ? [assignedRole] : [])
      const token = crypto.randomBytes(32).toString('hex')
      let replacedSessions = 0
      for (const [activeToken, session] of sessions) {
        if (String(session.user.id) !== String(user.id)) continue
        sessions.delete(activeToken)
        replacedSessions += 1
      }
      const sessionIdleTimeoutMs = sessionIdleTimeoutFor(user)
      sessions.set(token, { user, expiresAt: Date.now() + sessionIdleTimeoutMs })
      // Un bloqueo momentáneo del registro de auditoría no debe impedir que una
      // credencial válida abra sesión. El acceso sigue quedando aislado en memoria.
      try {
        writeAudit(user, 'Inició sesión', 'Sesión', String(user.id), null, { sessionExpiresAt: new Date(Date.now() + sessionIdleTimeoutMs).toISOString(), replacedSessions })
      } catch (auditError) {
        console.error('No se pudo registrar la auditoría del inicio de sesión:', auditError)
      }
      res.setHeader('Set-Cookie', `pignus_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionIdleTimeoutMs / 1000}${secureCookies ? '; Secure' : ''}`)
      return send(res, 200, includeState === false ? { user } : { user, state: readStateForUser(user) })
    }).catch(error => {
      console.error('Error al procesar el acceso:', error)
      const clientError = ['Datos inválidos.', 'Solicitud demasiado grande.'].includes(error?.message)
      send(res, clientError ? 400 : 500, { error: clientError ? error.message : 'No se pudo completar el ingreso. Reiniciá Agenda técnica e intentá nuevamente.' })
    })
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/password-reset-requests') {
    return readJson(req).then(({ email }) => {
      const normalizedEmail = String(email || '').trim().toLowerCase()
      if (!/^\S+@\S+\.\S+$/.test(normalizedEmail)) return send(res, 400, { error: 'Ingresá un correo electrónico válido.' })
      const employee = rows('employees').find(item => item.email?.trim().toLowerCase() === normalizedEmail)
      if (!employee) return send(res, 404, { error: 'El correo ingresado no está dado de alta en el sistema. Ponete en contacto con un Administrador.' })
      const requests = passwordResetRequests()
      const existing = requests.find(item => item.email === normalizedEmail)
      const request = { id: existing?.id || crypto.randomUUID(), employeeId: String(employee.id), email: normalizedEmail, requestedAt: new Date().toISOString() }
      savePasswordResetRequests([request, ...requests.filter(item => item.email !== normalizedEmail)])
      return send(res, 200, { ok: true, message: 'La solicitud fue enviada al Administrador.' })
    }).catch(error => send(res, 400, { error: error.message || 'No se pudo registrar la solicitud.' }))
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/logout') {
    return readJson(req).then(() => {
      const token = parseCookies(req.headers.cookie).pignus_session
      const session = token && sessions.get(token)
      // No borrar la agenda compartida, incluso ante clientes antiguos.
      if (session) writeAudit(session.user, 'Cerró sesión', 'Sesión', String(session.user.id), { sessionExpiresAt: new Date(session.expiresAt).toISOString() }, null)
      if (token) sessions.delete(token)
      res.setHeader('Set-Cookie', 'pignus_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0')
      return send(res, 200, { ok: true })
    }).catch(error => send(res, 400, { error: error.message || 'No se pudo cerrar la sesión.' }))
  }
  if (req.method === 'GET' && url.pathname === '/api/auth/session-status') {
    const context = localSessionContext(req)
    if (!context) return send(res, 401, { code: 'SESSION_ENDED', error: 'Esta sesión ya no está activa. La cuenta pudo haberse abierto en otro dispositivo o la sesión pudo haber vencido.' })
    return send(res, 200, { active: true, expiresAt: new Date(context.session.expiresAt).toISOString(), sessionUser: context.user, revision: url.searchParams.get('revision') === '1' ? currentStateRevision() : undefined })
  }
  if (req.method === 'POST' && url.pathname === '/api/auth/activity') {
    const context = localSessionContext(req)
    if (!context) return send(res, 401, { code: 'SESSION_ENDED', error: 'Esta sesión ya no está activa. La cuenta pudo haberse abierto en otro dispositivo o la sesión pudo haber vencido.' })
    const sessionIdleTimeoutMs = sessionIdleTimeoutFor(context.user)
    context.session.expiresAt = Date.now() + sessionIdleTimeoutMs
    res.setHeader('Set-Cookie', `pignus_session=${context.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionIdleTimeoutMs / 1000}${secureCookies ? '; Secure' : ''}`)
    return send(res, 200, { active: true, expiresAt: new Date(context.session.expiresAt).toISOString() })
  }
  if (url.pathname === '/api/auth/password-reset-requests' && ['GET', 'DELETE'].includes(req.method)) {
    const user = requireSession(req, res)
    if (!user) return
    if (!isGranular(user) && user.roleCode !== 'administrator') return send(res, 403, { error: 'Las solicitudes de contraseña son exclusivas del rol Administrador.' })
    if (req.method === 'GET') return send(res, 200, { requests: passwordResetRequests().sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt))) })
    return readJson(req).then(({ id }) => {
      const requests = passwordResetRequests()
      const resolved = requests.find(item => item.id === String(id || ''))
      if (!resolved) return send(res, 404, { error: 'La solicitud ya no está pendiente.' })
      savePasswordResetRequests(requests.filter(item => item.id !== resolved.id))
      writeAudit(user, 'Resolvió', 'Solicitud de contraseña', resolved.id, resolved, null)
      return send(res, 200, { ok: true })
    }).catch(error => send(res, 400, { error: error.message || 'No se pudo resolver la solicitud.' }))
  }
  if (url.pathname === '/api/metrics/weekly-service-save') {
    const user = requireSession(req, res)
    if (!user) return
    res.setHeader('Cache-Control', 'private, no-store')
    const { weeklyServiceSaveMetrics } = require('./api/_lib/weekly-service-save-metrics.cjs')
    const body = req.method === 'POST' ? readJson(req, 1024) : Promise.resolve()
    return body.then(input => weeklyServiceSaveMetrics({ operation: url.searchParams.get('operation'), connection: db, kind: 'db', user, method: req.method, input }))
      .then(result => send(res, 200, result))
      .catch(error => send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo procesar la medición.' }))
  }
  if (req.method === 'GET' && url.pathname === '/api/history/export') {
    const user = requireSession(req, res)
    if (!user) return
    if (url.searchParams.get('category') === 'installations-by-agent') {
      const { agentInstallationsExportOptions, writeAgentInstallationsExport } = require('./api/_lib/agent-installations-export.cjs')
      return Promise.resolve().then(() => {
        const options = agentInstallationsExportOptions(user, url.searchParams.get('month'), url.searchParams.get('format') || 'excel')
        setSecurityHeaders(res)
        return writeAgentInstallationsExport(res, readState(), options)
      }).catch(error => send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo generar el reporte.' }))
    }
    if (!isGranular(user) && user.roleCode === 'technician') return exportHistory(res, url.searchParams.get('month') || new Date().toISOString().slice(0, 7), url.searchParams.get('category') || 'residencial', user.id, url.searchParams.get('format') || 'excel')
    if (!isGranular(user) && (user.roleCode === 'supervisor' || !userCan(user, 'history'))) return send(res, 403, { error: 'No tenés permiso para exportar el historial.' })
    return exportHistory(res, url.searchParams.get('month') || new Date().toISOString().slice(0, 7), url.searchParams.get('category') || 'residencial', null, url.searchParams.get('format') || 'excel', user)
  }
  if (url.pathname === '/api/technician/agenda-notices') {
    const user = requireSession(req, res)
    if (!user) return
    res.setHeader('Cache-Control', 'private, no-store')
    const { handleAgendaNotices } = require('./api/_lib/technician-agenda-notices.cjs')
    const body = req.method === 'POST' ? readJson(req, 1024) : Promise.resolve()
    return body.then(input => handleAgendaNotices(db, 'db', user, req.method, input))
      .then(result => send(res, 200, result))
      .catch(error => send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudieron consultar los avisos de tu agenda.' }))
  }
  if (req.method === 'GET' && url.pathname === '/api/technician/state') {
    const user = requireSession(req, res)
    if (!user) return
    if (!canPerformTechnicalServices(user)) return send(res, 403, { error: 'La cuenta no está habilitada para realizar servicios técnicos.' })
    const revision = currentStateRevision()
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date())
    if (require('./api/_lib/conditional-technician-state.cjs').technicianStateUnchanged(Object.fromEntries(url.searchParams), revision, today)) return send(res, 200, { unchanged: true, revision, day: today })
    return send(res, 200, require('./api/_lib/core.cjs').visibleTechnicianStateForUser(readState(), user))
  }
  if (req.method === 'GET' && url.pathname === '/api/state/revision') {
    if (!requireSession(req, res)) return
    res.setHeader('Cache-Control', 'private, no-store')
    return send(res, 200, { revision: currentStateRevision() })
  }
  if (req.method === 'GET' && req.url === '/api/state') {
    const user = requireSession(req, res)
    if (!user) return
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = require('./api/_lib/monthly-meeting-completion.cjs').completeExpiredMonthlyMeetings(readState())
      for (const { previous, next } of result.changes) {
        db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(next), String(next.id))
        writeAudit({ id: 'system', name: 'Sistema', role: 'Sistema' }, 'Completó automáticamente al finalizar la jornada', 'Servicio / historial', String(next.id), previous, next)
      }
      if (result.changes.length) {
        db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(result.state.agenda), 'current')
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(currentStateRevision() + 1))
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    return send(res, 200, readStateForUser(user))
  }
  if (req.method === 'PATCH' && url.pathname === '/api/history/bulk') {
    const user = requireSession(req, res)
    if (!user) return
    if (!isGranular(user) && !userCan(user, 'historyManage')) return send(res, 403, { error: 'No tenés permiso para gestionar el historial.' })
    return readJson(req, 500_000).then(async ({ updates }) => {
      if (!Array.isArray(updates) || !updates.length || updates.length > 100) return send(res, 400, { error: 'Seleccioná entre 1 y 100 servicios válidos.' })
      const ticketStore = require('./api/_lib/tickets-http.cjs').storeFor(db, 'db')
      await ticketStore.ensure()
      const identifiers = updates.map(update => String(update?.record?.id || ''))
      if (identifiers.some(id => !id) || new Set(identifiers).size !== identifiers.length || updates.some((update, index) => !update?.base || String(update.base.id || '') !== identifiers[index])) return send(res, 400, { error: 'La selección contiene servicios inválidos o repetidos.' })
      db.exec('BEGIN IMMEDIATE')
      try {
        const previousState = readState()
        const currentById = new Map()
        for (const recordId of identifiers) {
          const stored = db.prepare('SELECT data FROM work_history WHERE id = ?').get(recordId)
          const current = stored?.data ? JSON.parse(stored.data) : null
          if (!current) { const error = new Error('Uno de los servicios ya no existe.'); error.statusCode = 404; throw error }
          currentById.set(recordId, current)
        }
        for (const update of updates) {
          const current = currentById.get(String(update.record.id))
          if (!endpointPolicy.recordBaseMatches(current, update.base, user)) { const error = new Error('Uno de los servicios cambió desde otra sesión. Recargá la página y revisá la selección.'); error.statusCode = 409; error.code = 'HISTORY_RECORD_CONFLICT'; throw error }
        }
        const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
        let agenda = agendaRow?.data ? JSON.parse(agendaRow.data) : null
        const now = new Date().toISOString()
        for (const update of updates) {
          const recordId = String(update.record.id)
          const current = currentById.get(recordId)
          const next = managedHistoryRecord(current, update.record, user, now, previousState)
          db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(next), recordId)
          if (agenda) agenda = synchronizeAgendaHistoryRecord(agenda, current, next)
          writeAudit(user, 'Modificó', 'Servicio / historial', recordId, current, next)
        }
        if (agenda && JSON.stringify(agenda) !== agendaRow.data) db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(agenda), 'current')
        reconcileRetirementCustomers([...currentById.values()], user)
        await require('./api/_lib/service-completion-effects.cjs').syncServiceEffects(ticketStore, previousState, readState(), { connection: db, user }, 'db')
        const revision = currentStateRevision() + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        db.exec('COMMIT')
        return send(res, 200, { ok: true, revision, state: readStateForUser(user) })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }).catch(error => send(res, error.statusCode || 400, { code: error.code, error: error.message || 'No se pudieron actualizar los servicios seleccionados.' }))
  }
  if (req.method === 'DELETE' && url.pathname.startsWith('/api/history/')) {
    const user = requireSession(req, res)
    if (!user) return
    if (!isGranular(user) && !userCan(user, 'historyManage')) return send(res, 403, { error: 'No tenés permiso para eliminar servicios del historial.' })
    const recordId = decodeURIComponent(url.pathname.slice('/api/history/'.length))
    return readJson(req, 500_000).then(async ({ base }) => {
      if (!base || String(base.id || '') !== recordId) return send(res, 400, { error: 'El servicio solicitado no es válido.' })
      const ticketStore = require('./api/_lib/tickets-http.cjs').storeFor(db, 'db')
      await ticketStore.ensure()
      db.exec('BEGIN IMMEDIATE')
      try {
        const stored = db.prepare('SELECT data FROM work_history WHERE id = ?').get(recordId)
        const current = stored?.data ? JSON.parse(stored.data) : null
        if (!current) {
          db.exec('COMMIT')
          return send(res, 200, { ok: true, revision: currentStateRevision(), state: readStateForUser(user), deleted: false })
        }
        if (current.vehicleControl) {
          if (isGranular(user) ? !canPermission(user, 'vehicle.controls.delete') : user.roleCode !== 'administrator') { const error = new Error('No tenés permiso para eliminar un control vehicular.'); error.statusCode = 403; throw error }
          if (!base.vehicleControl) { const error = new Error('El control vehicular solicitado no coincide con la versión actual.'); error.statusCode = 409; error.code = 'HISTORY_RECORD_CONFLICT'; throw error }
        } else if (!endpointPolicy.recordBaseMatches(current, base, user)) {
          const error = new Error('Este servicio cambió desde otra sesión. Recargá la página y revisá su versión actual.'); error.statusCode = 409; error.code = 'HISTORY_RECORD_CONFLICT'; throw error
        }
        const currentState = readState()
        if (isGranular(user)) granularWrite.assertServiceChange(current, null, user, currentState)
        const removed = removeHistoryRecord(currentState, recordId)
        await require('./api/_lib/service-completion-effects.cjs').syncServiceEffects(ticketStore, currentState, removed.state, { connection: db, user }, 'db')
        db.prepare('DELETE FROM service_photos WHERE record_id = ?').run(recordId)
        db.prepare('DELETE FROM work_history WHERE id = ?').run(recordId)
        db.prepare('INSERT OR REPLACE INTO agendas (id, data) VALUES (?, ?)').run('current', JSON.stringify(removed.state.agenda || {}))
        writeAudit(user, 'Eliminó', 'Servicio / historial', recordId, current, null)
        const revision = currentStateRevision() + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        db.exec('COMMIT')
        return send(res, 200, { ok: true, revision, state: readStateForUser(user), deleted: true })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }).catch(error => send(res, error.statusCode || 400, { code: error.code, error: error.message || 'No se pudo eliminar el servicio.' }))
  }
  if (req.method === 'PATCH' && url.pathname.startsWith('/api/history/')) {
    const user = requireSession(req, res)
    if (!user) return
    if (!isGranular(user) && !userCan(user, 'historyManage')) return send(res, 403, { error: 'No tenés permiso para gestionar el historial.' })
    const recordId = decodeURIComponent(url.pathname.slice('/api/history/'.length))
    return readJson(req, 500_000).then(async ({ base, record: proposed }) => {
      if (!base || !proposed || String(base.id || '') !== recordId || String(proposed.id || '') !== recordId) return send(res, 400, { error: 'El servicio solicitado no es válido.' })
      const ticketStore = require('./api/_lib/tickets-http.cjs').storeFor(db, 'db')
      await ticketStore.ensure()
      db.exec('BEGIN IMMEDIATE')
      try {
        const previousState = readState()
        const stored = db.prepare('SELECT data FROM work_history WHERE id = ?').get(recordId)
        const current = stored?.data ? JSON.parse(stored.data) : null
        if (!current) { const error = new Error('El servicio ya no existe.'); error.statusCode = 404; throw error }
        if (!endpointPolicy.recordBaseMatches(current, base, user)) { const error = new Error('Este servicio cambió desde otra sesión. Recargá la página y revisá su versión actual.'); error.statusCode = 409; error.code = 'HISTORY_RECORD_CONFLICT'; throw error }
        const now = new Date().toISOString()
        const next = managedHistoryRecord(current, proposed, user, now, previousState)
        db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(next), recordId)
        const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
        if (agendaRow?.data) {
          const currentAgenda = JSON.parse(agendaRow.data)
          const nextAgenda = synchronizeAgendaHistoryRecord(currentAgenda, current, next)
          if (JSON.stringify(nextAgenda) !== JSON.stringify(currentAgenda)) db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(nextAgenda), 'current')
        }
        writeAudit(user, 'Modificó', 'Servicio / historial', recordId, current, next)
        reconcileRetirementCustomers([current], user)
        await require('./api/_lib/service-completion-effects.cjs').syncServiceEffects(ticketStore, previousState, readState(), { connection: db, user, now }, 'db')
        const revision = currentStateRevision() + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        db.exec('COMMIT')
        return send(res, 200, { ok: true, revision, state: readStateForUser(user) })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }).catch(error => send(res, error.statusCode || 400, { code: error.code, error: error.message || 'No se pudo actualizar el servicio.' }))
  }
  if (req.method === 'POST' && url.pathname === '/api/history/work-continuation') {
    const actor = requireSession(req, res)
    if (!actor) return
    return readJson(req).then(async input => {
      const { continuationCalendar, continueWork } = require('./api/_lib/work-continuation.cjs')
      const holidays = await continuationCalendar(input, actor)
      const current = readState()
      const { state, changed } = await continueWork(current, input, actor, holidays)
      const ticketStore = require('./api/_lib/tickets-http.cjs').storeFor(db, 'db')
      await ticketStore.ensure()
      db.exec('BEGIN IMMEDIATE')
      try {
        if (Number(current.revision) !== currentStateRevision()) throw new Error('La agenda cambió. Volvé a consultar el trabajo.')
        const revision = Number(current.revision) + Number(changed.length > 0)
        if (changed.length) {
          await require('./api/_lib/service-completion-effects.cjs').syncServiceEffects(ticketStore, current, state, { connection: db, user: actor }, 'db')
          for (const row of changed) {
            db.prepare('INSERT INTO work_history (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(String(row.id), JSON.stringify(row))
            writeAudit(actor, 'Vinculó jornada al trabajo original', 'Servicio / historial', String(row.id), current.history.find(old => old.id === row.id)?.serviceJourney || null, row.serviceJourney)
          }
          db.prepare('INSERT OR REPLACE INTO agendas (id, data) VALUES (?, ?)').run('current', JSON.stringify(state.agenda))
          db.prepare('INSERT OR REPLACE INTO preferences(key, value) VALUES (?, ?)').run('state_revision', String(revision))
        }
        db.exec('COMMIT')
        return send(res, 200, { ok: true, revision, state: readStateForUser(actor) })
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message }))
  }
  if (['GET', 'POST'].includes(req.method) && url.pathname === '/api/history/reschedule-assignment') {
    const user = requireSession(req, res)
    if (!user) return
    const { assignmentDetails, setRescheduleAssignment } = require('./api/_lib/reschedule-assignment.cjs')
    const assignmentError = error => send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo gestionar la asignación.' })
    if (req.method === 'GET') {
      try { return send(res, 200, assignmentDetails(readState(), url.searchParams.get('recordId'), user)) }
      catch (error) { return assignmentError(error) }
    }
    return readJson(req).then(input => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const change = setRescheduleAssignment(readState(), input, user)
        let revision = currentStateRevision()
        if (change.before !== change.after) {
          db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(change.after), String(change.after.id))
          writeAudit(user, 'Cambió el responsable de reprogramación', 'Servicio / historial', String(change.after.id), change.before.rescheduleAssignment, change.after.rescheduleAssignment)
          revision += 1
          db.prepare('INSERT OR REPLACE INTO preferences(key, value) VALUES (?, ?)').run('state_revision', String(revision))
        }
        const state = readStateForUser(user, { ...change.state, revision })
        db.exec('COMMIT')
        return send(res, 200, { ok: true, revision, state, assignment: change.assignment })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }).catch(assignmentError)
  }
  if (req.method === 'POST' && url.pathname === '/api/history/work-completion') {
    const user = requireSession(req, res); if (!user) return
    return readJson(req).then(input => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const change = require('./api/_lib/work-completion-management.cjs').manageWorkCompletion(readState(), input, user)
        db.prepare('UPDATE work_history SET data=? WHERE id=?').run(JSON.stringify(change.after), String(change.after.id))
        writeAudit(user, 'Gestionó trabajos pendientes de la visita', 'Servicio / historial', String(change.after.id), change.before.workCompletion, change.after.workCompletion)
        db.prepare('INSERT OR REPLACE INTO preferences(key,value) VALUES (?,?)').run('state_revision', String(currentStateRevision() + 1))
        db.exec('COMMIT'); return send(res, 200, { report: (isGranular(user) ? granularRead.sanitizeService(change.after, user, change.state) : change.after).workCompletion })
      } catch(error) { db.exec('ROLLBACK'); throw error }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo guardar la gestión.' }))
  }
  if (req.method === 'POST' && ['/api/history/category-correction', '/api/history/completion-correction', '/api/history/sale-correction'].includes(url.pathname)) {
    const completing = url.pathname === '/api/history/completion-correction'
    const correctingSale = url.pathname === '/api/history/sale-correction'
    const user = requireSession(req, res)
    if (!user) return
    if (!isGranular(user) && (user.roleCode !== 'administrator' || !userCan(user, 'historyManage'))) return send(res, 403, { error: 'Sólo Administración puede realizar esta corrección.' })
    return readJson(req, 500_000).then(async input => {
      // Load the module before opening the synchronous SQLite transaction.
      const { correctServiceCategory } = await import('./src/domain/history/category-correction.mjs')
      if (correctingSale && input.expectedActorId != null && String(input.expectedActorId) !== String(user.id)) {
        return send(res, 409, { error: 'La sesión cambió. Volvé a abrir la instalación.' })
      }
      const deltaModule = correctingSale && input.responseMode === 'delta-v1' ? await import('./src/domain/shared/state-delta.mjs') : null
      const ticketStore = completing ? require('./api/_lib/tickets-http.cjs').storeFor(db, 'db') : null
      if (ticketStore) await ticketStore.ensure()
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = readState()
        const correction = correctingSale ? require('./api/_lib/installation-sale.cjs').prepareHistorySaleCorrection(current, input, user)
          : completing ? require('./api/_lib/completion-correction.cjs').prepareCompletionCorrection(current, input, user)
          : require('./api/_lib/category-correction.cjs').prepareCategoryCorrection(current, input, user, correctServiceCategory)
        endpointPolicy.assertServiceAccess(user, correction.before, current, { write: true, permission: correctingSale ? 'history.edit' : completing ? 'history.complete' : 'history.category' })
        if (completing) await require('./api/_lib/service-completion-effects.cjs').syncServiceEffects(ticketStore, current, correction.state, { connection: db, user, now: correction.after.completedAt, reportRecordId: correction.before.id }, 'db')
        for (const record of correction.state.history) {
          if (!correctingSale || correction.policyOptions.saleCorrectionIds.includes(String(record.id))) db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(record), String(record.id))
        }
        for (const { before, after } of correction.conversions) {
          db.prepare('DELETE FROM customers WHERE account = ?').run(String(before.account))
          db.prepare('INSERT INTO customers (account, data) VALUES (?, ?) ON CONFLICT(account) DO UPDATE SET data = excluded.data').run(after.account, JSON.stringify(after))
          writeAudit(user, after.kind === 'subscriber' ? 'Restituyó abonado al corregir retiro' : 'Convirtió abonado en cliente por baja', 'Abonado / Cliente', String(after.customerId), before, after)
        }
        if (!correctingSale) for (const review of correction.state.reviews || []) db.prepare('UPDATE reviews SET data = ? WHERE id = ?').run(JSON.stringify(review), String(review.id))
        db.prepare('INSERT OR REPLACE INTO agendas (id, data) VALUES (?, ?)').run('current', JSON.stringify(correction.state.agenda))
        writeAudit(user, correctingSale ? 'Actualizó datos comerciales' : completing ? 'Corrigió resultado técnico' : 'Corrigió categoría', 'Servicio / historial', String(correction.before.id), correction.before, correction.after)
        const revision = currentStateRevision() + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        const response = { ok: true, revision }
        if (deltaModule && input.revision === current.revision) {
          response.delta = deltaModule.stateDelta(readStateForUser(user, current), readStateForUser(user, { ...correction.state, revision }))
        } else response.state = readStateForUser(user)
        db.exec('COMMIT')
        return send(res, 200, response)
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo guardar la corrección.' }))
  }
  if (['GET', 'POST'].includes(req.method) && url.pathname === '/api/collections/manage') {
    const user = requireSession(req, res)
    if (!user) return
    if ((!isGranular(user) && user.roleCode === 'technician') || !userCan(user, 'collectionsManage')) return send(res, 403, { error: 'No tenés permiso para gestionar cobranzas.' })
    if (req.method === 'GET') {
      return import('./src/domain/collections/collections.mjs').then(domain =>
        send(res, 200, endpointPolicy.collectionResponsibleOptions(readState(), url.searchParams.get('recordId'), user, domain))
      ).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo consultar la lista de responsables.' }))
    }
    return readJson(req, 4_100_000).then(async input => {
      const collectionDomain = await import('./src/domain/collections/collections.mjs')
      const { manageCollection, collectionBase } = collectionDomain
      const { prepareCollectionReceiptSync } = require('./api/_lib/collection-receipts.cjs')
      const store = require('./api/_lib/collection-receipt-store.cjs').sqliteCollectionReceiptStore(db)
      if (input.action !== 'assign') store.ensure()
      if (input.action === 'stageReceipt') {
        const { stageReceipt } = require('./api/_lib/collection-receipts.cjs')
        return send(res, 200, await stageReceipt(readState(), input, user, store))
      }
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = readState()
        endpointPolicy.assertCollectionAction(user, current, input, collectionDomain)
        const command = endpointPolicy.collectionInput(current, input, user, collectionBase)
        const now = new Date().toISOString()
        const receipt = input.action === 'assign' ? {} : prepareCollectionReceiptSync(current, command, user, store, now, collectionDomain)
        const correction = manageCollection(current, command, user, now, receipt)
        require('./api/_lib/completed-service-policy.cjs').assertCompletedServices(correction.state, current, { collectionCorrectionIds: correction.recordIds })
        if (receipt.file) store.put(correction.before.id, receipt.file)
        for (const file of receipt.files || []) store.put(correction.before.id, file)
        for (const record of correction.state.history.filter(item => correction.recordIds.includes(String(item.id)))) db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(record), String(record.id))
        if (JSON.stringify(current.agenda) !== JSON.stringify(correction.state.agenda)) db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(correction.state.agenda), 'current')
        writeAudit(user, collectionDomain.collectionAuditAction(input.action), 'Servicio / historial', String(correction.before.id), correction.before, correction.after)
        const revision = currentStateRevision() + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        db.exec('COMMIT')
        return send(res, 200, { ok: true, revision, state: readStateForUser(user) })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo guardar la cobranza.' }))
  }
  const receiptRoute = /^\/api\/collections\/([^/]+)\/receipts\/([^/]+)$/.exec(url.pathname)
  if (receiptRoute) {
    const user = requireSession(req, res)
    if (!user) return
    return require('./api/_lib/collection-receipts.cjs').handleCollectionReceipt({
      req, res, user, state: readState(),
      recordId: decodeURIComponent(receiptRoute[1]), receiptId: decodeURIComponent(receiptRoute[2]),
      store: require('./api/_lib/collection-receipt-store.cjs').sqliteCollectionReceiptStore(db)
    }).catch(error => send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo consultar el comprobante.' }))
  }
  if(['/api/registration/public','/api/registration/forms','/api/sales/bookings'].includes(url.pathname)) {
    const publicRequest=url.pathname.endsWith('/public'),user=publicRequest?null:requireSession(req,res)
    if(!publicRequest&&!user)return
    const http=require('./api/_lib/native-registration-http.cjs')
    try{http.headers(req,res)}catch(error){return send(res,error.statusCode||500,http.errorBody(error))}
    return (req.method==='POST'?readJson(req,40000):Promise.resolve({})).then(input=>require(url.pathname==='/api/sales/bookings'?'./api/_lib/sales-booking.cjs':'./api/_lib/native-registration.cjs').handle({connection:db,kind:'db',user,method:req.method,input,query:Object.fromEntries(url.searchParams),publicRequest,ip:req.socket.remoteAddress,formState:{
      load:async()=>readState(),
      save:async(_connection,current,next,event)=>{
        const previous=new Map(current.history.map(r=>[String(r.id),JSON.stringify(r)]))
        for(const record of next.history)if(previous.get(String(record.id))!==JSON.stringify(record))db.prepare('INSERT INTO work_history (id,data) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(String(record.id),JSON.stringify(record))
        db.prepare('UPDATE agendas SET data=? WHERE id=?').run(JSON.stringify(next.agenda),'current')
        db.prepare('INSERT OR REPLACE INTO preferences (key,value) VALUES (?,?)').run('state_revision',String(currentStateRevision()+1))
        writeAudit(user||{id:'public-form',name:'Formulario del cliente'},event.action,'Formulario de alta',event.id,{}, {version:event.version})
      }
    }})).then(result=>send(res,200,result)).catch(error=>send(res,error.statusCode||500,http.errorBody(error)))
  }
  if (req.method === 'POST' && url.pathname === '/api/cctv/requirement') {
    const user = requireSession(req, res)
    if (!user) return
    return readJson(req, 20_000).then(input => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const { before, after, auditFields, auditAction } = require('./api/_lib/cctv-account-edit.cjs').applyCctvAccountEdit(readState(), input, user)
        if (before !== after) {
          db.prepare('UPDATE customers SET data = ? WHERE account = ?').run(JSON.stringify(after), before.account)
          writeAudit(user, auditAction, 'Abonado / Cliente', String(before.customerId), auditFields(before), auditFields(after))
          db.prepare('DELETE FROM preferences WHERE key = ?').run(CUSTOMER_IMPORT_BACKUP_KEY)
          db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(currentStateRevision() + 1))
        }
        const customer = require('./api/_lib/cctv-access.cjs').presentCctvCustomer(after, user)
        const state = readStateForUser(user)
        db.exec('COMMIT')
        return { ok: true, customer, revision: state.revision, state }
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }).then(result => send(res, 200, result)).catch(error => {
      const failure = require('./api/_lib/cctv-http.cjs').cctvError(error)
      return send(res, failure.status, failure.body)
    })
  }
  if (url.pathname === '/api/products' || url.pathname === '/api/products/photo') {
    const user = requireSession(req, res)
    if (!user) return
    const { productRequest, productError, photoHeaders } = require('./api/_lib/product-http.cjs')
    const body = req.method === 'POST' ? readJson(req, 4_300_000).catch(error => {
      if (error.message === 'Solicitud demasiado grande.') error.statusCode = 413
      else if (error.message === 'Datos inválidos.') error.statusCode = 400
      throw error
    }) : Promise.resolve(undefined)
    return body.then(input => productRequest({ connection: db, kind: 'db', method: req.method, route: url.pathname.slice(4), user, query: Object.fromEntries(url.searchParams), input })).then(result => {
      if (result.file) { res.writeHead(200, photoHeaders(result.file)); return res.end(result.file.data) }
      return send(res, 200, result.body)
    }).catch(error => { const failure = productError(error); return send(res, failure.status, failure.body) })
  }
  if (url.pathname === '/api/inventory') {
    const user = requireSession(req, res)
    if (!user) return
    res.setHeader('Cache-Control', 'private, no-store')
    const { inventoryRequest } = require('./api/_lib/inventory.cjs')
    const readNoticeState = ids => require('./api/_lib/material-notice-agenda.cjs').readMaterialNoticeAgenda(db, 'db', ids)
    if (req.method === 'GET' && url.searchParams.get('notice') === '1' && url.searchParams.get('materials') === '1') {
      const { combinedMaterialNotices } = require('./api/_lib/inventory-notices.cjs')
      return combinedMaterialNotices({ connection: db, kind: 'db', user, readState: readNoticeState })
        .then(result => send(res, 200, result))
        .catch(() => send(res, 500, { error: 'No se pudieron consultar los avisos de materiales.' }))
    }
    const body = req.method === 'POST' ? readJson(req, 240_000).catch(error => {
      error.statusCode = error.message === 'Solicitud demasiado grande.' ? 413 : 400
      throw error
    }) : Promise.resolve()
    return body.then(input => inventoryRequest({ connection: db, kind: 'db', method: req.method, user, readState, readNoticeState, input,
      serviceId: url.searchParams.get('service') || undefined, notice: url.searchParams.get('notice') === '1',
      beforeAt: url.searchParams.get('beforeAt'), beforeId: url.searchParams.get('beforeId'), view: url.searchParams.get('view') || undefined, installedFor: url.searchParams.get('installedFor') || undefined, installedId: url.searchParams.get('id') || undefined }))
      .then(result => send(res, 200, result))
      .catch(error => send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo gestionar el inventario.' }))
  }
  if (url.pathname === '/api/material-orders') {
    const user = requireSession(req, res)
    if (!user) return
    res.setHeader('Cache-Control', 'private, no-store')
    const { materialOrdersRequest } = require('./api/_lib/material-orders.cjs')
    const input = req.method === 'POST' ? readJson(req, 240_000).catch(error => {
      error.statusCode = error.message === 'Solicitud demasiado grande.' ? 413 : 400
      throw error
    }) : Promise.resolve()
    return input.then(body => materialOrdersRequest({ connection: db, kind: 'db', method: req.method, user, readState, input: body,
      readNoticeState: () => require('./api/_lib/material-notice-agenda.cjs').readMaterialNoticeAgenda(db, 'db'),
      service: url.searchParams.get('service'), notice: url.searchParams.get('notice') === '1', availability: url.searchParams.get('availability') === '1' })).then(result => send(res, 200, result))
      .catch(error => send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudo gestionar el pedido de materiales.' }))
  }
  if (url.pathname === '/api/budgets' || url.pathname.startsWith('/api/budgets/')) {
    const user = requireSession(req, res)
    if (!user) return
    const { budgetRequest, budgetError, attachmentHeaders } = require('./api/_lib/budgets-http.cjs')
    res.setHeader('Cache-Control', 'private, no-store')
    const body = req.method === 'POST' ? readJson(req, 4_300_000).catch(error => {
      if (error.message === 'Solicitud demasiado grande.') error.statusCode = 413
      if (error.message === 'Datos inválidos.') error.statusCode = 400
      throw error
    }) : Promise.resolve({})
    const state = options => require('./api/_lib/budget-directory.cjs').readBudgetDirectory(db, 'db', user, options, readState)
    return body.then(input => budgetRequest({ connection: db, kind: 'db', user, state, method: req.method, route: url.pathname.slice(4), query: Object.fromEntries(url.searchParams), input })).then(result => {
      if (result.file) { res.writeHead(200, attachmentHeaders(result.file)); return res.end(result.file.data) }
      return send(res, 200, result.body)
    }).catch(error => { const failure = budgetError(error); return send(res, failure.status, failure.body) })
  }
  if (url.pathname === '/api/cctv' || url.pathname === '/api/cctv/attachments') {
    const user = requireSession(req, res)
    if (!user) return
    const { cctvRequest, cctvError, attachmentHeaders } = require('./api/_lib/cctv-http.cjs')
    const input = req.method === 'POST' ? readJson(req, 4_300_000).catch(error => {
      if (error.message === 'Solicitud demasiado grande.') error.statusCode = 413
      else if (error.message === 'Datos inválidos.') error.statusCode = 400
      throw error
    }) : Promise.resolve({})
    return input.then(input => cctvRequest({ connection: db, kind: 'db', user, state: readState(), method: req.method, route: url.pathname.replace(/^\/api/, ''), query: Object.fromEntries(url.searchParams), input })).then(result => {
      if (result.file) { res.writeHead(200, attachmentHeaders(result.file)); return res.end(result.file.data) }
      return send(res, 200, result.body)
    }).catch(error => { const failure = cctvError(error); return send(res, failure.status, failure.body) })
  }
  if (url.pathname === '/api/tickets' || url.pathname.startsWith('/api/tickets/')) {
    const user = requireSession(req, res)
    if (!user) return
    const { ticketRequest, ticketError, attachmentHeaders } = require('./api/_lib/tickets-http.cjs')
    return (req.method === 'GET' ? Promise.resolve({}) : readJson(req, 4_000_000)).then(input => ticketRequest({ connection: db, kind: 'db', user, state: readState, method: req.method, route: url.pathname.replace(/^\/api/, ''), query: Object.fromEntries(url.searchParams), input, formState: {
      load: async () => readState(),
      save: async (_connection,current,next,before,after) => {
        const previousRecords = new Map(current.history.map(record => [String(record.id), JSON.stringify(record)]))
        for (const record of next.history) {
          if (previousRecords.get(String(record.id)) !== JSON.stringify(record)) db.prepare('UPDATE work_history SET data=? WHERE id=?').run(JSON.stringify(record),String(record.id))
        }
        db.prepare('UPDATE agendas SET data=? WHERE id=?').run(JSON.stringify(next.agenda),'current')
        writeAudit(user,'Aplicó formulario de alta','Servicio / historial',String(after.id),before,after)
        db.prepare('INSERT OR REPLACE INTO preferences (key,value) VALUES (?,?)').run('state_revision',String(currentStateRevision()+1))
      }
    } })).then(result => {
      if (result.file) { res.writeHead(200, attachmentHeaders(result.file)); return res.end(result.file.data) }
      return send(res, 200, result.body)
    }).catch(error => { const failure = ticketError(error); return send(res, failure.status, failure.body) })
  }
  if (['GET', 'POST'].includes(req.method) && url.pathname === '/api/followups') { if (!requireSession(req, res)) return; return send(res, 410, { error: 'Los seguimientos se gestionan desde Tickets. Actualizá la plataforma.' }) }
  if (['GET','POST'].includes(req.method) && url.pathname === '/api/customers/experience-mail') {
    const user=requireSession(req,res);if(!user)return
    ;(req.method==='POST'?readJson(req,10000):Promise.resolve({})).then(async input=>{
      return send(res,200,await require('./api/_lib/installation-experience-http.cjs').experienceRequest({connection:db,kind:'db',state:readState(),user,method:req.method,input,query:Object.fromEntries(url.searchParams)}))
    }).catch(error=>send(res,error.statusCode||500,{error:error.statusCode?error.message:'No se pudo consultar el correo de experiencia.'}))
    return
  }
  if (url.pathname === '/api/customers/alarm-zone-profile') {
    const user = requireSession(req, res)
    if (!user) return
    const { accountAlarmZonesRequest } = require('./api/_lib/account-alarm-zones.cjs')
    res.setHeader('Cache-Control', 'private, no-store')
    const input = req.method === 'POST' ? readJson(req, 150_000) : Promise.resolve(Object.fromEntries(url.searchParams))
    return input.then(data => accountAlarmZonesRequest({ connection: db, kind: 'db', user, state: readState, method: req.method, input: data }))
      .then(result => send(res, 200, result))
      .catch(error => send(res, error.statusCode || 500, { error: error.statusCode ? error.message : 'No se pudieron gestionar las zonas del abonado.' }))
  }
  if (['GET','POST'].includes(req.method) && url.pathname === '/api/customers/alarm-zones') {
    const user = requireSession(req, res)
    if (!user) return
    const zones = require('./api/_lib/alarm-zones-policy.cjs')
    if (req.method === 'GET') {
      try { return send(res, 200, { reports: zones.reportsFor(readState(), Object.fromEntries(url.searchParams), user).map(zones.present) }) }
      catch (error) { return send(res, error.statusCode || 400, { error: error.message }) }
    }
    return readJson(req, 20_000).then(input => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const change = zones.confirmLoaded(readState(), input, user)
        if (change.before !== change.after) {
          db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(change.after), String(change.before.id))
          writeAudit(user, 'Confirmó zonas cargadas en SoftGuard', 'Servicio / historial', String(change.before.id), change.before, change.after)
          db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(currentStateRevision() + 1))
        }
        db.exec('COMMIT')
        return send(res, 200, { report: zones.present(change.after) })
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message }))
  }
  if (req.method === 'POST' && url.pathname === '/api/customers/softguard-retirement') {
    const user = requireSession(req, res)
    if (!user) return
    return readJson(req, 20_000).then(input => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = readState()
        require('./api/_lib/softguard-retirement-policy.cjs').assertSoftguardRetirementAccess(current, input, user)
        const resolution = require('./api/_lib/softguard-retirement.cjs').resolveSoftguardRetirement(current, input, user)
        db.prepare('UPDATE customers SET data = ? WHERE account = ?').run(JSON.stringify(resolution.after), String(resolution.before.account))
        writeAudit(user, 'Registró baja realizada en SoftGuard', 'Abonado / Cliente', String(resolution.before.customerId), resolution.before, resolution.after)
        const revision = currentStateRevision() + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        db.exec('COMMIT')
        return send(res, 200, { ok: true, revision })
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo registrar la baja en SoftGuard.' }))
  }
  if (req.method === 'POST' && url.pathname === '/api/customers/subscription-correction') {
    const user = requireSession(req, res)
    if (!user) return
    if ((!isGranular(user) && user.roleCode === 'technician') || !userCan(user, 'accountsEdit')) return send(res, 403, { error: 'No tenés permiso para corregir datos del abono.' })
    return readJson(req, 500_000).then(async input => {
      const { correctSubscription, subscriptionCorrectionBase } = await import('./src/domain/customers/subscription-correction.mjs')
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = readState()
        const correction = correctSubscription(current, endpointPolicy.subscriptionInput(current, input, user, subscriptionCorrectionBase), user)
        endpointPolicy.assertServiceAccess(user, correction.before, current, { write: true, permission: 'subscriptions.correct' })
        require('./api/_lib/completed-service-policy.cjs').assertCompletedServices(correction.state, current, { subscriptionCorrectionId: correction.before.id })
        db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(correction.after), String(correction.before.id))
        if (JSON.stringify(current.agenda) !== JSON.stringify(correction.state.agenda)) db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(correction.state.agenda), 'current')
        writeAudit(user, 'Corrigió datos del abono', 'Servicio / historial', String(correction.before.id), correction.before, correction.after)
        const revision = currentStateRevision() + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        db.exec('COMMIT')
        return send(res, 200, { ok: true, revision, state: readStateForUser(user) })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo corregir el abono.' }))
  }
  if (['GET', 'POST', 'DELETE'].includes(req.method) && url.pathname === '/api/customers/import') {
    const user = requireSession(req, res)
    if (!user) return
    return handleCustomerImport(req, res, user)
  }
  if (req.method === 'GET' && url.pathname === '/api/weather') {
    const user = requireSession(req, res)
    if (!user) return
    return fetchWeather().then(weather => send(res, 200, weather))
  }
  if (req.method === 'GET' && url.pathname === '/api/holidays') {
    const user = requireSession(req, res)
    if (!user) return
    const year = validHolidayYear(url.searchParams.get('year'))
    if (!year) return send(res, 400, { error: 'El año solicitado no es válido.' })
    return fetchNationalHolidays(year)
      .then(holidays => send(res, 200, { year, holidays }))
      .catch(error => send(res, 503, { error: error.message }))
  }
  if (req.method === 'GET' && url.pathname === '/api/audit') {
    const user = requireSession(req, res)
    if (!user) return
    if (!isGranular(user) && user.roleCode !== 'administrator') return send(res, 403, { error: 'La auditoría es exclusiva del rol Administrador.' })
    const requestedLimit = Number(url.searchParams.get('limit')) || AUDIT_LOG_LIMIT
    const limit = Math.min(Math.max(requestedLimit, 1), AUDIT_LOG_LIMIT)
    return send(res, 200, { records: isGranular(user) ? granularRead.sanitizeAudit(recentAuditRows(limit), user) : recentAuditRows(limit) })
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/audit/')) {
    const user = requireSession(req, res)
    if (!user) return
    if (!isGranular(user) && user.roleCode !== 'administrator') return send(res, 403, { error: 'La auditoría es exclusiva del rol Administrador.' })
    const record = auditRow(decodeURIComponent(url.pathname.slice('/api/audit/'.length)))
    return record ? send(res, 200, { record: isGranular(user) ? granularRead.sanitizeAudit(record, user) : record }) : send(res, 404, { error: 'El registro de auditoría no existe.' })
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/vehicle-control/photo/')) {
    const user = requireSession(req, res)
    if (!user) return
    const recordId = decodeURIComponent(url.pathname.slice('/api/vehicle-control/photo/'.length))
    const photo = db.prepare('SELECT mime_type, photo_data FROM vehicle_control_photos WHERE record_id = ?').get(recordId)
    const record = rows('work_history').find(item => String(item.id) === String(recordId))
    if (!photo || !record) return send(res, 404, { error: 'La foto no existe.' })
    const allowed = isGranular(user) ? granularRead.serviceReadable(record, user, readState()) : isOperator(user) || user.roleCode === 'administrator' || (user.roleCode !== 'supervisor' && userCan(user, 'history')) || record.technicianIds?.some(id => String(id) === String(user.id))
    if (!allowed) return send(res, 403, { error: 'No tenés permiso para ver esta foto.' })
    res.writeHead(200, { 'Content-Type': photo.mime_type, 'Content-Length': photo.photo_data.length, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
    return res.end(photo.photo_data)
  }
  if (url.pathname.startsWith('/api/attachments/')) {
    const user = requireSession(req, res)
    if (!user) return
    const handle = async () => {
      const parts = url.pathname.split('/').slice(3).map(decodeURIComponent)
      if (parts.length < 2 || parts.length > 3) throw Object.assign(new Error('Ruta de adjuntos inválida.'), { statusCode: 400 })
      const [scope, entityId, attachmentId] = parts
      let entity
      if (scope === 'service') {
        const row = db.prepare('SELECT data FROM work_history WHERE id=?').get(entityId)
        entity = row && JSON.parse(row.data)
        if (entity && user.roleCode === 'supervisor') entity = { ...entity, supervisorVisible: readStateForUser(user).history.some(record => String(record.id) === entityId) }
      } else if (scope === 'vehicle') {
        const raw = db.prepare('SELECT value FROM preferences WHERE key=?').get('vehicles')?.value
        entity = (JSON.parse(raw || '[]')).find(vehicle => String(vehicle.id) === entityId)
      }
      return require('./api/_lib/attachments.cjs').handleAttachments({ req, res, body: req.method === 'POST' ? await readJson(req, 4_100_000) : null, user, scope, entityId, attachmentId, entity, state: isGranular(user) ? readState() : undefined, store: require('./api/_lib/attachment-store.cjs').sqliteAttachmentStore(db) })
    }
    return handle().catch(error => send(res, error.statusCode || 400, { error: error.message }))
  }
  if (['GET', 'POST', 'DELETE'].includes(req.method) && url.pathname.startsWith('/api/service-photo/')) {
    const user = requireSession(req, res)
    if (!user) return
    const recordId = decodeURIComponent(url.pathname.slice('/api/service-photo/'.length))
    const record = rows('work_history').find(item => String(item.id) === String(recordId))
    if (!record || record.vehicleControl) return send(res, 404, { error: 'El servicio no existe.' })
    const accessState = isGranular(user) ? readState() : null
    if (isGranular(user) && req.method === 'GET') {
      try { endpointPolicy.assertLegacyPhoto(user, record, accessState, 'GET') } catch (error) { return send(res, error.statusCode || 403, { error: error.message }) }
    }
    if (req.method === 'GET') {
      const allowed = isGranular(user) ? granularRead.serviceReadable(record, user, accessState) : user.roleCode === 'supervisor'
        ? readStateForUser(user).history.some(item => String(item.id) === String(recordId))
        : user.roleCode !== 'technician' || record.technicianIds?.some(id => String(id) === String(user.id))
      if (!allowed) return send(res, 403, { error: 'No tenés permiso para ver esta foto.' })
      const photo = db.prepare('SELECT mime_type, photo_data, uploaded_by_id FROM service_photos WHERE record_id = ?').get(recordId)
      if (!photo) return send(res, 404, { error: 'La foto no existe.' })
      if (url.searchParams.get('metadata') === '1') return send(res, 200, { exists: true, uploadedBy: photo.uploaded_by_id || null, canDelete: isGranular(user) ? granularRead.serviceWritable(record, user, accessState) && (canPermission(user, 'service.documents.deleteAny') || canPermission(user, 'service.documents.deleteOwn') && String(photo.uploaded_by_id) === String(user.id)) : !['technician', 'supervisor', 'operator'].includes(user.roleCode) })
      res.writeHead(200, { 'Content-Type': photo.mime_type, 'Content-Length': photo.photo_data.length, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
      return res.end(photo.photo_data)
    }
    if (!isGranular(user) && (user.roleCode === 'technician' || user.roleCode === 'supervisor')) return send(res, 403, { error: 'Sólo Administración y usuarios pueden modificar la foto del servicio.' })
    const mutate = action => {
      db.exec('BEGIN IMMEDIATE')
      try {
        if (isGranular(user)) {
          const state = readState(), current = state.history.find(row => String(row.id) === String(recordId))
          endpointPolicy.assertServiceAccess(user, current, state, { write: true })
          const existing = db.prepare('SELECT uploaded_by_id FROM service_photos WHERE record_id = ?').get(recordId)
          if (req.method === 'POST') endpointPolicy.assertLegacyPhoto(user, current, state, 'POST')
          else granularWrite.requireAny(user, ['service.documents.deleteOwn', 'service.documents.deleteAny'])
          if (existing) endpointPolicy.assertLegacyPhoto(user, current, state, 'DELETE', existing.uploaded_by_id)
        }
        action()
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }
    if (req.method === 'DELETE') {
      try { mutate(() => db.prepare('DELETE FROM service_photos WHERE record_id = ?').run(recordId)); return send(res, 200, { ok: true }) }
      catch (error) { return send(res, error.statusCode || 400, { error: error.message }) }
    }
    return readJson(req, 2_000_000).then(({ photo }) => {
      const match = String(photo || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/=]+)$/i)
      const data = match ? Buffer.from(match[2], 'base64') : null
      if (!data?.length || data.length > 1_000_000) return send(res, 400, { error: 'Seleccioná una foto válida de hasta 1 MB.' })
      const createdAt = new Date().toISOString()
      mutate(() => db.prepare('INSERT OR REPLACE INTO service_photos (record_id, mime_type, photo_data, created_at, uploaded_by_id, uploaded_by_name) VALUES (?, ?, ?, ?, ?, ?)').run(recordId, match[1].toLowerCase(), data, createdAt, String(user.id), user.name || user.email || ''))
      return send(res, 200, { ok: true, url: `/api/service-photo/${encodeURIComponent(recordId)}`, createdAt })
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo guardar la foto.' }))
  }
  if (['GET', 'POST'].includes(req.method) && url.pathname.startsWith('/api/vehicle-insurance/')) {
    const user = requireSession(req, res)
    if (!user) return
    const vehicleId = decodeURIComponent(url.pathname.slice('/api/vehicle-insurance/'.length))
    if (req.method === 'GET') {
      if (!(readState().vehicles || []).some(vehicle => String(vehicle.id) === String(vehicleId))) return send(res, 404, { error: 'El vehículo no existe.' })
      if (isGranular(user) && !granularRead.vehicleReadable(readState().vehicles.find(vehicle => String(vehicle.id) === String(vehicleId)), user, readState())) return send(res, 403, { error: 'El vehículo no está incluido en tu alcance.' })
      if (!isGranular(user) && !canPerformTechnicalServices(user) && !userCan(user, 'vehicles')) return send(res, 403, { error: 'No tenés permiso para descargar este seguro.' })
      const document = db.prepare('SELECT file_name, pdf_data FROM vehicle_insurance_documents WHERE vehicle_id = ?').get(vehicleId)
      if (!document) return send(res, 404, { error: 'El seguro no está cargado.' })
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${String(document.file_name || 'seguro.pdf').replace(/["\r\n]/g, '')}"`, 'Content-Length': document.pdf_data.length, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
      return res.end(document.pdf_data)
    }
    if (!isGranular(user) && user.roleCode !== 'administrator') return send(res, 403, { error: 'Solamente un administrador puede cargar seguros.' })
    return readJson(req, 11_000_000).then(({ fileName, pdf, vehicle: incomingVehicle, insuranceExpiresOn, revision: incomingRevision }) => {
      const match = String(pdf || '').match(/^data:application\/pdf;base64,([a-z0-9+/=]+)$/i)
      const data = match ? Buffer.from(match[1], 'base64') : null
      if (!data?.length || data.length > 3_000_000 || data.subarray(0, 5).toString() !== '%PDF-') return send(res, 400, { error: 'Seleccioná un PDF válido de hasta 3 MB.' })
      const safeName = String(fileName || 'seguro.pdf').trim().slice(0, 180)
      const uploadedAt = new Date().toISOString()
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = readState()
        const currentRevision = currentStateRevision()
        if (incomingRevision != null && Number(incomingRevision) !== currentRevision) {
          const error = new Error('Los datos cambiaron en otra sesión. Recargá la página antes de volver a cargar el seguro.')
          error.statusCode = 409
          throw error
        }
        const previousVehicle = current.vehicles.find(vehicle => String(vehicle.id) === String(vehicleId))
        const submittedVehicle = incomingVehicle && typeof incomingVehicle === 'object' ? incomingVehicle : previousVehicle
        if (!submittedVehicle || String(submittedVehicle.id) !== String(vehicleId)) {
          const error = new Error('El vehículo no existe o sus datos no coinciden.')
          error.statusCode = 404
          throw error
        }
        const expiresOn = String(insuranceExpiresOn || submittedVehicle.insuranceExpiresOn || '')
        if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) throw new Error('Indicá una fecha de vencimiento válida para el seguro.')
        const documentUrl = `/api/vehicle-insurance/${encodeURIComponent(vehicleId)}`
        const nextVehicle = { ...previousVehicle, ...submittedVehicle, id: vehicleId, insuranceExpiresOn: expiresOn, insuranceFileName: safeName, insuranceUploadedAt: uploadedAt, insuranceDocumentUrl: documentUrl }
        if (isGranular(user)) granularWrite.assertCatalogChange('vehicles', previousVehicle, nextVehicle, user)
        const nextVehicles = previousVehicle
          ? current.vehicles.map(vehicle => String(vehicle.id) === String(vehicleId) ? nextVehicle : vehicle)
          : [...current.vehicles, nextVehicle]
        validateState({ ...current, vehicles: nextVehicles }, current)
        db.prepare('INSERT OR REPLACE INTO vehicle_insurance_documents (vehicle_id, file_name, pdf_data, uploaded_at) VALUES (?, ?, ?, ?)').run(vehicleId, safeName, data, uploadedAt)
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('vehicles', JSON.stringify(nextVehicles))
        writeAudit(user, 'Cargó seguro', 'Vehículo', vehicleId, previousVehicle || null, nextVehicle)
        const revision = currentRevision + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        db.exec('COMMIT')
        return send(res, 200, { vehicle: isGranular(user) ? granularRead.sanitizeVehicle(nextVehicle, user) : nextVehicle, revision, fileName: safeName, uploadedAt, documentUrl })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo cargar el seguro.' }))
  }
  if (req.method === 'POST' && ['/api/technician/advance-request', '/api/admin/advance-request/approve', '/api/admin/advance-request/deny'].includes(url.pathname)) {
    const user = requireSession(req, res)
    if (!user) return
    const decision = url.pathname.endsWith('/approve') ? 'approved' : url.pathname.endsWith('/deny') ? 'denied' : ''
    if (decision && user.roleCode !== 'administrator') return send(res, 403, { error: 'Esta decisión es exclusiva del rol Administrador.' })
    if (!decision && !canPerformTechnicalServices(user)) return send(res, 403, { error: 'La cuenta no está habilitada para realizar servicios técnicos.' })
    return readJson(req).then(({ recordId }) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const previousRow = db.prepare('SELECT data FROM work_history WHERE id = ?').get(String(recordId || ''))
        const previous = previousRow?.data ? JSON.parse(previousRow.data) : null
        if (!decision) endpointPolicy.assertTechnicalAction(user, previous, isGranular(user) ? readState() : undefined, 'advance')
        const next = decision ? resolveServiceAdvance(previous, user, decision) : startServiceEarly(previous, user)
        if (next === previous) {
          db.exec('COMMIT')
          return send(res, 200, { record: isGranular(user) ? granularRead.sanitizeService(previous, user) : technicianSafeRecord(previous, user), revision: currentStateRevision() })
        }
        db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(next), String(next.id))
        const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
        if (agendaRow?.data) {
          const nextAgenda = synchronizeAgendaAdvance(JSON.parse(agendaRow.data), next)
          db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(nextAgenda), 'current')
        }
        const action = decision ? (decision === 'approved' ? 'Aprobó adelanto de servicio' : 'Denegó adelanto de servicio') : 'Adelantó e inició servicio'
        writeAudit(user, action, 'Servicio / historial', String(next.id), previous, next)
        const revision = currentStateRevision() + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        db.exec('COMMIT')
        return send(res, 200, { record: isGranular(user) ? granularRead.sanitizeService(next, user) : user.roleCode === 'technician' ? technicianSafeRecord(next, user) : next, revision })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo procesar la solicitud de adelanto.' }))
  }
  if (req.method === 'POST' && url.pathname === '/api/technician/start') {
    const user = requireSession(req, res)
    if (!user) return
    if (!canPerformTechnicalServices(user)) return send(res, 403, { error: 'La cuenta no está habilitada para realizar servicios técnicos.' })
    return readJson(req).then(({ recordId }) => {
      db.exec('BEGIN IMMEDIATE')
      try {
        const previousRow = db.prepare('SELECT data FROM work_history WHERE id = ?').get(String(recordId || ''))
        const previous = previousRow?.data ? JSON.parse(previousRow.data) : null
        endpointPolicy.assertTechnicalAction(user, previous, readState(), 'start')
        const next = startTechnicianServiceRecord(previous, user)
        if (next === previous) {
          db.exec('COMMIT')
          return send(res, 200, { record: isGranular(user) ? granularRead.sanitizeService(previous, user) : technicianSafeRecord(previous, user), revision: currentStateRevision() })
        }
        db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(next), String(next.id))
        writeAudit(user, 'Inició servicio técnico', 'Servicio / historial', String(next.id), previous, next)
        const revision = currentStateRevision() + 1
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(revision))
        db.exec('COMMIT')
        return send(res, 200, { record: isGranular(user) ? granularRead.sanitizeService(next, user) : technicianSafeRecord(next, user), revision })
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo iniciar el servicio.' }))
  }
  if (req.method === 'POST' && url.pathname === '/api/technician/status') {
    const user = requireSession(req, res)
    if (!user) return
    if (!canPerformTechnicalServices(user)) return send(res, 403, { error: 'La cuenta no está habilitada para realizar servicios técnicos.' })
    return readJson(req, 1_600_000).then(async ({ recordId, type, observation, vehicleMileage, vehiclePhoto, followup, ticketResolution, alarmZones, workResults, visit }) => {
      const ticketStore = require('./api/_lib/tickets-http.cjs').storeFor(db, 'db')
      await ticketStore.ensure()
      const priorState = readState()
      const record = rows('work_history').find(item => item.id === recordId)
      const allowed = ['Completado', 'Avance registrado', 'Cancelado', 'Reprogramación solicitada']
      if (!record) return send(res, 404, { error: 'El servicio no existe.' })
      const assigned = record.technicianIds?.some(id => String(id) === String(user.id))
      require('./api/_lib/service-confirmation.cjs').assertServiceConfirmed(record)
      if (!assigned) return send(res, 403, { error: 'El servicio no está asignado al técnico autenticado.' })
      require('./api/_lib/technician-service-start.cjs').assertAdvanceNotPending(record)
        if (!allowed.includes(type)) return send(res, 400, { error: 'No se puede actualizar este servicio.' })
        if (record.vehicleControl && type !== 'Completado') return send(res, 400, { error: 'El control vehicular debe completarse con foto y kilometraje; no admite cancelación ni reprogramación.' })
        const technicianDayRecords = record.vehicleControl
          ? rows('work_history').filter(item => String(item.date || '') === String(record.date || '') && item.technicianIds?.some(id => String(id) === String(user.id)))
          : []
        if (record.vehicleControl && !vehicleControlIsOpen(record, Date.now(), technicianDayRecords)) return send(res, 409, { error: `El control vehicular se habilita el ${vehicleControlWindowLabel(record)}.` })
        require('./api/_lib/technician-report-visit.cjs').assertReportVisit(record, visit)
        if (record.technicalStatus) {
          if ((record.technicalStatus === type || type === 'Completado' && record.workCompletion) && String(record.technicalReportedById) === String(user.id)) return send(res, 200, { record: technicianSafeRecord(record, user) })
          return send(res, 409, { error: 'Este servicio ya fue informado desde otra sesión.' })
        }
      endpointPolicy.assertTechnicalAction(user, record, priorState, type)
      require('./api/_lib/service-journeys.cjs').assertJourneyReport(record, type, readState().history)
      const completingVehicleControl = Boolean(record.vehicleControl && type === 'Completado')
      let vehicleChange = null
      if (completingVehicleControl) {
        const mileage = Number(vehicleMileage)
        const photoMatch = String(vehiclePhoto || '').match(/^data:(image\/(?:jpeg|png|webp));base64,([a-z0-9+/=]+)$/i)
        const photoBuffer = photoMatch ? Buffer.from(photoMatch[2], 'base64') : null
        if (!Number.isInteger(mileage) || mileage < 1 || mileage > 99999999) return send(res, 400, { error: 'Ingresá un kilometraje válido.' })
        if (!photoBuffer?.length || photoBuffer.length > 1_000_000) return send(res, 400, { error: 'Cargá una foto válida del interior del vehículo.' })
        const stored = db.prepare('SELECT value FROM preferences WHERE key = ?').get('vehicles')
        let vehicles
        try { vehicles = JSON.parse(stored?.value || '[]') } catch { vehicles = [] }
        const vehicleIndex = vehicles.findIndex(vehicle => String(vehicle.id) === String(record.vehicleId))
        if (vehicleIndex < 0) return send(res, 409, { error: 'El vehículo asignado ya no existe.' })
        const previousVehicle = vehicles[vehicleIndex]
        const currentMileage = Number(previousVehicle.mileage || 0)
        if (mileage <= currentMileage) return send(res, 409, { error: `El kilometraje debe ser superior a ${currentMileage.toLocaleString('es-AR')} km.`, code: 'VEHICLE_MILEAGE_CONFLICT', currentMileage })
        const nextVehicle = { ...previousVehicle, mileage, mileageUpdatedAt: new Date().toISOString(), mileageUpdatedById: user.id, mileageUpdatedByName: user.name || user.email || 'Técnico' }
        vehicles[vehicleIndex] = nextVehicle
        vehicleChange = { vehicles, before: previousVehicle, after: nextVehicle, mileage, mimeType: photoMatch[1].toLowerCase(), photoBuffer }
      } else if (!String(observation || '').trim()) return send(res, 400, { error: 'La observación es obligatoria para informar el servicio.' })
      if (['Completado', 'Avance registrado'].includes(type) && !record.vehicleControl) {
        assertTechnicianServiceStarted(record)
        assertServiceCanBeCompleted(record)
      }
      const now = new Date().toISOString()
      const updated = { ...record, technicalStatus: type, technicalObservation: String(observation || '').trim() || (completingVehicleControl ? 'Control semanal del vehículo informado.' : ''), technicalReportedAt: now, technicalReportedById: user.id, technicalReportedByName: user.name || user.email || 'Técnico', completedAt: type === 'Completado' ? now : record.completedAt, status: ['Completado', 'Avance registrado', 'Cancelado'].includes(type) ? type : 'Requiere revisión', technicianRequest: ['Completado', 'Avance registrado', 'Cancelado'].includes(type) ? '' : type, ...(vehicleChange ? { vehicleMileage: vehicleChange.mileage, vehiclePhotoUrl: `/api/vehicle-control/photo/${encodeURIComponent(String(record.id))}`, vehicleControlReportedAt: now } : {}) }
      if (type === 'Completado') require('./api/_lib/work-completion.cjs').applyResults(record, updated, workResults, user, now)
      if (type === 'Completado') Object.assign(updated, completionContacts(priorState)(updated, record))
      Object.assign(updated, require('./api/_lib/alarm-zones.cjs').reportZones(updated, type === 'Completado' && updated.status !== 'Completado' ? 'Avance registrado' : type, alarmZones, user, now))
      if (followup != null) updated.followup = require('./api/_lib/followups.cjs').createFollowup(record, followup, user, readState(), now)
      if (updated.workCompletion?.items.some(item => item.status === 'pending') && ticketResolution?.resolved) throw new Error('El reclamo no puede resolverse mientras haya trabajos pendientes.')
      if (ticketResolution != null) updated.ticketResolution = require('./api/_lib/ticket-service-lifecycle.cjs').resolutionEvidence(ticketResolution, updated, user, now, updated.followup)
      db.exec('BEGIN')
      try {
        const nextState = { ...priorState, history: require('./api/_lib/work-completion.cjs').applyToHistory(priorState.history, record, updated) }
        await ticketStore.syncLegacy({ ...nextState, history: [updated] }, { connection: db })
        await require('./api/_lib/service-completion-effects.cjs').syncServiceEffects(ticketStore, priorState, nextState, { connection: db, user, now, reportRecordId: record.id }, 'db')
        db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(updated), String(record.id))
        if (updated.collectionReview && record.serviceJourney) for (const item of nextState.history.filter(item => item.serviceJourney?.id === record.serviceJourney.id && String(item.id) !== String(record.id))) db.prepare('UPDATE work_history SET data = ? WHERE id = ?').run(JSON.stringify(item), String(item.id))
        if (record.serviceJourney || updated.workCompletion || type === 'Cancelado') {
          const agendaRow = db.prepare('SELECT data FROM agendas WHERE id = ?').get('current')
          if (agendaRow?.data) {
            const agenda = synchronizeAgendaHistoryRecord(JSON.parse(agendaRow.data), record, updated)
            db.prepare('UPDATE agendas SET data = ? WHERE id = ?').run(JSON.stringify(agenda), 'current')
          }
        }
        if (vehicleChange) {
          db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('vehicles', JSON.stringify(vehicleChange.vehicles))
          db.prepare('INSERT OR REPLACE INTO vehicle_control_photos (record_id, vehicle_id, mime_type, photo_data, created_at) VALUES (?, ?, ?, ?, ?)').run(String(record.id), String(record.vehicleId), vehicleChange.mimeType, vehicleChange.photoBuffer, now)
        }
        const convertedCustomer = convertCompletedRetirementSubscriber(updated)
        writeAudit(user, 'Informó estado técnico', 'Servicio / historial', String(record.id), record, updated)
        if (vehicleChange) writeAudit(user, 'Actualizó kilometraje por control semanal', 'Vehículo', String(record.vehicleId), vehicleChange.before, vehicleChange.after)
        if (convertedCustomer) writeAudit(user, 'Convirtió abonado en cliente por baja', 'Abonado / Cliente', String(convertedCustomer.customerId), { account: convertedCustomer.convertedFromAccount, kind: 'subscriber' }, convertedCustomer)
        db.prepare('INSERT OR REPLACE INTO preferences (key, value) VALUES (?, ?)').run('state_revision', String(currentStateRevision() + 1))
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
      return send(res, 200, { record: isGranular(user) ? granularRead.sanitizeService(updated, user) : technicianSafeRecord(updated, user) })
    }).catch(error => send(res, error.statusCode || 400, { error: error.message || 'No se pudo informar el estado.' }))
  }
  if (req.method === 'POST' && url.pathname === '/api/agenda/daily/clear') {
    const user = requireSession(req, res)
    if (!user) return
    if (!userCan(user, 'agenda')) return send(res, 403, { error: 'No tenés permiso para limpiar la agenda del día.' })
    try { return send(res, 200, { ok: true, revision: clearDailyAgenda(user) }) }
    catch (error) { console.error(error); return send(res, 500, { error: 'No se pudo limpiar la agenda del día.' }) }
  }
  const serviceOperation = serviceOperationForRequest(req.method, url.pathname)
  if (serviceOperation) {
    const user = requireSession(req, res)
    if (!user) return
    if (!userCan(user, 'services')) return send(res, 403, { error: 'No tenés permiso para administrar tipos de servicio.' })
    readJson(req, 100_000).then(async input => send(res, 200, await saveServiceCatalogOperation(input, serviceOperation, user))).catch(error => {
      console.error(error)
      send(res, error?.statusCode || 400, { error: error?.message || 'No se pudo guardar el tipo de servicio.', ...(error?.code ? { code: error.code } : {}) })
    })
    return
  }
  const vehicleOperation = vehicleOperationForRequest(req.method, url.pathname)
  if (vehicleOperation) {
    const user = requireSession(req, res)
    if (!user) return
    if (!userCan(user, 'vehicles')) return send(res, 403, { error: 'No tenés permiso para administrar vehículos.' })
    readJson(req, 100_000).then(async input => send(res, 200, await saveVehicleOperation(input, vehicleOperation, user))).catch(error => {
      console.error(error)
      send(res, error?.statusCode || 400, { error: error?.message || 'No se pudo guardar el vehículo.', ...(error?.code ? { code: error.code } : {}) })
    })
    return
  }
  if (['PUT', 'PATCH'].includes(req.method) && req.url === '/api/state') {
    const user = requireSession(req, res)
    if (!user) return
    if (!isGranular(user) && (user.roleCode === 'technician' || user.roleCode === 'supervisor')) return send(res, 403, { error: 'Este rol tiene acceso de solo lectura.' })
    let attemptedRevision = null
    readJson(req, 15_000_000).then(async state => {
      if (req.method === 'PATCH' && !Array.isArray(state.operations)) throw new Error('Faltan las operaciones de guardado.')
      attemptedRevision = state.revision
      const result = await saveState(state, user)
      if (result.merged) logStateConcurrencyEvent('state_write_merged', {
        actorRole: user.roleCode,
        expectedRevision: state.revision,
        currentRevision: result.revision
      })
      send(res, 200, { ok: true, revision: result.revision, merged: result.merged, state: readStateForUser(user) })
    }).catch(error => {
      console.error(error)
      const publicError = stateWriteError(error)
      const status = publicError.status
      if (status === 409) logStateConcurrencyEvent('state_write_conflict', {
        actorRole: user.roleCode,
        code: publicError.code || 'STATE_REVISION_CONFLICT',
        expectedRevision: attemptedRevision,
        currentRevision: currentStateRevision(),
        conflictPath: error?.conflictPath
      })
      send(res, status, {
        error: publicError.message,
        ...(status === 409 ? { code: publicError.code || 'STATE_REVISION_CONFLICT', conflictPath: error?.conflictPath, revision: currentStateRevision() } : {})
      })
    })
    return
  }
  if (!url.pathname.startsWith('/api/') && serveApplication(req, res, url.pathname)) return
  send(res, 404, { error: 'Ruta no encontrada.' })
})

server.listen(port, host, () => console.log(`Base de datos disponible en http://${host}:${port}`))
