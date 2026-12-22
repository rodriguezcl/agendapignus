const test = require('node:test')
const assert = require('node:assert/strict')
const { serviceAgendaPatch } = require('../api/_lib/service-agenda-patch.cjs')
const { inventorySnapshotReader } = require('../api/_lib/inventory.cjs')

test('Agenda guarda y audita solo jornadas afectadas, también al mover un servicio', () => {
  const day = '2026-12-22', moved = '2026-12-23'
  const weekly = { _holidayOverrides: {} }
  for(let i=0;i<75;i++){
    const d = new Date(Date.UTC(2026, 0, 1+i)).toISOString().slice(0,10)
    weekly[d] = {teams:[{tasks:[{detail: 'x'.repeat(3500)}]}]}
  }
  const before = {date:day, weekly, teams:[{tasks:[{id:1}]}]}
  weekly[day] = {teams:before.teams}
  const after = structuredClone(before)
  after.teams = [{tasks:[]}]
  after.weekly[day] = {teams:after.teams}
  after.weekly[moved] = {teams:before.teams}
  const {snapshots,mirror,weekly:changes} = serviceAgendaPatch(before,after)
  assert.deepEqual(Object.keys(changes),[day,moved])
  assert.deepEqual({...before,...mirror,weekly:{...before.weekly,...changes}},after)
  assert.deepEqual(snapshots[0].weekly,{[day]:before.weekly[day]})
  assert.deepEqual(snapshots[1].weekly,changes)
  assert.ok(JSON.stringify(snapshots).length*100 < JSON.stringify([before,after]).length)
  for(const mutate of [x=>delete x.weekly[day],x=>x.date=moved,x=>x.weekly._holidayOverrides[day]={status:'closed'},x=>x.newSetting=true]) {
    const changed=structuredClone(after)
    mutate(changed)
    assert.equal(serviceAgendaPatch(before,changed),null)
  }
})

test('El sondeo automático se escalona, se cancela y no duplica una lectura manual', async () => {
  const { scheduleNotices } = await import('../src/infrastructure/http/notice-freshness.mjs')
  const timeouts = new Map(), intervals = new Map(), hits = []
  const clock = {
    setTimeout(fn,ms){ timeouts.set(ms,fn);return ms },
    setInterval(fn,ms){ intervals.set(fn,ms);return fn },
    clearTimeout(ms){ timeouts.delete(ms) },clearInterval(fn){ intervals.delete(fn) }
  }
  const sources = ['tickets','zones','forms','budgets','experience','passwords']
  const timers=sources.map(key=>scheduleNotices(key,()=>hits.push(key),30000,clock))
  assert.equal(timeouts.size,6)
  assert.deepEqual(hits,[])
  timers[0].requested()
  timers[1].stop()
  for(const f of timeouts.values()) f()
  assert.deepEqual(hits,sources.slice(2))
  assert.deepEqual([...intervals.values()],Array(5).fill(30000))
  for(const f of intervals.keys()) f()
  assert.equal(hits.filter(x=>x==='tickets').length,1)
  timers.forEach(t=>t.stop())
  assert.equal(intervals.size+timeouts.size,0)
})

test('La campana lee Inventario una vez, aísla sus copias y propaga errores de acceso',async()=>{
  let reads=0
  const load=inventorySnapshotReader({unsafe:async()=>{reads++;return [{data:'{"returns":[]}'}]}},'sql')
  const [a,b]=await Promise.all([load(),load()])
  a.returns.push(1)
  assert.deepEqual(b.returns,[])
  assert.equal(reads,1)
  const fail=code=>inventorySnapshotReader({unsafe:async()=>{throw Object.assign(Error(),{code})}},'sql')()
  assert.equal(await fail('42P01'),null)
  await assert.rejects(fail('42501'),{code:'42501'})
})
