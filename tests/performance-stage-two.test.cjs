const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { budgetRequest } = require('../api/_lib/budgets-http.cjs')
const { createTicketStore } = require('../api/_lib/tickets-store.cjs')
const { legacyItems } = require('../api/_lib/registration-inbox.cjs')

const admin = { id: 'admin', roleCode: 'administrator' }

test('Mis servicios calcula el día pendiente una vez por usuario y vuelve a comprobarlo tras un cambio', t => {
  const { granularVisibleState } = require('../api/_lib/granular-read-policy.cjs')
  const gate = require('../api/_lib/technician-agenda-gate.cjs')
  const cutoff = t.mock.method(gate, 'cutoff')
  const actor = id => ({ id, roleCode: 'technician', permissions: {
    __catalogV2: true, 'technical.view': true, 'records.read': true, 'technical.history': true, 'scope.services.read.assigned': true
  } })
  const history = Array.from({ length: 100 }, (_, i) => ({
    id: String(i), status: 'Pendiente', technicianIds: [i === 99 ? 'b' : 'a'], date: i ? '2020-02-02' : '2020-02-01'
  }))
  const state = { history, employees: [], roles: [], customers: [], services: [], vehicles: [], agenda: { weekly: {}, teams: [] } }
  assert.deepEqual(granularVisibleState(state, actor('a')).history.map(row => row.id), ['0'])
  assert.equal(cutoff.mock.callCount(), 1)
  assert.deepEqual(granularVisibleState(state, actor('b')).history.map(row => row.id), ['99'])
  history[0].status = 'Completado'
  assert.equal(granularVisibleState(state, actor('a')).history.length, 99)
  assert.equal(cutoff.mock.callCount(), 3)
})

test('Inventario reutiliza el catálogo sin cambios y refleja permisos y ediciones', async () => {
  const { createCatalogStore } = await import('../src/features/products/application/catalog-store.mjs')
  const { baseProducts } = require('../shared/product-catalog.cjs')
  let canManage = true
  const overrides = [{ ...baseProducts[0], version: 1, active: true }]
  const store = createCatalogStore(async () => ({ overrides: structuredClone(overrides), canManage }))
  await store.refresh()
  const products = store.getSnapshot().products
  canManage = false
  await store.refresh()
  assert.equal(store.getSnapshot().canManage, false)
  assert.equal(store.getSnapshot().products, products)
  overrides[0].active = false
  await store.refresh()
  assert.notEqual(store.getSnapshot().products, products)
  assert.equal(store.getSnapshot().products.find(product => product.id === overrides[0].id).active, false)
})

test('Historial bloquea 100 registros en una consulta y detecta una baja concurrente', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
  const { lockHistoryBatch } = require('../api/_lib/history-batch.cjs')
  const db = await PGlite.create()
  t.after(() => db.close())
  const statements = []
  const sql = pgliteAdapter(db, statements)
  await db.exec(`CREATE TABLE pignus_work_history(id text PRIMARY KEY, data jsonb);
    INSERT INTO pignus_work_history SELECT i::text,jsonb_build_object('id',i, 'technicalObservation','ok') FROM generate_series(1,100) i`)
  const ids = Array.from({ length: 100 }, (_, i) => String(100 - i))
  const result = await sql.begin(tx => lockHistoryBatch(tx, ids))
  assert.equal(statements.length, 1)
  assert.equal(result.size, 100)
  assert.equal(result.get('91').technicalObservation, 'ok')
  await db.exec("DELETE FROM pignus_work_history WHERE id='22'")
  await assert.rejects(sql.begin(tx => lockHistoryBatch(tx, ids)), { statusCode: 404 })
})

