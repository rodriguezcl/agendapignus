const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { fixture, admin, day } = require('./helpers/planning-click-fixture.cjs')
const { replaceCollections, readState } = require('../api/_lib/database.cjs')
const { readApplicationState } = require('../api/_lib/storage-router.cjs')
const { visibleStateForUser } = require('../api/_lib/core.cjs')
const { removeHistoryRecord } = require('../api/_lib/history-record-removal.cjs')
const { buildShadowCandidate, insertShadowCandidate } = require('../api/_lib/normalization-rehearsal.cjs')

test('la baja semanal confirma la misma vista que una recarga y audita sólo el servicio elegido', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { weeklyTaskRemovalOperations } = await import('../src/features/state/application/weekly-task-removal.mjs')
  const { applyStateDelta } = await import('../src/domain/shared/state-delta.mjs')
  const pg = await PGlite.create(), sql = pgliteAdapter(pg), root = path.resolve(__dirname, '..')
  t.after(() => pg.close())
  const seed = fixture()
  const customer = { customerId: 'customer', account: 'CLI-101', name: 'Cliente', kind: 'client', address: 'Córdoba', phone: '12345' }
  seed.customers.push(customer)
  const links = { customerId: customer.customerId, clientAccount: customer.account, client: 'CLI-101 Cliente' }
  Object.assign(seed.history[0], links)
  for (const plan of [seed.agenda, seed.agenda.weekly[day]]) Object.assign(plan.teams[0].tasks[0], links)
  seed.history.push({ ...seed.history[0], id: 'untouched', sourceTaskId: 'another-task', date: '2099-01-06', detail: 'Otra visita' })
  const role = { id: 'admin', name: 'Administración', code: 'administrator', permissions: { __catalogV2: true } }
  const employee = { id: 'actor', firstName: 'Ana', lastName: 'Prueba', roleId: role.id, email: 'ana@example.test', status: 'Activo' }
  seed.roles.push(role)
  seed.employees.push(employee)
  const actor = require('../api/_lib/core.cjs').userForEmployee(employee, seed.roles)
  await pg.exec('create role anon; create role authenticated;')
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/202608250001_pignus_schema.sql'), 'utf8'))
  await replaceCollections(sql, seed)
  await pg.exec("update pignus_preferences set value='1' where key='state_revision'")
  const initial = await readState(sql)
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
  const candidate = buildShadowCandidate(initial)
  await insertShadowCandidate(pg, candidate)
  await pg.query("update normalized_shadow.storage_control set active_model='normalized', active_revision=1, active_fingerprint=$1 where id=1", [candidate.analysis.sourceFingerprint])
  const filename = path.join(root, 'api/index.js'), compiled = new Module(filename, module)
  compiled.filename = filename
  compiled.paths = Module._nodeModulePaths(path.dirname(filename))
  compiled._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.testSave = handleSaveState;', filename)
  const before = visibleStateForUser(initial, actor)
  const operations = weeklyTaskRemovalOperations(before, { day, teamId: 'team', taskId: 'task', historyId: 'work' })
  assert.equal(operations.length, 4)
  const res = { setHeader() {}, status(code) { this.code = code; return this }, json(body) { this.body = body } }
  await compiled.exports.testSave({ method: 'PATCH', body: { revision: before.revision, operations, responseMode: 'delta-v1' } }, res, sql, actor)
  assert.equal(res.code, 200, JSON.stringify(res.body))
  const saved = await readApplicationState(sql)
  assert.deepEqual(applyStateDelta(before, res.body.delta), visibleStateForUser(saved, actor))
  assert.deepEqual(saved.history.map(row => row.id), ['untouched'])
  assert.deepEqual(saved.history, (await readState(sql)).history)
  assert.deepEqual((await pg.query("select action,entity_id from normalized_shadow.audit_events where entity='Servicio / historial'")).rows, [{ action: 'Eliminó', entity_id: 'work' }])
})

test('la eliminación en Historial copia solo los registros y planes que cambian', () => {
  const before = fixture()
  const team = { teamId: 'other', tasks: [] }
  before.agenda.weekly[day].teams.push(team)
  before.agenda.weekly.otherDay = { teams: [team] }
  const snapshot = structuredClone(before)
  const after = removeHistoryRecord(before, before.history[0].id).state
  assert.deepEqual(before, snapshot)
  assert.equal(after.customers, before.customers)
  assert.equal(after.services, before.services)
  assert.equal(after.agenda.weekly.otherDay, before.agenda.weekly.otherDay)
  assert.equal(after.agenda.weekly[day].teams[1], team)
  assert.deepEqual(after.agenda.weekly[day].teams[0].tasks, [])
  assert.deepEqual(after.agenda.teams[0].tasks, [])
})

for (const mode of ['legacy', 'normalized']) test(`Historial devuelve el estado confirmado de ${mode} y admite el reintento sin otra baja`, async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const root = path.resolve(__dirname, '..'), statements = []
  const sql = pgliteAdapter(pg, statements)
  await pg.exec('create role anon; create role authenticated;')
  await pg.exec(fs.readFileSync(path.join(root, 'supabase/migrations/202608250001_pignus_schema.sql'), 'utf8'))
  await replaceCollections(sql, fixture())
  await pg.exec("insert into pignus_preferences(key, value) values ('state_revision','1') on conflict(key) do update set value=excluded.value")
  const initial = await readState(sql)
  if (mode === 'normalized') {
    await pg.exec(fs.readFileSync(path.join(root, 'supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const candidate = buildShadowCandidate(initial)
    await insertShadowCandidate(pg, candidate)
    await pg.query("update normalized_shadow.storage_control set active_model='normalized', active_revision=1, active_fingerprint=$1 where id=1", [candidate.analysis.sourceFingerprint])
  }
  const filename = path.join(root, 'api/index.js')
  const compiled = new Module(filename, module)
  compiled.filename = filename
  compiled.paths = Module._nodeModulePaths(path.dirname(filename))
  compiled._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.testRemove = handleHistoryRecordRemoval;', filename)
  const record = initial.history[0]
  const remove = async base => {
    const res = { setHeader() {}, status(code) { this.code = code; return this }, json(body) { this.body = body } }
    await compiled.exports.testRemove({ method: 'DELETE', body: { base } }, res, sql, admin, record.id)
    return res
  }
  assert.equal((await remove({ ...record, detail: 'versión desactualizada' })).code, 409)
  statements.length = 0
  const saved = await remove(record)
  assert.equal(saved.code, 200, JSON.stringify(saved.body))
  assert.equal(saved.body.deleted, true)
  // The cheap schema probe is part of each full application read. Only the
  // read before deletion is needed to return the committed response.
  assert.equal(statements.filter(query => query.includes("to_regclass('normalized_shadow.storage_control') as control_table")).length, 1)
  assert.deepEqual(saved.body.state, visibleStateForUser(await readApplicationState(sql), admin))
  const replayed = await remove(record)
  assert.equal(replayed.code, 200)
  assert.equal(replayed.body.deleted, false)
  assert.equal(replayed.body.revision, saved.body.revision)
  assert.deepEqual(replayed.body.state, saved.body.state)
})
