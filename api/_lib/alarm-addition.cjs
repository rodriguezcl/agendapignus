const ADDITION_CODE = 'alarm-addition'
const REPAIR_CODE = 'alarm-service'
const REPAIR_DESCRIPTION = 'Diagnóstico y reparación de fallas en un sistema de alarma existente.'
const ADDITION_DESCRIPTION = 'Ampliación o mejora de un sistema de alarma existente a pedido del cliente.'

const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ')
const nameOf = type => normalize(typeof type === 'string' ? type : type?.name || type?.service)
const hasCode = (type, code) => (typeof type === 'string' ? [type] : [type?.code, type?.id, type?.serviceId]).some(value => normalize(value) === code)
const isAlarmRepair = type => hasCode(type, REPAIR_CODE) || /^(service|servicio) de alarmas?$/.test(nameOf(type))
const isAlarmAddition = type => hasCode(type, ADDITION_CODE) || nameOf(type) === 'adicional de alarma'

function splitAlarmServices(services) {
  const repair = services.find(service => hasCode(service, REPAIR_CODE)) || services.find(isAlarmRepair)
  const addition = services.find(isAlarmAddition)
  const updated = services.map(service => {
    if (service === addition && !service.description?.trim()) return { ...service, description: ADDITION_DESCRIPTION }
    if (!isAlarmRepair(service)) return service
    const description = String(service.description || '').trim()
    if (description.includes(REPAIR_DESCRIPTION)) return service
    const standard = !description || normalize(description) === 'mantenimiento y reparacion de alarmas'
    return { ...service, description: standard ? REPAIR_DESCRIPTION : `${REPAIR_DESCRIPTION} ${description}` }
  })
  if (!addition) {
    const duration = Number(repair?.estimatedMinutes)
    updated.push({ id: ADDITION_CODE, code: ADDITION_CODE, name: 'Adicional de alarma', category: 'service',
      description: ADDITION_DESCRIPTION, estimatedMinutes: Number.isInteger(duration) && duration >= 15 && duration <= 720 ? duration : 60, status: 'Activo' })
  }
  return updated
}

module.exports = { isAlarmAddition, isAlarmRepair, splitAlarmServices }
