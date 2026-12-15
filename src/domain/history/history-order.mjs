const actionableStatuses = new Set(['Pendiente', 'Requiere revisión'])

export const historyStatusPriority = record => {
  const status = record?.status || 'Pendiente'
  if (actionableStatuses.has(status)) return 0
  if (status === 'Completado') return 1
  return 2
}

const clientOrder = new Intl.Collator('es', { numeric: true, sensitivity: 'base' })
const compareClients = (left, right) => clientOrder.compare(String(left?.client || ''), String(right?.client || ''))
const historyTime = record => {
  const time = record?.time || record?.scheduledTime
  return time ? String(time).padStart(5, '0') : ''
}

export function sortHistoryNewestFirst(left, right) {
  return String(right?.date || '').localeCompare(String(left?.date || ''))
    || historyTime(right).localeCompare(historyTime(left))
    || compareClients(left, right)
}

export function sortOperationalHistory(left, right) {
  const dateOrder = String(left?.date || '9999-12-31').localeCompare(String(right?.date || '9999-12-31'))
  if (dateOrder) return dateOrder
  const timeOrder = String(left?.time || left?.scheduledTime || '99:99').localeCompare(String(right?.time || right?.scheduledTime || '99:99'))
  return timeOrder || compareClients(left, right)
}
