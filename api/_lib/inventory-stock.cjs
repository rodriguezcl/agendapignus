const domain = require('./inventory-domain.cjs')

const knownStores = new WeakSet()
const table = 'pignus_inventory_state'
const columns = ['locations', 'balances', 'allocations', 'returns']

function stockSql(pg) {
  const list = key => pg ? `s->'${key}'` : `json_extract(s,'$.${key}')`
  const values = key => pg ? `jsonb_array_elements(${list(key)})` : `json_each(${list(key)})`
  const field = (name, key) => pg ? `${name}.value->>'${key}'` : `json_extract(${name}.value,'$.${key}')`
  const installed = pg ? "coalesce(jsonb_agg(i.value),'[]'::jsonb)" : 'json_group_array(json(i.value))'
  // Parse the snapshot once and look at installed units only when a planned
  // reservation needs them to calculate the remaining demand.
  return `
    WITH source AS MATERIALIZED (SELECT ${pg ? 'data::jsonb' : 'data'} AS s FROM ${table} WHERE id=1),
    reserved_services AS MATERIALIZED (
      SELECT ${field('a', 'serviceId')} AS service_id FROM source CROSS JOIN ${values('allocations')} a
      WHERE ${field('a', 'kind')}='reserved' AND ${field('a', 'planned')}=${pg ? "'true'" : '1'}
    )
    SELECT ${columns.map(key => `${list(key)} AS ${key}`).join(', ')},
      CASE WHEN EXISTS (SELECT 1 FROM reserved_services) THEN (
        SELECT ${installed} FROM ${values('installed')} i
        WHERE ${field('i', 'serviceId')} IN (SELECT service_id FROM reserved_services)
      ) ELSE '[]' END AS installed
    FROM source`
}
const sqlStock = stockSql(true)
const sqliteStock = stockSql(false)
function snapshot(row) {
  if (!row) return domain.emptyInventory()
  const entries = [...columns, 'installed'].map(key => [key, typeof row[key] === 'string' ? JSON.parse(row[key]) : row[key]])
  return Object.fromEntries(entries)
}
const stockKeys = ['status', 'technicalStatus', 'updatedAt', 'technicalReportedAt', 'materials']
function sqliteServices(db, ids) {
  const keys = stockKeys.map(key => "json_extract(data,'$." + key + "') AS " + key)
  const records = db.prepare('SELECT id, ' + keys.join(', ') + ' FROM work_history WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(ids))
  return records.map(row => ({ ...row, materials: row.materials ? JSON.parse(row.materials) : [] }))
}
async function readStockServiceRecords(connection, pg, ids) {
  if (!ids.length) return []
  if (!pg) return sqliteServices(connection, ids)
  return (await postgresCoverage(connection, ids)).rows
}

// Without explicit IDs, always use allocations and services from the same
// snapshot. The initial stock-only read is discarded when it has allocations.
async function postgresCoverage(connection, ids) {
  const prefix = ids ? '' : 'stock AS MATERIALIZED (' + sqlStock + ')'
  const stock = ids ? '' : '(SELECT row_to_json(s) FROM stock s) AS inventory, '
  const selected = ids ? ' IN (SELECT jsonb_array_elements_text($1::text::jsonb))'
    : " IN (SELECT a.value->>'serviceId' FROM stock CROSS JOIN jsonb_array_elements(stock.allocations) a)"
  function records(tableName, key, data) {
    const fields = ["'id', " + key, ...stockKeys.map(field => "'" + field + "', " + data + "->'" + field + "'")]
    return '(SELECT coalesce(jsonb_agg(jsonb_build_object(' + fields.join(', ') + ")), '[]'::jsonb) FROM " + tableName + ' WHERE ' + key + selected + ')'
  }
  const legacy = records('pignus_work_history', 'id', 'data')
  const args = ids ? [JSON.stringify(ids)] : []
  const { storageMode } = require('./storage-router.cjs')
  if (storageMode() === 'persistent') {
    const [tables] = await connection.unsafe("SELECT to_regclass('normalized_shadow.import_batch') IS NOT NULL AND to_regclass('normalized_shadow.storage_control') IS NOT NULL AS prepared")
    if (tables.prepared) {
      const normalized = records('normalized_shadow.history_evidence', 'job_id', 'original_payload')
      // Select the authoritative records and validate their revision in the same snapshot.
      const [result] = await connection.unsafe("WITH " + (prefix ? prefix + ", " : "") + "selection AS (SELECT (SELECT source_revision FROM normalized_shadow.import_batch WHERE id=1) AS source_revision," +
        " (SELECT active_model FROM normalized_shadow.storage_control WHERE id=1) AS model, (SELECT active_revision FROM normalized_shadow.storage_control WHERE id=1) AS revision)" +
        " SELECT " + stock + "model, revision, source_revision, CASE WHEN source_revision IS NOT NULL AND model='normalized' THEN " + normalized + ' ELSE ' + legacy + ' END AS rows FROM selection', args)
      if (result.source_revision != null && (!result.model || result.model === 'normalized' && Number(result.revision) !== Number(result.source_revision))) {
        domain.fail('La revisión de Agenda cambió. Actualizá la consulta de stock.', 409)
      }
      return result
    }
  }
  const query = (prefix ? 'WITH ' + prefix : '') + ' SELECT ' + stock + legacy + ' AS rows'
  return (await connection.unsafe(query, args))[0]
}
function summarize(store, records, at) {
  if (store.allocations.length) domain.reconcile(store, { records: new Map(records.map(r => [String(r.id), r])) }, at)
  const pending = new Map()
  let returnQuantity = 0
  for (const row of store.returns) {
    const key = JSON.stringify([row.locationId, row.productId])
    pending.set(key, (pending.get(key) || 0) + row.quantity)
    returnQuantity += row.quantity
  }
  return { centralId: domain.centralId, locations: store.locations,
    balances: domain.summarizedBalances(store).map(row => ({ ...row, returnQuantity: pending.get(JSON.stringify([row.locationId, row.productId])) || 0 })),
    returnCount: store.returns.length, returnQuantity }
}
async function inventoryStockView(connection, pg, at) {
  if (!knownStores.has(connection)) {
    const present = pg ? (await connection.unsafe('SELECT to_regclass($1) IS NOT NULL AS present', [table]))[0].present :
      connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)
    if (!present) return summarize(domain.emptyInventory(), [], at)
    knownStores.add(connection)
  }
  const ids = store => [...new Set(store.allocations.map(row => row.serviceId))]
  if (!pg) {
    connection.exec('BEGIN')
    try {
      const store = snapshot(connection.prepare(sqliteStock).get())
      const result = summarize(store, store.allocations.length ? sqliteServices(connection, ids(store)) : [], at)
      connection.exec('COMMIT')
      return result
    } catch (error) {
      connection.exec('ROLLBACK')
      throw error
    }
  }
  const store = snapshot((await connection.unsafe(sqlStock))[0])
  if (!store.allocations.length) return summarize(store, [], at)
  // Only a committed reservation / handover needs a second source. Refresh
  // both reads together so that a concurrent cancellation or transfer cannot
  // combine different versions of a service and its outstanding allocation.
  const result = await postgresCoverage(connection)
  return summarize(snapshot(result.inventory), result.rows, at)
}
module.exports = { inventoryStockView, readStockServiceRecords }
