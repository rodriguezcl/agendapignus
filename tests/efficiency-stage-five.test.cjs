const test = require('node:test')
const assert = require('node:assert/strict')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { readModuleState } = require('../api/_lib/module-read-state.cjs')
const { readRegistrationState } = require('../api/_lib/registration-read-state.cjs')
const { inventoryRequest, inventorySnapshotReader } = require('../api/_lib/inventory.cjs')
const { postgresTicketMailStore, MAIL_SCHEMA } = require('../api/_lib/ticket-mail-store.cjs')
const { cctvRequest } = require('../api/_lib/cctv-http.cjs')
const { readTicketListState } = require('../api/_lib/ticket-list-state.cjs')
const { admin } = require('./helpers/planning-click-fixture.cjs')

test('consultas de administración en PostgreSQL aislado, sin usar credenciales externas', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create(), queries = [], sql = pgliteAdapter(pg, queries)
  t.after(() => pg.close())
  await pg.exec(`
    create role anon; create role authenticated;
    create table pignus_customers(account text, data jsonb, created_at timestamp);
    insert into pignus_customers values ('1','{"customerId":"c1","name":"Uno","account":"1","cctvService":true}',now()),
      ('2','{"customerId":"c2","name":"Dos","account":"2","cctvService":true}',now());
    create table pignus_employees(id text, data jsonb, created_at timestamp);
    insert into pignus_employees values ('admin','{"id":"admin","status":"Activo"}',now());
    create table pignus_registration_forms(id text, service_id text);
    create table pignus_work_history(id text, data jsonb, created_at timestamp);
    insert into pignus_work_history values ('v','{"id":"v","service":"Instalación de alarma","customerId":"c1","technicianIds":["t"]}',now());
    create table pignus_roles(id text,data jsonb,created_at timestamp);
    create table pignus_agendas(id text,data jsonb);
    create table pignus_services(id text,data jsonb,created_at timestamp);
    create table pignus_tickets(legacy_id text);
    create table pignus_ticket_service_requests(legacy_id text);
  `)
  const base = { connection: sql, kind: 'sql', method: 'GET', user: admin }
  await t.test('CCTV carga una sola cuenta y respeta el alcance', async () => {
    const fallback = () => assert.fail('no se necesita el estado completo')
    const state = await readModuleState(sql, 'cctv', admin, fallback, 'c2')
    assert.deepEqual(state.customers.map(c => c.name), ['Dos'])
    const result = await cctvRequest({ ...base, state, route: '/cctv', query: { customerId: 'c2' } })
    assert.equal(result.body.customer.customerId, 'c2')
    assert.equal((await readModuleState(sql, 'cctv', admin, fallback)).customers.length, 2)
    assert.equal(await readModuleState(sql, 'cctv', { roleCode: 'technician' }, () => 'check', 'c2'), 'check')
  })
  await t.test('Formularios y avisos de tickets conservan los datos de la cuenta', async () => {
    const inbox = await readRegistrationState(sql, admin, null, true)
    assert.deepEqual(inbox.history[0].technicianIds, ['t'])
    const notices = await readTicketListState(sql, admin, true)
    assert.deepEqual(notices.customers.map(c => c.name), ['Uno','Dos'])
    assert.equal(await readTicketListState(sql, { roleCode: 'technician' }, true), null)
    await pg.exec(`update pignus_work_history set data=data || '{"followup":{"id":"pending"}}'`)
    assert.equal(await readTicketListState(sql, admin, true), null)
  })
  await t.test('Movimientos con esquema frío y una lectura compartida para avisos independientes', async () => {
    const result = await inventoryRequest({ ...base, view: 'ledger' })
    assert.deepEqual(result.movements, [])
    const [schema] = await sql.unsafe("select relrowsecurity as secured from pg_class where relname='pignus_inventory_state'")
    assert.ok(schema.secured)
    await pg.exec(`insert into pignus_inventory_state values(1,'{}')`)
    queries.length = 0
    const read = inventorySnapshotReader(sql, 'sql')
    const [a,b] = await Promise.all([read(), read()])
    a.allocations = ['changed']
    assert.notDeepEqual(a.allocations, b.allocations)
    assert.equal(queries.filter(q => q.includes('SELECT data FROM pignus_inventory_state')).length, 1)
  })
  await t.test('Correo de soporte devuelve estado y conteos incluso sin cursor', async () => {
    await pg.exec(MAIL_SCHEMA.join(';'))
    const mail = postgresTicketMailStore(sql)
    await pg.exec(`insert into pignus_ticket_mail_skipped values ('qa','1',2,'test','now');
      insert into pignus_ticket_mail_outbox(id,ticket_id,entry_id,mailbox_key,status,message_id,payload,created_at,next_attempt_at)
        values ('1','2','3','qa','queued','4','{}','now','next')`)
    queries.length = 0
    assert.deepEqual(await mail.status('qa'), {activatedAt:null,lastSuccessAt:null,lastError:null,outbound:{queued:1},skipped:1})
    assert.equal(queries.length, 1)
    assert.deepEqual((await mail.status('other')).outbound, {})
  })
})
