const test = require('node:test')
const assert = require('node:assert/strict')
const { assignmentDetails, setRescheduleAssignment, assertAssignmentUnchanged } = require('../api/_lib/reschedule-assignment.cjs')
const { rescheduleRequestKey, currentRescheduleAssignment } = require('../api/_lib/reschedule-assignment-model.cjs')
const endpoint = require('../api/_lib/endpoint-policy.cjs')
const record = { id: 'r', status: 'Requiere revisión', technicalStatus: 'Reprogramación solicitada', date: '2026-12-01', technicalReportedAt: '2026-12-01T17:00:00Z', technicianIds: ['assigned'] }
const admin = { id: 'a', roleCode: 'administrator', name: 'Admin' }
const permissions = { __catalogV2: true, 'records.read': true, 'history.view': true, 'planning.reschedule': true, 'notifications.rescheduling': true }
const state = {
  history: [record], customers: [],
  roles: [
    { id: 'admin', name: 'Administrador', code: 'administrator' },
    { id: 'coord', name: 'Coordinador', code: 'coordinator', permissions },
    { id: 'scoped', name: 'Limitado', permissions: { ...permissions, 'scope.services.write.assigned': true } },
    { id: 'silent', name: 'Sin aviso', permissions: { ...permissions, 'notifications.rescheduling': false } }
  ],
  employees: [
    { id: 'a', name: 'Admin', roleId: 'admin' }, { id: 'b', name: 'Beatriz', roleId: 'coord' },
    { id: 'disabled', name: 'Baja', roleId: 'coord', status: 'Inactivo' },
    { id: 'other', name: 'Otro', roleId: 'scoped' }, { id: 'assigned', firstName: 'Ana', lastName: 'López', roleId: 'scoped' },
    { id: 'silent', name: 'Silvia', roleId: 'silent' }
  ]
}
const command = { recordId: record.id, requestKey: rescheduleRequestKey(record), expectedAssigneeId: '', assigneeId: 'b' }

test('lista únicamente responsables que pueden gestionar este servicio y recibir el aviso', () => {
  const result = assignmentDetails(state, record.id, admin)
  assert.deepEqual(result.candidates.map(item => item.id), ['a', 'assigned', 'b'])
  assert.equal(result.candidates[1].name, 'Ana López')
  assert.deepEqual(Object.keys(result.candidates[0]).sort(), ['id', 'name'])
  for (const assigneeId of ['no-existe', 'other', 'disabled', 'silent']) {
    assert.throws(() => setRescheduleAssignment(state, { ...command, assigneeId }, admin), { statusCode: 400 })
  }
  const readOnly = { id: 'a', permissions: { ...permissions, 'planning.reschedule': false } }
  assert.throws(() => assignmentDetails(state, record.id, readOnly), { statusCode: 403 })
  assert.throws(() => endpoint.assertEndpointPermission(readOnly, 'POST', '/history/reschedule-assignment'), { statusCode: 403 })
  assert.throws(() => setRescheduleAssignment(state, command, { id: 'other', permissions: state.roles[2].permissions }), { statusCode: 403 })
})

test('asigna, permite un traspaso y evita sobreescribir otra asignación concurrente', () => {
  const first = setRescheduleAssignment(state, command, admin)
  assert.deepEqual(first.after, { ...record, rescheduleAssignment: { assigneeId: 'b', name: 'Beatriz', requestKey: command.requestKey } })
  assert.throws(() => setRescheduleAssignment(first.state, command, admin), { statusCode: 409 })
  const next = setRescheduleAssignment(first.state, { ...command, expectedAssigneeId: 'b', assigneeId: 'a' }, admin)
  assert.equal(assignmentDetails(next.state, record.id, admin).assigneeId, 'a')
  const last = setRescheduleAssignment(next.state, { ...command, expectedAssigneeId: 'a', assigneeId: '' }, admin)
  assert.deepEqual(last.after, record)
  assert.equal(setRescheduleAssignment(last.state, { ...command, assigneeId: '' }, admin).state, last.state)
})

test('el guardado genérico no puede introducir, quitar ni cambiar de responsable mientras se gestiona el mismo pedido', () => {
  const { after } = setRescheduleAssignment(state, command, admin)
  assert.throws(() => assertAssignmentUnchanged(record, after), { statusCode: 409 })
  assert.throws(() => assertAssignmentUnchanged(after, record), { statusCode: 409 })
  assert.throws(() => assertAssignmentUnchanged(after, { ...after, rescheduleAssignment: { ...after.rescheduleAssignment, assigneeId: 'other' } }), { statusCode: 409 })
  assert.doesNotThrow(() => assertAssignmentUnchanged(after, { ...after, internalNote: 'Detalle' }))
  const resolved = { ...record, status: 'Pendiente' }
  assert.doesNotThrow(() => assertAssignmentUnchanged(after, resolved))
  assert.throws(() => setRescheduleAssignment({ ...state, history: [resolved] }, command, admin), { statusCode: 409 })
  const newVisit = { ...after, technicalReportedAt: '2026-12-03T17:00:00Z' }
  assert.equal(currentRescheduleAssignment(newVisit), null)
  const empty = setRescheduleAssignment({ ...state, history: [newVisit] }, { ...command, requestKey: rescheduleRequestKey(newVisit), assigneeId: '' }, admin)
  assert.equal(empty.assignment, null)
  assert.throws(() => setRescheduleAssignment({ ...state, history: [newVisit] }, command, admin), { statusCode: 409 })
})
