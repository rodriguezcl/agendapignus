const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { readMaterialNoticeAgenda } = require('../api/_lib/material-notice-agenda.cjs')
const { combinedMaterialNotices } = require('../api/_lib/inventory-notices.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')

const admin = { id: 'admin', roleCode: 'administrator' }
const scoped = { id: 'a', roleCode: 'operator', permissions: { __catalogV2: true,
  'weekly.view': true, 'records.read': true, 'planning.edit': true, 'scope.services.read.assigned': true,
  'scope.services.write.assigned': true, 'notifications.materialOrders': true } }
const now = new Date('2026-12-10T12:00:00Z')
const material = { productId: 'p', quantity: 3, stockQuantity: 1 }
const history = [{ id: 's1', client: 'Abonado A', date: '2026-12-10', taskId: 'card1', technicianIds: ['a'], materials: [material],
  technicalReport: 'Texto que no necesita la campana'.repeat(3000) },
  { id: 's2', client: 'Abonado B', date: '2026-12-10', taskId: 'card2', technicianIds: ['b'] }]
const weekly = { '2026-12-10': { teams: [{ tasks: [{ taskId: 'card1', client: 'Abonado A', materials: [material] },
  { taskId: 'card2', client: 'Abonado B', materials: [material] }] }] },
  '2026-12-11': { teams: [{ tasks: [{ client: 'Otro', technicalReport: 'sin materiales' }] }] },
  _holidayOverrides: { '2026-12-11': { status: 'closed' } }, _vehicleControls: { paused: true }, _annualPlan: { unused: true } }
const customer = { account: 'PIG-1', customerId: 'c', cctvService: true, email: 'privado', alarmZones: ['privado'] }
const state = { history, customers: [customer], agenda: { weekly } }

async function check(db, kind, active) {
  const read = () => readMaterialNoticeAgenda(db, kind)
  const projection = await read()
  assert.ok(projection.history[0].materials)
  assert.equal(projection.history[0].technicalReport, undefined)
  assert.deepEqual(projection.customers[0], { account: 'PIG-1', customerId: 'c', cctvService: true })
  assert.deepEqual(Object.keys(projection.agenda.weekly).sort(), ['2026-12-10','_holidayOverrides','_vehicleControls'].sort())
  assert.equal(await read(), projection, 'la misma revisión permite reutilizar la proyección en esta instancia')
  const noOrdersTable = () => kind === 'db' ? !db.prepare("SELECT name FROM sqlite_master WHERE name='pignus_material_orders'").get()
    : db.unsafe("SELECT to_regclass('pignus_material_orders') IS NULL AS missing").then(([r]) => r.missing)
  for (const [user, quantity] of [[admin, 4], [scoped, 2]]) {
    const opts = { user, connection: db, kind, now }
    const full = await combinedMaterialNotices({ ...opts, readState: () => state })
    const narrow = await combinedMaterialNotices({ ...opts, readState: read })
    assert.deepEqual(narrow, full)
    assert.match(narrow.materialOrders[0].detail, new RegExp(String(quantity)))
  }
  assert.equal(await noOrdersTable(), true, 'una instancia nueva puede leer sin ejecutar migraciones de pedidos')
  await active()
  const updated = await read()
  assert.notEqual(updated, projection)
  assert.equal(updated.history[0].materials[0].quantity, 8)
  const personal = await readMaterialNoticeAgenda(db, kind, ['s2'])
  assert.deepEqual(personal.history.map(row => row.id), ['s2'])
  assert.equal(personal.agenda, undefined)
  return updated
}

