const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { fixture, admin } = require('./helpers/planning-click-fixture.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { replaceCollections, readState } = require('../api/_lib/database.cjs')
const { buildShadowCandidate, insertShadowCandidate } = require('../api/_lib/normalization-rehearsal.cjs')
const { storeFor, ticketRequest } = require('../api/_lib/tickets-http.cjs')
const { readTicketListState } = require('../api/_lib/ticket-list-state.cjs')

test('Bandeja de Tickets: misma visibilidad, paginación, opciones y migración en ambos modelos', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create(), statements = [], sql = pgliteAdapter(pg, statements)
  t.after(() => pg.close())
  const schema = file => pg.exec(fs.readFileSync(path.resolve(__dirname, '../supabase', file), 'utf8'))
  await pg.exec('create role anon; create role authenticated;')
  await schema('migrations/202608250001_pignus_schema.sql')
  const seed = fixture()
  seed.history[0].sourceTicketId = 't1'
  seed.employees[0].passwordHash = 'private'
  seed.agenda.weekly._holidayOverrides = { '2099-03-02': { status: 'closed' } }
  await replaceCollections(sql, seed)
  const state = await readState(sql)
  const store = storeFor(sql, 'sql')
  await store.ensure()
  const technician = { id: 'one', roleCode: 'technician' }
  const reader = { id: 'other', roleCode: 'custom', permissions: { __catalogV2: true, 'tickets.view': true, 'tickets.scope.assigned': true } }
  const request = async (user, query = {}, readFull = () => assert.fail('No debe reconstruir toda la agenda')) =>
    (await ticketRequest({ connection: sql, kind: 'sql', route: '/tickets', method: 'GET', user, state: readFull,
      query: { view: 'list', includeListOptions: '1', ...query } })).body
  for (let i = 0; i < 31; i++) {
    const item = { id: 't'+i, number: String(2000000+i), status: i<27?'Nuevo':'Resuelto', priority:'Media',
      title:'Caso '+i, description: 'Informe '.repeat(1000), requesterName:'QA',
      createdAt: '2026-11-01T12:00:00Z', updatedAt:'2026-11-01T13:00:00Z',
      origin: i===25?'technical':'email', version:1, assigneeId:i===23?'other':'',
      serviceSchedule: [{status:'Pendiente', detail:'sin mostrar'}], serviceIds: i===1?['work']:[] }
    await pg.query(`insert into pignus_tickets(id,number,status,assignee_id,updated_at,search_text,data)
      values ($1,$2,$3,$4,$5,$6,$7)`, [item.id,item.number,item.status,item.assigneeId,item.updatedAt,'caso '+i,JSON.stringify(item)])
  }
  for (const model of ['legacy','normalized']) {
    if (model === 'normalized') {
      await schema('proposals/normalized-shadow-v1.sql')
      const candidate = buildShadowCandidate(state)
      await insertShadowCandidate(pg, candidate)
      await pg.query("update normalized_shadow.storage_control set active_model='normalized', active_revision=$1, active_fingerprint=$2 where id=1", [state.revision,candidate.analysis.sourceFingerprint])
    }
    const projection = await readTicketListState(sql, admin)
    assert.deepEqual(projection.history, [])
    assert.deepEqual(projection.customers, [])
    assert.equal(JSON.stringify(projection).includes('private'), false)
    assert.deepEqual(projection.agenda.weekly._holidayOverrides, seed.agenda.weekly._holidayOverrides)
    for (const user of [admin, technician, reader]) {
      const opts = {status:'pending',includeListOptions:'1'}
      const expected = await store.query(user, state, opts)
      const result = await request(user, opts)
      assert.deepEqual(result, expected)
      assert.equal(result.total, user===admin ? 27 : 1)
    }
    statements.length = 0
    const first = await request(admin, {status:'pending', compact:'1'})
    assert.equal(first.items.length,20)
    assert.equal(first.total,27)
    assert.equal(first.counts.Resuelto,4)
    assert.equal(first.items[0].description,undefined)
    assert.ok(first.items[1].description)
    assert.deepEqual(first.items[0].serviceSchedule,[{ status:'Pendiente' }])
    assert.equal(statements.filter(q=>q.includes('FROM pignus_tickets') && q.includes('GROUP BY status')).length,1)
    assert.equal(statements.some(q=>q.includes('agenda_plan_evidence') || q.includes('employee_credentials')),false)
    assert.ok(statements.length <= 4,JSON.stringify(statements))
    const second = await request(admin,{status:'pending',page:'2'})
    assert.equal(new Set([...first.items,...second.items].map(ticket=>ticket.id)).size,27)
    assert.equal((await request(admin,{status:'pending',search:'caso 23',assigneeId:'other'})).total,1)
    const empty = await request(admin,{status:'pending',page:'5'})
    assert.equal(empty.total,27)
    assert.deepEqual(empty.items,[])
  }

  const pending = { ...state.history[0], followup:{id:'followup:work', type:'Cotizar adicional',description:'Cotizar',status:'Pendiente',createdAt:'2026-11-01T13:00:00Z',createdById:'admin',createdByName:'QA',events:[]} }
  await pg.query("update normalized_shadow.history_evidence set original_payload=$1 where job_id='work'",[JSON.stringify(pending)])
  let fullReads=0
  const fallback=()=>{fullReads++;return {...state,history:[pending]}}
  assert.equal((await request(admin,{},fallback)).total,32)
  assert.equal((await request(admin,{},fallback)).total,32)
  assert.equal(fullReads,1)
  await pg.exec("update normalized_shadow.storage_control set active_revision=active_revision+1 where id=1")
  assert.equal(await readTicketListState(sql,admin),null)
})
