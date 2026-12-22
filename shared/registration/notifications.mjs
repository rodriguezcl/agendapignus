export function isRegistrationNotice(item) {
  return item != null && typeof item.id === 'string' && typeof item.title === 'string' &&
    (item.recordIds == null || Array.isArray(item.recordIds)) &&
    (item.ticketIds == null || Array.isArray(item.ticketIds))
}

// Only replace an existing notice when an authorized registration notice covers it.
export function combineRegistrationNotifications(operational, tickets, registrations) {
  registrations = Array.isArray(registrations) ? registrations.filter(isRegistrationNotice) : []
  const services = new Set(registrations.flatMap(n => [...(n.recordIds || []), n.target?.recordId].filter(Boolean).map(String)))
  const coveredTickets = new Set(registrations.flatMap(n => n.ticketIds || []).map(String))
  return [
    ...operational.filter(n => !(n.id.startsWith('reservation:') && services.has(String(n.target?.recordId || n.id.slice('reservation:'.length))))),
    ...tickets.filter(n => !coveredTickets.has(String(n.target?.ticketId))),
    ...registrations
  ]
}
