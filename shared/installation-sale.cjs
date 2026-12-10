const SALE_RESOURCES = Object.freeze({
  pignus_prospect: 'Prospecto de Pignus',
  agent_source: 'Fuente propia del agente'
})
const SALE_FIELDS = ['saleAgentId', 'saleAgentName', 'saleResource']
const nameKey = text => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()

function canAssignSaleAgent(item) {
  if (!item || item.vehicleControl || item.serviceId === 'vehicle-weekly-control') return false
  const types = item.serviceTypes?.length ? item.serviceTypes : [{ id: item.serviceId, name: item.service }]
  return types.some(type => (type?.id || type?.name) && type.id !== 'vehicle-weekly-control' && nameKey(type.name) !== 'control semanal de vehiculo')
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

module.exports = { SALE_RESOURCES, SALE_FIELDS, canAssignSaleAgent, isAlarmInstallationSale, saleFields, saleReportColumns }
