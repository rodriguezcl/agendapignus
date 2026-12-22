export function isRegistrationNotice(item) {
  return item != null && typeof item.id === 'string' && typeof item.title === 'string' &&
    (item.recordIds == null || Array.isArray(item.recordIds)) &&
    (item.ticketIds == null || Array.isArray(item.ticketIds))
}

// Details live only in the current user's successful notification snapshot.
export const registrationRefreshMs = 30000
export function registrationDetail(snapshot, userKey, target, now = Date.now()) {
  if (!userKey || snapshot.key !== userKey || snapshot.stale ||
      !Number.isFinite(snapshot.receivedAt) || now < snapshot.receivedAt ||
      now - snapshot.receivedAt >= registrationRefreshMs || !Array.isArray(snapshot.legacyDetails) ||
      typeof target?.id !== 'string' || !target.id.startsWith('legacy:')) return
  const item = snapshot.legacyDetails.find(row => row?.id === target.id)
  if (item?.source !== 'google' || item.status !== 'submitted' || item.serviceId !== target.recordId ||
      !Array.isArray(item.tickets) || !item.tickets.every(ticket => ticket?.id)) return
  const selected = item.tickets.find(ticket => ticket.status !== 'Resuelto') || item.tickets[0]
  if (selected && (item.ticket?.id !== selected.id || !item.ticket.registrationForm)) return
  if (!selected && (item.ticket || !item.serviceId)) return
  return item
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

// Only a receipt for the notification itself is known not to change a form.
// Legacy events and unknown operations must still invalidate the inbox.
export function affectsRegistration(event) {
  return event?.type !== 'tickets-changed' || event.detail?.action !== 'markNotificationsRead'
}
