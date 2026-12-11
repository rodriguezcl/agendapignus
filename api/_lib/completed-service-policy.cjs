const { isDeepStrictEqual } = require('node:util')
const { assertSharedCollection, assertCollectionChange } = require('./collection-policy.cjs')
const { assertFollowupChange } = require('./followups.cjs')
const { SALE_FIELDS } = require('../../shared/installation-sale.cjs')
const isCompleted = record => record?.status === 'Completado' || record?.technicalStatus === 'Completado'
const referenceFields = ['customerId', 'client', 'clientAccount', 'clientNameAtService']
const fields = ['customerId', 'client', 'clientAccount', 'clientNameAtService', 'address', 'phone', 'serviceTypes', 'serviceId', 'service', 'date', 'time', 'scheduledTime', 'teamId', 'technicianIds', 'detail', 'internalNote', 'internalChecklist', 'estimatedMinutes', 'installationZone', 'paymentMethod', 'amount', 'serviceCharges', 'monthlyFee', 'freezeMonthlyFee', 'frozenMonths', 'form', 'formEmail']
const same = (a, b) => a === b || JSON.stringify(a ?? '') === JSON.stringify(b ?? '')
function assertCompletedServiceChange(before, after, { referenceRepair = false, subscriptionCorrection = false, collectionCorrection = false, categoryCorrection = false, followupChange = false, alarmZonesChange = false, workCompletionChange = false, saleCorrection = false } = {}) {
  if (!workCompletionChange && !isDeepStrictEqual(before?.workCompletion, after?.workCompletion)) throw Object.assign(new Error('El resultado por trabajo sólo se registra desde el informe técnico.'), { statusCode: 409 })
  if (!alarmZonesChange && !isDeepStrictEqual(before?.alarmZones, after?.alarmZones)) throw Object.assign(new Error('Las zonas sólo se modifican desde el informe técnico o la confirmación de carga en SoftGuard.'), { statusCode: 409 })
  assertFollowupChange(before, after, followupChange)
  assertCollectionChange(before, after, collectionCorrection || workCompletionChange)
  if (before && !categoryCorrection && !isDeepStrictEqual(before.categoryCorrections, after?.categoryCorrections)) throw Object.assign(new Error('La trazabilidad de categorías sólo se modifica desde Corregir categoría.'), { statusCode: 409 })
  if (!workCompletionChange && before && !isCompleted(before) && isCompleted(after) && require('./work-completion.cjs').typesFor(before).length > 1) throw Object.assign(new Error('Este servicio incluye varios trabajos. El técnico debe informar el resultado de cada uno desde Cerrar servicio.'), { statusCode: 409 })
  if (!isCompleted(before) || !after) return
  if (after.materials !== undefined && !isDeepStrictEqual(before.materials ?? [], after.materials)) {
    throw Object.assign(new Error('Este servicio ya fue completado. Los productos entregados deben conservarse en el historial.'), { statusCode: 409, code: 'COMPLETED_SERVICE_LOCKED' })
  }
  // A reservation may acquire its definitive identity without losing its report.
  const linking = before.subscriberReservation === true && after.subscriberReservation === false && after.customerId && /^PIG-/i.test(after.clientAccount || '') && after.reservationOriginal && after.reservationLinkedAt
  const value = (record, key) => key === 'freezeMonthlyFee' ? Boolean(record[key]) : key === 'frozenMonths' ? Number(record[key] || 0) : record[key]
  const subscriptionFields = ['monthlyFee', 'monthlyFeeEffectiveFrom', 'freezeMonthlyFee', 'frozenMonths', 'subscriptionCorrectedAt', 'subscriptionCorrectedBy']
  const saleChanged = !saleCorrection && SALE_FIELDS.some(key => !same(before[key], after[key]) && !(categoryCorrection && !after[key]))
  if (saleChanged || [...fields, ...subscriptionFields].some(key => !(categoryCorrection && ['serviceId', 'service', 'serviceTypes'].includes(key)) && !(collectionCorrection && ['amount', 'paymentMethod', 'serviceCharges'].includes(key)) && !(subscriptionCorrection && subscriptionFields.includes(key)) && !((linking || referenceRepair) && referenceFields.includes(key)) && !same(value(before, key), value(after, key)))) {
    throw Object.assign(new Error('Este servicio ya fue completado. Los cambios no se guardaron. Actualizá la agenda para consultar su información.'), { statusCode: 409, code: 'COMPLETED_SERVICE_LOCKED' })
  }
}
function assertCompletedServices(state, previous, { subscriptionCorrectionId = null, collectionCorrectionId = null, collectionCorrectionIds = [], categoryCorrectionId = null, followupRecordId = null, alarmZonesWriteId = null, workCompletionWriteId = null, saleCorrectionIds = [] } = {}) {
  const records = new Map((previous?.history || []).map(record => [String(record.id), record]))
  const collectionIds = new Set([...collectionCorrectionIds, collectionCorrectionId].filter(id => id != null).map(String))
  const saleIds = new Set(saleCorrectionIds.map(String))
  const nextRecords = new Map((state?.history || []).map(record => [String(record.id), record]))
  for (const before of records.values()) {
    if (before.alarmZones && !nextRecords.has(String(before.id))) throw Object.assign(new Error('El servicio tiene un informe de zonas registrado y debe conservarse en el historial.'), { statusCode: 409 })
    if (before.followup && !nextRecords.has(String(before.id))) require('./followups.cjs').assertFollowupChange(before, null)
    if (before.workCompletion && !nextRecords.has(String(before.id))) throw Object.assign(new Error('El informe por trabajo debe conservarse en el historial.'), { statusCode: 409 })
    if ((before.collection || before.collectionAssignment || before.collectionReview || before.collectionCancellation) && !nextRecords.has(String(before.id))) assertCollectionChange(before, null)
  }
  for (const record of state?.history || []) {
    const before = records.get(String(record.id))
    const root = nextRecords.get(String(record.serviceJourney?.id))
    assertSharedCollection(root, record)
    let referenceRepair = false
    // An account conversion is an exception for changes to a completed visit's
    // account fields. An ordinary save needs no customer lookups for other rows.
    if (isCompleted(before) && referenceFields.some(key => !same(before[key], record[key]))) {
      const customer = state.customers?.find(item => String(item.customerId) === String(record.customerId))
      const oldCustomer = previous?.customers?.find(item => String(item.customerId) === String(before.customerId))
      const sameCustomerConversion = String(before.customerId) === String(record.customerId) && customer && oldCustomer && customer.account !== oldCustomer.account && (customer.convertedFromAccount === oldCustomer.account || oldCustomer.convertedFromAccount === customer.account) && record.clientAccount === customer.account && record.client === `${customer.account} ${customer.name}`
      referenceRepair = sameCustomerConversion || require('./journey-identity.cjs').restoredRetirementReference(before, record, state, previous, String(record.id) === String(categoryCorrectionId))
    }
    assertCompletedServiceChange(before, record, { referenceRepair, saleCorrection: saleIds.has(String(record.id)), workCompletionChange: String(record.id) === String(workCompletionWriteId), alarmZonesChange: alarmZonesWriteId != null && String(record.id) === String(alarmZonesWriteId), followupChange: followupRecordId != null && String(record.id) === String(followupRecordId), categoryCorrection: categoryCorrectionId != null && String(record.id) === String(categoryCorrectionId), collectionCorrection: collectionIds.has(String(record.id)), subscriptionCorrection: subscriptionCorrectionId != null && String(record.id) === String(subscriptionCorrectionId) })
  }
}
module.exports = { isCompleted, assertCompletedServiceChange, assertCompletedServices }
