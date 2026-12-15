const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { fixture, admin } = require('./helpers/planning-click-fixture.cjs')
const { prepareNormalizedStateWrite } = require('../api/_lib/normalized-state-repository.cjs')
const { indexForms, visible } = require('../api/_lib/native-registration.cjs')
const { inventoryRequest } = require('../api/_lib/inventory.cjs')
const { createSaveSnapshotCache } = require('../api/_lib/save-snapshot-cache.cjs')
const { preparedSnapshots } = require('../api/_lib/storage-router.cjs')

test('Reservas usa una lectura de enlaces para 100 reservas y no toma el bloqueo de escritura', async t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const statements = []
  const connection = new Proxy(db, { get(target, key) {
    if (key === 'prepare') return statement => { statements.push(statement); return target.prepare(statement) }
    return typeof target[key] === 'function' ? target[key].bind(target) : target[key]
  } })
  const state = fixture()
  state.history = Array.from({length:100}, (_,i)=>({id:String(i), client:'QA', salesBooking:{byId:admin.id,createdAt:String(i)}}))
  const result = await require('../api/_lib/sales-booking.cjs').handle({connection,kind:'db',user:admin,method:'GET',formState:{
    read: async () => state, load: () => assert.fail('write lock')
  }})
  assert.equal(result.items.length,100)
  assert.equal(statements.filter(q=>/^SELECT .* FROM pignus_registration_forms ORDER/.test(q)).length,1)
})

test('Formularios conserva visitas enlazadas, orden y permisos al cambiar el ancla', () => {
  const state=fixture()
  state.history = ['a','b','c','d'].map((id,i)=>({...state.history[0],id,date:'2026-12-0'+(4-i),status:i===2?'Cancelado':'Pendiente',serviceJourney:{id:i===3?'other':'group'}}))
  const form={id:'service:a',service_id:'a'}
  const indexed=indexForms(state)
  assert.deepEqual(indexed.formRecords(form).visits.map(r=>r.id),['a','b','c'])
  assert.equal(indexed.formRecords(form).current.id,'b')
  assert.equal(visible(form,indexed,admin),true)
  assert.equal(visible(form,indexed,{roleCode:'custom',permissions:{__catalogV2:true}}),false)
  assert.equal(indexForms({...state,history:[]}).formRecords(form).current,undefined)
})

test('Lecturas concurrentes comparten la reconstrucción sin compartir objetos ni credenciales', async () => {
  let reads=0
  const cache=createSaveSnapshotCache({readFresh:async()=>{
    reads++
    const state={revision:4,employees:[{id:'1',passwordHash:'base'}],history:[{id:'a'}]}
    preparedSnapshots.add(state)
    return state
  }})
  const sql={query:async()=>({rows:[{revision:4,batch_revision:4,model:'normalized',credentials:{1:'live'}}]})}
  const [a,b,c]=await Promise.all([cache.forRequest(sql),cache.forRequest(sql),cache.forRequest(sql)])
  a.history[0].id='changed'
  b.history[0].id='independent'
  assert.equal(c.history[0].id,'a')
  assert.equal(c.employees[0].passwordHash,'live')
  assert.equal(reads,1)
})

test('La proyección reducida conserva el delta, las huellas y la edición posterior de clientes', () => {
  const a=fixture(), b=structuredClone(a)
  b.history[0].detail='Cambio'
  b.revision++
  const full=prepareNormalizedStateWrite(a,b)
  const partial=prepareNormalizedStateWrite(a,b,null,null,{deltaOnly:true})
  assert.deepEqual(partial.changes,full.changes)
  assert.deepEqual(partial.next.analysis,full.next.analysis)
  assert.equal(partial.next.omittedReferences,true)
  const c=structuredClone(b)
  c.revision++
  c.employees[0].firstName='Otro'
  const next=prepareNormalizedStateWrite(b,c,partial.next,null,{deltaOnly:true})
  assert.deepEqual(next.changes,prepareNormalizedStateWrite(b,c).changes)
})

