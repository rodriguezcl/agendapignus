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
    if (!options.queueSchema?.whatsapp) await whatsapp.ensure()
    if (!options.queueSchema?.email) await email.ensure()
    // Include prior receipts for the same customers. The delivery planner
    // needs them to distinguish an edit from a first reminder.
    let inbox
    if (kind === 'sql' && options.queueSchema) {
      const pending = "status IN ('queued','retry','needs_email','needs_phone','skipped','needs_action')"
      const rows = table => `(SELECT json_agg(r ORDER BY r.created_at DESC) FROM ${table} r
        WHERE r.customer_id IN (SELECT customer_id FROM ${table} WHERE ${pending}))`
      ;[inbox] = await options.connection.unsafe(`SELECT ${rows('pignus_appointment_whatsapp')} AS whatsapp,
        ${rows('pignus_installation_experience_mail')} AS email`)
    }
    await whatsapp.reconcile(next, now, inbox && (inbox.whatsapp || []))
    await email.reconcile(next, now, inbox && (inbox.email || []))
    return
  }
  await email.enqueue(previous, next, options.now, options.queueSchema)
  await require('./native-registration.cjs').autoCreate(previous, next, options.connection, kind)
}
module.exports={syncServiceEffects}
