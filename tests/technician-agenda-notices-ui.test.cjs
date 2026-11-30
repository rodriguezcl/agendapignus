const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { transformSync } = require('esbuild')

function hookHarness() {
  const state = [], requests = []
  const window = new EventTarget(), document = new EventTarget()
  window.setInterval = () => 1
  window.clearInterval = () => {}
  let cursor, stop, effectKey, day = '2026-11-30'
  const react = {
    useState(initial) {
      const i = cursor++
      if (!(i in state)) state[i] = initial
      return [state[i], value => { state[i] = typeof value === 'function' ? value(state[i]) : value }]
    },
    useRef(initial) { const i = cursor++; return state[i] ||= { current: initial } },
    useEffect(start, deps) {
      if (String(deps) !== effectKey) { stop?.(); effectKey = String(deps); stop = start() }
    }
  }
  const requestJson = (url, options) => new Promise((resolve, reject) => requests.push({ url, options, resolve, reject }))
  const source = fs.readFileSync(path.join(__dirname, '../src/features/technicians/useTechnicianAgendaNotices.mjs'), 'utf8')
  const context = {
    module: { exports: {} }, window, document, AbortController,
    require(id) { return id === 'react' ? react : id.includes('json-request') ? { requestJson } : { currentLocalDate: () => day } }
  }
  vm.runInNewContext(transformSync(source, { format: 'cjs' }).code, context)
  return {
    requests, window, setDay: value => { day = value },
    render(userKey, enabled = true) { cursor = 0; return context.module.exports.default({ userKey, enabled }) }
  }
}
const tick = () => new Promise(resolve => setImmediate(resolve))
const change = id => ({ id, title: 'Servicio quitado de tu agenda', detail: '08:30', target: { type: 'technician-agenda' } })

test('suena un cambio de agenda nuevo una sola vez, incluso sin notificaciones de tickets', async () => {
  const { createNotificationSoundTracker } = await import('../src/domain/dashboard/notification-sound.mjs')
  const track = createNotificationSoundTracker()
  const ready = { technicianAgenda: true, tickets: false }
  assert.equal(track([change('antes')], ready), false)
  assert.equal(track([change('nuevo'), change('antes')], ready), true)
  assert.equal(track([change('nuevo')], ready), false)
})

test('abrir el aviso de un servicio retirado muestra el detalle y un sondeo anterior no lo vuelve a marcar pendiente', async () => {
  const h = hookHarness(), aviso = change('c1'), payload = { day: '2026-11-30', notifications: [aviso] }
  assert.equal(h.render('t1').ready, false)
  h.requests.shift().resolve(payload); await tick()
  h.window.dispatchEvent(new Event('focus'))
  const pending = h.requests.shift()
  h.render('t1').open(aviso)
  const acknowledgement = h.requests.shift()
  assert.deepEqual(JSON.parse(acknowledgement.options.body), { id: 'c1' })
  acknowledgement.resolve({ ...payload, notifications: [] }); await tick()
  pending.resolve(payload); await tick()
  assert.equal(h.render('t1').items.length, 0)
  assert.equal(h.render('t1').selected.detail, '08:30')
  h.setDay('2026-12-01')
  assert.equal(h.render('t1').selected, null)
})

test('el cambio de cuenta y de día descarta respuestas anteriores, incluso al abrir desde push', async () => {
  const h = hookHarness()
  h.render('ana')
  const former = h.requests.shift()
  h.render('luz')
  const current = h.requests.shift()
  h.window.dispatchEvent(new Event('pignus-push-open'))
  former.resolve({ day: '2026-11-30', notifications: [change('ajeno')] })
  current.resolve({ day: '2026-11-30', notifications: [] }); await tick()
  assert.equal(h.render('luz').items.length, 0)
  const afterPush = h.requests.shift()
  h.setDay('2026-12-01')
  afterPush.resolve({ day: '2026-11-30', notifications: [change('vencido')] }); await tick()
  assert.equal(h.render('luz').items.length, 0)
  h.render('luz', false)
  h.window.dispatchEvent(new Event('focus'))
  assert.equal(h.requests.length, 0)
})