test('El libro de movimientos conserva todas las filas con igual fecha, restringe permisos y respeta la vista de saldos', async t=>{
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const call=(view,opts={})=>inventoryRequest({connection:db,kind:'db',method:'GET',user:admin,view,readState:fixture,...opts})
  await call('balances')
  const at='2026-12-15T10:00:00Z'
  for(let i=0;i<107;i++){
    const id=String(i).padStart(3,'0')
    const row={id,at,fromId:'person:one',toId:'central',type:i===1?'confirmReturn':'transfer'}
    db.prepare('INSERT INTO pignus_inventory_movements(id,created_at,source,destination,data) VALUES(?,?,?,?,?)').run(id,at,row.fromId,row.toId,JSON.stringify(row))
  }
  const first=await call('ledger')
  assert.equal(first.movements.length,100)
  assert.equal(first.more,true)
  const rest=await call('ledger',{beforeAt:at,beforeId:first.movements.at(-1).id})
  assert.equal(rest.more,false)
  assert.equal(new Set([...first.movements,...rest.movements].map(row=>row.id)).size,107)
  assert.deepEqual((await call('balances')).movements,[])
  const user={id:'one',roleCode:'technician'}
  await assert.rejects(call('ledger',{user}),{statusCode:403})
  assert.deepEqual((await call('receipts',{user})).movements.map(x=>x.id),['001'])
})

test('La apertura pública de una instalación consulta solo su grupo, en ambos modelos', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
  const { readRegistrationState } = require('../api/_lib/registration-read-state.cjs')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const sql = pgliteAdapter(pg)
  const read = () => readRegistrationState(sql, null, {id:'service:visit2',service_id:'visit2'})
  await pg.exec(`
    CREATE TABLE pignus_work_history (id text, created_at int, data jsonb);
    INSERT INTO pignus_work_history VALUES
      ('visit1',1,'{"id":"visit1","serviceJourney":{"id":"job"}}'),
      ('visit2',2,'{"id":"visit2","serviceJourney":{"id":"job"}}'),
      ('other',3,'{"id":"other","serviceJourney":{"id":"other"}}')
  `)
  assert.deepEqual((await read()).history.map(row=>row.id),['visit1','visit2'])
  await pg.exec(`
    CREATE SCHEMA normalized_shadow;
    CREATE TABLE normalized_shadow.import_batch AS SELECT 1 id, 8 source_revision;
    CREATE TABLE normalized_shadow.storage_control AS SELECT 1 id, 8 active_revision, 'normalized' active_model;
    CREATE TABLE normalized_shadow.history_evidence AS SELECT created_at source_position,data original_payload FROM pignus_work_history;
    DELETE FROM pignus_work_history
  `)
  assert.deepEqual((await read()).history.map(row=>row.id),['visit1','visit2'])
})

test('Inventario agrupa una entrega de 100 artículos y un reintento no duplica saldos ni movimientos', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const statements = []
  const connection = require('./helpers/pglite-adapter.cjs').pgliteAdapter(pg, statements)
  const state = { ...fixture(), vehicles: [{ id: 'van', plate: 'QA100' }] }
  const call = options => inventoryRequest({ connection, kind: 'sql', method: 'GET', user: admin,
    view: 'balances', readState: () => state, ...options })
  await call()
  const store = require('../api/_lib/inventory-domain.cjs').emptyInventory()
  store.locations.push({ id: 'vehicle:van', type: 'vehicle', referenceId: 'van', name: 'QA100' })
  const items = [...require('../shared/product-catalog.cjs').baseProductsById.keys()].slice(0,100)
    .map(productId => ({ productId, quantity: 1 }))
  store.balances = items.map(row => ({ ...row, locationId: 'central' }))
  await pg.query('INSERT INTO pignus_inventory_state(id,data) VALUES (1,$1)', [JSON.stringify(store)])
  const input = { commandId: 'stage-one', type: 'transfer', fromId: 'central', toId: 'vehicle:van', items }
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await call({ method: 'POST', input })
    assert.equal(result.balances.filter(r => r.locationId === input.toId && r.quantity === 1).length,100)
    assert.deepEqual(result.movements, [])
  }
  assert.equal(statements.filter(s => s.startsWith('INSERT INTO pignus_inventory_movements')).length,1)
  const page = await call({ view: 'ledger' })
  assert.equal(page.movements.length,100)
  assert.equal(page.more,false)
})

test('Los avisos de experiencia vacíos no reconstruyen el estado', async t => {
  const db=new DatabaseSync(':memory:')
  t.after(()=>db.close())
  const {experienceRequest}=require('../api/_lib/installation-experience-http.cjs')
  const result=await experienceRequest({connection:db,kind:'db',method:'GET',user:admin,query:{notices:'1'},
    loadState(){assert.fail('No hay avisos que requieran consultar servicios')}
  })
  assert.deepEqual(result.items,[])
})
