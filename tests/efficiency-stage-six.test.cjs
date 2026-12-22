const test = require('node:test')
const assert = require('node:assert/strict')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { admin } = require('./helpers/planning-click-fixture.cjs')
const { readModuleState, readBalanceSnapshot } = require('../api/_lib/module-read-state.cjs')
const { inventoryRequest } = require('../api/_lib/inventory.cjs')
const { readRegistrationState } = require('../api/_lib/registration-read-state.cjs')
const { readMaterialNoticeAgenda } = require('../api/_lib/material-notice-agenda.cjs')
const { materialOrdersRequest } = require('../api/_lib/material-orders.cjs')
const { budgetRequest } = require('../api/_lib/budgets-http.cjs')

test('Guardias usa selección única los sábados y conserva selección múltiple en días hábiles', async () => {
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const { weeklyTeamInteractionKey } = await import('../src/presentation/pending-interaction.mjs')
  const bundle = require('esbuild').buildSync({
    entryPoints: [require.resolve('../src/features/agenda/presentation/WeeklyTeamHeader.jsx')],
    platform: 'node', bundle: true, write: false, packages: 'external', format: 'cjs', jsx: 'automatic'
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, require)
  const { default: Header, WeeklyTeamSelectionContext } = mod.exports
  const render = day => renderToStaticMarkup(React.createElement(WeeklyTeamSelectionContext.Provider, {
    value: { picker: weeklyTeamInteractionKey(day, 't', 0), memberSelections: {} }
  }, React.createElement(Header, {
    day, team: { teamId: 't', memberIds: ['a'], members: ['A'] }, teamIndex: 0, canAssign: true,
    technicians: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]
  })))
  const saturday = render('2026-12-26')
  assert.equal(saturday.match(/type="radio"/g)?.length, 2)
  assert.equal(saturday.match(/checked=""/g)?.length, 1)
  assert.match(saturday, /Para cambiarlo, elegí otro nombre/)
  const monday = render('2026-12-28')
  assert.equal(monday.match(/type="checkbox"/g)?.length, 2)
  assert.doesNotMatch(monday, /type="radio"|guardia del sábado/)
})

