import controlPause from '../../../api/_lib/vehicle-controls-pause.cjs'
import agendaGate from '../../../api/_lib/technician-agenda-gate.cjs'
export const technicianAgendaCutoff = agendaGate.cutoff

// La agenda puede conservar una respuesta anterior si falla la conexión.
// Aplicar la protección antes de buscar, incluso si falta la marca del servidor.
export function completedTechnicianHistory(records, user) {
  const blocked = user.roleCode === 'technician' && agendaGate.pendingContacts(records, user)
  return records.filter(technicianRecordResolved).reverse().map(record =>
    !record.contactPendingStart && blocked && blocked(record)
      ? { ...record, contactPendingStart: true }
      : record)
}
const normalize = value => String(value || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase('es-AR')

const searchableDate = value => {
  if (!value) return ''
  const parsed = new Date(`${value}T12:00:00`)
  return Number.isNaN(parsed.getTime())
    ? value
    : `${value} ${parsed.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`
}

export function technicianHistorySearchText(record) {
  return normalize([
    record.client,
    record.clientAccount,
    record.clientNameAtService,
    record.service,
    record.detail,
    record.contactPendingStart ? '' : record.address,
    record.contactPendingStart ? '' : record.phone,
    record.technicalStatus,
    record.status,
    searchableDate(record.date),
    record.time,
    record.team,
    ...(record.technicians || [])
  ].join(' '))
}

export function filterTechnicianHistory(records, query) {
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean)
  if (!terms.length) return records
  return records.filter(record => {
    const searchable = technicianHistorySearchText(record)
    return terms.every(term => searchable.includes(term))
  })
}

export function technicianTeamLabel(record) {
  const technicians = [...new Set((record?.technicians || []).map(name => String(name).trim()).filter(Boolean))]
  const team = String(record?.team || '').trim()
  if (!technicians.length) return team || 'Sin técnicos asignados'
  return [team, technicians.join(' / ')].filter(Boolean).join(' · ')
}

export function technicianRecordResolved(record) {
  // Una cancelación o reprogramación administrativa cierra también el control.
  if (['Cancelado', 'Reprogramado'].includes(record?.status)) return true
  if (record?.vehicleControl) return record?.technicalStatus === 'Completado' || record?.status === 'Completado'
  if (record?.status === 'Requiere revisión' && record?.technicianRequest === 'Reprogramación solicitada') return true
  return Boolean(record?.technicalStatus || ['Completado', 'Avance registrado', 'Cancelado', 'Reprogramado'].includes(record?.status))
}

const nextCalendarDate = value => {
  const date = new Date(`${value}T12:00:00Z`)
  if (Number.isNaN(date.getTime())) return value
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

export function technicianAgendaGroups(services, today) {
  const tomorrow = nextCalendarDate(today)
  const overdue = services.filter(record => record.date < today)
  return [
    ...(overdue.length ? [{ id: 'overdue', title: 'Pendientes de días anteriores', date: '', services: overdue }] : []),
    { id: 'today', title: 'Agenda de hoy', date: today, services: services.filter(record => record.date === today) },
    { id: 'tomorrow', title: 'Agenda de mañana', date: tomorrow, services: services.filter(record => record.date === tomorrow) }
  ]
}

export function technicianAgendaServices(records, today, weekly = {}) {
  const tomorrow = nextCalendarDate(today)
  const cutoff = agendaGate.cutoff(records, null, today, weekly)
  return (records || []).filter(record => {
    if (controlPause.pausedVehicleControl(record, weekly) || record.awaitingConfirmation === true || technicianRecordResolved(record)) return false
    const date = String(record?.date || '')
    // La agenda operativa incluye cualquier pendiente vencido y limita el
    // futuro al día siguiente. La misma regla se aplica a controles vehiculares
    // y servicios comunes para que ninguna tarea posterior quede anticipada.
    return /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= tomorrow && agendaGate.visible(record, cutoff)
  }).sort((left, right) => String(left.date).localeCompare(String(right.date)) ||
    String(left.time || left.scheduledTime || '99:99').localeCompare(String(right.time || right.scheduledTime || '99:99')))
}

export function overdueVehicleControls(records, today, weekly = {}) {
  return (records || []).filter(record => !controlPause.pausedVehicleControl(record, weekly) && record?.vehicleControl && record.date < today && !technicianRecordResolved(record))
}

export function blockingOverdueVehicleControl(records, index, today, weekly = {}) {
  return (records || []).slice(0, index).find(record => !controlPause.pausedVehicleControl(record, weekly) && record?.vehicleControl && record.date < today && !technicianRecordResolved(record)) || null
}
