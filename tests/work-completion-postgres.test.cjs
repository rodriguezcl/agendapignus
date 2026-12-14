const test = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module')
const { createHmac } = require('node:crypto')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { fixture } = require('./helpers/planning-click-fixture.cjs')
const { replaceCollections, readState } = require('../api/_lib/database.cjs')
const { buildShadowCandidate, insertShadowCandidate } = require('../api/_lib/normalization-rehearsal.cjs')
const { readNormalizedState } = require('../api/_lib/normalized-state-repository.cjs')

test('PostgreSQL: corrección administrativa conserva resultado y zonas en almacenamiento normalizado', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec('create role anon; create role authenticated;')
    await pg.exec(fs.readFileSync('supabase/migrations/202608250001_pignus_schema.sql', 'utf8'))
    const sql = pgliteAdapter(pg), initial = fixture()
    initial.roles.unshift({ id: 'admin-role', name: 'Administrador', code: 'administrator', permissions: {} })
    initial.employees.unshift({ id: 'admin', firstName: 'Admin', lastName: 'QA', email: 'admin@example.test', roleId: 'admin-role', status: 'Activo' })
    initial.employees.find(employee => employee.id === 'two').canBeSalesAgent = true
    initial.services = [{ id: 'alarm', code: 'alarm-installation', name: 'Instalación de alarma', estimatedMinutes: 60, status: 'Activo' }, { id: 'other', code: 'other', name: 'Otro service', estimatedMinutes: 60, status: 'Activo' }]
    Object.assign(initial.history[0], { date: '2026-10-14', serviceId: 'alarm', service: initial.services[0].name, serviceTypes: initial.services.map(({ id, name }) => ({ id, name })), technicalStatus: 'Reprogramación solicitada', technicianRequest: 'Reprogramación solicitada' })
    initial.agenda = { date: '2026-10-14', teams: [{ teamId: 'team', label: 'Equipo 1', memberIds: ['one'], members: ['Técnico'], tasks: [{ ...initial.history[0], taskId: 'task', historyId: 'work' }] }], weekly: {} }
    await replaceCollections(sql, initial)
    await pg.query("insert into pignus_preferences(key,value) values('state_revision','1') on conflict(key) do update set value='1'")
    await pg.exec(fs.readFileSync('supabase/proposals/normalized-shadow-v1.sql', 'utf8'))
    const candidate = buildShadowCandidate(initial); await insertShadowCandidate(pg, candidate)
    await pg.query("update normalized_shadow.storage_control set active_model='normalized', active_revision=$1, active_fingerprint=$2 where id=1", [initial.revision, candidate.analysis.sourceFingerprint])
    const filename = path.resolve('api/index.js'), compiled = new Module(filename, module)
    compiled.filename = filename; compiled.paths = Module._nodeModulePaths(path.dirname(filename))
    const originalRequire = compiled.require.bind(compiled)
    compiled.require = name => name === './_lib/database.cjs' ? { ...originalRequire(name), database: () => sql } : originalRequire(name)
    compiled._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.correctForTest=handleCategoryCorrection;', filename)
    const base = (await readState(sql)).history[0]
    const body = { recordId: base.id, base, completedIds: ['alarm', 'other'], reason: 'Resultado equivocado; instalación verificada.', alarmZones: [{ number: 1, name: 'Puerta', attribute: 'Demorada', sensor: 'Magnético cableado', sensorOther: '' }] }
    const call = async () => {
      const response = {}, res = { setHeader() {}, status(code) { response.status = code; return this }, json(value) { response.body = value; return value } }
      await compiled.exports.correctForTest({ method: 'POST', body }, res, sql, { id: 'admin', roleCode: 'administrator', name: 'Administración' }, true)
      return response
    }
    const response = await call(); assert.equal(response.status, 200, JSON.stringify(response.body))
    const saved = await readState(sql), normalized = await readNormalizedState(pg)
    assert.deepEqual(normalized, saved)
    assert.equal(saved.history[0].status, 'Completado')
    assert.equal(saved.history[0].workCompletion.corrections[0].previous.technicalStatus, 'Reprogramación solicitada')
    assert.deepEqual(saved.history[0].alarmZones.zones, body.alarmZones)
    assert.equal(saved.agenda.teams[0].tasks[0].technicianRequest, '')
    assert.equal((await call()).status, 409)
    assert.equal((await readState(sql)).revision, saved.revision)
    const token = 'session-for-sale-correction-test'
    const hash = createHmac('sha256', process.env.PIGNUS_SESSION_SECRET || 'development-only').update(token).digest('hex')
    await sql`insert into pignus_sessions (token_hash, employee_id, expires_at) values (${hash}, 'admin', now() + interval '1 day')`
    const commercial = {}
    const res = { setHeader() {}, status(code) { commercial.status = code; return this }, json(value) { commercial.body = value; return value } }
    await compiled.exports({
      method: 'POST', url: '/api/index?path=history%2Fsale-correction', query: { path: 'history/sale-correction' },
      headers: { cookie: `pignus_session=${token}` },
      body: { recordId: base.id, base: saved.history[0], saleAgentId: 'two', saleResource: 'pignus_prospect', revision: saved.revision, responseMode: 'delta-v1', expectedActorId: 'admin' }
    }, res)
    assert.equal(commercial.status, 200, JSON.stringify(commercial.body))
    assert.equal(commercial.body.delta.baseRevision, saved.revision)
    assert.equal(commercial.body.delta.changes.history.upsert[0].saleResource, 'pignus_prospect')
    assert.equal(commercial.body.state, undefined)
    const attributed = await readNormalizedState(pg)
    assert.deepEqual(attributed, await readState(sql))
    assert.deepEqual(attributed.history[0], { ...saved.history[0], saleAgentId: 'two', saleAgentName: 'two Técnico', saleResource: 'pignus_prospect' })
    assert.equal(attributed.agenda.teams[0].tasks[0].saleAgentId, 'two')
  } finally { await pg.close() }
})

