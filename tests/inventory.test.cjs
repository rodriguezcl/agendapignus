const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { inventoryRequest, inventoryServiceCoverage, inventoryProductPhotoAllowed } = require('../api/_lib/inventory.cjs')
const { materialOrdersRequest } = require('../api/_lib/material-orders.cjs')
const { baseProductsById } = require('../shared/product-catalog.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')

const [productId, secondId] = [...baseProductsById.keys()]
const admin = { id: 'adm', name: 'Administración', roleCode: 'administrator' }
const tech = { id: 't1', name: 'Técnico Uno', roleCode: 'technician' }
const agent = { id: 'v1', name: 'Agente Uno', roleCode: 'seller' }
const other = { id: 't2', name: 'Técnico Dos', roleCode: 'technician' }
const loc = user => 'person:' + user.id
const initial = () => ({
  employees: [admin, tech, agent, other].map(u => ({ ...u, status: 'Activo' })),
  vehicles: [{ id: 'van', plate: 'AA111AA' }], roles: [],
  history: [{ id: 'one', client: 'Cliente A', customerId: 'account-a', date: '2026-12-10', service: 'Instalación', status: 'Pendiente',
    technicianIds: ['t1', 't2'], materials: [{ productId, quantity: 4, stockQuantity: 0, name: 'Panel' }] },
  { id: 'two', client: 'Cliente B', service: 'Instalación', status: 'Pendiente', technicianIds: [], salesBooking: { byId: agent.id } }],
  agenda: { weekly: {} }
})
async function connect(kind, t) {
  if (kind === 'db') { const db = new DatabaseSync(':memory:'); t.after(() => db.close()); return db }
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  const sql = pgliteAdapter(pg)
  sql.begin = fn => pg.transaction(tx => fn(pgliteAdapter(tx)))
  t.after(() => pg.close())
  return sql
}
const conflict = error => error.statusCode === 409
const forbidden = error => error.statusCode === 403
for (const kind of ['db', 'sql']) test('Inventario ' + kind + ': ajustar el disponible de Central conserva reservas y custodia', async t => {
  const connection = await connect(kind, t), state = initial()
  const base = { connection, kind, readState: () => state, user: admin }
  const post = (type, fields, user = admin) => inventoryRequest({ ...base, method: 'POST', view: 'balances', user,
    input: { commandId: randomUUID(), type, ...fields } })
  const first = { productId, expectedAvailable: null, expectedReserved: 0, quantity: 0 }
  const counted = await post('adjustStock', first)
  assert.equal(counted.balances[0].quantity, 0)
  await assert.rejects(post('adjustStock', first), conflict)
  await post('receive', { productId, quantity: 4 })
  await post('createLocation', { locationType: 'person', referenceId: tech.id })
  await post('transfer', { productId, quantity: 1, fromId: 'central', toId: loc(tech) })
  const before = await post('reserve', { serviceId: 'one', productId, quantity: 2 })
  const adjustment = { productId, expectedAvailable: 1, expectedReserved: 2, quantity: 0, commandId: randomUUID() }
  for (const user of [tech, agent]) await assert.rejects(post('adjustStock', adjustment, user), forbidden)
  for (const quantity of [-1, 1.5, '0', null]) {
    await assert.rejects(post('adjustStock', { ...adjustment, quantity }), error => error.statusCode === 400)
  }
  await assert.rejects(post('adjustStock', { ...adjustment, expectedReserved: 0 }), conflict)
  const result = await post('adjustStock', adjustment)
  assert.deepEqual(result.allocations, before.allocations)
  assert.deepEqual(result.balances.find(row => row.locationId === loc(tech)), before.balances.find(row => row.locationId === loc(tech)))
  assert.deepEqual(result.balances.find(row => row.locationId === 'central'),
    { productId, locationId: 'central', quantity: 2, reserved: 2, available: 0 })
  await post('adjustStock', adjustment)
  await assert.rejects(post('adjustStock', { ...adjustment, commandId: randomUUID() }), conflict)
  await post('adjustStock', { productId, expectedAvailable: 0, expectedReserved: 2, quantity: 5 })
  const current = await inventoryRequest({ ...base, method: 'GET' })
  assert.equal(current.balances.find(row => row.locationId === 'central').quantity, 7)
  const adjustments = current.movements.filter(row => row.type === 'adjustStock')
  assert.equal(adjustments.length, 2)
  assert.ok(adjustments.some(row => row.fromId === 'central' && row.actorId === admin.id && row.previousAvailable === 1 && row.newAvailable === 0 && row.quantity === 1))
  assert.ok(adjustments.some(row => row.toId === 'central' && row.quantity === 5))
})
for (const kind of ['db', 'sql']) test('Inventario ' + kind + ': custodia, reservas, kits, devolución parcial y órdenes', async t => {
  const connection = await connect(kind, t), state = initial()
  const base = { connection, kind, readState: () => state }
  const read = (user = admin) => inventoryRequest({ ...base, method: 'GET', user })
  const post = (type, fields, user = admin) => inventoryRequest({ ...base, method: 'POST', user, input: { commandId: randomUUID(), type, ...fields } })
  const stock = (view, locationId, prod = productId) => view.balances.find(row => row.locationId === locationId && row.productId === prod)
  assert.deepEqual(await inventoryServiceCoverage({ connection, kind, state }), { coverage: [], receipts: [], availableCentral: [], trackedProductIds: [] })
  assert.equal((await read()).centralId, 'central')
  for (const user of [tech, agent, other]) await post('createLocation', { locationType: 'person', referenceId: user.id })
  await post('createLocation', { locationType: 'vehicle', referenceId: 'van' })
  const receive = { productId, quantity: 5, commandId: 'repeat' }
  await post('receive', receive)
  assert.equal(stock(await post('receive', receive), 'central').quantity, 5)
  await assert.rejects(post('receive', { ...receive, quantity: 1 }), conflict)
  await assert.rejects(post('receive', { productId, quantity: 9 }, tech), forbidden)
  await assert.rejects(post('transfer', { fromId: 'central', toId: loc(agent), serviceId: 'one', productId, quantity: 1 }), forbidden)
  const reserve = await post('reserve', { serviceId: 'one', productId, quantity: 4 })
  const errors = await Promise.allSettled([post('reserve', { serviceId: 'one', productId, quantity: 1 }), post('reserve', { serviceId: 'one', productId, quantity: 1 })])
  assert.ok(errors.every(r => r.status === 'rejected' && conflict(r.reason)))
  assert.equal(stock(reserve, 'central').available, 1)
  const a = reserve.allocations[0]
  const sent = await post('transfer', { fromId: 'central', toId: loc(tech), allocationId: a.id, productId, quantity: 3 })
  assert.equal(stock(sent, 'central').quantity, 2)
  const issued = sent.allocations.find(row => row.kind === 'issued')
  await assert.rejects(post('settle', { serviceId: 'one', items: [{ allocationId: issued.id, installed: 1 }] }, other), forbidden)
  const passed = await post('handover', { allocationId: issued.id, toId: loc(other), quantity: 1 }, tech)
  assert.equal(stock(passed, loc(tech)).quantity, 2)
  assert.equal(passed.balances.some(row => row.locationId === loc(other)), false)
  assert.ok(!passed.services.some(s => s.id === 'two'))
  const settled = await post('settle', { serviceId: 'one', items: [{ allocationId: issued.id, installed: 1, expectedQuantity: 2 }] }, tech)
  assert.equal(settled.returns[0].quantity, 1)
  assert.equal(stock(settled, loc(tech)).available, 0)
  assert.equal(settled.movements.find(m => m.type === 'install').customerId, 'account-a')
  const ret = settled.returns[0].id
  await post('declareReturn', { items: [{ returnId: ret, quantity: 1 }] }, tech)
  assert.equal(stock(await read(), 'central').quantity, 2)
  await post('confirmReturn', { items: [{ returnId: ret, quantity: 1 }] })
  assert.equal(stock(await read(), 'central').quantity, 3)
  assert.equal((await read(tech)).returns.length, 0)
  assert.equal(await inventoryProductPhotoAllowed({ connection, kind, user: tech, productId }), true)
  assert.equal(await inventoryProductPhotoAllowed({ connection, kind, user: tech, productId: secondId }), false)
  assert.equal(await inventoryProductPhotoAllowed({ connection, kind, user: { id: 'visitor', roleCode: 'operator' }, productId }), false)
  await assert.rejects(post('confirmReturn', { returnId: ret, quantity: 1 }), conflict)
  state.history[0].status = 'Cancelado'
  const cancel = await read()
  assert.equal(cancel.allocations.length, 0)
  assert.equal(cancel.returns[0].locationId, loc(other))
  assert.equal(stock(cancel, 'central').available, 3)
  await post('receive', { productId: secondId, quantity: 1 })
  await post('createKit', { name: 'Kit comercial', items: [{ productId, quantity: 2 }, { productId: secondId, quantity: 1 }] })
  await assert.rejects(post('transfer', { fromId: 'central', toId: loc(agent), items: [{ productId, quantity: 2 }, { productId: secondId, quantity: 2 }] }), conflict)
  assert.equal(stock(await read(), 'central').quantity, 3)
  await post('transfer', { fromId: 'central', toId: loc(agent), items: [{ productId, quantity: 2 }, { productId: secondId, quantity: 1 }] })
  const free = await read(agent)
  assert.equal(free.kits[0].items.length, 2)
  assert.equal(free.returns.length, 0)
  await assert.rejects(post('assign', { locationId: loc(agent), serviceId: 'one', productId, quantity: 1 }, agent), conflict)
  const opportunity = await post('assign', { locationId: loc(agent), serviceId: 'two', items: [{ productId, quantity: 2 }, { productId: secondId, quantity: 1 }] }, agent)
  const done = await post('settle', { serviceId: 'two', items: opportunity.allocations.map(row => ({ allocationId: row.id, installed: row.productId === productId ? 1 : 0 })) }, agent)
  assert.equal(stock(done, loc(agent)).available, 1)
  assert.equal(stock(done, loc(agent), secondId).available, 1)
  assert.deepEqual(done.returns, [])
  const recall = await post('requestReturn', { locationId: loc(agent), productId, quantity: 1 })
  assert.equal(stock(recall, loc(agent)).available, 0)
  assert.equal((await read(agent)).returns[0].reason, 'recall')

  // The supplier order and physical stock are independent until receipt.
  state.history.push({ id: 'ordered', client: 'Cliente de pedido', date: '2026-12-10', service: 'Instalación', technicianIds: [tech.id],
    status: 'Pendiente', materials: [{ productId, quantity: 2, stockQuantity: 0, name: 'Panel' }] })
  const orders = input => materialOrdersRequest({ ...base, user: admin, method: input ? 'POST' : 'GET', input })
  const pending = (await orders()).pending.find(row => row.client === 'Cliente de pedido')
  const purchase = (await orders({ commandId: 'purchase', number: 'IR-250', items: [{ key: pending.key, quantity: pending.quantity }] })).orders[0]
  const received = { orderId: purchase.id, itemKey: pending.key, productId, quantity: 1 }
  const partial = await post('receive', received)
  assert.equal(partial.receipts[0].quantity, 1)
  assert.equal(partial.allocations.find(r => r.serviceId === 'ordered').quantity, 1)
  await assert.rejects(post('receive', { ...received, quantity: 2 }), conflict)
  assert.equal((await inventoryServiceCoverage({ connection, kind, state })).coverage.find(r => r.serviceId === 'ordered').quantity, 1)
  await post('receive', { productId: secondId, quantity: 3 })
  await post('transfer', { fromId: 'central', toId: loc(other), productId: secondId, quantity: 3 })
  const batchReturn = await post('requestReturn', { locationId: loc(other), productId: secondId, quantity: 3 })
  const pendingReturn = batchReturn.returns.find(row => row.productId === secondId)
  await post('declareReturn', { returnId: pendingReturn.id, quantity: 2 }, other)
  const receivedOne = await post('confirmReturn', { returnId: pendingReturn.id, quantity: 1 })
  const left = receivedOne.returns.find(row => row.id === pendingReturn.id)
  assert.equal(left.quantity, 2)
  assert.equal(left.declaredQuantity, 1)
  assert.equal(stock(receivedOne, loc(other), secondId).quantity, 2)
  assert.equal(stock(receivedOne, loc(other), secondId).available, 0)
})

