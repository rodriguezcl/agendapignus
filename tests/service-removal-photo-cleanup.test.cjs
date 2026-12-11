const test = require('node:test')
const assert = require('node:assert/strict')
const { replaceCollections } = require('../api/_lib/database.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')

test('una baja limpia solamente las fotos de los registros retirados, dentro de la misma transacción', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const statements = []
  const sql = pgliteAdapter(pg, statements)
  const before = { history: ['a', 'b', 'c'].map(id => ({ id })) }
  const after = { history: [before.history[2]] }
  // Older installations can have attachment tables without foreign keys.
  await pg.exec(`
    create table pignus_work_history (id text primary key);
    create table pignus_service_photos (record_id text primary key);
    create table pignus_vehicle_control_photos (record_id text primary key);
    insert into pignus_work_history values ('a'), ('b'), ('c');
    insert into pignus_service_photos values ('a'), ('b'), ('c'), ('orphan');
    insert into pignus_vehicle_control_photos select record_id from pignus_service_photos;
  `)
  await assert.rejects(sql.begin(async tx => {
    await replaceCollections(tx, after, before)
    throw new Error('rollback')
  }), /rollback/)
  const ids = async (table, column) => (await pg.query(`select ${column} as id from ${table} order by 1`)).rows.map(row => row.id)
  assert.deepEqual(await ids('pignus_work_history', 'id'), ['a', 'b', 'c'])
  for (const table of ['pignus_service_photos', 'pignus_vehicle_control_photos']) {
    assert.deepEqual(await ids(table, 'record_id'), ['a', 'b', 'c', 'orphan'])
  }
  statements.length = 0
  await sql.begin(tx => replaceCollections(tx, after, before))
  assert.deepEqual(await ids('pignus_work_history', 'id'), ['c'])
  for (const table of ['pignus_service_photos', 'pignus_vehicle_control_photos']) {
    assert.deepEqual(await ids(table, 'record_id'), ['c', 'orphan'])
  }
  assert.ok(statements.length <= 3)
  assert.doesNotMatch(statements.join('\n'), /create table|alter table|revoke|where not exists/i)

  // Removing a job from a legacy installation without attachments must not
  // require initializing photo tables or fleet insurance documents.
  await pg.exec('drop table pignus_service_photos, pignus_vehicle_control_photos')
  statements.length = 0
  await sql.begin(tx => replaceCollections(tx, { history: [] }, after))
  assert.deepEqual(await ids('pignus_work_history', 'id'), [])
  assert.equal(statements.length, 1)
  const remaining = await pg.query("select tablename from pg_tables where schemaname='public' order by tablename")
  assert.deepEqual(remaining.rows, [{ tablename: 'pignus_work_history' }])
})
