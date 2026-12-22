const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { emptyInventory } = require('../api/_lib/inventory-domain.cjs')
const { inventoryRequest } = require('../api/_lib/inventory.cjs')
const { materialOrdersRequest } = require('../api/_lib/material-orders.cjs')
const { combinedMaterialNotices } = require('../api/_lib/inventory-notices.cjs')

const admin = { id: 'admin', roleCode: 'administrator' }
const tech = { id: 'custodian', roleCode: 'technician' }
const now = new Date('2026-12-10T13:00:00Z')

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE pignus_inventory_state (id INTEGER PRIMARY KEY, data TEXT NOT NULL)')
  const row = { id: 'one', locationId: 'person:custodian', productId: 'sensor', quantity: 2, declaredQuantity: 0, createdAt: '2026-12-09T13:00:00Z' }
  const state = { employees: [admin, tech], vehicles: [], agenda: { weekly: {} }, history: [
    { id: 'service', client: 'Cliente', service: 'Instalación', date: '2026-12-10', status: 'Pendiente', technicianIds: [tech.id],
      materials: [{ productId: 'other', quantity: 3, stockQuantity: 1, name: 'Cámara' }] }
  ] }
  function returns(rows) {
    db.prepare('INSERT OR REPLACE INTO pignus_inventory_state (id,data) VALUES (1,?)')
      .run(JSON.stringify({ ...emptyInventory(), returns: rows }))
  }
  let reads = 0
  const options = { connection: db, kind: 'db', method: 'GET', notice: true, user: admin, now, readState: () => { reads++; return state } }
  returns([row])
  return { options, row, state, returns, reads: () => reads }
}

test('dos avisos administrativos conservan cantidad y alcance y comparten una lectura de Agenda', async t => {
  const { options, reads } = fixture(t)
  const inventory = (await inventoryRequest(options)).items
  const materialOrders = (await materialOrdersRequest(options)).items
  assert.equal(reads(), 2)
  assert.equal(inventory.length, 1)
  assert.equal(materialOrders.length, 1)
  assert.deepEqual(await combinedMaterialNotices(options), { inventory, materialOrders })
  assert.equal(reads(), 3)
})

test('hoy no hace falta leer Agenda para avisar a Central de entregas declaradas ni para la devolución personal', async t => {
  const { options, row, returns, state, reads } = fixture(t)
  returns([{ ...row, createdAt: '2026-12-10T03:15:00Z' }])
  assert.deepEqual((await inventoryRequest(options)).items, [])
  assert.equal(reads(), 0)
  returns([{ ...row, createdAt: '2026-12-10T03:15:00Z', declaredQuantity: 1 }])
  assert.equal((await inventoryRequest(options)).items[0].target.type, 'inventory-returns')
  const personal = await combinedMaterialNotices({ ...options, user: tech })
  assert.equal(personal.inventory[0].target.type, 'personal-returns')
  assert.match(personal.inventory[0].detail, /1 unidad/)
  assert.deepEqual(personal.materialOrders, [])
  assert.equal(reads(), 0)
  assert.deepEqual((await combinedMaterialNotices({ ...options, user: { ...tech, id: 'other' } })).inventory, [])
  returns([row])
  state.agenda.weekly._holidayOverrides = { '2026-12-10': { status: 'closed' } }
  assert.deepEqual((await inventoryRequest(options)).items, [])
  assert.equal((await inventoryRequest({ ...options, now: new Date('2026-12-11T13:00:00Z') })).items.length, 1)
  assert.equal(reads(), 2)
})

test('al fallar una fuente se entrega el otro aviso y se distingue el fallo de una lista vacía', async t => {
  const { options, row, returns } = fixture(t)
  returns([{ ...row, declaredQuantity: 1 }])
  const result = await combinedMaterialNotices({ ...options, readState: () => { throw Error('sin conexión') } })
  assert.equal(result.inventory[0].id, 'inventory:returns')
  assert.equal(result.materialOrders, null)
})

