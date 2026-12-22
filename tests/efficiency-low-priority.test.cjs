const test = require('node:test')
const assert = require('node:assert/strict')

test('cobranzas propaga cambios a copias vinculadas sin recrear las demás jornadas', async () => {
  const { manageCollection, collectionBase } = await import('../src/domain/collections/collections.mjs')
  const record = { id: 'h', sourceTaskId: 't', date: '2026-12-10', status: 'Completado', amount: '100', paymentMethod: 'Transferencia' }
  const other = { taskId: 'u', amount: '99', detail: 'Sin cambios' }
  const weekly = { today: { teams: [{ tasks: [other, { taskId: 't', amount: '100' }] }] }, next: { teams: [{ tasks: [other] }] } }
  const state = { history: [record], agenda: { teams: [{ tasks: [{ historyId: 'h', amount: '100' }] }], weekly } }
  const actor = { id: 'qa', name: 'Prueba' }
  function apply(current, action, id) {
    const receipt = { id, name: 'QA.pdf', mime: 'application/pdf', bytes: 100 }
    const input = { action, recordId: 'h', base: collectionBase(current.history[0]), amount: '125',
      paymentMethod: 'Transferencia', note: 'Control' }
    return manageCollection(current, input, actor, '2026-12-11T10:00:00Z', { receipt, receiptUploaded: action !== 'void' }).state
  }
  const confirmed = apply(state, 'confirm', 'one')
  assert.equal(confirmed.agenda.weekly.next, weekly.next)
  assert.equal(confirmed.agenda.weekly.today.teams[0].tasks[0], other)
  assert.equal(confirmed.agenda.weekly.today.teams[0].tasks[1].amount, '125')
  assert.equal(confirmed.agenda.teams[0].tasks[0].amount, '125')
  assert.equal(weekly.today.teams[0].tasks[1].amount, '100')
  const attached = apply(confirmed, 'receipt', 'two')
  assert.equal(attached.agenda, confirmed.agenda)
  assert.deepEqual(attached.history[0].collection.receipts.map(file => file.id), ['one', 'two'])
  const cancelled = apply(state, 'void')
  assert.equal(cancelled.agenda.weekly.next, weekly.next)
  assert.equal(cancelled.agenda.teams[0].tasks[0].paymentMethod, 'No aplica')
  assert.equal(cancelled.agenda.weekly.today.teams[0].tasks[1].amount, '0')
})

test('correo comparte una lectura con Tickets y conserva solo áreas vigentes en esa pantalla', async () => {
  const { createTicketConfigurationReader } = await import('../src/features/settings/application/ticket-configuration.mjs')
  let calls = 0, now = 0
  const request = async () => ({
    configVersion: ++calls, config: { mail: { private: true }, areas: [{ id: 'a', name: 'Área ' + calls, active: true, memberIds: ['m'] }] }
  })
  const reader = createTicketConfigurationReader(request, () => now)
  const [result, concurrent] = await Promise.all([reader.read(), reader.areas()])
  assert.equal(calls, 1)
  assert.equal(concurrent[0].name, 'Área 1')
  result.config.areas[0].name = 'Edición sin guardar'
  assert.deepEqual(await reader.areas(), [{ id: 'a', name: 'Área 1', active: true }])
  reader.invalidate()
  assert.equal((await reader.areas())[0].name, 'Área 2')
  reader.remember({ configVersion: 3, config: { areas: [{ id: 'b', name: 'Guardada', active: false }] } })
  assert.equal((await reader.areas())[0].name, 'Guardada')
  now += 16000
  await reader.areas()
  assert.equal(calls, 3)
  await createTicketConfigurationReader(request).areas()
  assert.equal(calls, 4)
})

test('una respuesta invalidada no repone las áreas de una versión anterior', async () => {
  const { createTicketConfigurationReader } = await import('../src/features/settings/application/ticket-configuration.mjs')
  let release
  const reader = createTicketConfigurationReader(() => new Promise(resolve => { release = resolve }))
  const pending = reader.read()
  reader.invalidate()
  reader.remember({ configVersion: 2, config: { areas: [{ id: 'new' }] } })
  release({ configVersion: 1, config: { areas: [{ id: 'old' }] } })
  await pending
  assert.equal((await reader.areas())[0].id, 'new')
})

test('auditoría distingue altas, bajas y cambios, conserva el escape y compara cada valor una vez', () => {
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const Module = require('node:module')
  const compiled = new Module(__filename, module)
  compiled.paths = module.paths
  const built = require('esbuild').buildSync({
    entryPoints: [require.resolve('../src/features/audit/presentation/AuditDiff.jsx')], bundle: true, format: 'cjs',
    platform: 'node', external: ['react'], write: false
  })
  compiled._compile(built.outputFiles[0].text, __filename)
  let calls = 0
  const value = { toJSON() { calls++; return { message: '<script>QA</script>' } } }
  const before = { shared: value, removed: true, changed: 'older' }
  const after = { shared: { message: '<script>QA</script>' }, added: '<img src=x>', changed: 'newer' }
  const html = renderToStaticMarkup(React.createElement(compiled.exports.default, { before, after }))
  assert.equal(calls, 2)
  assert.equal((html.match(/audit-change-before/g) || []).length, 2)
  assert.equal((html.match(/audit-change-after/g) || []).length, 2)
  assert.doesNotMatch(html, /<script>|<img/)
  assert.match(html, /&lt;script&gt;/)
})

test('Tipos de servicio respeta referencias mensuales y detiene la búsqueda en la primera coincidencia', () => {
  const { serviceIsReferenced } = require('../api/_lib/service-catalog-operation.cjs')
  const teams = [{ tasks: [{ serviceId: 7 }] }]
  const monthly = { _monthlyTeams: { '2027-01': { teams } } }
  assert.equal(serviceIsReferenced('7', { agenda: { weekly: monthly } }), true)
  assert.equal(serviceIsReferenced('9', { agenda: { weekly: monthly } }), false)
  assert.equal(serviceIsReferenced('7', { agenda: { teams, get weekly() { throw new Error('lectura innecesaria') } } }), true)
})

test('Presupuestos conserva el orden y el destinatario sin transportar el documento de creación en los avisos', async () => {
  const { DatabaseSync } = require('node:sqlite')
  const { createBudgetStore } = require('../api/_lib/budget-store.cjs')
  const db = new DatabaseSync(':memory:')
  try {
    const store = createBudgetStore(db, 'db')
    await store.ensure()
    const insert = db.prepare('INSERT INTO pignus_budget_requests(id,creator_id,command_id,creation_hash,created_at,creation) VALUES (?,?,?,?,?,?)')
    const assign = db.prepare('INSERT INTO pignus_budget_assignees(request_id,employee_id) VALUES (?,?)')
    const payload = { customer: null, observations: 'QA', createdBy: { id: 'a' }, createdAt: '2026-12-10' }
    for (const id of ['A', 'B', 'C']) {
      insert.run(id, 'a', id, 'hash', payload.createdAt, JSON.stringify({ ...payload, assignees: [{ id: 'x' }], ticket: { id: 't' } }))
      assign.run(id, id === 'B' ? 'other' : 'x')
    }
    assert.deepEqual(await store.pending({ id: 'x' }), ['C', 'A'].map(id => ({ id, ...payload })))
    assert.equal((await store.pending({ id: 'a' })).length, 0)
  } finally { db.close() }
})