test('la campana SQLite conserva alcance y tarjetas antiguas, reutiliza la revisión y relee un cambio', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE preferences(key TEXT PRIMARY KEY,value TEXT); INSERT INTO preferences VALUES ('state_revision','1');
    CREATE TABLE work_history(id TEXT PRIMARY KEY,data TEXT); CREATE TABLE customers(data TEXT); CREATE TABLE agendas(id TEXT PRIMARY KEY,data TEXT)`)
  db.prepare('INSERT INTO agendas VALUES (?,?)').run('current', JSON.stringify({ weekly }))
  db.prepare('INSERT INTO customers VALUES (?)').run(JSON.stringify(customer))
  for (const record of history) db.prepare('INSERT INTO work_history VALUES (?,?)').run(record.id, JSON.stringify(record))
  await check(db, 'db', () => db.exec("UPDATE work_history SET data=json_set(data,'$.materials[0].quantity',8) WHERE id='s1'; UPDATE preferences SET value='2'"))
})

test('la campana PostgreSQL sigue la revisión de la fuente activa incluso entre instancias y cambios de modelo', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const statements = []
  const sql = pgliteAdapter(pg, statements)
  await pg.exec(`CREATE TABLE pignus_preferences(key TEXT PRIMARY KEY,value TEXT); INSERT INTO pignus_preferences VALUES ('state_revision','1');
    CREATE TABLE pignus_work_history(id TEXT PRIMARY KEY,data JSONB,created_at INT DEFAULT 0);
    CREATE TABLE pignus_customers(account TEXT,data JSONB,created_at INT DEFAULT 0); CREATE TABLE pignus_agendas(id TEXT PRIMARY KEY,data JSONB)`)
  await pg.query("INSERT INTO pignus_agendas VALUES('current',$1)", [JSON.stringify({ weekly })])
  await pg.query('INSERT INTO pignus_customers(account,data) VALUES($1,$2)', [customer.account,JSON.stringify(customer)])
  for (const r of history) await pg.query('INSERT INTO pignus_work_history(id,data) VALUES ($1,$2)', [r.id,JSON.stringify(r)])
  const old = await check(sql, 'sql', () => pg.exec(`UPDATE pignus_work_history SET data=jsonb_set(data,'{materials,0,quantity}','8') WHERE id='s1';
    UPDATE pignus_preferences SET value='2'`))
  await pg.exec(`CREATE SCHEMA normalized_shadow;
    CREATE TABLE normalized_shadow.import_batch(id INT PRIMARY KEY,source_revision BIGINT); INSERT INTO normalized_shadow.import_batch VALUES(1,2);
    CREATE TABLE normalized_shadow.storage_control(id INT PRIMARY KEY,active_model TEXT,active_revision BIGINT); INSERT INTO normalized_shadow.storage_control VALUES(1,'normalized',2);
    CREATE TABLE normalized_shadow.history_evidence(job_id TEXT,source_position INT,original_payload JSONB);
    CREATE TABLE normalized_shadow.source_record_evidence(collection TEXT,source_position INT,original_payload JSONB);
    CREATE TABLE normalized_shadow.agenda_plan_evidence(scope TEXT,work_date DATE,original_payload JSONB);
    CREATE TABLE normalized_shadow.configuration_evidence(config_key TEXT,original_payload JSONB);
    INSERT INTO normalized_shadow.history_evidence SELECT id,1,data FROM pignus_work_history WHERE id='s1';
    INSERT INTO normalized_shadow.source_record_evidence SELECT 'customers',1,data FROM pignus_customers;
    INSERT INTO normalized_shadow.agenda_plan_evidence SELECT 'weekly','2026-12-10',data->'weekly'->'2026-12-10' FROM pignus_agendas;
    INSERT INTO normalized_shadow.configuration_evidence SELECT '_holidayOverrides',data->'weekly'->'_holidayOverrides' FROM pignus_agendas;`)
  const next = await readMaterialNoticeAgenda(sql,'sql')
  assert.notEqual(next,old)
  assert.equal(next.history.length,1)
  assert.ok(next.agenda.weekly['2026-12-10'])
  assert.ok(next.agenda.weekly._holidayOverrides)
  assert.deepEqual(await readMaterialNoticeAgenda(pgliteAdapter(pg),'sql'), next)
  assert.equal(await readMaterialNoticeAgenda(sql,'sql'), next)
  const cachedRead = statements.at(-1)
  const { rows: [explain] } = await pg.query('EXPLAIN (ANALYZE, FORMAT JSON) ' + cachedRead, ['normalized:2'])
  const collectionScans = []
  function visit(node) {
    if (['history_evidence','agenda_plan_evidence','source_record_evidence','pignus_work_history','pignus_customers','pignus_agendas'].includes(node['Relation Name'])) {
      collectionScans.push(node['Actual Loops'])
    }
    for (const child of node.Plans || []) visit(child)
  }
  visit(explain['QUERY PLAN'][0].Plan)
  assert.ok(collectionScans.length >= 3)
  assert.ok(collectionScans.every(scans => scans === 0), 'al repetir el sondeo no se recorren las colecciones de Agenda')
  await pg.exec('UPDATE normalized_shadow.storage_control SET active_revision=3')
  await assert.rejects(readMaterialNoticeAgenda(sql,'sql'), /revisión/)
})
