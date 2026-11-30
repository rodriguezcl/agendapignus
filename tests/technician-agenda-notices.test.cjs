const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const {
  handleAgendaNotices, readAgendaNotices, persistAgendaChanges, persistLocalAgendaChanges
} = require('../api/_lib/technician-agenda-notices.cjs')

const tech = { id: 't1', roleCode: 'technician' }
const day = '2026-11-30'
const now = new Date('2026-12-01T02:30:00Z') // 23:30 en Córdoba
const add = { id: 'audit-1', userId: 't1', day, at: now.toISOString(), kind: 'added', time: '23:45' }
const removed = { ...add, userId: 't2', kind: 'removed', previousTime: '23:20' }

test('la autorización técnica y el identificador de lectura se validan antes de consultar datos', async () => {
  for (const user of [null, { id: 'administrador', roleCode: 'administrator' }, { ...tech, status: 'Inactivo' }]) {
    await assert.rejects(handleAgendaNotices(null, 'db', user, 'GET'), { statusCode: 403 })
  }
  await assert.rejects(handleAgendaNotices(null, 'db', tech, 'POST', { id: 'ticket:ajeno' }), { statusCode: 400 })
  await assert.rejects(handleAgendaNotices(null, 'db', tech, 'DELETE'), { statusCode: 405 })
})

for (const engine of ['db', 'sql']) test(`${engine}: avisos personales del día, reintentos y lecturas independientes`, async t => {
  let connection, save
  if (engine === 'sql') {
    const { PGlite } = await import('@electric-sql/pglite')
    const pg = await PGlite.create()
    t.after(() => pg.close())
    await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated')
    connection = pgliteAdapter(pg)
    save = changes => connection.begin(tx => persistAgendaChanges(tx, changes))
    await assert.rejects(connection.begin(async tx => {
      await persistAgendaChanges(tx, [add])
      throw Error('operación cancelada')
    }), /operación cancelada/)
  } else {
    connection = new DatabaseSync(':memory:')
    t.after(() => connection.close())
    save = changes => persistLocalAgendaChanges(connection, changes)
    connection.exec('BEGIN')
    save([add])
    connection.exec('ROLLBACK')
  }
  const get = (user = tech, time = now) => handleAgendaNotices(connection, engine, user, 'GET', null, time)
  const mark = (user, id) => handleAgendaNotices(connection, engine, user, 'POST', { id }, now)
  assert.deepEqual(await get(), { day, notifications: [] })
  await save([add, removed])
  const added = (await get()).notifications
  assert.equal(added.length, 1)
  assert.match(added[0].title, /agregó/)
  assert.match(added[0].detail, /23:45/)
  assert.deepEqual(added[0].target, { type: 'technician-agenda', day })
  const peer = { ...tech, id: 't2' }
  assert.match((await get(peer)).notifications[0].detail, /23:20/)
  assert.deepEqual((await mark(tech, added[0].id)).notifications, [])
  await save([add, removed])
  assert.deepEqual((await get()).notifications, [])
  assert.equal((await get(peer)).notifications.length, 1)
  assert.deepEqual((await get({ ...tech, id: 't3' })).notifications, [])
  assert.deepEqual((await get(peer, new Date('2026-12-01T03:00:00Z'))).notifications, [])
  const changed = { ...add, id: 'audit-2', kind: 'changed', previousTime: '22:00' }
  await save([changed])
  assert.match((await get()).notifications[0].detail, /22:00.*23:45/)
  assert.deepEqual(await readAgendaNotices(connection, engine, tech.id, now), await get())
  if (engine === 'sql') {
    const [flags] = await connection.unsafe("SELECT relrowsecurity AS rls, has_table_privilege('anon',oid,'SELECT') AS anon, has_table_privilege('authenticated',oid,'UPDATE') AS auth FROM pg_class WHERE relname='pignus_technician_agenda_notices'")
    assert.deepEqual(flags, { rls: true, anon: false, auth: false })
  }
})