for (const kind of ['db', 'sql']) test('Inventario ' + kind + ': última unidad, rendición de varias jornadas y alcance personal', async t => {
  const connection = await connect(kind, t), state = initial()
  const base = { connection, kind, readState: () => state }
  const read = (user = admin, params = {}) => inventoryRequest({ ...base, ...params, user, method: 'GET' })
  const post = (type, fields, user = admin) => inventoryRequest({ ...base, user, method: 'POST', input: { commandId: randomUUID(), type, ...fields } })
  for (const user of [tech, other]) await post('createLocation', { locationType: 'person', referenceId: user.id })
  await post('receive', { productId, quantity: 1 })
  const contenders = await Promise.allSettled(['one', 'two'].map(serviceId => post('reserve', { serviceId, productId, quantity: 1 })))
  assert.equal(contenders.filter(r => r.status === 'fulfilled').length, 1)
  assert.ok(conflict(contenders.find(r => r.status === 'rejected').reason))
  const reserved = (await read()).allocations[0]
  await post('release', { allocationId: reserved.id, quantity: 1 })
  const first = state.history[0]
  first.serviceJourney = { id: 'journey', total: 2, index: 1 }
  state.history.push({ ...first, id: 'last', serviceJourney: { ...first.serviceJourney, index: 2 }, materials: [] })
  await post('receive', { productId, quantity: 3 })
  const issued = await post('transfer', { fromId: 'central', toId: loc(tech), serviceId: 'one', productId, quantity: 4 })
  const allocationId = issued.allocations[0].id
  first.status = 'Avance registrado'
  const intermediate = await post('settle', { serviceId: 'one', items: [{ allocationId, installed: 1, expectedQuantity: 4 }] }, tech)
  assert.equal(intermediate.allocations[0].quantity, 3)
  assert.equal(intermediate.returns.length, 0)
  const final = state.history.find(r => r.id === 'last')
  final.status = 'Completado'
  final.technicianIds = []
  await assert.rejects(post('settle', { serviceId: 'last', items: [{ allocationId, installed: 2, expectedQuantity: 4 }] }, tech), conflict)
  const focused = await read(tech, { serviceId: 'last' })
  assert.equal(focused.allocations[0].id, allocationId)
  assert.ok(focused.services.some(r => r.id === 'last'))
  const end = await post('settle', { serviceId: 'last', items: [{ allocationId, installed: 2, expectedQuantity: 3 }] }, tech)
  assert.equal(end.installed[0].quantity, 3)
  assert.equal(end.returns[0].quantity, 1)
  const installations = (scope, id, user = admin) => read(user, { installedFor: scope, installedId: id })
  assert.equal((await installations('service', 'last')).items.reduce((n, row) => n + row.quantity, 0), 3)
  const entries = (await installations('customer', 'account-a')).items
  assert.equal(entries.length, 2)
  assert.ok(entries.every(row => row.name && row.model && row.actorName === tech.name && row.at && row.serviceId))
  // An assigned PIG may be linked or corrected after a provisional service.
  first.customerId = 'new-account'
  final.customerId = 'new-account'
  assert.equal((await installations('customer', 'new-account')).items.length, 2)
  assert.equal((await installations('customer', 'account-a')).items.length, 0)
  await assert.rejects(installations('service', 'one', tech), forbidden)
  assert.ok(!JSON.stringify(await read(agent, { serviceId: 'one' })).includes('Cliente A'))
  await post('declareReturn', { returnId: end.returns[0].id, quantity: 1 }, tech)
  assert.equal((await read(admin, { notice: true })).items[0].target.type, 'inventory-returns')
  state.employees[1].status = 'Inactivo'
  await assert.rejects(read(tech), forbidden)
})