test('PostgreSQL: cierre por trabajo atómico y conservado en almacenamiento normalizado', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec('create role anon; create role authenticated;')
    await pg.exec(fs.readFileSync('supabase/migrations/202608250001_pignus_schema.sql', 'utf8'))
    const sql = pgliteAdapter(pg), initial = fixture()
    initial.services = [{ id: 'alarm', code: 'alarm-service', name: 'Service de alarma', estimatedMinutes: 60, status: 'Activo' }, { id: 'camera', code: 'camera-service', name: 'Service de cámaras', estimatedMinutes: 60, status: 'Activo' }]
    Object.assign(initial.history[0], { date: '2026-10-14', startedAt: '2026-10-14T12:00:00Z', serviceId: 'alarm', service: 'Service de alarma', serviceTypes: initial.services.map(({ id, name }) => ({ id, name })), amount: '83160', paymentMethod: 'Efectivo', serviceCharges: [{ id: 'alarm', amount: '0' }, { id: 'camera', amount: '83160' }] })
    initial.agenda = { date: '2026-10-14', teams: [{ teamId: 'team', label: 'Equipo 1', memberIds: ['one'], members: ['one Técnico'], tasks: [{ ...initial.history[0], taskId: 'task', historyId: 'work' }] }], weekly: {} }
    await replaceCollections(sql, initial)
    await pg.query("insert into pignus_preferences(key,value) values('state_revision','1') on conflict(key) do update set value='1'")
    await pg.exec(fs.readFileSync('supabase/proposals/normalized-shadow-v1.sql', 'utf8'))
    const candidate = buildShadowCandidate(initial); await insertShadowCandidate(pg, candidate)
    await pg.query("update normalized_shadow.storage_control set active_model='normalized', active_revision=$1, active_fingerprint=$2 where id=1", [initial.revision, candidate.analysis.sourceFingerprint])
    const filename = path.resolve('api/index.js'), compiled = new Module(filename, module)
    compiled.filename = filename; compiled.paths = Module._nodeModulePaths(path.dirname(filename))
    compiled._compile(fs.readFileSync(filename, 'utf8') + '\nmodule.exports.reportForTest=handleTechnicianStatus;', filename)
    const call = async workResults => {
      const response = {}, res = { setHeader() {}, status(code) { response.status = code; return this }, json(body) { response.body = body; return body } }
      await compiled.exports.reportForTest({ method: 'POST', body: { recordId: 'work', type: 'Completado', observation: 'Alarma lista, cámaras requieren otra visita', workResults } }, res, sql, { id: 'one', roleCode: 'technician', name: 'Técnico' })
      return response
    }
    assert.equal((await call()).status, 400)
    assert.equal((await readState(sql)).history[0].status, 'Pendiente')
    const results = [{ id: 'alarm', status: 'completed' }, { id: 'camera', status: 'pending' }]
    const response = await call(results); assert.equal(response.status, 200, JSON.stringify(response.body))
    const saved = await readState(sql), normalized = await readNormalizedState(pg)
    assert.deepEqual(normalized, saved)
    assert.equal(saved.history[0].amount, '0'); assert.equal(saved.history[0].serviceTypes.length, 1)
    assert.equal(saved.history[0].workCompletion.originalAmount, '83160')
    assert.equal(saved.history[0].collectionCancellation.original.amount, '83160')
    assert.equal(saved.agenda.teams[0].tasks[0].amount, '0')
    const repeated = await call(results); assert.equal(repeated.status, 200)
    assert.equal((await readState(sql)).revision, saved.revision)
  } finally { await pg.close() }
})
