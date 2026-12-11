const SALE_RESOURCES = Object.freeze({
  pignus_prospect: 'Prospecto de Pignus',
  agent_source: 'Fuente propia del agente'
})
const SALE_FIELDS = ['saleAgentId', 'saleAgentName', 'saleResource']
const nameKey = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()

function isInstallationSale(item, services = []) {
  if (!item || item.vehicleControl || item.serviceId === 'vehicle-weekly-control') return false
  const types = item.serviceTypes?.length ? item.serviceTypes : [{ id: item.serviceId, name: item.service }]
  return types.some(type => {
    const configured = type?.id != null && services.find(service => String(service.id) === String(type.id))
    return /^instalacion de\s+\S/.test(nameKey(configured?.name || type?.name))
  })
}

function hasInstallationSale(item, services) {
  if (isInstallationSale(item, services)) return true
  const completion = item?.workCompletion
  const correctedAt = item?.categoryCorrections?.at(-1)?.at
  return Boolean(completion && (!correctedAt || correctedAt < completion.at) &&
    isInstallationSale({ serviceTypes: completion.items }, services))
}

function isAlarmInstallationSale(item, services = []) {
  const types = item?.serviceTypes?.length ? item.serviceTypes : [{ id: item?.serviceId, name: item?.service }]
  return types.some(type => {
    const configured = services.find(service => type?.id != null && String(service.id) === String(type.id)) ||
      services.find(service => type?.name && nameKey(service.name) === nameKey(type.name))
    const name = nameKey(configured?.name || type?.name)
    return !name.startsWith('reinstalacion') && (configured?.code === 'alarm-installation' || name === 'instalacion de alarma')
  })
}

function saleFields(item) {
  return Object.fromEntries(SALE_FIELDS.filter(key => item && Object.hasOwn(item, key)).map(key => [key, item[key]]))
}

function saleReportColumns(item) {
  return [item.saleAgentName || 'Sin informar', Object.hasOwn(SALE_RESOURCES, item.saleResource) ? SALE_RESOURCES[item.saleResource] : 'Sin informar']
}

function installationSaleContext(record, history) {
  const journeyId = record.serviceJourney?.id
  const visits = journeyId == null ? [record] : history.filter(visit => String(visit.serviceJourney?.id) === String(journeyId))
  const owner = journeyId == null ? record : visits.find(visit => String(visit.id) === String(journeyId))
  const finalVisit = visits.reduce((latest, visit) =>
    visit.status === 'Cancelado' || visit.technicalStatus === 'Cancelado' ||
    (latest && latest.serviceJourney?.index >= visit.serviceJourney?.index) ? latest : visit, null) || record
  const agent = owner?.saleAgentId || owner?.saleAgentName ? owner : finalVisit
  return { visits, fields: { ...saleFields(agent), saleResource: owner?.saleResource || finalVisit.saleResource || '' } }
}

module.exports = { SALE_RESOURCES, SALE_FIELDS, isInstallationSale, hasInstallationSale, isAlarmInstallationSale, saleFields, saleReportColumns, installationSaleContext }