test('Sexta etapa · lecturas de administrador aisladas', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  const queries = [], sql = pgliteAdapter(pg, queries)
  t.after(() => pg.close())
  const args = { user: admin, kind: 'sql', method: 'GET', connection: sql }
  const fallback = () => assert.fail('No se debe leer el estado completo')
  await pg.exec(`
    create role anon; create role authenticated;
    create table pignus_preferences(key text primary key, value text);
    insert into pignus_preferences values ('state_revision','3'), ('vehicles','[]');
    create table pignus_employees(id text, data jsonb, created_at int);
    insert into pignus_employees values ('admin','{"id":"admin","status":"Activo","roleCode":"administrator","name":"QA"}',1);
    create table pignus_roles(id text,data jsonb,created_at int);
    create table pignus_services(id text,data jsonb,created_at int);
    create table pignus_customers(account text,data jsonb,created_at int);
    insert into pignus_customers values ('PIG-1','{"customerId":"c","account":"PIG-1"}',1);
    create table pignus_work_history(id text, data jsonb, created_at int);
    insert into pignus_work_history values ('v','{"id":"v","date":"2026-12-21","service":"Instalación de alarma","client":"QA","customerId":"c","materials":[{"productId":"p","quantity":3,"stockQuantity":1,"name":"Cámara IP"}]}',1);
    create table pignus_agendas(id text, data jsonb);
    insert into pignus_agendas values ('current','{"weekly":{}}');
    create table pignus_registration_forms(id text,service_id text);
    insert into pignus_registration_forms values ('service:v','v');
  `)
  await t.test('Presupuestos conserva la seguridad y realiza el arranque con un solo bloque DDL', async () => {
    queries.length = 0
    const state = { employees: [], roles: [], services: [], customers: [] }
    const result = await budgetRequest({ ...args, state, route: '/budgets', query: { paged: '1' } })
    assert.deepEqual(result.body.requests, [])
    assert.equal(queries.filter(q => /CREATE TABLE/i.test(q)).length, 1)
    assert.equal((await pg.query("select count(*)::int as n from pg_class where relname like 'pignus_budget_%' and relrowsecurity")).rows[0].n, 3)
  })
  await t.test('Depósitos y custodia entrega lo mismo con y sin lectura consolidada', async () => {
    const request = { ...args, view: 'balances', readState: tx => readModuleState(tx,'balances',admin,fallback) }
    const expected = await inventoryRequest(request)
    await pg.exec('create table pignus_product_overrides(id text, data text)')
    queries.length = 0
    const result = await inventoryRequest({ ...request, readState: fallback, readBalances: () => readBalanceSnapshot(sql,admin) })
    assert.deepEqual(result, expected)
    assert.equal(queries.length, 2)
    assert.equal(await readBalanceSnapshot(sql, { roleCode: 'technician' }), null)
  })
  await t.test('Pedidos del administrador coincide con el estado completo y no altera los datos compartidos', async () => {
    const readState = async () => ({ history: (await pg.query('select data from pignus_work_history')).rows.map(r=>r.data),
      customers: [{ customerId:'c', account:'PIG-1' }], agenda:{ weekly:{} } })
    const expected = await materialOrdersRequest({ ...args, readState })
    const readNoticeState = () => readMaterialNoticeAgenda(sql,'sql')
    const actual = await materialOrdersRequest({ ...args, readState:fallback, readNoticeState })
    assert.deepEqual(actual, expected)
    assert.deepEqual(actual.pending.map(row => row.quantity), [2])
  })
  await t.test('Configuración devuelve los mismos permisos, catálogo y calendario sin cargar el estado completo', async () => {
    const { ticketRequest } = require('../api/_lib/tickets-http.cjs')
    const config = { ...args, route:'/tickets/config', query:{ includeMailStatus:'false' } }
    const state = { employees:[{id:'admin', name:'QA', status:'Activo', roleCode:'administrator'}],
      agenda:{weekly:{}}, services:[], roles:[], history:[], customers:[] }
    const expected = await ticketRequest({ ...config, state })
    const actual = await ticketRequest({ ...config, state:fallback })
    assert.deepEqual(actual, expected)
    await assert.rejects(ticketRequest({ ...config, user:{id:'t',roleCode:'technician'}, state:fallback }), {statusCode:403})
  })
  await t.test('Formularios respeta el modelo activo y rechaza una revisión inconsistente', async () => {
    const read = () => readRegistrationState(sql,admin,null,true)
    const expected = await read()
    await pg.exec(`
      create schema normalized_shadow;
      create table normalized_shadow.import_batch(id int,source_revision bigint);
      create table normalized_shadow.storage_control(id int,active_model text,active_revision bigint);
      create table normalized_shadow.history_evidence(source_position int,original_payload jsonb);
      create table normalized_shadow.source_record_evidence(collection text,source_position int,original_payload jsonb);
      insert into normalized_shadow.import_batch values (1,3);
      insert into normalized_shadow.storage_control values (1,'legacy',3);
      insert into normalized_shadow.history_evidence select 1,data from pignus_work_history;
      insert into normalized_shadow.source_record_evidence select 'customers',1,data from pignus_customers;
    `)
    assert.deepEqual(await read(), expected)
    await pg.exec("update normalized_shadow.storage_control set active_model='normalized'")
    queries.length = 0
    assert.deepEqual(await read(), expected)
    assert.equal(queries.length, 2)
    await pg.exec("alter table normalized_shadow.storage_control add column active_fingerprint text default 'a'")
    const projections = []
    const traced = { async unsafe(statement, args) {
      const result = await sql.unsafe(statement, args)
      if (statement.includes('AS inbox FROM selector')) projections.push(Boolean(result[0].inbox))
      return result
    } }
    const cachedRead = (actor = admin) => readRegistrationState(traced,actor,null,true,sql)
    const first = await cachedRead()
    assert.deepEqual(first,expected)
    first.history[0].id = 'do not share references'
    assert.deepEqual(await cachedRead(),expected)
    assert.deepEqual(projections,[true,false])
    assert.deepEqual(await cachedRead({...admin,id:'another-admin'}),expected)
    assert.deepEqual(await cachedRead(),expected)
    assert.deepEqual(projections,[true,false,true,true])
    // Changing native anchors affects which visits belong to the projection,
    // even when no Agenda revision was written.
    await pg.exec(`insert into normalized_shadow.history_evidence values (2,'{"id":"other","service":"Otro"}');
      insert into pignus_registration_forms values ('service:other','other')`)
    assert.equal((await cachedRead()).history.length,2)
    await pg.exec("update normalized_shadow.storage_control set active_fingerprint='b'; update normalized_shadow.history_evidence set original_payload=original_payload || '{\"client\":\"New\"}'::jsonb where source_position=1")
    assert.equal((await cachedRead()).history[0].client,'New')
    await pg.exec("update normalized_shadow.storage_control set active_revision=4")
    await assert.rejects(cachedRead(), /revisión/)
    await assert.rejects(read(), /revisión/)
    assert.equal(await readBalanceSnapshot(sql,admin), null)
  })
})
