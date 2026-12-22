const { storageMode } = require('./storage-router.cjs')
const permissions = require('./permission-catalog.cjs')

// Read only the directory used by the selected view. Commands, restricted
// scopes and comparison mode continue through the full application reader.
const historyFields = [
  'id', 'status', 'technicalStatus', 'technicalReportedAt', 'updatedAt',
  'client', 'clientAccount', 'clientNameAtService', 'service', 'date', 'scheduledDate',
  'technicianIds', 'customerId', 'materials', 'serviceJourney', 'salesBooking'
]
function projection(view, normalized, focused) {
  const field = normalized ? 'original_payload' : 'data'
  function collection(table, name, expression = field, filter = '') {
    const from = normalized ? 'normalized_shadow.source_record_evidence' : 'pignus_' + table
    const order = normalized ? 'source_position' : 'created_at,' + (table === 'customers' ? 'account' : 'id')
    const condition = normalized ? "collection='" + name + "'" : 'true'
    return `(select json_agg(${expression} order by ${order}) from ${from} where ${condition} ${filter})`
  }
  if (view === 'cctv') {
    return collection('customers', 'customers', field, `and ${field}->'cctvService'='true'::jsonb` + (focused ? ` and ${field}->>'customerId'=$2` : '')) + ' as customers, ' +
      collection('employees', 'employees_without_credentials', `json_build_object('id',${field}->'id','status',${field}->'status')`, `and ${field}->>'id'=$1`) + ' as employees'
  }
  // Expand each JSON document once. Repeated -> lookups can decompress a
  // large technical report for every field, even though it isn't returned.
  const fields = historyFields.map(key => '"'+key+'" jsonb').join(',')
  const history = normalized ? 'normalized_shadow.history_evidence' : 'pignus_work_history'
  const vehicles = normalized ? collection('vehicles', 'vehicles') : "(select value from pignus_preferences where key='vehicles')"
  return `${collection('employees','employees_without_credentials',field + " - 'password' - 'passwordHash'")} as employees,
    ${collection('roles','roles')} as roles, ${vehicles} as vehicles,
    (select json_agg(r order by ${normalized ? 'h.source_position' : 'h.created_at,h.id'})
      from ${history} h cross join lateral jsonb_to_record(h.${field}) as r(${fields})) as history`
}

async function readModuleState(sql, view, user, fallback, customerId) {
  const mode = storageMode()
  if (mode === 'shadow-read' || permissions.roleCode(user) !== 'administrator' ||
      !['cctv','balances'].includes(view) || (view === 'cctv' && permissions.readScope(user,'customers') !== 'all')) return fallback()
  const params = view === 'cctv' ? [String(user.id)] : []
  const focused = view === 'cctv' && Boolean(customerId)
  if (focused) params.push(String(customerId))
  let snapshot
  if (mode === 'persistent') {
    const [tables] = await sql.unsafe("select to_regclass('normalized_shadow.import_batch') as batch, to_regclass('normalized_shadow.storage_control') as control")
    if (tables?.batch && tables?.control) {
      // Read selector and evidence in one snapshot, even during a cutover.
      const [row] = await sql.unsafe(`select b.source_revision,c.active_revision,c.active_model,${projection(view,true,focused)}
        from normalized_shadow.import_batch b left join normalized_shadow.storage_control c on c.id=1
        where b.id=1 and c.active_model is distinct from 'legacy'`, params)
      if (row) {
        if (row.active_model !== 'normalized' || row.source_revision == null || row.active_revision == null ||
            String(row.source_revision) !== String(row.active_revision)) return fallback()
        snapshot = row
      }
    }
  }
  if (!snapshot) [snapshot] = await sql.unsafe('select ' + projection(view,false,focused), params)
  const employees = snapshot.employees || []
  if (view === 'cctv') return { employees, customers: snapshot.customers || [] }
  return directory(snapshot)
}

function directory(snapshot) {
  const employees = snapshot.employees || []
  let vehicles = snapshot.vehicles
  if (typeof vehicles === 'string') {
    try { vehicles = JSON.parse(vehicles) } catch { vehicles = [] }
  }
  return { employees, roles: snapshot.roles || [], vehicles: Array.isArray(vehicles) ? vehicles : [], history: snapshot.history || [] }
}

// Inventory, product metadata and the directory must come from one committed
// snapshot. Leave restricted roles and comparison mode on the regular path.
async function readBalanceSnapshot(sql, user) {
  const mode = storageMode()
  if (mode === 'shadow-read' || permissions.roleCode(user) !== 'administrator') return null
  const [catalog] = await sql.unsafe(`select to_regclass('normalized_shadow.import_batch') as batch,
    to_regclass('normalized_shadow.storage_control') as control, to_regclass('pignus_product_overrides') as products`)
  const shadow = mode === 'persistent' && catalog.batch && catalog.control
  const products = catalog.products ? '(select json_agg(data order by id) from pignus_product_overrides)' : 'NULL'
  const [row] = await sql.unsafe(`select (select data from pignus_inventory_state where id=1) as inventory,
    ${products} as products, ${shadow ? 'b.source_revision,c.active_revision,c.active_model,' : ''}
    ${projection('balances', Boolean(shadow))}
    ${shadow ? "from normalized_shadow.import_batch b join normalized_shadow.storage_control c on c.id=1 where b.id=1 and c.active_model='normalized'" : ''}`)
  if (!row || (shadow && (row.source_revision == null || row.active_revision == null ||
      String(row.source_revision) !== String(row.active_revision)))) return null
  return {
    state: directory(row), overrides: (row.products || []).map(value => JSON.parse(value)),
    rows: row.inventory == null ? [] : [{ data: row.inventory }]
  }
}

module.exports = { readModuleState, readBalanceSnapshot }
