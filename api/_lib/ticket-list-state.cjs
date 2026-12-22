const { storageMode } = require('./storage-router.cjs')
const tickets = require('./tickets.cjs')

// Inbox and unrestricted administrator notices. A pending import must run against
// complete, current records so it can validate the original author's rights.
function listProjection(normalized, restricted, notices) {
  const history = normalized ? 'normalized_shadow.history_evidence' : 'pignus_work_history'
  const data = normalized ? 'original_payload' : 'data'
  const collection = (name, table, fields = data) => normalized
    ? `(SELECT json_agg(${fields} ORDER BY source_position)
        FROM normalized_shadow.source_record_evidence WHERE collection='${name}')`
    : `(SELECT json_agg(${fields} ORDER BY created_at, ${name === 'customers' ? 'account' : 'id'}) FROM ${table})`
  const linked = `coalesce(nullif(h.${data}#>>'{followup,id}', ''), 'followup:' || (h.${data}->>'id'))`
  const customers = collection('customers', 'pignus_customers',
    `json_build_object('customerId', ${data}->'customerId', 'account', ${data}->'account', 'cctvService', ${data}->'cctvService'${notices ? `, 'name', ${data}->'name', 'id', ${data}->'id'` : ''})`)
  const weekly = normalized
    ? `SELECT json_object_agg(config_key, original_payload) FROM normalized_shadow.configuration_evidence
        WHERE config_key IN ('_workday','_holidayOverrides','_vehicleControls')`
    : `SELECT json_build_object('_workday', data#>'{weekly,_workday}', '_holidayOverrides', data#>'{weekly,_holidayOverrides}',
        '_vehicleControls', data#>'{weekly,_vehicleControls}') FROM pignus_agendas WHERE id='current'`

  // Keep every follow-up and every visit assigned to the reader. This includes
  // unrelated visits needed for technician cutoffs and account visibility.
  const visits = `SELECT json_agg(${data} ORDER BY ${normalized ? 'source_position' : 'created_at,id'})
      FROM ${history} WHERE ${data}->>'followup' IS NOT NULL OR EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(nullif(${data}->'technicianIds','null'::jsonb)) AS tech(id) WHERE tech.id=$1)`
  return `SELECT
    ${normalized ? 'b.source_revision, c.active_revision, c.active_model,' : ''}
    ${collection('employees_without_credentials', 'pignus_employees', data+" - 'password' - 'passwordHash'")} AS employees,
    ${collection('roles', 'pignus_roles')} AS roles,
    ${collection('service_types', 'pignus_services')} AS services,
    (${weekly}) AS weekly,
    ${restricted || notices ? customers : 'NULL'} AS customers,
    ${restricted ? '(' + visits + ')' : 'NULL'} AS history,
    EXISTS (SELECT 1 FROM ${history} h WHERE h.${data}->>'followup' IS NOT NULL AND
      NOT EXISTS (SELECT 1 FROM pignus_tickets t WHERE t.legacy_id=${linked}) AND
      NOT EXISTS (SELECT 1 FROM pignus_ticket_service_requests s WHERE s.legacy_id=${linked})) AS pending
    ${normalized ? 'FROM normalized_shadow.import_batch b LEFT JOIN normalized_shadow.storage_control c ON c.id=1 WHERE b.id=1' : ''}`
}

async function readTicketListState(sql, user, notices = false) {
  if (notices && (require('./permission-catalog.cjs').roleCode(user) !== 'administrator' ||
      tickets.personalScope(user) || !tickets.can(user, 'scope.all'))) return null
  const mode = storageMode()
  if (mode === 'shadow-read') return null
  const normalized = mode === 'persistent' && (await sql.unsafe(
    "SELECT to_regclass('normalized_shadow.import_batch') IS NOT NULL AND to_regclass('normalized_shadow.storage_control') IS NOT NULL AS ready"
  ))[0].ready
  const restricted = tickets.personalScope(user) || !tickets.can(user, 'scope.all')
  const [row] = await sql.unsafe(listProjection(normalized, restricted, notices), restricted ? [String(user.id)] : [])
  if (!row || row.pending || (normalized && (row.active_model !== 'normalized' || Number(row.active_revision) !== Number(row.source_revision)))) return null
  return { roles: row.roles || [], employees: row.employees || [], services: row.services || [],
    history: row.history || [], customers: row.customers || [], agenda: { weekly: row.weekly || {} } }
}

module.exports = { readTicketListState }
