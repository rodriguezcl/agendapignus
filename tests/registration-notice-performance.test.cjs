const test = require('node:test')
const assert = require('node:assert/strict')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { readRegistrationState } = require('../api/_lib/registration-read-state.cjs')
const { handle, createStore } = require('../api/_lib/native-registration.cjs')
const { storeFor } = require('../api/_lib/tickets-http.cjs')

test('el aviso sin vincular abre solo su ticket, sin bloquear Agenda ni cargar conversaciones', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const statements = []
  const sql = pgliteAdapter(pg, statements)
  await createStore({sql}).ensure()
  await storeFor(sql,'sql').ensure()
  await pg.exec(`
    CREATE TABLE pignus_customers(account TEXT, created_at TEXT, data JSONB);
    CREATE TABLE pignus_work_history(id TEXT, created_at TEXT, data JSONB);
    INSERT INTO pignus_customers VALUES ('PIG-1','2026-12-15','{"account":"PIG-1","customerId":"c1","phone":"private"}');
    INSERT INTO pignus_work_history SELECT i::text, '2026-12-15',
      jsonb_build_object('id',i,'service','Service','date','2026-12-15','technicalReport','private')
      FROM generate_series(1,1100) i;
    INSERT INTO pignus_tickets(id,number,status,updated_at,search_text,data)
      SELECT i::text,i::text,'Nuevo','2026-12-15','','{}' FROM generate_series(1,400) i;
  `)
  const ticket = {id:'target',number:'701',version:7,status:'Nuevo',customerId:'c1',
    title:'Alta de Servicio - Docta Urbanización',description:'Ver respuesta: intento@example.org'}
  await pg.query("INSERT INTO pignus_tickets(id,number,status,updated_at,search_text,data) VALUES ('target','701','Nuevo','2026-12-15','',$1)",[JSON.stringify(ticket)])
  const admin = { id:'admin',roleCode:'administrator' }
  const open = (query,user=admin) => handle({connection:sql,kind:'sql',user,method:'GET',query,formState:{
    load:()=>assert.fail('Se intentó tomar el bloqueo de escritura'),
    read:(tx,summary)=>{ assert.equal(summary,true);return readRegistrationState(tx,user) }
  }})
  const query = {legacyId:'legacy:ticket:target'}
  statements.length=0
  const {item} = await open(query)
  assert.equal(item.match,'unlinked')
  assert.equal(item.ticket.id,'target')
  assert.equal(item.ticket.version,7)
  assert.equal(item.ticket.registrationForm.candidates[0],'intento@example.org')
  assert.equal(item.ticket.description,undefined)
  assert.equal(item.ticket.messages,undefined)
  const tickets = statements.filter(s=>/FROM pignus_tickets\b/i.test(s))
  assert.equal(tickets.length,1)
  assert.match(tickets[0],/WHERE id=\$1/)
  assert.equal(statements.filter(s=>/FROM pignus_registration_forms/i.test(s)).length,1)
  assert.ok(statements.some(s=>/REPEATABLE READ, READ ONLY/.test(s)))
  statements.length=0
  const bell = await open({notices:'1'})
  assert.equal(statements.filter(s=>/FROM pignus_(ticket_settings|tickets|registration_forms)\b/i.test(s)).length,1)
  assert.equal(bell.items[0].target.id,item.id)
  assert.deepEqual(bell.legacyDetails,[item])
  assert.equal(bell.items[0].ticket,undefined)
  assert.doesNotMatch(JSON.stringify(bell),/description|messages|token_secret|private/)
  statements.length=0
  assert.equal((await open({list:'1'})).total,1)
  assert.equal(statements.filter(s=>/FROM pignus_(ticket_settings|tickets|registration_forms)\b/i.test(s)).length,1)
  assert.doesNotMatch(statements.join('\n'),/FOR UPDATE|ALTER TABLE|REVOKE |pignus_ticket_entries|token_secret|pignus_agendas|pignus_registration_responses/i)
  const limited={id:'other',roleCode:'custom',permissions:{__catalogV2:true,'forms.view':true,'accounts.view':true,'registration.read':true,'records.read':true,'records.contact':true,'scope.services.read.assigned':true,'planning.commercial':true,'tickets.view':true}}
  await assert.rejects(open(query,limited),{statusCode:404})
  assert.deepEqual((await open({notices:'1'},limited)).legacyDetails,[])
  const service={id:'a',customerId:'c1',service:'Instalación de alarma',installationZone:'docta',form:'Completo',formEmail:'intento@example.org'}
  await pg.query("INSERT INTO pignus_work_history VALUES ('a','2026-12-15',$1)",[JSON.stringify(service)])
  await assert.rejects(open(query),{statusCode:404})
  const linked=await open({legacyId:'legacy:service:a'})
  assert.equal(linked.item.account,'PIG-1')
  assert.equal(linked.item.match,'email')
  const linkedBell = await open({notices:'1'})
  assert.deepEqual(linkedBell.legacyDetails,[linked.item])
  assert.equal(linked.item.ticket.id,'target')
  assert.equal(linked.item.ticket.registrationForm.candidates[0],'intento@example.org')
  await pg.exec(`
    INSERT INTO pignus_registration_forms(id,service_id,kind,token_hash,token_secret,status,updated_at,events)
    VALUES ('service:a','a','docta','hash','unused','submitted','2026-12-15','[]')
  `)
  statements.length=0
  const detail = await handle({connection:sql,kind:'sql',user:admin,method:'GET',query:{id:'service:a'},formState:{
    read:(tx,summary,form)=>{
      assert.equal(form.service_id,'a')
      return readRegistrationState(tx,admin,form)
    }
  }})
  assert.equal(detail.items[0].serviceId,'a')
  assert.equal(statements.filter(s=>/FROM pignus_registration_forms/i.test(s)).length,1)
  assert.doesNotMatch(statements.join('\n'),/pignus_customers|jsonb_agg|FOR UPDATE/i)
  await pg.exec(`
    CREATE SCHEMA normalized_shadow;
    CREATE TABLE normalized_shadow.storage_control AS SELECT 1 id, 8 active_revision, 'normalized' active_model;
    CREATE TABLE normalized_shadow.import_batch AS SELECT 1 id, 8 source_revision;
    CREATE TABLE normalized_shadow.history_evidence AS SELECT 1 source_position, '{"id":"normalized","technicalReport":"private"}'::jsonb original_payload;
    CREATE TABLE normalized_shadow.source_record_evidence AS SELECT 1 source_position, 'customers' collection, '{"account":"PIG-2","phone":"private"}'::jsonb original_payload;
  `)
  const state=await readRegistrationState(sql,admin)
  assert.equal(state.history[0].id,'normalized')
  assert.equal(state.customers[0].account,'PIG-2')
  assert.doesNotMatch(JSON.stringify(state),/private/)
  await pg.exec('UPDATE normalized_shadow.import_batch SET source_revision=9')
  await assert.rejects(readRegistrationState(sql,admin),/revisión/)
})

