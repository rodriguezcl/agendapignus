const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { materialOrdersRequest } = require('../api/_lib/material-orders.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')

const admin = { id: 'admin', name: 'Administración', roleCode: 'administrator' }
const reader = { id: 'reader', roleCode: 'operator', permissions: { __catalogV2: true, 'weekly.view': true, 'records.read': true, 'scope.services.read.assigned': true } }
const material = { productId: 'camera', quantity: 3, stockQuantity: 1, name: 'Cámara IP' }
const service = id => ({ id, client: `Cliente ${id}`, service: 'Instalación de cámaras', date: '2026-12-09', technicianIds: id === 'a' ? [reader.id] : [], materials: [{ ...material }] })
const fixture = () => ({ history: [service('a'), service('b')], agenda: { weekly: {} } })
const postItems = rows => rows.map(({ key, quantity }) => ({ key, quantity }))
const conflict = error => error.statusCode === 409

for (const kind of ['db', 'sql']) {
  test(`pedidos de materiales ${kind}: cantidades, historial, permisos y reintentos`, async t => {
    let connection
    if (kind === 'db') {
      connection = new DatabaseSync(':memory:')
      t.after(() => connection.close())
    } else {
      const { PGlite } = await import('@electric-sql/pglite')
      const pg = await PGlite.create()
      connection = pgliteAdapter(pg)
      connection.begin = callback => pg.transaction(tx => callback(pgliteAdapter(tx)))
      t.after(() => pg.close())
    }
    const state = fixture()
    const request = (user = admin, input, service, notice) => materialOrdersRequest({ connection, kind, user, method: input ? 'POST' : 'GET', input, service, notice, readState: () => state })
    const notices = user => request(user, undefined, undefined, true)
    const initial = await request()
    assert.deepEqual(initial.pending.map(row => row.quantity), [2, 2])
    assert.ok(initial.pending.every(row => row.canOrder))
    const [notice] = (await notices()).items
    assert.equal(notice.title, 'Materiales pendientes de pedir')
    assert.equal(notice.detail, 'Quedan 4 unidades por pedir al proveedor.')
    assert.deepEqual(notice.target, { type: 'material-orders' })
    assert.equal(notice.soundKeys.length, 2)
    assert.ok(!JSON.stringify(notice).includes('Cliente'))
    assert.deepEqual(await notices(reader), { items: [] })
    const scoped = { ...reader, permissions: { ...reader.permissions, 'planning.edit': true, 'scope.services.write.assigned': true } }
    const [scopedNotice] = (await notices(scoped)).items
    assert.equal(scopedNotice.detail, 'Quedan 2 unidades por pedir al proveedor.')
    assert.equal(scopedNotice.soundKeys.length, 1)
    assert.ok(notice.soundKeys.includes(scopedNotice.soundKeys[0]))
    assert.deepEqual(await notices({ ...scoped, permissions: { ...scoped.permissions, 'notifications.materialOrders': false } }), { items: [] })
    const input = { number: 'IR-751', items: postItems(initial.pending), commandId: 'original' }
    await assert.rejects(request(reader, input), error => error.statusCode === 403)
    await assert.rejects(request(admin, { ...input, items: [...input.items.slice(0, 1), { ...input.items[1], quantity: 1 }] }), conflict)
    assert.equal((await request()).pending.length, 2, 'un conflicto no aplica parte de la selección')

    const [left, right] = await Promise.allSettled([request(admin, input), request(admin, { ...input, commandId: 'another' })])
    const succeeded = [left, right].filter(result => result.status === 'fulfilled')
    assert.equal(succeeded.length, 1)
    assert.ok(conflict([left, right].find(result => result.status === 'rejected').reason))
    const registered = succeeded[0].value
    assert.deepEqual(registered.pending, [])
    assert.deepEqual(await notices(), { items: [] })
    assert.equal(registered.orders[0].number, 'IR-751')
    assert.deepEqual(registered.orders[0].items.map(row => row.quantity), [2, 2])
    assert.deepEqual((await request(reader)).orders[0].items.map(item => item.client), ['Cliente a'])
    assert.deepEqual((await request(reader, undefined, 'history:a')).materials, [
      { productId: 'camera', quantity: 2, stock: 1, numbers: ['IR-751'] }
    ])
    assert.deepEqual((await request(reader, undefined, 'history:b')).materials, [])
    state.history[0].sourceTaskId = 'task-a'
    assert.deepEqual((await request(reader, undefined, 'task:task-a')).materials,
      (await request(reader, undefined, 'history:a')).materials)
    const completedId = left.status === 'fulfilled' ? 'original' : 'another'
    assert.equal((await request(admin, { ...input, commandId: completedId })).orders.length, 1)
    await assert.rejects(request(admin, { ...input, number: 'IR-752', commandId: completedId }), conflict)
    assert.equal(state.history[0].materials[0].stockQuantity, 1)

    state.history[0].materials[0].quantity = 4
    state.history[0].materials[0].stockQuantity = 3
    let updated = await request()
    assert.deepEqual(updated.pending.map(row => row.quantity), [1])
    assert.equal((await notices()).items[0].detail, 'Queda 1 unidad por pedir al proveedor.')
    assert.equal(updated.orders[0].items[0].quantity, 2)
    updated = await request(admin, { number: 'IR-752', commandId: 'extra', items: postItems(updated.pending) })
    assert.deepEqual(updated.pending, [])
    assert.deepEqual(await notices(), { items: [] })
    assert.deepEqual(updated.orders.map(order => order.number).sort(), ['IR-751', 'IR-752'])
    assert.deepEqual((await request(admin, undefined, 'history:a')).materials, [
      { productId: 'camera', quantity: 1, stock: 3, numbers: ['IR-751', 'IR-752'] }
    ])
  })
}
