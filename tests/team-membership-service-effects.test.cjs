const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { syncServiceEffects } = require('../api/_lib/service-completion-effects.cjs')
const { createExperienceStore } = require('../api/_lib/installation-experience-store.cjs')
const { createStore: createWhatsAppStore } = require('../api/_lib/appointment-whatsapp.cjs')

const created = '2026-11-24T10:00:00.000Z'
const edited = '2026-11-24T11:00:00.000Z'
const env = { PIGNUS_SESSION_SECRET: 'x'.repeat(32), PIGNUS_GHL_ENABLED: 'true', PIGNUS_GHL_WEBHOOK_URL: 'https://services.leadconnectorhq.com/hooks/TEST/webhook-trigger/test' }
const visit = { id: 'scheduled', service: 'Instalación de alarma', status: 'Pendiente', date: '2026-11-30', time: '09:00',
  address: 'Dirección de prueba', customerId: 'account', phone: '+5493510000000', formEmail: 'cliente@example.com',
  technicianIds: ['one'], technicians: ['Técnico Uno'] }

async function changeCrew(staffingOnly, sql) {
  const db = sql ? null : new DatabaseSync(':memory:')
  try {
    const email = createExperienceStore({ db, sql }), whatsapp = createWhatsAppStore({ db, sql, env })
    const empty = { history: [], customers: [] }
    const sent = { ...visit, id: 'sent' }
    const seed = { ...empty, history: [visit, sent] }
    await whatsapp.enqueue(empty, seed, created)
    await email.enqueue(empty, seed, created)
    await whatsapp.query("UPDATE pignus_appointment_whatsapp SET status='processed' WHERE service_id='sent'")
    await email.query("UPDATE pignus_installation_experience_mail SET status='sent' WHERE service_id='sent'")
    // A visit created before notifications were enabled must never be backfilled.
    const previous = { ...seed, history: [...seed.history, { ...visit, id: 'no-notice' }] }
    const after = { ...previous, history: previous.history.map(record => ({ ...record, technicianIds: ['two'], technicians: ['Técnico Dos'] })) }
    const calls = []
    const tickets = { syncServices: (...args) => calls.push(args) }
    const options = { connection: sql || db, now: edited, staffingOnly }
    if (sql) options.queueSchema = { email: true, whatsapp: true }
    await syncServiceEffects(tickets, previous, after, options, sql ? 'sql' : 'db')
    assert.deepEqual(calls, [[previous, after, options]])
    const results = { email: await email.list(), whatsapp: await whatsapp.list() }
    for (const [channel, rows] of Object.entries(results)) {
      assert.deepEqual(rows.map(row => row.service_id).sort(), ['scheduled', 'sent'])
      const queued = rows.find(row => row.service_id === 'scheduled')
      assert.equal(queued.status, 'queued')
      assert.deepEqual(queued.payload.technicians, ['Técnico Dos'])
      const delivered = rows.find(row => row.service_id === 'sent')
      assert.equal(delivered.status, channel === 'email' ? 'sent' : 'processed')
      assert.deepEqual(delivered.payload.technicians, ['Técnico Uno'])
    }
    return results
  } finally { db?.close() }
}

test('PostgreSQL lee ambas colas una sola vez y conserva los avisos enviados', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  try {
    const statements = []
    const sql = require('./helpers/pglite-adapter.cjs').pgliteAdapter(pg, statements)
    await changeCrew(true, sql)
    assert.equal(statements.filter(query => query.includes('json_agg(r') && query.includes('pignus_appointment_whatsapp') && query.includes('pignus_installation_experience_mail')).length, 1)
  } finally { await pg.close() }
})

test('un cambio de equipo conserva exactamente las colas de correo y WhatsApp, actualiza los nombres pendientes y sincroniza tickets', async () => {
  assert.deepEqual(await changeCrew(true), await changeCrew(false))
})

test('el primer cambio de equipo prepara ambas colas vacías y un cambio de contacto usa el flujo completo', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    const original = { ...visit, formEmail: '' }
    const before = { history: [original], customers: [{ customerId: 'account', name: 'Cliente' }] }
    const next = { ...before, history: [{ ...original, technicianIds: [], technicians: [] }] }
    const tickets = { syncServices: async () => {} }, options = { connection: db, now: edited, staffingOnly: true }
    await syncServiceEffects(tickets, before, next, options, 'db')
    const email = createExperienceStore({ db }), whatsapp = createWhatsAppStore({ db, env })
    assert.deepEqual(await email.list(), [])
    assert.deepEqual(await whatsapp.list(), [])
    const changed = { ...next, customers: [{ ...before.customers[0], email: 'actualizado@example.com' }] }
    await syncServiceEffects(tickets, next, changed, options, 'db')
    const [pending] = await email.list()
    assert.equal(pending.status, 'queued')
    assert.equal(pending.payload.recipient, 'actualizado@example.com')
  } finally { db.close() }
})
