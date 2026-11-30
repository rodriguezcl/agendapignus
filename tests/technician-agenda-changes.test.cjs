const test = require('node:test')
const assert = require('node:assert/strict')
const { agendaChangesForAudit } = require('../api/_lib/technician-agenda-changes.cjs')

const today = '2026-11-30', tomorrow = '2026-12-01'
const visit = { id: 'job', date: today, time: '09:00', technicianIds: [1, '2'], teamId: 'team-1', customerId: 'private-customer', address: 'private-address', status: 'Pendiente' }
const event = (before, after, props = {}) => ({
  id: 'audit-1', at: '2026-12-01T01:15:00Z', entity: 'Servicio / historial', action: 'Modificó', before, after, ...props
})
const changes = (before, after, props) => agendaChangesForAudit([event(before, after, props)])
const kinds = notices => notices.map(item => [item.userId, item.kind])

test('un cambio confirmado hoy se dirige una vez a cada técnico y guarda solo el horario', () => {
  const addition = event(null, { ...visit, technicianIds: [1, '1', '2'] }, { action: 'Creó' })
  const notices = agendaChangesForAudit([addition, addition])
  assert.deepEqual(notices, ['1', '2'].map(userId => ({ id: addition.id, at: addition.at, userId, day: today, kind: 'added', time: '09:00', previousTime: '' })))
  assert.deepEqual(kinds(changes(visit, null)), [['1', 'removed'], ['2', 'removed']])
  assert.deepEqual(changes(null, { ...visit, date: tomorrow }), [])
  assert.deepEqual(changes(null, visit, { at: '2026-12-01T03:00:00Z' }), [])
  assert.deepEqual(changes(null, visit, { entity: 'Agenda técnica' }), [])
})

test('reprogramar un servicio entre hoy y mañana avisa solo a los técnicos del turno de hoy', () => {
  const later = { ...visit, date: tomorrow, time: '11:00', technicianIds: ['3'] }
  const out = changes(visit, later)
  assert.deepEqual(kinds(out), [['1', 'removed'], ['2', 'removed']])
  assert.equal(out[0].time, '09:00')
  const incoming = changes(later, visit)
  assert.deepEqual(kinds(incoming), [['1', 'added'], ['2', 'added']])
  assert.equal(incoming[0].previousTime, '')
})

test('una reasignación, una modificación de la visita y una edición administrativa se distinguen', () => {
  const newCrew = { ...visit, technicianIds: ['2', '3'] }
  assert.deepEqual(kinds(changes(visit, newCrew)), [['1', 'removed'], ['3', 'added']])
  const reassigned = changes(visit, { ...newCrew, time: '12:00' })
  assert.deepEqual(kinds(reassigned), [['1', 'removed'], ['2', 'changed'], ['3', 'added']])
  assert.equal(reassigned[0].time, '09:00')
  assert.equal(reassigned[1].previousTime, '09:00')
  assert.equal(reassigned[1].time, '12:00')
  assert.equal(reassigned[2].previousTime, '')
  for (const patch of [{ teamId: 'team-2' }, { customerId: '2' }, { serviceTypes: [{id:'1'}, {id:'3'}] }, { address: 'Otra dirección' }, { estimatedMinutes: 90 }]) {
    assert.deepEqual(kinds(changes(visit, { ...visit, ...patch })), [['1', 'changed'], ['2', 'changed']])
  }
  for (const patch of [{ internalNote: 'nota interna' }, { startedAt: '2026-11-30T13:00:00Z' }, { amount: 999 }, { technicianIds: ['2', 1] }]) {
    assert.deepEqual(changes(visit, { ...visit, ...patch }), [])
  }
})

test('confirmar una reserva de hoy genera un alta; cancelarla o pasarla a confirmar genera un retiro', () => {
  const pending = { ...visit, awaitingConfirmation: true }
  assert.deepEqual(changes(null, pending), [])
  assert.deepEqual(changes(pending, null), [])
  assert.deepEqual(kinds(changes(pending, visit)), [['1', 'added'], ['2', 'added']])
  for (const withdrawn of [pending, { ...visit, status: 'Cancelado' }, { ...visit, status: 'Reprogramado' }]) {
    assert.deepEqual(kinds(changes(visit, withdrawn)), [['1', 'removed'], ['2', 'removed']])
  }
})

test('el informe técnico, el trabajo completado y los datos auxiliares no retiran un turno', () => {
  for (const status of ['Completado', 'Avance registrado']) assert.deepEqual(changes(visit, { ...visit, status }), [])
  assert.deepEqual(changes(visit, { ...visit, status: 'Cancelado' }, { action: 'Informó estado técnico' }), [])
  assert.deepEqual(changes(visit, { ...visit, time: '08:20' }, { action: 'Adelantó e inició servicio' }), [])
  assert.deepEqual(changes(visit, { ...visit, status: 'Requiere revisión', technicianRequest: 'Reprogramación solicitada' }), [])
  assert.deepEqual(changes({ ...visit, status: 'Completado' }, null), [])
  assert.deepEqual(changes({ note: 'seguimiento' }, { items: [] }), [])
  assert.deepEqual(changes(visit, visit), [])
})

test('los controles se identifican incluso por su código anterior y los omitidos por una pausa no generan aviso', () => {
  const control = { ...visit, serviceId: 'vehicle-weekly-control' }
  assert.equal(changes(null, control)[0].vehicleControl, true)
  assert.deepEqual(changes(control, { ...control, status: 'Cancelado', vehicleControlSkippedDuringPause: true }), [])
})
