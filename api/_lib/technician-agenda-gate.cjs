const localDate = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).format(new Date())
function resolved(record) {
  if (['Cancelado', 'Reprogramado'].includes(record?.status)) return true
  if (record?.vehicleControl) return record.technicalStatus === 'Completado' || record.status === 'Completado'
  if (record?.status === 'Requiere revisión' && record.technicianRequest === 'Reprogramación solicitada') return true
  return Boolean(record?.technicalStatus || ['Completado', 'Avance registrado'].includes(record?.status))
}
function cutoff(records = [], user, today = localDate(), weekly = {}) {
  return records.filter(record => (!user || record.technicianIds?.some(id => String(id) === String(user.id)))
    && !require('./vehicle-controls-pause.cjs').pausedVehicleControl(record, weekly) && !record.awaitingConfirmation && !resolved(record) && /^\d{4}-\d{2}-\d{2}$/.test(record.date || '') && record.date <= today)
    .map(record => record.date).sort()[0] || ''
}
const visible = (record, date) => !date || !record.date || record.date <= date
// El horario habilita el botón. Solo el inicio guardado habilita el contacto
// de una visita pendiente, para todos los integrantes de ese equipo.
function awaitingStart(record) {
  return Boolean(record && !record.vehicleControl && !record.startedAt && !resolved(record))
}

// Compartido por la API y el historial móvil. Las fichas antiguas pueden
// tener el código de cuenta únicamente al comienzo del nombre del cliente.
function contactKeys(record, lookup) {
  const customer = lookup?.(record)
  const id = record.customerId || customer?.customerId
  const client = String(record.client || '').trim()
  const prefix = client.split(/\s+/)[0]
  const code = String(record.clientAccount || record.account || customer?.account ||
    (/\d/.test(prefix) ? prefix : '')).trim().toUpperCase()
  const keys = []
  if (id) keys.push('id:' + id)
  if (code) keys.push('account:' + code)
  return keys
}

function pendingContacts(records, user, lookup) {
  const pending = new Set(), started = new Set()
  const tickets = new Set(), services = new Set()
  for (const record of records) {
    if (record.vehicleControl || record.awaitingConfirmation || resolved(record) ||
        !record.technicianIds?.some(id => String(id) === String(user.id))) continue
    const keys = record.startedAt ? started : pending
    if (!record.startedAt) {
      if (record.sourceTicketId) tickets.add(String(record.sourceTicketId))
      if (record.id) services.add(String(record.id))
    }
    for (const key of contactKeys(record, lookup)) keys.add(key)
  }
  // Una jornada futura no debe bloquear al equipo que ya salió hacia el objetivo.
  for (const key of started) pending.delete(key)
  const blocked = record => Boolean(record && pending.size && contactKeys(record, lookup).some(key => pending.has(key)))
  blocked.ticket = ticket => Boolean(ticket && (blocked(ticket) || blocked(ticket.customerSnapshot) ||
    tickets.has(String(ticket.id)) || (Array.isArray(ticket.serviceIds) && ticket.serviceIds.some(id => services.has(String(id))))))
  blocked.active = pending.size > 0 || services.size > 0 || tickets.size > 0
  return blocked
}

const noPendingContacts = pendingContacts([], {})
module.exports = { cutoff, visible, resolved, awaitingStart, pendingContacts, noPendingContacts }
