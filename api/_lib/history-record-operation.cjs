const { SALE_FIELDS } = require('../../shared/installation-sale.cjs')

function historyRecordMatchesTask(task, record) {
  return Boolean(
    (task?.historyId && String(task.historyId) === String(record?.id)) ||
    (record?.sourceTaskId && task?.taskId && String(task.taskId) === String(record.sourceTaskId))
  )
}

function synchronizeAgendaHistoryRecord(value, previous, next) {
  if (Array.isArray(value)) return value.map(item => synchronizeAgendaHistoryRecord(item, previous, next))
  if (!value || typeof value !== 'object') return value
  const shared = previous.serviceJourney && value.serviceJourney?.id === previous.serviceJourney.id ? { ...require('./journey-identity.cjs').identityPatch(previous, next), ...(next.collectionReview ? { collectionReview: next.collectionReview } : {}) } : {}
  const matched = historyRecordMatchesTask(value, previous)
  const updated = matched ? {
    ...value,
    ...shared,
    status: next.status,
    ...(next.serviceJourney ? { serviceJourney: next.serviceJourney } : {}),
    ...(next.serviceJourney ? { journeyClosedAt: next.journeyClosedAt || '', technicalStatus: next.technicalStatus || '', technicalReportedAt: next.technicalReportedAt || '' } : {}),
    ...(next.workCompletion?.corrections?.length ? Object.fromEntries(['technicalStatus', 'technicalObservation', 'technicalReportedAt', 'technicalReportedById', 'technicalReportedByName', 'technicianRequest', 'alarmZones'].map(key => [key, next[key]])) : {}),
    awaitingConfirmation: next.awaitingConfirmation === true,
    scheduledDate: next.scheduledDate || '',
    customerId: next.customerId ?? value.customerId,
    clientAccount: next.clientAccount ?? value.clientAccount,
    clientNameAtService: next.clientNameAtService ?? value.clientNameAtService,
    client: next.client ?? value.client,
    serviceId: next.serviceId ?? value.serviceId,
    ...(next.serviceTypes ? { serviceTypes: next.serviceTypes } : {}),
    service: next.service ?? value.service,
    ...(next.workCompletion ? { workCompletion: next.workCompletion, amount: next.amount, paymentMethod: next.paymentMethod, serviceCharges: next.serviceCharges, collectionReview: next.collectionReview, collectionCancellation: next.collectionCancellation } : {}),
    estimatedMinutes: next.estimatedMinutes ?? value.estimatedMinutes,
    estimatedMinutesCustomized: next.estimatedMinutesCustomized ?? value.estimatedMinutesCustomized,
    technicianIds: next.technicianIds ?? value.technicianIds,
    technicians: next.technicians ?? value.technicians,
    address: next.address ?? value.address,
    newAddress: next.newAddress ?? value.newAddress,
    phone: next.phone ?? value.phone,
    detail: next.detail ?? value.detail,
    internalNote: next.internalNote ?? value.internalNote,
    internalChecklist: next.internalChecklist ?? value.internalChecklist,
    ...(next.completedAt ? { completedAt: next.completedAt } : {})
  } : { ...value, ...shared }
  if (matched) {
    for (const key of SALE_FIELDS) {
      if (Object.hasOwn(next, key)) updated[key] = next[key]
      else if (Object.hasOwn(previous, key)) delete updated[key]
    }
  }
  return Object.fromEntries(Object.entries(updated).map(([key, item]) => [key, synchronizeAgendaHistoryRecord(item, previous, next)]))
}

module.exports = { historyRecordMatchesTask, synchronizeAgendaHistoryRecord }
