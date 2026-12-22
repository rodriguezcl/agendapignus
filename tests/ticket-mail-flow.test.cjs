const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createTicketStore } = require('../api/_lib/tickets-store.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { sqlParameters } = require('../api/_lib/ticket-mail-store.cjs')
const { newNotices, snapshotKeys } = require('../api/_lib/web-push.cjs')
const { fingerprint } = require('../api/_lib/ticket-mail-matching.cjs')
const channel = require('../api/_lib/ticket-mail-channel.cjs')

const owner = { id: 'owner', name: 'Responsable', roleCode: 'administrator' }
const state = { employees: [], roles: [], customers: [], history: [] }
const mail = (id, extra = {}) => ({
  mode: 'live', mailboxKey: 'support-test', messageId: '<' + id + '@example.test>',
  subject: 'Revisar cámara del acceso', text: 'Se interrumpió la imagen anoche.',
  sender: { email: 'cliente@example.test', name: 'Cliente' },
  receivedAt: '2026-12-22T12:00:00.000Z', ...extra
})

async function fixture(engine) {
  if (engine === 'sqlite') {
    const db = new DatabaseSync(':memory:')
    return { store: createTicketStore({ db }), close: () => db.close(),
      q: (sql, args = []) => db.prepare(sql).all(...args) }
  }
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  return { store: createTicketStore({ sql: pgliteAdapter(pg) }), close: () => pg.close(),
    q: async (sql, args = []) => (await pg.query(sqlParameters(sql), args)).rows }
}

for (const engine of ['sqlite', 'postgres']) test('Ciclo de correo y avisos en ' + engine, async t => {
  // The real outbox is never processed. No SMTP, IMAP or external database.
  t.mock.method(channel, 'createMailChannelStore', () => ({
    runtime: async () => ({ enabled: true, mode: 'live', mailboxKey: 'support-test', address: 'soporte@example.test' })
  }))
  const { store, close, q } = await fixture(engine)
  const ingest = (id, extra) => store.ingestMail(mail(id, extra))
  const count = async table => Number((await q('SELECT count(*) AS n FROM pignus_ticket_' + table))[0].n)
  const detail = async id => (await store.query(owner, state, { mode: 'detail', id })).ticket
  const notices = async (id, user = owner) => (await store.query(user, state, { mode: 'notifications' })).notifications.filter(n => n.target.ticketId === id)
  try {
    const { ticketId: id } = await ingest('a')
    const duplicate = await ingest('b', { receivedAt: '2026-12-22T12:00:03Z' })
    assert.deepEqual(duplicate, { ticketId: id, duplicate: true })
    assert.equal((await ingest('b')).duplicate, true)
    assert.equal(await count('mail_ids'), 2)
    assert.equal(await count('mail_outbox'), 1)
    assert.equal(await count('entries'), 2)
    const first = await detail(id)
    const original = JSON.parse((await q('SELECT data FROM pignus_tickets WHERE id=?', [id]))[0].data)
    Object.assign(original, { status: 'Resuelto', assigneeId: owner.id, assigneeName: owner.name, resolvedAt: original.updatedAt })
    await q('UPDATE pignus_tickets SET status=?,assignee_id=?,data=? WHERE id=?', ['Resuelto', owner.id, JSON.stringify(original), id])
    const reply = { inReplyTo: mail('b').messageId, text: 'Sigue sin funcionar la cámara del acceso.' }
    assert.equal((await ingest('reply', reply)).ticketId, id)
    assert.equal((await ingest('reply-copy', reply)).duplicate, true)
    const reopened = await detail(id)
    assert.equal(reopened.status, 'En gestión')
    assert.equal(reopened.version, first.version + 1)
    assert.equal(await count('mail_outbox'), 1, 'sin acuse automático de reapertura')
    const { conversationItems } = await import('../src/features/tickets/ticket-conversation.mjs')
    const timeline = conversationItems(reopened)
    assert.equal(timeline.length, 3)
    assert.equal(timeline.at(-1).relatedEvents.length, 2)
    assert.equal(reopened.events.length, 3)
    const initial = await notices(id)
    assert.equal(initial.length, 1)
    assert.match(initial[0].title, /Respuesta recibida/)
    assert.equal((await notices(id, { ...owner, id: 'another' })).length, 0)
    const followup = { subject: 'Re: Re: Revisar cámara del acceso', text: 'Ya volvió la imagen.' }
    assert.equal((await ingest('third', followup)).ticketId, id)
    assert.equal(await count('mail_outbox'), 1)
    const grouped = await notices(id)
    assert.equal(grouped.length, 1)
    assert.equal(grouped[0].pendingCount, 2)
    assert.deepEqual(grouped[0].reasons, ['Respuesta recibida por correo'])
    assert.equal(newNotices(grouped, snapshotKeys(initial)).length, 1)
    assert.equal(newNotices(grouped, snapshotKeys(grouped)).length, 0)
    const mark = version => store.run(owner, state, { action: 'markNotificationsRead', id, version })
    assert.equal((await mark(reopened.version)).acknowledged, 0)
    assert.equal((await mark((await detail(id)).version)).acknowledged, 2)
    const pending = await notices(id)
    assert.equal(pending[0].id, 'ticket:' + id)
    assert.equal(newNotices(pending, snapshotKeys(grouped)).length, 0)
    const { createNotificationSoundTracker } = await import('../src/domain/dashboard/notification-sound.mjs')
    const sound = createNotificationSoundTracker()
    assert.equal(sound(initial), false)
    assert.equal(sound(grouped), true)
    assert.equal(sound(grouped), false)
    assert.equal(sound(pending), false)
    // Unrelated requests and ambiguous subjects are never merged.
    const long = 'Informe de actualización de equipos. '.repeat(22)
    const newsletter = (host, code) => ({ subject: 'Boletín de novedades', text: long,
      formattedBody: '<p>' + long + '</p><a href="https://' + host + '/link/' + code + '">Leer</a>' })
    const main = await ingest('v1', newsletter('example.test', 1))
    const before = await count('mail_outbox')
    const variant = newsletter('example.test', 2)
    assert.equal((await ingest('v2', variant)).duplicate, true)
    assert.equal((await ingest('v3', variant)).duplicate, true)
    assert.deepEqual((await detail(main.ticketId)).messages[0].formattedCopies, [variant.formattedBody])
    assert.equal(await count('mail_outbox'), before)
    assert.equal((await ingest('other-domain', newsletter('other.test', 3))).created, true)
    const other = await ingest('other', { receivedAt: '2026-12-22T13:00:00Z' })
    assert.notEqual(other.ticketId, id)
    assert.equal((await ingest('ambiguous', { ...followup, text: 'Nueva respuesta ambigua.' })).created, true)
    assert.equal((await ingest('foreign', { ...followup, sender: { email: 'otro@example.test' } })).created, true)
    assert.equal((await ingest('different-box', { ...followup, mailboxKey: 'other' })).created, true)
    assert.equal((await ingest('forward', { ...followup, subject: 'RV: Revisar cámara del acceso' })).created, true)
    assert.equal((await ingest('expired', { subject: 'Consulta independiente', text: 'Consulta de un usuario.' })).created, true)
    await q("UPDATE pignus_ticket_recent_mail SET processed_at='2020-01-01T00:00:00Z'")
    assert.equal((await ingest('expired2', { subject: 'Consulta independiente', text: 'Consulta de un usuario.' })).created, true)
  } finally { await close() }
})

test('La comparación conserva diferencias relevantes de archivos, buzón, entorno y contenido', () => {
  const key = (extra, mailbox = 'a', mode = 'live') => fingerprint(mail('test', extra), mailbox, mode)
  const file = data => ({ name: 'foto.jpg', mime: 'image/jpeg', data: Buffer.from(data) })
  assert.notEqual(key({ attachments: [file('1')] }), key({ attachments: [file('2')] }))
  assert.notEqual(key({}), key({}, 'a', 'test'))
  assert.notEqual(key({}), key({}, 'b'))
  assert.notEqual(key({}), key({ formattedBody: '<a href="https://example.test/file">Archivo</a>' }))
  assert.notEqual(key({ formattedBody: '<p>Zona 2</p>' }), key({ formattedBody: '<p>Zona 3</p>' }))
  for (const extra of [{ text: 'Gracias' }, { textTruncated: true }, { mailReviewRequired: true }]) assert.equal(key(extra), null)
})

test('Las citas se pliegan sin eliminar respuestas intercaladas ni eventos de otras jornadas', async () => {
  const { splitQuotation, conversationItems } = await import('../src/features/tickets/ticket-conversation.mjs')
  const body = 'Hola\n\nEl lunes, Pedro escribió:\n> Anterior'
  assert.equal(splitQuotation(body).text, 'Hola')
  assert.match(splitQuotation(body).quote, /Anterior/)
  for (const text of ['> anoche\nHoy sigue igual', '> Sólo una cita', 'Sin cita']) assert.deepEqual(splitQuotation(text), { text })
  const message = { at: 'a', sourceTicketId: 'ticket', byId: 'email', channel: 'email' }
  const events = [{ ...message, action: 'reopen', at: 'b' }, { ...message, action: 'reopen', sourceTicketId: 'otro' }]
  assert.equal(conversationItems({ messages: [message], events }).length, 3)
})
