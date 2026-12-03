const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const push = require('../api/_lib/web-push.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { userForEmployee } = require('../api/_lib/core.cjs')
const subscription = (suffix='one') => { const key = crypto.createECDH('prime256v1'); key.generateKeys(); return {endpoint:`https://fcm.googleapis.com/fcm/send/${suffix}`,keys:{p256dh:key.getPublicKey().toString('base64url'),auth:crypto.randomBytes(16).toString('base64url')}} }
test('push validates providers and keys, separates worker authorization and hides private lock-screen details', () => {
  const input = subscription()
  assert.deepEqual(push.validateSubscription(input),input)
  for (const endpoint of ['http://fcm.googleapis.com/a','https://localhost/a','https://127.0.0.1/a','https://fcm.googleapis.com.evil.test/a','https://user:pass@fcm.googleapis.com/a','https://fcm.googleapis.com:444/a']) assert.throws(()=>push.validateSubscription({...input,endpoint}))
  assert.throws(()=>push.validateSubscription({...input,keys:{...input.keys,auth:'bad'}}))
  const env={PIGNUS_SESSION_SECRET:'s'.repeat(64)}
  assert(push.workerAuthorized({headers:{authorization:`Bearer ${push.workerSecret(env)}`}},env))
  assert(!push.workerAuthorized({headers:{authorization:'Bearer incorrect'}},env))
  assert(!push.workerAuthorized({headers:{}},{}))
  const payload=push.payloadFor([{id:'collection:1',title:'private name',detail:'$ 1234 / private address'}],'u')
  assert(!JSON.stringify(payload).includes('private')); assert.equal(payload.noticeId,'collection:1')
})
test('push detects grouped additions and new ticket messages without re-alerting the fallback after reading',()=>{
  const notice={id:'group',soundKeys:['a','b']},seen=push.snapshotKeys([notice])
  assert.equal(push.newNotices([{...notice,soundKeys:['b','c']}],seen).length,1)
  assert.equal(push.newNotices([{...notice,soundKeys:['b']}],seen).length,0)
  const message={id:'ticket-notice:1',target:{type:'ticket',ticketId:'t'}}
  const ticketSeen=push.snapshotKeys([message])
  assert.equal(push.newNotices([{id:'ticket:t',target:message.target}],ticketSeen).length,0)
  assert.equal(push.newNotices([{...message,id:'ticket-notice:2'}],ticketSeen).length,1)
})
test('los avisos de agenda son privados, identifican cada cambio una vez y vencen a medianoche en Córdoba', () => {
  const day = '2026-11-30'
  const change = id => ({ id, title: 'Cuenta privada', detail: 'Domicilio privado', target: { type: 'technician-agenda', day } })
  const added = change('change-1'), removed = change('change-2')
  const seen = push.snapshotKeys([added])
  assert.deepEqual(push.newNotices([added, removed], seen), [removed])
  const beforeMidnight = new Date('2026-12-01T02:59:40Z')
  const delivery = push.deviceDelivery([added, removed], 'tech', beforeMidnight)
  assert.equal(delivery.ttl, 20)
  assert.equal(delivery.payload.noticeId, added.id)
  assert.match(delivery.payload.body, /tu agenda de hoy/)
  assert.doesNotMatch(JSON.stringify(delivery.payload), /Cuenta privada|Domicilio privado/)
  const afterMidnight = new Date('2026-12-01T03:00:01Z')
  assert.equal(push.deviceDelivery([removed], 'tech', afterMidnight), null)
  const ticket = { id: 'ticket:t', target: { type: 'ticket' } }
  const mixed = push.deviceDelivery([removed, ticket], 'tech', afterMidnight)
  assert.equal(mixed.payload.noticeId, ticket.id)
  assert.equal(mixed.ttl, 300)
})
test('Push conserva los avisos del técnico al quitarle su último servicio y comprueba su habilitación', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { persistAgendaChanges } = require('../api/_lib/technician-agenda-notices.cjs')
  const { argentinaToday } = require('../api/_lib/past-agenda.cjs')
  const pg = await PGlite.create(), sql = pgliteAdapter(pg)
  try {
    await pg.exec('create role anon; create role authenticated; create table pignus_preferences(key text primary key,value text);')
    const now = new Date(), day = argentinaToday(now)
    const event = { id: 'evt-a', userId: 'tech-a', day, at: now.toISOString(), kind: 'removed', time: '12:30', previousTime: '12:30' }
    await sql.begin(tx => persistAgendaChanges(tx, [event, { ...event, id: 'evt-b', userId: 'tech-b' }]))
    const state = { roles: [], employees: [], history: [], agenda: { weekly: {} } }
    const user = { id: event.userId, roleCode: 'technician', permissions: { __catalogV2: true, 'technical.view': true, 'records.read': true } }
    const ids = async (actor, when = now) => (await push.notificationsFor(sql, state, actor, when)).map(item => item.id)
    assert.deepEqual(await ids(user), ['technician-agenda:evt-a'])
    assert.deepEqual(await ids({ ...user, id: 'tech-b', roleCode: 'custom', technicalEnabled: true }), ['technician-agenda:evt-b'])
    assert.deepEqual(await ids({ ...user, id: 'tech-c' }), [])
    assert.deepEqual(await ids({ ...user, roleCode: 'custom', technicalEnabled: false }), [])
    assert.deepEqual(await ids({ ...user, permissions: { __catalogV2: true } }), [])
    assert.deepEqual(await ids(user, new Date(now.getTime() + 86400000)), [])
    state.history = [
      { id: 'own', date: day, status: 'Pendiente', technicianIds: ['tech-a'] },
      { id: 'other', date: day, status: 'Pendiente', technicianIds: ['tech-b'] },
      { id: 'unassigned', date: day, status: 'Pendiente' }
    ]
    assert.deepEqual((await push.notificationsFor(sql, state, user, now)).find(notice => notice.id === 'pending:today')?.soundKeys,
      ['pending:today:own'])
    assert.deepEqual(await ids({ ...user, id: 'tech-c' }), [])
    assert.deepEqual(await ids({ id: 'admin', roleCode: 'administrator' }), [])
  } finally { await pg.close() }
})
test('PostgreSQL subscriptions: silent enrollment, due dates, ownership, retries, expiry, revocation and inactive users',async()=>{
  const {PGlite}=await import('@electric-sql/pglite'),pg=await PGlite.create(),sql=pgliteAdapter(pg)
  try{
    await pg.exec('create role anon; create role authenticated; create table pignus_preferences(key text primary key,value text); create table pignus_sessions(token_hash text,employee_id text);')
    await pg.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261024_web_push.sql'),'utf8'))
    await pg.exec("insert into pignus_push_config values(true,'public','private','https://example.test')")
    const roles=[{id:'r',name:'Cobranzas',code:'collections',permissions:{__catalogV2:true,'collections.view':true,'records.read':true,'records.financial':true}}]
    const employee={id:'u',name:'QA',status:'Activo',roleId:'r',role:'Cobranzas'}
    const state={roles,employees:[employee],history:[],customers:[],services:[],vehicles:[],reviews:[],preferences:{},agenda:{teams:[],weekly:{}}}
    const user=userForEmployee(employee,roles),readState=async()=>state,input=subscription()
    const call=(method,body,actor=user)=>push.request({sql,user:actor,sessionHash:'session',method,input:body,readState})
    assert.deepEqual(await call('GET'),{available:true,publicKey:'public'})
    await call('POST',{action:'subscribe',subscription:input})
    assert.equal((await call('POST',{action:'status',endpoint:input.endpoint})).enabled,true)
    await call('DELETE',{endpoint:input.endpoint},{id:'other'})
    assert.equal((await call('POST',{action:'status',endpoint:input.endpoint})).enabled,true)
    assert.equal((await call('POST',{action:'status',endpoint:input.endpoint},{id:'other'})).enabled,false)
    const record={id:'service',createdBy:{id:'u'},date:'2026-10-15',status:'Pendiente',client:'QA',amount:'100',paymentMethod:'Efectivo'}
    state.history=[record,{...record,id:'other-owner',createdBy:{id:'other'}},{...record,id:'unknown-owner',createdBy:null},{...record,id:'future',date:'2099-01-01'},{...record,id:'canceled',status:'Cancelado'}]
    const notices=await push.notificationsFor(sql,state,user,new Date('2026-10-24T12:00:00Z'))
    assert.deepEqual(notices.filter(n=>n.target.type==='collection').map(n=>n.id),['collection:service'])
    const reviewNotices = async at => {
      const history = state.history.map(service => ({ ...service, collectionReview: { at } }))
      return (await push.notificationsFor(sql, { ...state, history }, user, new Date('2026-10-24T12:00:00Z')))
        .filter(notice => notice.target.type === 'collection')
    }
    const reviewed = await reviewNotices('2026-10-24T09:00:00Z')
    const reviewedAgain = await reviewNotices('2026-10-24T10:00:00Z')
    assert.deepEqual(reviewed.map(notice => notice.id), ['collection:service'])
    const seenPending = push.snapshotKeys(notices)
    const seenReview = push.snapshotKeys(reviewed)
    assert.deepEqual(push.newNotices(reviewed, seenPending), reviewed)
    assert.deepEqual(push.newNotices(reviewed, seenReview), [])
    assert.deepEqual(push.newNotices(notices, seenReview), [])
    assert.deepEqual(push.newNotices(reviewedAgain, seenReview), reviewedAgain)
    const denied={...user,permissions:{__catalogV2:true}}
    assert.deepEqual(await push.notificationsFor(sql,state,denied),[])
    const reservationState={...state,history:[{id:'reservation',date:'2026-10-24',status:'Pendiente',subscriberReservation:true,form:'Completo',formEmail:'qa@example.test'}]}
    const operator={id:'operator',roleCode:'operator',permissions:{'notifications.tickets':false}}
    const reader={id:'reader',roleCode:'custom',permissions:{__catalogV2:true,'weekly.view':true,'records.read':true,'records.financial':true,'records.contact':true,'notifications.reservations':true,'notifications.pendingToday':true}}
    for(const actor of [operator,reader]) assert.deepEqual(await push.notificationsFor(sql,reservationState,actor,new Date('2026-10-24T12:00:00Z')),[])
    let messages=[],available=[{id:'new',target:{type:'collection'}}]
    const run=(send=async(c,s,p)=>{messages.push(p)})=>push.processPush({sql,readState,select:async()=>available,send})
    const due=()=>pg.exec("update pignus_push_subscriptions set next_attempt_at=now()-interval '1 minute'")
    assert.equal((await run()).sent,1); await due(); assert.equal((await run()).sent,0)
    available=[{id:'later'}]; await due(); assert.equal((await run(async()=>{throw Object.assign(new Error('network'),{statusCode:503})})).failed,1)
    await due(); assert.equal((await run()).sent,1); await due(); assert.equal((await run()).sent,0)
    available=[]; await due(); await run(); available=[{id:'later'}]; await due(); assert.equal((await run()).sent,1)
    available=[{id:'expired'}]; await due(); assert.equal((await run(async()=>{throw Object.assign(new Error('gone'),{statusCode:410})})).removed,1)
    assert.equal((await call('POST',{action:'status',endpoint:input.endpoint})).enabled,false)
    await call('POST',{action:'subscribe',subscription:input}); await push.revokeSession(sql,'session')
    assert.equal((await call('POST',{action:'status',endpoint:input.endpoint})).enabled,false)
    await call('POST',{action:'subscribe',subscription:input})
    await push.request({sql,user,sessionHash:'renewed',method:'POST',input:{action:'status',endpoint:input.endpoint},readState})
    await push.revokeSession(sql,'session')
    assert.equal((await pg.query('select count(*)::int as count from pignus_push_subscriptions')).rows[0].count,1)
    await push.revokeSession(sql,'renewed')
    assert.equal((await call('POST',{action:'status',endpoint:input.endpoint})).enabled,false)
    await call('POST',{action:'subscribe',subscription:input})
    await pg.exec("insert into pignus_sessions values('new-session','u')")
    await push.revokeSession(sql,'new-session')
    assert.equal((await call('POST',{action:'status',endpoint:input.endpoint})).enabled,false)
    await call('POST',{action:'subscribe',subscription:input}); employee.status='Inactivo'; assert.equal((await run()).removed,1)
    assert.equal((await pg.query('select count(*)::int as count from pignus_push_subscriptions')).rows[0].count,0)
    assert.equal((await pg.query("select has_table_privilege('anon','pignus_push_config','select') as allowed")).rows[0].allowed,false)
  }finally{await pg.close()}
})
test('service worker always shows a notification, opens only this origin and preserves active forms',async()=>{
  const vm=require('node:vm'),handlers={},shown=[],opened=[],messaged=[]
  const client={url:'https://example.test/',postMessage:data=>messaged.push(data),focus:async()=>{}}
  let clients=[]
  const self={location:{origin:'https://example.test'},addEventListener:(name,fn)=>handlers[name]=fn,registration:{showNotification:async(...args)=>shown.push(args)},clients:{matchAll:async()=>clients,openWindow:async url=>opened.push(url)}}
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/push-sw.js'),'utf8'),{self,URL})
  let work;handlers.push({data:{json:()=>({body:'QA',noticeId:'n',userId:'u',url:'https://evil.test'})},waitUntil:p=>work=p});await work;assert.equal(shown.length,1)
  const event={notification:{close(){},data:shown[0][1].data},waitUntil:p=>work=p}
  handlers.notificationclick(event);await work;assert.equal(new URL(opened[0]).origin,'https://example.test')
  clients=[client];handlers.notificationclick(event);await work;assert.equal(opened.length,1);assert.equal(messaged[0].noticeId,'n')
})
