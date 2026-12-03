import rescheduleAssignment from '../../../api/_lib/reschedule-assignment-model.cjs'
import agendaGate from '../../../api/_lib/technician-agenda-gate.cjs'

export function countYearToDateCompletedRecords(records, { throughDate, matches = () => true }) {
  const year = String(throughDate || '').slice(0, 4)
  if (!/^\d{4}$/.test(year) || typeof matches !== 'function') return 0

  const firstDay = `${year}-01-01`
  return (records || []).filter(record => {
    const date = String(record?.date || '')
    return date >= firstDay
      && date <= throughDate
      && record?.status === 'Completado'
      && matches(record)
  }).length
}

export function countYearToDateAlarmInstallations(records, { throughDate, zone = 'docta', isAlarmRecord, zoneOf }) {
  if (typeof isAlarmRecord !== 'function' || typeof zoneOf !== 'function') return 0
  return countYearToDateCompletedRecords(records, {
    throughDate,
    matches: record => isAlarmRecord(record) && zoneOf(record) === zone
  })
}

const pendingDefinitionStatuses = new Set(['Pendiente', 'Reprogramado', 'Requiere revisión'])

function isReportedCancellation(record) {
  return record?.status === 'Requiere revisión' && record?.technicalStatus === 'Cancelado'
}

export function pendingReschedulingRecords(records) {
  return (records || []).filter(rescheduleAssignment.isPendingReschedule)
}

export function dashboardPendingGroups(records, today) {
  const confirmation = (records || []).filter(record => !isReportedCancellation(record) && record.awaitingConfirmation === true && !['Completado', 'Avance registrado', 'Cancelado', 'Reprogramado'].includes(record.status))
  const rescheduling = pendingReschedulingRecords(records)
  const requests = new Set(rescheduling)
  const pending = pendingDefinitionRecords(records, today).filter(record => !requests.has(record) && record.awaitingConfirmation !== true)
  return {
    today: pending.filter(record => String(record.scheduledDate || record.date || '') === today),
    overdue: pending.filter(record => String(record.scheduledDate || record.date || '') < today),
    rescheduling,
    confirmation
  }
}

export function receivesReschedulingNotice(record, userId) {
  const assignment = rescheduleAssignment.currentRescheduleAssignment(record)
  return !assignment || (userId != null && String(assignment.assigneeId) === String(userId))
}

export function isAssignedUnmanagedService(record, userId) {
  return userId != null && String(userId) !== '' && Array.isArray(record.technicianIds) &&
    record.technicianIds.some(id => id != null && String(id) === String(userId)) && !agendaGate.resolved(record)
}

export function historyReminderRecords(records, filter, userId) {
  if (filter?.recordId) return records.filter(record => String(record.id) === String(filter.recordId))
  if (!filter || !['today', 'overdue', 'rescheduling', 'confirmation'].includes(filter.pendingGroup)) return records
  const group = dashboardPendingGroups(records, filter.date)[filter.pendingGroup]
  if (filter.fromNotification && filter.pendingGroup === 'rescheduling') {
    return group.filter(record => receivesReschedulingNotice(record, userId))
  }
  if (filter.fromNotification && ['today', 'overdue'].includes(filter.pendingGroup)) {
    return group.filter(record => isAssignedUnmanagedService(record, userId))
  }
  return group
}

export function historyStatusLabel(record) {
  if (isReportedCancellation(record)) return 'Cancelado'
  return pendingReschedulingRecords([record]).length ? 'Reprogramación pendiente' : record?.status || 'Pendiente'
}

export function pendingDefinitionRecords(records, today) {
  return (records || []).filter(record => {
    if (isReportedCancellation(record)) return false
    const status = record?.status || 'Pendiente'
    const effectiveDate = String(record?.scheduledDate || record?.date || '')
    return pendingDefinitionStatuses.has(status) && Boolean(effectiveDate) && effectiveDate <= today
  })
}
