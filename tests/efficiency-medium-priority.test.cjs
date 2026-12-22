const test = require('node:test')
const assert = require('node:assert/strict')

test('solo marcar avisos de tickets como leídos evita invalidar Formularios', async () => {
  const { affectsRegistration } = await import('../shared/registration/notifications.mjs')
  const read = { type: 'tickets-changed', detail: { action: 'markNotificationsRead' } }
  assert.equal(affectsRegistration(read), false)
  assert.equal(affectsRegistration({ ...read, type: 'registration-changed' }), true)
  assert.equal(affectsRegistration({ type: 'tickets-changed' }), true)
  for (const action of ['formReceipt', 'merge', 'assign', 'unknown']) {
    assert.equal(affectsRegistration({ type: 'tickets-changed', detail: { action } }), true)
  }
})

test('la compilación conserva cada modelo, foto, origen y texto de referencia del catálogo', async () => {
  const { packReferences } = await import('../scripts/compact-product-references.mjs')
  const { productReferences } = require('../shared/product-references.cjs')
  for (const name of ['dahua', 'alarm', 'perimeter']) {
    const original = require('../src/features/cctv/domain/' + name + '-product-images.json')
    const json = JSON.stringify(packReferences(original, name === 'alarm'))
    assert.ok(Buffer.byteLength(json) < Buffer.byteLength(JSON.stringify(original)))
    assert.deepEqual(productReferences(JSON.parse(json)), original)
    assert.equal(productReferences(original), original)
  }
})

test('reservas conserva la primera coincidencia por tarea o historial y las exclusiones por feriado', async () => {
  const { availability } = require('../api/_lib/sales-booking.cjs')
  const date = '2026-12-15'
  const input = { date, estimatedMinutes: 60, coordinates: [-31.4, -64.2], locationConfirmed: true }
  const options = { now: new Date('2026-12-14T13:00:00Z'), holidays: [], env: {} }
  const task = { taskId: 'source', historyId: 'row', serviceId: 's', service: 'Alarma', time: '10:00' }
  const team = { teamId: 'one', memberIds: ['t'], members: ['T'], tasks: [task] }
  const visit = { date, serviceId: 's', service: 'Alarma', technicianIds: ['t'], teamId: 'one', status: 'Pendiente' }
  const earlier = { ...visit, id: 'other', sourceTaskId: 'source', time: '10:00' }
  const later = { ...visit, id: 'row', time: '15:00' }
  const state = { customers: [], employees: [{ id: 't', status: 'Activo' }], services: [{ id: 's', estimatedMinutes: 60 }],
    agenda: { weekly: { [date]: { teams: [team] } } }, history: [earlier, later] }
  const times = async history => (await availability({ ...state, history }, input, options)).slots.map(slot => slot.time)
  const first = await times([earlier, later]), reversed = await times([later, earlier])
  assert.ok(!first.includes('10:00') && first.includes('15:00'))
  assert.ok(reversed.includes('10:00') && !reversed.includes('15:00'))
  assert.deepEqual((await availability(state, input, { ...options, holidays: [{ date }] })).slots, [])
})

test('las etiquetas de Agenda conservan bajas y numeración parcial por trabajo', async () => {
  const { createJourneyLabeler, journeyLabel } = await import('../src/domain/agenda/journey-progress.mjs')
  const row = (id, index, fields) => ({ serviceJourney: { id, index, total: 4 }, ...fields })
  const history = [row('A', 1), row('A', 2, { technicalStatus: 'Cancelado' }), row('A', 3),
    row('A', 4, { journeyActiveIndexes: [1, 4] }), row('B', 1, { status: 'Cancelado' }), row('B', 2), {}]
  const label = createJourneyLabeler(history)
  for (const record of history) assert.equal(label(record), journeyLabel(record, history))
})

test('Planificación encuentra alias y viernes originales sin sobrescribir informes de otras proyecciones', async () => {
  const { indexGeneratedControls, sameGeneratedVehicleControl, prepareVehicleControlGeneration } =
    await import('../src/features/agenda/application/vehicle-control-generation.mjs')
  const friday = '2026-12-18'
  const first = { vehicleControl: true, id: 'a', vehicleId: '1', date: friday }
  const second = { ...first, id: 'b', vehicleId: 2 }
  const generated = [first, second, { ...first, id: 'c', sourceTaskId: 'z', vehicleId: 3 }]
  const tasks = [{ vehicleControl: true, vehicleId: 1, taskId: 'b' },
    { ...second, id: 'old', date: '2026-12-17', vehicleControlScheduledFriday: friday },
    { vehicleControl: true, historyId: 'z', technicalStatus: 'Completado' }, { id: 'a' }]
  const matches = indexGeneratedControls(generated)
  for (const task of tasks) {
    assert.deepEqual(new Set(matches(task, friday)), new Set(generated.filter(row => sameGeneratedVehicleControl(task, row, friday))))
  }
  const snapshot = { history: [{ ...first, id: 'old', status: 'Pendiente' }, { ...first, completedAt: 'done' }],
    agenda: { weekly: { [friday]: { teams: [{ tasks }] } } } }
  const result = prepareVehicleControlGeneration(snapshot, generated, '2026-12-14')
  assert.deepEqual(result.records.map(row => row.id), ['b'])
  assert.equal(result.history[1].completedAt, 'done')
})

test('la campana puede omitir seguimientos sin alterar el selector general ni otros avisos', async () => {
  const { selectDashboardNotifications } = await import('../src/domain/dashboard/dashboard-notifications.mjs')
  const input = { today: '2026-12-15', isAdministrator: true, history: [{ id: 'a', date: '2026-12-15',
    status: 'Completado', followup: { status: 'Pendiente', description: 'Prueba', type: 'Revisión' } }] }
  const all = selectDashboardNotifications(input)
  assert.ok(all.some(n => n.target?.type === 'followup'))
  assert.deepEqual(selectDashboardNotifications({ ...input, includeFollowups: false }), all.filter(n => n.target?.type !== 'followup'))
})

test('Mapa conserva el mismo alcance al aplicar calidad sobre el conjunto ya filtrado', async () => {
  const { filterSubscriberMap } = await import('../src/domain/customers/subscriber-map.mjs')
  const rows = ['coordinates', 'missing', 'approximate'].flatMap(quality => ['A', 'B'].map(zone => ({
    quality, zone, city: 'Centro', coordinates: quality === 'missing' ? null : [-31, -64], customer: { name: 'María' }
  })))
  const area = { zone: 'A', city: 'Centro', search: 'maria' }
  const scoped = filterSubscriberMap(rows, area)
  assert.equal(scoped.length, 3)
  for (const quality of ['', 'coordinates', 'missing', 'located', 'approximate']) {
    assert.deepEqual(quality ? filterSubscriberMap(scoped, { quality }) : scoped, filterSubscriberMap(rows, { ...area, quality }))
  }
})
