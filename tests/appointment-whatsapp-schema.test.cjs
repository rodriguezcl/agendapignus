const test = require('node:test')
const assert = require('node:assert/strict')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { createStore } = require('../api/_lib/appointment-whatsapp.cjs')

test('la cola de WhatsApp ya preparada se verifica en una consulta sin DDL y repara su esquema dentro de la transacción', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const statements = []
  const sql = pgliteAdapter(pg, statements)
  const ensure = () => createStore({ sql }).ensure()
  await pg.exec('create role anon; create role authenticated')
  await ensure()
  statements.length = 0
  await pg.exec('begin read only')
  await ensure()
  await pg.exec('commit')
  assert.equal(statements.length, 1)
  await pg.exec(`drop index appointment_whatsapp_pending;
    alter table pignus_appointment_whatsapp disable row level security;
    grant select on pignus_appointment_whatsapp to public, anon, authenticated;`)
  const status = async () => (await pg.query(`select relrowsecurity as protected,
    to_regclass('appointment_whatsapp_pending') is not null as indexed,
    has_table_privilege('anon',oid,'select') as anon, has_table_privilege('authenticated',oid,'select') as auth
    from pg_class where oid='pignus_appointment_whatsapp'::regclass`)).rows[0]
  const secure = { protected: true, indexed: true, anon: false, auth: false }
  await pg.exec('begin')
  await ensure()
  assert.deepEqual(await status(), secure)
  await pg.exec('rollback')
  assert.deepEqual(await status(), { protected: false, indexed: false, anon: true, auth: true })
  await ensure()
  assert.deepEqual(await status(), secure)
})
