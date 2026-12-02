// Shared by Agenda and its servers. An assignment belongs to one request
// to reschedule, even when a later visit reuses this history record.
function isPendingReschedule(record) {
  if (!record || record.technicalStatus === 'Cancelado') return false
  return record.status === 'Reprogramación pendiente' || (record.status === 'Requiere revisión' &&
    (record.technicalStatus === 'Reprogramación solicitada' || record.technicianRequest === 'Reprogramación solicitada'))
}

function rescheduleRequestKey(record) {
  if (!isPendingReschedule(record)) return ''
  return JSON.stringify([String(record.id), record.date || '', record.reprogrammedAt || '', record.technicalReportedAt || ''])
}

function currentRescheduleAssignment(record) {
  const assignment = record?.rescheduleAssignment
  return assignment?.assigneeId && isPendingReschedule(record) && assignment.requestKey === rescheduleRequestKey(record) ? assignment : null
}

module.exports = { isPendingReschedule, rescheduleRequestKey, currentRescheduleAssignment }
