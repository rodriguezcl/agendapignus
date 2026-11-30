// Called inside the existing state transaction: a failed save never queues mail.
async function syncServiceEffects(ticketStore, previous, next, options, kind) {
  await ticketStore.syncServices(previous, next, options)
  const connection = { [kind]: options.connection }
  const email = require('./installation-experience-store.cjs').createExperienceStore(connection)
  if (options.staffingOnly && ['customers', 'employees', 'services', 'roles', 'vehicles', 'preferences', 'reviews'].every(key => previous[key] === next[key])) {
    // Crew changes update notices already scheduled. Registration, cancellation
    // and post-sale messages depend on other transitions.
    const now = options.now ?? new Date().toISOString()
    const whatsapp = require('./appointment-whatsapp.cjs').createStore(connection)
    await whatsapp.ensure()
    await whatsapp.reconcile(next, now)
    await email.ensure()
    await email.reconcile(next, now)
    return
  }
  await email.enqueue(previous, next, options.now)
  await require('./native-registration.cjs').autoCreate(previous, next, options.connection, kind)
}
module.exports={syncServiceEffects}
