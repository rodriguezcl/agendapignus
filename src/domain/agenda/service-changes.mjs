import materialStock from '../../../shared/service-material-stock.cjs'

// Compare editable values only; persistence/audit metadata does not make a draft dirty.
export const serviceEditableFields = ['time', 'serviceId', 'service', 'customerId', 'client', 'address', 'phone', 'detail', 'internalNote', 'paymentMethod', 'serviceCharges', 'amount', 'monthlyFee', 'freezeMonthlyFee', 'frozenMonths', 'form', 'formEmail', 'installationZone', 'saleAgentId', 'saleResource', 'estimatedMinutes', 'servicePhotoUrl', 'servicePhotoAttachedAt']

export function serviceHasChanges(task, saved) {
  if (!saved) return true
  if (Boolean(task.awaitingConfirmation) !== Boolean(saved.awaitingConfirmation)) return true
  if (!sameServiceMaterials(task.materials, saved.materials)) return true
  const value = (item, key) => key === 'serviceCharges' ? JSON.stringify(item?.[key] ?? null) : key === 'freezeMonthlyFee' ? (item?.[key] ?? null) : key === 'frozenMonths' ? Number(item?.[key] || 0) : String(item?.[key] ?? '')
  if (serviceEditableFields.some(key => value(task, key) !== value(saved, key))) return true
  if (Boolean(task?.servicePhotoAttached) !== Boolean(saved?.servicePhotoAttached)) return true
  const checklist = value => (value || []).map(item => ({ text: String(item?.text || ''), completed: Boolean(item?.completed) }))
  return JSON.stringify(checklist(task?.internalChecklist)) !== JSON.stringify(checklist(saved?.internalChecklist))
}

export function restoreSavedService(task, saved) {
  const restored = { ...task }
  for (const key of serviceEditableFields) restored[key] = saved[key] ?? (key === 'serviceCharges' ? undefined : key === 'freezeMonthlyFee' ? null : '')
  return {
    ...restored,
    saleAgentName: saved.saleAgentName || '',
    awaitingConfirmation: saved.awaitingConfirmation === true,
    historyId: saved.id,
    time: saved.time || saved.scheduledTime || '',
    clientAccount: saved.clientAccount || saved.account || '',
    clientNameAtService: saved.clientNameAtService || '',
    estimatedMinutesCustomized: saved.estimatedMinutesCustomized,
    internalChecklist: (saved.internalChecklist || []).map(item => ({ ...item })),
    materials: (saved.materials || []).map(item => ({ ...item })),
    servicePhotoAttached: Boolean(saved.servicePhotoAttached),
    newCustomer: false,
    subscriberReservation: false
  }
}

export function sameServiceMaterials(left = [], right = []) {
  return left.length === right.length && left.every((item, index) =>
    item.productId === right[index].productId && item.quantity === right[index].quantity &&
    materialStock.materialStockQuantity(item) === materialStock.materialStockQuantity(right[index]))
}
