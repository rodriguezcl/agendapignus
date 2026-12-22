const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { createTicketStore } = require('../api/_lib/tickets-store.cjs')
const { serviceSnapshot } = require('../api/_lib/ticket-registration-form.cjs')
const { createStore, handle } = require('../api/_lib/native-registration.cjs')
const { readRegistrationState } = require('../api/_lib/registration-read-state.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const admin = {id:'admin', roleCode:'administrator'}

test('foco y visibilidad reutilizan solo lecturas válidas, recientes y de la misma fuente', async () => {
  const { noticeFreshness } = await import('../src/infrastructure/http/notice-freshness.mjs')
  let now = 0
  const source = noticeFreshness(() => now)
  const focus = {type:'focus'}
  assert.equal(source.skip(focus), false)
  source.received()
  now += 1000
  assert.equal(source.skip(focus), true)
  assert.equal(source.skip({type:'visibilitychange'}), true)
  assert.equal(noticeFreshness(() => now).skip(focus), false)
  for(const type of ['tickets-changed','online','registration-changed','account-alarm-zones-changed']) {
    source.received()
    assert.equal(source.skip({type}), false)
    assert.equal(source.skip(focus), false)
  }
  source.received()
  now += 2500
  assert.equal(source.skip(focus), false)
  source.received()
  assert.equal(source.skip(), false)
  source.received()
  source.invalidate()
  assert.equal(source.skip(focus), false)
})

test('el selector de servicios mantiene permisos, límite, total y huellas de jornadas', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const store = createTicketStore({db})
  const history = Array.from({length:140},(_,i)=>({
    id:String(140-i), service:'Instalación de alarma', date:'2026-12-01', time:'09:00',
    client:'Álvarez '+Math.floor(i/2), customerId:'c', status:'Pendiente',
    technicianIds:i===1?['other']:['admin'], formEmail:i+'@example.org',
    serviceJourney:{id:'g'+Math.floor(i/2),index:i%2+1}
  }))
  const state = {history,customers:[],employees:[],services:[],roles:[],agenda:{weekly:{}}}
  const find = (params,user=admin) => store.query(user,state,{mode:'formServices',...params})
  const result = await find({search:'alvarez'})
  assert.equal(result.total,70)
  assert.equal(result.items.length,50)
  assert.deepEqual(result.items.map(x=>x.id),Array.from({length:50},(_,i)=>String(140-2*i)))
  const byVisit = await find({serviceId:'1'})
  assert.equal(byVisit.total,1)
  assert.equal(byVisit.items[0].id,'2')
  assert.equal(byVisit.items[0].snapshot,serviceSnapshot(state,history.at(-2)))
  assert.deepEqual(byVisit.items[0].existingFormEmails,['139@example.org','138@example.org'])
  assert.equal((await find({customerId:'missing'})).total,0)
  const permissions = require('../api/_lib/permission-catalog.cjs').resolvePermissions(admin)
  permissions['scope.services.write.cctv'] = permissions['scope.services.read.cctv'] = false
  const scoped = {id:'admin', roleCode:'custom', permissions:{ ...permissions, __catalogV2:true,
    'scope.services.read.assigned':true,'scope.services.write.assigned':true }}
  assert.equal((await find({serviceId:'1'},scoped)).total,1)
  assert.equal((await find({serviceId:'140'},scoped)).total,0)
})

