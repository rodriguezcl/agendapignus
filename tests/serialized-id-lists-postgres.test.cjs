const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const postgres = require('postgres')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const registration = require('../api/_lib/native-registration.cjs')
const { storeFor } = require('../api/_lib/tickets-http.cjs')
const { inventoryRequest } = require('../api/_lib/inventory.cjs')

const admin = { id: 'admin', roleCode: 'administrator' }
let pg, sql

before(async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  pg = await PGlite.create()
  sql = pgliteAdapter(pg)
  await registration.createStore({ sql }).ensure()
  await storeFor(sql, 'sql').ensure()
  for (const [id, status] of [['first', 'Nuevo'], ['second', 'Nuevo'], ['merged', 'Fusionado']]) {
    const ticket = { id, number: id, status, title: 'Alta de Servicio - Docta Urbanización',
      description: 'Ver respuesta: ' + id + '@example.org' }
    await pg.query("INSERT INTO pignus_tickets(id,number,status,updated_at,search_text,data) VALUES ($1,$1,$2,'2026-12-01','',$3)",
      [id, status, JSON.stringify(ticket)])
  }
  await pg.exec('CREATE TABLE pignus_inventory_movements (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, data TEXT NOT NULL)')
  for (const [id, serviceId, customerId, type] of [
    ['m1', 'day1', 'previous', 'install'], ['m2', 'day2', 'current', 'install'],
    ['m3', 'other', 'other', 'install'], ['m4', 'day1', 'current', 'reserve']
  ]) {
    await pg.query('INSERT INTO pignus_inventory_movements VALUES ($1,$1,$2)',
      [id, JSON.stringify({ id, serviceId, customerId, type, productId: 'p', quantity: 1 })])
  }

  // PGlite alone accepts pre-encoded JSON strings. Use PostgreSQL's inferred
  // parameter types and postgres.js serializers just as in the deployed API.
  // No driver queries are sent. All SQL runs in the in-memory database.
  const driver = postgres('postgres://localhost/fixture', { prepare: false })
  const { serializers } = driver.options
  await driver.end()
  const execute = sql.unsafe
  sql.unsafe = async (query, params = []) => {
    if (!params.length) return execute(query, params)
    const { queryParams } = await pg.describeQuery(query)
    return execute(query, params.map((value, i) => {
      const serialize = serializers[queryParams[i].dataTypeID]
      return serialize && value != null ? serialize(value) : value
    }))
  }
})
after(async () => { await pg?.close() })

const forms = query => registration.handle({
  connection: sql, kind: 'sql', method: 'GET', user: admin, query,
  formState: { read: async () => ({ history: [], customers: [] }) }
})

test('Formularios recupera varios tickets sin incluir los fusionados', async () => {
  const { items, total } = await forms({ list: '1' })
  assert.equal(total, 2)
  assert.deepEqual(items.map(row => row.id).sort(), ['legacy:ticket:first', 'legacy:ticket:second'])
})

test('la campana recibe los avisos de Formularios por ticket', async () => {
  const { items } = await forms({ notices: '1' })
  assert.deepEqual(items.map(row => row.target.id).sort(), ['legacy:ticket:first', 'legacy:ticket:second'])
})

async function installations(installedFor, installedId) {
  const { items } = await inventoryRequest({
    connection: sql, kind: 'sql', method: 'GET', user: admin, installedFor, installedId,
    readState: async () => ({ history: ['day1', 'day2'].map(id => ({
      id, customerId: 'current', serviceJourney: { id: 'job' }
    })) })
  })
  return items.map(item => item.id)
}

test('Inventario recupera las jornadas vinculadas sin incluir reservas ni otros servicios', async () => {
  assert.deepEqual(await installations('service', 'day2'), ['m2', 'm1'])
})

test('Inventario respeta la cuenta vigente y admite una lista vacía de servicios', async () => {
  assert.deepEqual(await installations('customer', 'current'), ['m2', 'm1'])
  assert.deepEqual(await installations('customer', 'previous'), [])
  assert.deepEqual(await installations('customer', 'unknown'), [])
})
