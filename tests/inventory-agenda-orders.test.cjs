const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { inventoryRequest } = require('../api/_lib/inventory.cjs')
const { materialOrdersRequest } = require('../api/_lib/material-orders.cjs')
const { inventoryNotices } = require('../api/_lib/inventory-notices.cjs')
const { baseProducts } = require('../shared/product-catalog.cjs')

test('Agenda comparte el stock entre servicios, respeta reservas reales y distingue pedido de recepción', async t => {
  const connection = new DatabaseSync(':memory:')
  t.after(() => connection.close())
  const product = baseProducts.find(p => p.active)
  const admin = { id: 'admin', name: 'Administración', roleCode: 'administrator' }
  const service = (id, date) => ({ id, date, client: 'Cuenta ' + id, status: 'Pendiente', service: 'Instalación',
    materials: [{ productId: product.id, quantity: 3, stockQuantity: 3, model: product.model, name: product.model }] })
  const state = { history: [service('a', '2026-12-10'), service('b', '2026-12-11')], agenda: { weekly: {} }, employees: [admin] }
  const ctx = { connection, kind: 'db', user: admin, readState: () => state }
  let availabilityReads = 0
  const availability = service => materialOrdersRequest({ ...ctx, method: 'GET', service, availability: true,
    readState: () => { availabilityReads++; return state } })
  let serial = 0
  const move = input => inventoryRequest({ ...ctx, method: 'POST', input: { commandId: 'cmd-' + ++serial, ...input } })
  const list = () => materialOrdersRequest({ ...ctx, method: 'GET' })
  const detail = id => materialOrdersRequest({ ...ctx, method: 'GET', service: 'history:' + id })
  assert.deepEqual((await list()).pending, [])
  assert.deepEqual(await availability(), { trackedProductIds: [], availableCentral: [] })
  await move({ type: 'receive', productId: product.id, quantity: 4 })
  assert.deepEqual((await availability()).availableCentral, [{ productId: product.id, quantity: 4 }])
  assert.equal(availabilityReads, 0)
  const forecast = (await list()).pending
  assert.deepEqual(forecast.map(row => [row.client, row.quantity]), [['Cuenta b', 2]])
  assert.equal((await detail('a')).materials[0].toReserve, 3)
  assert.equal((await detail('b')).materials[0].toReserve, 1)
  await move({ type: 'reserve', productId: product.id, serviceId: 'a', quantity: 3 })
  const combined = await availability('history:a')
  assert.equal(availabilityReads, 1)
  assert.deepEqual(combined.materials, (await detail('a')).materials)
  assert.deepEqual(combined.availableCentral, [{ productId: product.id, quantity: 1 }])
  assert.equal((await detail('a')).materials[0].covered, 3)
  assert.equal((await detail('b')).materials[0].toReserve, 1)
  const [line] = (await list()).pending
  const { orders } = await materialOrdersRequest({ ...ctx, method: 'POST', input: { number: 'OC-451', commandId: 'order',
    items: [{ key: line.key, quantity: line.quantity }] } })
  assert.deepEqual((await list()).pending, [])
  assert.equal((await detail('b')).materials[0].outstanding, 2)
  await move({ type: 'receive', orderId: orders[0].id, itemKey: line.key, productId: product.id, quantity: 1 })
  const { covered, outstanding, toReserve, pending } = (await detail('b')).materials[0]
  assert.deepEqual({ covered, outstanding, toReserve, pending }, { covered: 1, outstanding: 1, toReserve: 1, pending: 0 })
})

test('la campana distingue el próximo día operativo de la recepción declarada en el momento', () => {
  const state = { agenda: { weekly: { _holidayOverrides: { '2026-12-07': { status: 'working' }, '2026-12-08': { status: 'closed' } } } } }
  const row = { id: 'one', locationId: 'person:t1', quantity: 2, declaredQuantity: 0, createdAt: '2026-12-07T16:00:00Z' }
  const notices = (date, fields = {}, role = { canManage: true }) => inventoryNotices({ state, user: { id: 't1' }, ...role,
    now: new Date(date + 'T13:00:00Z'), returns: [{ ...row, ...fields }] }).items
  assert.equal(notices('2026-12-08').length, 0)
  assert.equal(notices('2026-12-09')[0].target.type, 'inventory-returns')
  assert.equal(notices('2026-12-07', { declaredQuantity: 1 }).length, 1)
  assert.equal(notices('2026-12-07', {}, { canManage: false })[0].target.type, 'personal-returns')
  assert.equal(notices('2026-12-07', { declaredQuantity: 2 }, { canManage: false }).length, 0)
  assert.equal(notices('2026-12-07', { locationId: 'person:t2' }, { canManage: false }).length, 0)
})
