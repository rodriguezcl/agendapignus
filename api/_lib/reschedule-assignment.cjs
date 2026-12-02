const { isDeepStrictEqual } = require('node:util')
const catalog = require('./permission-catalog.cjs')
const read = require('./granular-read-policy.cjs')
const { currentRescheduleAssignment, rescheduleRequestKey, isPendingReschedule } = require('./reschedule-assignment-model.cjs')

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode })
}

function canManage(state, record, user) {
  return Boolean(user?.id && catalog.can(user, 'history.view') && catalog.can(user, 'planning.reschedule') &&
    read.serviceReadable(record, user, state) && read.serviceWritable(record, user, state))
}

function assignmentDetails(state, recordId, actor) {
  const record = state.history.find(item => String(item.id) === String(recordId))
  if (!record) fail(404, 'El servicio ya no existe.')
  if (!canManage(state, record, actor)) fail(403, 'No tenés permiso para asignar esta reprogramación.')
  if (!isPendingReschedule(record)) fail(409, 'El servicio ya no tiene una reprogramación pendiente.')
  const { userForEmployee } = require('./core.cjs')
  const candidates = []
  for (const employee of state.employees) {
    if (employee.status === 'Inactivo') continue
    const user = userForEmployee(employee, state.roles)
    if (canManage(state, record, user) && (catalog.roleCode(user) === 'administrator' || catalog.can(user, 'notifications.rescheduling'))) {
      const name = employee.name || [employee.firstName, employee.lastName].filter(Boolean).join(' ')
      candidates.push({ id: String(employee.id), name })
    }
  }
  candidates.sort((a, b) => a.name.localeCompare(b.name, 'es-AR', { sensitivity: 'base' }) || a.id.localeCompare(b.id))
  return { candidates, assigneeId: currentRescheduleAssignment(record)?.assigneeId || '', requestKey: rescheduleRequestKey(record) }
}

function setRescheduleAssignment(state, command, user) {
  if (!command?.recordId || typeof command.assigneeId !== 'string' || typeof command.expectedAssigneeId !== 'string' || typeof command.requestKey !== 'string') {
    fail(400, 'La asignación solicitada no es válida.')
  }
  const details = assignmentDetails(state, command.recordId, user)
  if (details.requestKey !== command.requestKey || details.assigneeId !== command.expectedAssigneeId) {
    fail(409, 'La reprogramación o su responsable cambió. Actualizá los datos antes de guardar.')
  }
  const candidate = details.candidates.find(item => item.id === command.assigneeId)
  if (command.assigneeId && !candidate) fail(400, 'La persona seleccionada no puede gestionar esta reprogramación y recibir su aviso.')
  const before = state.history.find(item => String(item.id) === String(command.recordId))
  if (details.assigneeId === command.assigneeId) return { before, after: before, assignment: currentRescheduleAssignment(before), state }
  const after = { ...before }
  if (candidate) after.rescheduleAssignment = { assigneeId: candidate.id, name: candidate.name, requestKey: details.requestKey }
  else delete after.rescheduleAssignment
  return { before, after, assignment: currentRescheduleAssignment(after), state: { ...state, history: state.history.map(item => item === before ? after : item) } }
}

function assertAssignmentUnchanged(before, after) {
  if (!before?.rescheduleAssignment && !after?.rescheduleAssignment) return
  if (isDeepStrictEqual(before?.rescheduleAssignment, after?.rescheduleAssignment)) return
  if (!after?.rescheduleAssignment && !currentRescheduleAssignment({ ...after, rescheduleAssignment: before?.rescheduleAssignment })) return
  fail(409, 'Modificá el responsable desde la reprogramación pendiente del Historial.')
}

module.exports = { assignmentDetails, setRescheduleAssignment, assertAssignmentUnchanged }
