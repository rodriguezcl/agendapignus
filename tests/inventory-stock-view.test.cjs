const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { emptyInventory } = require('../api/_lib/inventory-domain.cjs')
const { inventoryRequest } = require('../api/_lib/inventory.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')

const admin = { id: 'a', roleCode: 'administrator' }
const base = { user: admin, view: 'stock', method: 'GET', readState() { assert.fail('Se cargó toda la agenda') } }
const sqlite = () => {
  const db = new DatabaseSync(':memory:')
  const queries = []
  return { db, queries, connection: {
    prepare(sql) { queries.push(sql); return db.prepare(sql) },
    exec(sql) { queries.push(sql); return db.exec(sql) }
  } }
}
const schema = 'CREATE TABLE pignus_inventory_state (id INTEGER PRIMARY KEY, data TEXT NOT NULL)'
function inventory() {
  return { ...emptyInventory(),
    locations: [...emptyInventory().locations, { id: 'person:t', type: 'person', name: 'Técnico', referenceId: 't' }],
    balances: [{ locationId: 'central', productId: 'p', quantity: 10 }, { locationId: 'person:t', productId: 'p', quantity: 6 }],
    returns: [{ id: 'r', locationId: 'person:t', productId: 'p', quantity: 2, declaredQuantity: 2 }],
    receipts: [{ orderId: 'histórico', quantity: 2000 }] }
}
function commitments(store) {
  const row = { productId: 'p', planned: true }
  store.allocations = [
    { ...row, id: 'r1', serviceId: 's1', kind: 'reserved', locationId: 'central', quantity: 7 },
    { ...row, id: 'r2', serviceId: 's2', kind: 'issued', locationId: 'person:t', quantity: 3 },
    { ...row, id: 'r3', serviceId: 's3', kind: 'reserved', locationId: 'central', quantity: 1 },
    { ...row, id: 'r4', serviceId: 'removed', kind: 'reserved', locationId: 'central', quantity: 1 }
  ]
  store.installed = [{ serviceId: 's1', productId: 'p', quantity: 1 }]
}
const services = [
  { id: 's1', status: 'Pendiente', materials: [{ productId: 'p', quantity: 3 }] },
  { id: 's2', status: 'Cancelado', materials: [] },
  { id: 's3', technicalStatus: 'Completado', materials: [] }
]
function verify(result, updatedDemand = 3) {
  assert.deepEqual(result.balances, [
    { locationId: 'central', productId: 'p', quantity: 10, reserved: updatedDemand - 1, available: 11 - updatedDemand, returnQuantity: 0 },
    { locationId: 'person:t', productId: 'p', quantity: 6, reserved: 5, available: 1, returnQuantity: 5 }
  ])
  assert.equal(result.returnCount, 2)
  assert.equal(result.returnQuantity, 5)
  assert.deepEqual(Object.keys(result).sort(), ['balances', 'centralId', 'locations', 'returnCount', 'returnQuantity'])
}
function verifyNoHeavyQueries(queries) {
  assert.doesNotMatch(queries.join('\n'), /pignus_inventory_movements|product_catalog|pignus_products|service_photos|select \*|create table|pignus_employees/i)
}
test('stock global exige Administración y una consulta de solo lectura antes de acceder a la base', async () => {
  const { db, queries, connection } = sqlite()
  try {
    for (const user of [{ roleCode: 'technician' }, { roleCode: 'seller' }, { roleCode: 'operator' }, { ...admin, status: 'Inactivo' }]) {
      await assert.rejects(inventoryRequest({ ...base, connection, kind: 'db', user: { id: 'x', ...user } }), { statusCode: 403 })
    }
    await assert.rejects(inventoryRequest({ ...base, connection, kind: 'db', method: 'POST' }), { statusCode: 405 })
    assert.equal(queries.length, 0)
  } finally { db.close() }
})
test('stock SQLite consulta solamente inventario salvo compromisos de un servicio', async () => {
  const { db, queries, connection } = sqlite()
  const request = () => inventoryRequest({ ...base, connection, kind: 'db' })
  try {
    assert.deepEqual((await request()).balances, [])
    assert.equal(queries.length, 1)
    db.exec(schema)
    const store = inventory()
    const write = () => db.prepare('INSERT OR REPLACE INTO pignus_inventory_state VALUES(1,?)').run(JSON.stringify(store))
    write()
    let result = await request()
    assert.equal(result.returnQuantity, 2)
    assert.equal(result.balances[1].returnQuantity, 2)
    queries.length = 0
    await request()
    assert.equal(queries.filter(q => /^(with|select)/i.test(q.trim())).length, 1)
    assert.doesNotMatch(queries.join(' '), /work_history/i)
    db.exec('CREATE TABLE work_history(id TEXT PRIMARY KEY, data TEXT NOT NULL)')
    for (const service of services) db.prepare('INSERT INTO work_history VALUES (?,?)').run(service.id, JSON.stringify(service))
    commitments(store)
    write()
    queries.length = 0
    result = await request()
    verify(result)
    assert.equal(queries.filter(q => q.includes('work_history')).length, 1)
    assert.match(queries.join(' '), /FROM work_history WHERE id IN/)
    verifyNoHeavyQueries(queries)
  } finally { db.close() }
})
test('stock PostgreSQL lee un saldo sin agenda y reconcilia solo los servicios vinculados en el modelo activo', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const db = new PGlite()
  const queries = []
  const connection = pgliteAdapter(db, queries)
  connection.begin = fn => db.transaction(tx => fn(pgliteAdapter(tx, queries)))
  const request = () => inventoryRequest({ ...base, connection, kind: 'sql' })
  try {
    assert.equal((await request()).returnCount, 0)
    assert.equal(queries.length, 1)
    await db.exec(schema)
    const store = inventory()
    const write = () => db.query('INSERT INTO pignus_inventory_state VALUES (1,$1) ON CONFLICT(id) DO UPDATE SET data=excluded.data', [JSON.stringify(store)])
    await write()
    await request()
    queries.length = 0
    const withoutAllocations = await request()
    assert.equal(queries.length, 1)
    assert.equal(withoutAllocations.balances[0].available, 10)
    assert.equal(withoutAllocations.returnQuantity, 2)
    assert.doesNotMatch(queries[0], /work_history|history_evidence/)
    await db.exec('CREATE TABLE pignus_work_history (id TEXT PRIMARY KEY, data JSONB)')
    for (const service of services) await db.query('INSERT INTO pignus_work_history VALUES ($1,$2::jsonb)', [service.id, JSON.stringify(service)])
    commitments(store)
    await write()
    queries.length = 0
    verify(await request())
    assert.equal(queries.filter(q => q.includes(' FROM pignus_work_history')).length, 1)
    verifyNoHeavyQueries(queries)
    await db.exec(`CREATE SCHEMA normalized_shadow;
      CREATE TABLE normalized_shadow.import_batch(id integer primary key, source_revision bigint);
      CREATE TABLE normalized_shadow.storage_control(id integer primary key, active_model text, active_revision bigint);
      CREATE TABLE normalized_shadow.history_evidence(job_id text primary key, original_payload jsonb);
      INSERT INTO normalized_shadow.import_batch VALUES(1,5);
      INSERT INTO normalized_shadow.storage_control VALUES(1,'normalized',5);
      INSERT INTO normalized_shadow.history_evidence SELECT id,data FROM pignus_work_history`)
    await db.query('UPDATE normalized_shadow.history_evidence SET original_payload=$1::jsonb WHERE job_id=\'s1\'',
      [JSON.stringify({ ...services[0], materials: [{ productId: 'p', quantity: 2 }] })])
    queries.length = 0
    verify(await request(), 2)
    assert.equal(queries.filter(q => q.includes(' FROM normalized_shadow.history_evidence')).length, 1)
    verifyNoHeavyQueries(queries)
    await db.exec('UPDATE normalized_shadow.storage_control SET active_revision=6')
    await assert.rejects(request(), { statusCode: 409 })
  } finally { await db.close() }
})
