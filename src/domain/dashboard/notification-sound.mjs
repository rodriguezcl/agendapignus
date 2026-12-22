const targetSources = {
  'customer-sync': 'customerSync',
  'technician-agenda': 'technicianAgenda',
  'material-orders': 'materialOrders',
  'inventory-returns': 'inventory',
  'personal-returns': 'inventory',
  registration: 'registration',
  'experience-mail': 'experience',
  ticket: 'tickets',
  budget: 'budgets',
  'alarm-zones-change': 'accountZones',
  'password-reset': 'password'
}
const readyByDefault = { customerSync: true, operational: true, tickets: true, budgets: true, accountZones: true, password: true, experience: true, registration: true, technicianAgenda: true, materialOrders: true, inventory: true }
export const notificationSource = notice => targetSources[notice.target?.type] || 'operational'

// Track identities, not text or counts: resolving a notice is not a new event.
// Each independent request establishes its own silent initial snapshot.
export function createNotificationSoundTracker() {
  const initialized = new Set(), seen = new Set()
  return (notifications, ready = readyByDefault) => {
    let arrivals = 0
    for (const source of Object.keys(readyByDefault)) {
      if (!ready[source]) { initialized.delete(source); continue }
      for (const notice of notifications.filter(item => notificationSource(item) === source)) {
        const keys = notice.soundKeys || [notice.id]
        for (const key of keys) {
          const identity = `${source}:${key}`
          if (initialized.has(source) && !seen.has(identity)) arrivals++
          seen.add(identity)
        }
        // Reading the last event restores the open-ticket reminder silently.
        if (notice.target?.type === 'ticket' && notice.target.ticketId) seen.add(source + ':ticket:' + notice.target.ticketId)
      }
      initialized.add(source)
    }
    return arrivals > 0
  }
}