test('PostgreSQL conserva la bandeja y la campana al acotar visitas, clientes y candidatos de correo', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(()=>pg.close())
  const statements = [], sql = pgliteAdapter(pg,statements)
  await createStore({sql}).ensure()
  await createTicketStore({sql}).ensure()
  await pg.exec(`
    CREATE TABLE pignus_customers(account TEXT,created_at TEXT,data JSONB);
    CREATE TABLE pignus_work_history(id TEXT,created_at TEXT,data JSONB);
    INSERT INTO pignus_customers VALUES ('PIG-123','1','{"customerId":"c","account":"PIG-123"}');
    INSERT INTO pignus_work_history SELECT i::text,'1',jsonb_build_object('id',i,'service','Service general') FROM generate_series(1,1000) i;
    INSERT INTO pignus_tickets(id,number,status,updated_at,search_text,data)
      SELECT i::text,i::text,'Nuevo','1','',jsonb_build_object('id',i,'description',repeat('prueba',500))::text FROM generate_series(1,150) i;
    INSERT INTO pignus_registration_forms(id,service_id,kind,token_hash,token_secret,status,updated_at,events)
      VALUES ('journey:old','a','docta','hash','private','submitted','1','[]')
  `)
  const visits=[
    {id:'a',serviceJourney:{id:'changed'},status:'Cancelado'},
    {id:'b',serviceJourney:{id:'changed'},status:'Pendiente'},
    {id:'c',serviceJourney:{id:'old'},status:'Cancelado'},
    ...Array.from({length:25},(_,i)=>({id:'i'+i,serviceTypes:[{name:'INSTALACIÓN DE ALARMA'}],installationZone:'docta',
      form:'Completo',formEmail:(i<2?'same':i)+'@example.org',subscriberReservation:i%2===0})),
    {id:'owner',serviceType:'Cambio de titularidad',form:'Completo',formEmail:'owner@example.org'}
  ]
  for(const record of visits) await pg.query("INSERT INTO pignus_work_history VALUES ($1,'1',$2)",[record.id,JSON.stringify({customerId:'c',client:'Cliente '+record.id,date:'2026-12-01',...record})])
  const ticket = async (id,fields) => pg.query("INSERT INTO pignus_tickets(id,number,status,updated_at,search_text,data) VALUES ($1,$1,'Nuevo','1','',$2)",
    [id,JSON.stringify({id,number:id,status:'Nuevo',version:1,...fields})])
  await ticket('old-email',{description:'ÁLTA DE SERVICIO — Docta Urbanización. Ver respuesta: same@example.org'})
  await ticket('split',{title:'Álta de',description:'SERVICIO - Nobu Town. Ver respuesta: split@example.org'})
  await ticket('linked',{registrationForm:{kind:'docta',serviceId:'i2'},description:'private'})
  const read = (query,fast)=>handle({connection:sql,kind:'sql',method:'GET',user:admin,query,
    formState:{read:(tx,summary,form)=>readRegistrationState(tx,admin,form,fast&&summary)}})
  async function compare() {
    const state=await readRegistrationState(sql,admin,null,true)
    assert.equal(state.history.length,visits.length)
    assert.equal(state.customers[0].account,'PIG-123')
    for(const query of [{notices:'1'},{list:'1'},{list:'1',page:'2'},{list:'1',status:'reviewed'},{list:'1',search:'cliente i2'},{list:'1',kind:'docta'}]){
      const result=await read(query,true)
      assert.deepEqual(result,await read(query,false))
      assert.doesNotMatch(JSON.stringify(result),/private/)
      if(query.notices) {
        assert.ok(result.items.some(x=>x.target.id==='legacy:ticket:old-email'))
        assert.ok(result.items.some(x=>x.target.id==='legacy:ticket:split'))
        assert.ok(result.legacyDetails.some(x=>x.ticket?.id==='linked'))
      }
    }
  }
  await compare()
  await pg.exec(`
    CREATE SCHEMA normalized_shadow;
    CREATE TABLE normalized_shadow.storage_control AS SELECT 1 id,8 active_revision,'normalized' active_model;
    CREATE TABLE normalized_shadow.import_batch AS SELECT 1 id,8 source_revision;
    CREATE TABLE normalized_shadow.history_evidence AS SELECT row_number() over(order by id) source_position,data original_payload FROM pignus_work_history;
    CREATE TABLE normalized_shadow.source_record_evidence AS SELECT 1 source_position,'customers' collection,data original_payload FROM pignus_customers;
  `)
  await compare()
  await pg.exec("UPDATE pignus_tickets SET status='Fusionado' WHERE id='old-email'")
  assert.ok(!(await read({notices:'1'},true)).items.some(x=>x.target.id==='legacy:ticket:old-email'))
  assert.ok(statements.some(s=>s.includes('pignus_tickets_registration_v1')))
})
