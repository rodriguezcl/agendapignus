const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { assertEndpointPermission } = require('../api/_lib/endpoint-policy.cjs')
const sync = require('../api/_lib/customer-sync.cjs')
const { readModuleState } = require('../api/_lib/module-read-state.cjs')
const { ticketRequest } = require('../api/_lib/tickets-http.cjs')
const admin = { id: 'qa', roleCode: 'administrator', status: 'Activo' }

test('weekly service metrics reach the permission policy for both methods', () => {
  for (const method of ['GET', 'POST']) {
    const check = user => assertEndpointPermission(user, method, '/metrics/weekly-service-save')
    assert.doesNotThrow(() => check(admin))
    assert.throws(() => check({ ...admin, status: 'Inactivo' }), { statusCode: 403 })
    assert.throws(() => check(null), { statusCode: 403 })
  }
})

test('support mail settings do not read the agenda or require a configured mailbox', async t => {
  const connection = new DatabaseSync(':memory:')
  t.after(() => connection.close())
  const { body } = await ticketRequest({
    connection, kind: 'db', user: admin, method: 'GET', route: '/tickets/mail',
    state: async () => assert.fail('unnecessary state load')
  })
  assert.ok(body.status)
  assert.ok(body.scheduler)
})

test('isolated PostgreSQL projections and synchronization', async t => {
  const mode = process.env.PIGNUS_STORAGE_MODE
  process.env.PIGNUS_STORAGE_MODE = 'persistent'
  t.after(() => {
    if (mode === undefined) delete process.env.PIGNUS_STORAGE_MODE
    else process.env.PIGNUS_STORAGE_MODE = mode
  })
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const statements = []
  const sql = pgliteAdapter(pg, statements)
  await t.test('polling neither provisions the connector nor persists lease expiry', async () => {
    const status = () => sync.handle({ sql, mode: 'status' })
    assert.equal((await status()).configured, false)
    await pg.exec(`
      create table pignus_customer_sync(id integer primary key, token_hash text, state jsonb);
      insert into pignus_customer_sync values (1,'hash','{"job":{"status":"running","startedAt":1},"lastReport":{"private":true}}');
      begin read only;
    `)
    const result = await status()
    await pg.exec('commit')
    assert.equal(result.configured, true)
    assert.equal(result.job.code, 'WORKER_TIMEOUT')
    assert.equal(result.lastReport, undefined)
    assert.equal(statements.length, 2)
    for (const query of statements) {
      assert.match(query, /^\s*select/i)
      assert.doesNotMatch(query, /for update|insert|delete|create table/i)
    }
    const stored = (await pg.query('select state from pignus_customer_sync')).rows[0].state
    assert.equal(stored.job.status, 'running')
    assert.ok(stored.lastReport.private)
  })

  await pg.exec(`
    create table pignus_employees(id text primary key, email text, data jsonb, created_at int);
    create table pignus_roles(id text, data jsonb, created_at int);
    create table pignus_preferences(key text, value text);
    create table pignus_customers(account text, data jsonb, created_at int);
    create table pignus_work_history(id text, data jsonb, created_at int);
    insert into pignus_employees values ('qa','qa@example.test','{"id":"qa","status":"Activo","passwordHash":"redacted"}',1);
    insert into pignus_roles values ('r','{"id":"r"}',1);
    insert into pignus_preferences values ('vehicles','[{"id":"van"}]');
    insert into pignus_customers values ('a','{"customerId":"a","cctvService":true}',1),('b','{"customerId":"b"}',1);
    insert into pignus_work_history values ('s','{"id":"s","materials":[{"id":"x"}],"salesBooking":{"byId":"qa"}}',2),('t','{"id":"t"}',1);
    update pignus_work_history set data = data || jsonb_build_object('report', repeat('X',100000));
  `)
  const fallback = () => 'full'
  const read = (view, actor = admin) => readModuleState(sql, view, actor, fallback)
  async function checkViews() {
    const cctv = await read('cctv')
    assert.deepEqual(cctv.customers.map(c => c.customerId), ['a'])
    assert.deepEqual(cctv.employees, [{ id: 'qa', status: 'Activo' }])
    const stock = await read('balances')
    assert.deepEqual(stock.history.map(r => r.id), ['t','s'])
    assert.equal(stock.history[1].salesBooking.byId, 'qa')
    assert.deepEqual(stock.history[1].materials, [{ id: 'x' }])
    assert.deepEqual(stock.vehicles, [{ id: 'van' }])
    assert.deepEqual(stock.roles, [{ id: 'r' }])
    assert.equal(stock.employees[0].passwordHash, undefined)
    assert.ok(JSON.stringify(stock).length < 2000)
    assert.equal(await read('cctv', { ...admin, roleCode: 'technician' }), 'full')
    assert.equal(await read('unknown'), 'full')
  }
  await t.test('legacy projections keep the fields used by CCTV and custody', checkViews)
  await t.test('normalized projections honor the active revision', async () => {
    await pg.exec(`
      create schema normalized_shadow;
      create table normalized_shadow.import_batch as select 1 as id, 32 as source_revision;
      create table normalized_shadow.storage_control as select 1 as id, 32 as active_revision, 'normalized'::text as active_model;
      create table normalized_shadow.source_record_evidence as
        select 'customers' as collection, created_at as source_position, data as original_payload from pignus_customers
        union all select 'employees_without_credentials',created_at,data - 'passwordHash' from pignus_employees
        union all select 'roles',created_at,data from pignus_roles
        union all select 'vehicles',1,'{"id":"van"}'::jsonb;
      create table normalized_shadow.history_evidence as select created_at as source_position, data as original_payload from pignus_work_history;
      truncate pignus_customers,pignus_work_history;
    `)
    await checkViews()
    await pg.exec('update normalized_shadow.storage_control set active_revision=33')
    assert.equal(await read('balances'), 'full')
    assert.equal(await read('cctv'), 'full')
  })

  await t.test('audit summaries keep descending order and omit both snapshots', async () => {
    await pg.exec(`
      create table pignus_audit_log(occurred_at int, data jsonb);
      insert into pignus_audit_log select n, jsonb_build_object('id',n,'before',123,'after',456) from generate_series(1,5) n;
    `)
    const rows = await require('../api/_lib/database.cjs').readAuditSummaries(sql, 2)
    assert.deepEqual(rows, [{ data: { id: 5 } }, { data: { id: 4 } }])
  })

  await t.test('login enforces the limit and replaces only the matching active session', async t => {
    await pg.exec(`
      create table pignus_login_attempts(fingerprint text primary key, attempts int, blocked_until timestamptz, updated_at timestamptz);
      create table pignus_sessions(token_hash text primary key, employee_id text, expires_at timestamptz);
      insert into pignus_sessions values ('old','qa',now()+interval '1 hour'),('other','another',now()+interval '1 hour'),('expired','gone',now()-interval '1 hour');
      create table normalized_shadow.audit_events(
        id uuid primary key, occurred_at timestamptz, actor_employee_id text, actor_name text, actor_email text,
        actor_role text, action text, entity text, entity_id text, before_payload jsonb, after_payload jsonb, original_payload jsonb
      );
      drop table pignus_audit_log;
      create table pignus_audit_log(id text primary key, occurred_at timestamptz, data jsonb);
      update pignus_employees set data='{"id":"qa","email":"qa@example.test","password":"local-qa-account","status":"Activo","roleId":"r","firstName":"Local","lastName":"QA"}';
      update pignus_roles set data='{"id":"r","code":"administrator","name":"Administrador","status":"Activo"}';
    `)
    const db = require('../api/_lib/database.cjs')
    t.mock.method(db, 'database', () => sql)
    const handler = require('../api/index.js')
    async function login(password) {
      const req = { method: 'POST', url: '/api/auth/login', headers: {}, body: { email: ' QA@EXAMPLE.TEST ', password, includeState: false } }
      const res = { setHeader() {}, status(code) { this.code = code; return this }, json() {} }
      await handler(req, res)
      return res.code
    }
    for (let n = 0; n < 5; n++) assert.equal(await login('wrong'), 401)
    assert.equal(await login('local-qa-account'), 429)
    await pg.exec("update pignus_login_attempts set blocked_until=now()-interval '1 hour'")
    assert.equal(await login('local-qa-account'), 200)
    assert.deepEqual((await pg.query('select * from pignus_login_attempts')).rows, [])
    const sessions = (await pg.query('select * from pignus_sessions order by employee_id')).rows
    assert.equal(sessions.length, 2)
    assert.equal(sessions[0].token_hash, 'other')
    assert.equal(sessions[1].employee_id, 'qa')
    assert.notEqual(sessions[1].token_hash, 'old')
    assert.equal((await pg.query('select * from pignus_audit_log')).rows.length, 1)
    assert.equal((await pg.query('select * from normalized_shadow.audit_events')).rows.length, 1)
  })
})