test('el acceso directo solo reutiliza el formulario vigente del aviso y usuario actuales', async () => {
  const { registrationDetail, registrationRefreshMs } = await import('../shared/registration/notifications.mjs')
  const target = { id:'legacy:service:s', recordId:'s' }
  const item = { id:target.id, serviceId:'s', source:'google', status:'submitted', tickets:[] }
  const snapshot = { key:'admin', receivedAt:1000, legacyDetails:[item] }
  const read = (changes={}, request=target) => registrationDetail({...snapshot,...changes}, 'admin', request, 1200)
  assert.equal(read(),item)
  assert.equal(read({key:'other'}),undefined)
  assert.equal(read({stale:true}),undefined)
  assert.equal(read({legacyDetails:undefined}),undefined)
  assert.equal(read({}, {...target,recordId:'different'}),undefined)
  assert.equal(read({}, {...target,id:'service:s'}),undefined)
  assert.equal(registrationDetail(snapshot, 'admin', target, 1000+registrationRefreshMs),undefined)
  const tickets = [{id:'closed',status:'Resuelto'},{id:'active',status:'Nuevo'}]
  const withTicket = {...item,tickets,ticket:{id:'active',registrationForm:{kind:'docta'}}}
  assert.equal(read({legacyDetails:[withTicket]}),withTicket)
  assert.equal(read({legacyDetails:[{...withTicket,ticket:{id:'closed',registrationForm:{}}}]}),undefined)
})
