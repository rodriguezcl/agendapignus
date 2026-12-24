const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { randomUUID } = require('node:crypto')
const { ticketRequest, storeFor } = require('../api/_lib/tickets-http.cjs')
const { cctvRequest } = require('../api/_lib/cctv-http.cjs')
const { pendingContacts } = require('../api/_lib/technician-agenda-gate.cjs')

const tech = { id: 't', roleCode: 'technician', name: 'Técnico de prueba' }
const admin = { id: 'admin', roleCode: 'administrator', name: 'Administración' }
const customer = {
  customerId: 'c', account: 'PIG-0001', name: 'Objetivo demo', cctvService: true,
  address: 'Calle Sintética 123', phone: '3510000000', cctvRequirement: 'Otro',
  cctvRequirementDetail: 'Calle Sintética 123, 3510000000'
}
const hidden = data => assert.doesNotMatch(JSON.stringify(data), /Sintética|3510000000/)
const visible = data => {
  assert.match(JSON.stringify(data), /Sintética/)
  assert.match(JSON.stringify(data), /3510000000/)
}

test('La protección sigue a la cuenta o al ticket vinculado y respeta las asignaciones de otros técnicos', () => {
  const pending = { id: 'job', sourceTicketId: 'source', client: 'PIG-0001 Objetivo demo', technicianIds: ['t'] }
  const blocked = pendingContacts([pending, { customerId: 'other', technicianIds: ['other'] }], tech)
  assert.equal(blocked.ticket({ customerSnapshot: { account: 'pig-0001' } }), true)
  assert.equal(blocked.ticket({ id: 'source' }), true)
  assert.equal(blocked.ticket({ serviceIds: ['job'] }), true)
  assert.equal(blocked.ticket({ customerId: 'other' }), false)
  assert.equal(pendingContacts([{ ...pending, startedAt: '2026-12-24T13:00:00Z' }], tech).active, false)
})

test('Tickets, duplicados, campana y CCTV protegen la cuenta pendiente y recuperan los datos originales al iniciar', async t => {
  const connection = new DatabaseSync(':memory:')
  t.after(() => connection.close())
  const current = {
    id: 'job', customerId: 'c', clientAccount: customer.account, client: customer.name,
    date: '2026-12-24', time: '09:30', service: 'Service de cámaras', status: 'Pendiente',
    technicianIds: ['t'], address: customer.address, phone: customer.phone
  }
  const previous = { ...current, id: 'previous', date: '2026-12-23', status: 'Completado', technicalStatus: 'Completado' }
  const state = {
    employees: [tech, admin].map(user => ({ ...user, status: 'Activo' })), customers: [customer],
    history: [current, previous], agenda: { weekly: {} }, services: [], vehicles: []
  }
  const get = async (route, query, user = tech) => (await (route === '/tickets' ? ticketRequest : cctvRequest)({
    connection, kind: 'db', user, state, method: 'GET', route, query
  })).body
  const tickets = (query, user) => get('/tickets', query, user)
  const store = storeFor(connection, 'db')
  const { ticket } = await store.run(tech, state, {
    action: 'create', commandId: randomUUID(), title: 'Revisión ' + customer.cctvRequirementDetail,
    description: customer.cctvRequirementDetail, customerId: 'c', origin: 'technical', serviceId: previous.id,
    categoryId: 'alarm', subcategoryId: 'repeated', eventType: 'Intrusión', zone: 'Puerta'
  })
  const id = ticket.id
  const account = { customerId: 'c', serviceId: current.id }
  const original = await tickets({ id }, admin)
  visible(original)
  const list = await tickets({ compact: '1' })
  assert.equal(list.items[0].id, id)
  assert.equal(list.items[0].contactPendingStart, true)
  hidden(list)
  hidden(await tickets({}))
  hidden(await tickets({ id }))
  hidden(await tickets({ view: 'duplicates', ...account }))
  hidden(await tickets({ view: 'duplicateDetail', ...account, id }))
  assert.equal((await tickets({ q: customer.phone })).total, 0)
  assert.equal((await tickets({ q: customer.account })).total, 1)
  assert.equal((await tickets({ view: 'customers', q: customer.phone })).items.length, 0)
  hidden(await get('/cctv', {}))
  hidden(await get('/cctv', account))
  visible(await get('/cctv', account, admin))
  for (const fallback of [false, true]) {
    if (fallback) connection.prepare('UPDATE pignus_ticket_notifications SET read_at=?').run('2026-12-24T12:00:00Z')
    const { notifications } = await tickets({ view: 'notifications' })
    assert.equal(notifications[0].target.ticketId, id)
    hidden(notifications)
  }
  current.startedAt = '2026-12-24T13:00:00Z'
  visible(await tickets({ id }))
  visible(await tickets({ view: 'notifications' }))
  visible(await get('/cctv', account))
  assert.equal((await tickets({ q: customer.phone })).total, 1)
  assert.deepEqual((await tickets({ id }, admin)).ticket.messages, original.ticket.messages)
})
