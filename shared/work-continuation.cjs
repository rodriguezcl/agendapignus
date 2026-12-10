const { isInstallationSale } = require('./installation-sale.cjs')

const rootId = record => String(record.serviceJourney?.id || record.id)
const cancelled = record => record.status === 'Cancelado' || record.technicalStatus === 'Cancelado'
const types = record => (record.serviceTypes?.length ? record.serviceTypes : [{ id: record.serviceId, name: record.service }])
  .map(type => String(type.id || type.name)).sort().join('|')
const sameAccount = (a, b) => a.customerId && b.customerId ? String(a.customerId) === String(b.customerId)
  : Boolean(a.clientAccount && a.clientAccount === b.clientAccount)

function workGroups(history) {
  const groups = new Map()
  for (const record of history) {
    const key = rootId(record)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(record)
  }
  return [...groups].flatMap(([id, visits]) => {
    const root = visits.find(row => String(row.id) === id)
    if (!root || visits.some(row => !row.date) || root.vehicleControl || !root.service || root.awaitingConfirmation || root.subscriberReservation ||
        (!root.customerId && !root.clientAccount) || /^reuni[oó]n mensual$/i.test(root.service)) return []
    visits.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.id).localeCompare(String(b.id)))
    if (visits.some(row => row.serviceJourney && row.serviceJourney.total !== visits.length) || visits.every(cancelled)) return []
    return [{ root, visits, lastDate: visits.at(-1).date }]
  }).sort((a, b) => b.lastDate.localeCompare(a.lastDate))
}

function canLinkGroup(original, other, services) {
  return original && other && original !== other && other.root.date > original.lastDate &&
    sameAccount(original.root, other.root) && types(original.root) === types(other.root) &&
    isInstallationSale(other.root, services) && other.visits.every(row => cancelled(row) ||
      ['Completado', 'Avance registrado'].includes(row.status))
}

// A selection identifies the exact visits shown before the user confirms.
function selection(group) {
  return { id: String(group.root.id), visits: group.visits.map(row => [String(row.id), row.date, row.status, row.serviceJourney?.index || 1]) }
}

module.exports = { workGroups, canLinkGroup, selection, cancelled, rootId }