test('una sola consulta por intervalo visible, una actualización tras guardar y aislamiento al cambiar de usuario', async () => {
  const fs = require('node:fs')
  const vm = require('node:vm')
  const { transformSync } = require('esbuild')
  const window = new EventTarget(), document = new EventTarget()
  const changed = 'pignus-material-orders-changed'
  const requests = [], hooks = []
  let hookIndex, poll, interval
  window.setInterval = (fn, ms) => { poll = fn; interval = ms; return 1 }
  window.clearInterval = () => { poll = null }
  const react = {
    useState(initial) {
      const i = hookIndex++
      if (!(i in hooks)) hooks[i] = initial
      return [hooks[i], next => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next }]
    },
    useRef(initial) { return hooks[hookIndex++] ||= { current: initial } },
    useEffect(start, deps) {
      const i = hookIndex++, previous = hooks[i]
      if (previous && previous.deps.every((value, j) => value === deps[j])) return
      previous?.stop?.()
      hooks[i] = { deps, stop: start() }
    }
  }
  const requestJson = (url, { signal }) => new Promise(resolve => requests.push({ url, signal, resolve }))
  const source = fs.readFileSync(require.resolve('../src/features/agenda/application/useMaterialOrderNotices.mjs'), 'utf8')
  const freshness = await import('../src/infrastructure/http/notice-freshness.mjs')
  const env = { module: { exports: {} }, window, document, AbortController,
    require: name => name === 'react' ? react : name.includes('notice-freshness') ? freshness : name.includes('json-request') ? { requestJson } : { materialOrdersChanged: changed } }
  vm.runInNewContext(transformSync(source, { format: 'cjs' }).code, env)
  const render = (options = {}) => {
    hookIndex = 0
    return env.module.exports.useMaterialOrderNotices({ userKey: 'admin', ordersEnabled: true, inventoryEnabled: true, revision: 1, ...options })
  }
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const both = '/api/inventory?notice=1&materials=1'
  const data = { inventory: [{ id: 'i' }], materialOrders: [{ id: 'm' }] }
  // Login publishes the first revision and enables both subscriptions in one render.
  render({ revision: 0, inventoryEnabled: false, ordersEnabled: false })
  assert.equal(requests.length, 0)
  assert.equal(render().inventoryNoticeState.ready, false)
  assert.equal(interval, 30_000)
  assert.equal(requests.length, 1)
  window.dispatchEvent(new Event('focus'))
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(requests.length, 1)
  const first = requests.shift()
  assert.equal(first.url, both)
  first.resolve(data); await tick()
  assert.equal(requests.length, 0)
  assert.equal(render().inventoryNoticeState.items[0].id, 'i')
  document.hidden = true
  poll()
  assert.equal(requests.length, 0)
  document.hidden = false
  poll()
  assert.equal(requests.length, 1)
  requests.shift().resolve({ ...data, inventory: null }); await tick()
  assert.equal(render().inventoryNoticeState.items[0].id, 'i')
  render({ revision: 2 })
  const specific = requests.shift()
  assert.equal(specific.url, '/api/material-orders?notice=1')
  window.dispatchEvent(new Event(changed))
  window.dispatchEvent(new Event(changed))
  specific.resolve({ items: [] }); await tick()
  assert.equal(requests.length, 1)
  const former = requests.shift()
  assert.equal(former.url, both)
  const personal = { userKey: 'tech', inventoryEnabled: true, ordersEnabled: false }
  assert.equal(render(personal).inventoryNoticeState.ready, false)
  assert.equal(former.signal.aborted, true)
  const current = requests.shift()
  assert.equal(current.url, '/api/inventory?notice=1')
  former.resolve(data)
  current.resolve({ items: [] }); await tick()
  assert.equal(requests.length, 0)
  assert.equal(render(personal).inventoryNoticeState.items.length, 0)
})