test('Presupuestos pagina por fecha e ID sin omitir empates ni incluir solicitudes ajenas', async t => {
  const connection = new DatabaseSync(':memory:')
  t.after(() => connection.close())
  const list = async (query, user = admin) => (await budgetRequest({
    connection, user, kind: 'db', state: { customers: [], services: [], employees: [] },
    route: '/budgets', method: 'GET', query
  })).body
  await list({})
  const insert = connection.prepare('INSERT INTO pignus_budget_requests (id,creator_id,command_id,creation_hash,created_at,creation) VALUES (?,?,?,?,?,?)')
  const createdAt = '2026-12-11T15:00:00.000Z'
  for (let i = 1; i <= 107; i++) {
    const id = String(i).padStart(3, '0')
    insert.run(id, i % 2 ? 'owner' : 'other', id, 'hash', createdAt, JSON.stringify({ createdAt, assignees: [] }))
  }
  const owner = { roleCode: 'agent', id: 'owner', permissions: { __catalogV2: true, 'budgets.view': true } }
  const all = await list({}, owner)
  assert.equal(all.requests.length, 54)
  const first = await list({ paged: '1', status: 'pending' }, owner)
  assert.equal(first.requests.length, 50)
  assert.equal(first.more, true)
  const last = first.requests.at(-1)
  const second = await list({ paged: '1', beforeAt: last.createdAt, beforeId: last.id }, owner)
  assert.equal(second.more, false)
  assert.deepEqual([...first.requests, ...second.requests], all.requests)
  assert.deepEqual((await list({ paged: '1', status: 'processed' })).requests, [])
})

test('Tickets actualiza cien plazos en dos escrituras sin modificar contenido ni repetir avisos', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let writes = 0
  const prepare = db.prepare.bind(db)
  db.prepare = statement => {
    if (statement.startsWith('INSERT INTO pignus_tickets (')) writes++
    return prepare(statement)
  }
  const tickets = createTicketStore({ db })
  await tickets.ensure()
  const now = '2026-12-14T14:00:00.000Z'
  const insert = prepare('INSERT INTO pignus_tickets (id,number,status,updated_at,search_text,data) VALUES (?,?,?,?,?,?)')
  for (let i = 1; i <= 100; i++) {
    const id = String(i)
    const row = { id, number: id, priority: 'Media', title: 'Caso ' + id, createdById: 'operator', status: 'Nuevo', createdAt: now, updatedAt: now }
    insert.run(id, id, row.status, now, '', JSON.stringify(row))
  }
  assert.deepEqual(await tickets.processSla(now), { adopted: 100, reminders: 0 })
  assert.equal(writes, 2)
  assert.deepEqual(await tickets.processSla(now), { adopted: 0, reminders: 0 })
  const records = prepare('SELECT id,data FROM pignus_tickets').all()
  assert.equal(records.length, 100)
  for (const row of records) {
    const item = JSON.parse(row.data)
    assert.equal(item.sla.lastCheckedAt, now)
    assert.equal(item.title, 'Caso ' + row.id)
  }
})

test('Formularios conserva ambigüedades, vínculos y exclusiones al abrir un aviso por ID', () => {
  const record = id => ({ id, service: 'Instalación de alarma', client: 'Prueba', form: 'Completo', formEmail: 'prueba@example.test', installationZone: 'docta', date: '2026-12-14' })
  const ticket = { id: 't1', form: { email: 'prueba@example.test', kind: 'docta' }, status: 'Nuevo' }
  const other = { ...record('other'), formEmail: 'otro@example.test' }
  for (const records of [[], [record('1')], [record('1'), record('2')]]) {
    const state = { history: [other, ...records], customers: [] }
    for (const native of [[], [{ id: 'service:1', service_id: '1' }]]) {
      const expected = legacyItems(state, admin, [ticket], native).filter(row => row.tickets.length)
      assert.equal(expected.length, 1)
      assert.deepEqual(legacyItems(state, admin, [ticket], native, true), expected)
    }
  }
})

test('Historial conserva empates en orden personalizado y no altera los registros al buscar', async () => {
  const { createHistorySearchIndex, filterHistoryRecords } = await import('../src/domain/history/history-query.mjs')
  const records = ['Cliente 10', 'Cliente 2'].map(client => ({ client, date: '2026-12-15', time: '10:00' }))
  const index = createHistorySearchIndex(records)
  assert.equal(filterHistoryRecords(index)[0].client, 'Cliente 2')
  assert.equal(filterHistoryRecords(index, { search: 'cliente' })[0], records[1])
  assert.deepEqual(filterHistoryRecords(index, { compare: () => 0 }), records)
})
