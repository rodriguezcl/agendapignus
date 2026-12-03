const { budgetCustomerScope } = require('./budget-access.cjs')
const { storageMode } = require('./storage-router.cjs')

const columns = {
  roles: ['id', 'name', 'code', 'permissions'],
  employees: ['id', 'name', 'firstName', 'lastName', 'status', 'role', 'roleId', 'technicalEnabled', 'canManageBudgets'],
  services: ['id', 'name', 'status'],
  customers: ['customerId', 'name', 'account', 'cctvService', 'softguardPresence']
}
const normalizedCollections = { employees: 'employees_without_credentials', services: 'service_types' }

// Only a service-scoped directory needs the existing agenda visibility rules.
async function readBudgetDirectory(connection, kind, user, { includeCustomers = true, customerId = '' }, readState) {
  const scope = includeCustomers ? budgetCustomerScope(user) : 'none'
  if (scope === 'related' || scope === 'assigned') return readState()
  const tables = ['roles', 'employees', 'services']
  if (scope !== 'none') tables.push('customers')
  const whereCustomer = (table, column, parameter) => table === 'customers' && customerId ? ` AND CAST(${column}->>'customerId' AS TEXT)=${parameter}` : ''

  if (kind === 'db') {
    const result = {}
    for (const table of tables) {
      const fields = columns[table].map(key => `'${key}',json(data->'${key}')`).join(',')
      const rows = connection.prepare(`SELECT json_object(${fields}) AS item FROM ${table} WHERE 1=1${whereCustomer(table, 'data', '?')}`).all(...(table === 'customers' && customerId ? [String(customerId)] : []))
      result[table] = rows.map(row => JSON.parse(row.item))
    }
    return result
  }

  let hasShadow = false
  if (storageMode() === 'persistent') {
    const [catalog] = await connection.unsafe("SELECT to_regclass('normalized_shadow.import_batch') AS batch_table,to_regclass('normalized_shadow.storage_control') AS control_table")
    hasShadow = Boolean(catalog?.batch_table && catalog?.control_table)
  }
  function collection(table, shadow) {
    const column = shadow ? 'original_payload' : 'data'
    const fields = columns[table].map(key => `'${key}',${column}->'${key}'`).join(',')
    const source = shadow ? 'normalized_shadow.source_record_evidence' : 'pignus_' + table
    const condition = shadow ? `collection='${normalizedCollections[table] || table}'` : 'true'
    return `COALESCE((SELECT jsonb_agg(jsonb_build_object(${fields})) FROM ${source} WHERE ${condition}${whereCustomer(table, column, '$1::text')}),'[]'::jsonb)`
  }
  const parameters = tables.includes('customers') && customerId ? [String(customerId)] : []
  const select = tables.map(table => {
    const legacy = collection(table, false)
    return (hasShadow ? `CASE WHEN source_revision IS NOT NULL AND model='normalized' THEN ${collection(table, true)} ELSE ${legacy} END` : legacy) + ' AS ' + table
  }).join(',')
  if (!hasShadow) return (await connection.unsafe('SELECT ' + select, parameters))[0]
  const [state] = await connection.unsafe(`WITH selection AS (
    SELECT (SELECT source_revision FROM normalized_shadow.import_batch WHERE id=1) AS source_revision,
      (SELECT active_model FROM normalized_shadow.storage_control WHERE id=1) AS model,
      (SELECT active_revision FROM normalized_shadow.storage_control WHERE id=1) AS revision
  ) SELECT model,revision,source_revision,${select} FROM selection`, parameters)
  if (state.source_revision != null && !state.model) throw new Error('Falta el control de almacenamiento normalizado.')
  if (state.source_revision != null && state.model === 'normalized' && Number(state.revision) !== Number(state.source_revision)) throw new Error('La revisión del padrón de Presupuestos no coincide con la revisión activa.')
  return state
}
module.exports = { readBudgetDirectory }
