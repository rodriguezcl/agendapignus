const test = require('node:test')
const assert = require('node:assert/strict')
const { compareApplicationStates, readApplicationRevision, readApplicationState, storageMode } = require('../api/_lib/storage-router.cjs')

const state = passwordHash => ({ revision: 2, roles: [], employees: [{ id: 1, name: 'T', ...(passwordHash ? { passwordHash } : {}) }], services: [], vehicles: [], customers: [], history: [], reviews: [], agenda: { teams: [], weekly: {} }, preferences: { theme: 'light' } })

test('persistent selection is the default while explicit legacy remains available', () => {
  assert.equal(storageMode({}), 'persistent')
  assert.equal(storageMode({ PIGNUS_STORAGE_MODE: 'legacy' }), 'legacy')
  assert.equal(storageMode({ PIGNUS_STORAGE_MODE: 'shadow-read' }), 'shadow-read')
  assert.throws(() => storageMode({ PIGNUS_STORAGE_MODE: 'normalized' }), { code: 'INVALID_STORAGE_MODE' })
})

test('persistent selector returns exactly the active model', async () => {
  const legacy = state('LEGACY'), normalized = state('NORMALIZED')
  assert.equal(await readApplicationState(null, { shadowPrepared: true, readControl: async () => ({ model: 'legacy', revision: 2 }), readLegacy: async () => legacy, readNormalized: async () => normalized }), legacy)
  assert.equal(await readApplicationState(null, { shadowPrepared: true, readControl: async () => ({ model: 'normalized', revision: 2 }), readLegacy: async () => legacy, readNormalized: async () => normalized }), normalized)
  await assert.rejects(readApplicationState(null, { shadowPrepared: true, readControl: async () => ({ model: 'normalized', revision: 3 }), readLegacy: async () => legacy, readNormalized: async () => normalized }), { code: 'STORAGE_CONTROL_READ_CONFLICT' })
})

test('revision polling never reconstructs the complete application state', async () => {
  let legacyReads = 0
  const legacyRevision = async () => { legacyReads += 1; return 12 }
  const forbiddenStateRead = async () => { throw new Error('full state must not be read') }

  assert.equal(await readApplicationRevision(null, {
    shadowPrepared: false,
    readLegacyRevision: legacyRevision,
    readLegacy: forbiddenStateRead
  }), 12)
  assert.equal(await readApplicationRevision(null, {
    shadowPrepared: true,
    readControl: async () => ({ model: 'normalized', revision: 13 }),
    readLegacyRevision: legacyRevision,
    readLegacy: forbiddenStateRead
  }), 13)
  assert.equal(legacyReads, 1)
})

test('el sondeo persistente consulta el selector y el lote juntos y respeta los cambios de modelo', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const calls = [], sql = pgliteAdapter(pg, calls)
  await pg.exec("create table pignus_preferences(key text, value text); insert into pignus_preferences values ('state_revision','7')")
  assert.equal(await readApplicationRevision(sql), 7)
  await pg.exec(`create schema normalized_shadow;
    create table normalized_shadow.import_batch(id integer);
    create table normalized_shadow.storage_control(id integer, active_model text, active_revision integer);
    insert into normalized_shadow.storage_control values (1,'normalized',9)`)
  assert.equal(await readApplicationRevision(sql), 7)
  await pg.exec('insert into normalized_shadow.import_batch values (1)')
  calls.length = 0
  assert.equal(await readApplicationRevision(sql), 9)
  assert.equal(calls.length, 2)
  assert.ok(calls.every(query => !query.includes('pignus_preferences') && !query.includes('history_evidence')))
  await pg.exec("update normalized_shadow.storage_control set active_model='legacy'")
  assert.equal(await readApplicationRevision(sql), 7)
  await pg.exec('delete from normalized_shadow.storage_control')
  await assert.rejects(readApplicationRevision(sql), { code: 'STORAGE_CONTROL_MISSING' })
})

test('un técnico usa el modelo activo y PostgreSQL omite el historial normalizado cuando se vuelve al legado', async t => {
  const fs = require('node:fs'), path = require('node:path')
  const { PGlite } = await import('@electric-sql/pglite')
  const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
  const { fixture } = require('./helpers/planning-click-fixture.cjs')
  const { buildShadowCandidate, insertShadowCandidate } = require('../api/_lib/normalization-rehearsal.cjs')
  const { readApplicationTechnicianState } = require('../api/_lib/storage-router.cjs')
  const { visibleStateForUser } = require('../api/_lib/core.cjs')
  const pg = await PGlite.create(), statements = [], sql = pgliteAdapter(pg, statements)
  t.after(() => pg.close())
  await pg.exec('create role anon; create role authenticated')
  const ddl = file => fs.readFileSync(path.join(__dirname, '../supabase', file), 'utf8')
  await pg.exec(ddl('migrations/202608250001_pignus_schema.sql'))
  await pg.exec(ddl('proposals/normalized-shadow-v1.sql'))
  const state = fixture(), candidate = buildShadowCandidate(state)
  await insertShadowCandidate(pg, candidate)
  const user = { id: 'one', roleCode: 'technician' }
  const read = () => readApplicationTechnicianState(sql, user.id, '2099-01-05')
  assert.deepEqual((await read()).history, [])
  const snapshotQuery = statements.find(statement => statement.includes('from normalized_shadow.history_evidence'))
  const plan = (await pg.query('explain (analyze, format json) ' + snapshotQuery)).rows[0]['QUERY PLAN'][0].Plan
  const nodes = node => [node, ...(node.Plans || []).flatMap(nodes)]
  const history = nodes(plan).find(node => node['Relation Name'] === 'history_evidence')
  assert.equal(history['Actual Loops'], 0)
  await pg.query("update normalized_shadow.storage_control set active_model='normalized', active_revision=$1, active_fingerprint=$2 where id=1", [state.revision, candidate.analysis.sourceFingerprint])
  const current = await read()
  assert.deepEqual(visibleStateForUser(current, user).history.map(record => record.id), ['work'])
  assert.deepEqual(visibleStateForUser(current, { id: 'two', roleCode: 'technician' }).history, [])
})

test('shadow mode compares without exposing credentials and always returns legacy state', async () => {
  const diagnostics = [], legacy = state('SECRET'), normalized = state()
  const result = await readApplicationState(null, { environment: { PIGNUS_STORAGE_MODE: 'shadow-read' }, readLegacy: async () => legacy, readNormalized: async () => normalized, reporter: item => diagnostics.push(item) })
  assert.equal(result, legacy)
  assert.equal(diagnostics[0].status, 'match')
  assert.ok(!JSON.stringify(diagnostics).includes('SECRET'))
  assert.equal(compareApplicationStates(legacy, normalized).equal, true)
})

test('an unavailable or different shadow never replaces the legacy response', async () => {
  const legacy = state('SECRET'), diagnostics = []
  assert.equal(await readApplicationState(null, { environment: { PIGNUS_STORAGE_MODE: 'shadow-read' }, readLegacy: async () => legacy,
    readNormalized: async () => { throw Object.assign(new Error('missing'), { code: 'MISSING' }) }, reporter: item => diagnostics.push(item) }), legacy)
  assert.equal(diagnostics[0].status, 'unavailable')
  const comparison = compareApplicationStates(legacy, { ...state(), history: [{ id: 'extra' }] })
  assert.equal(comparison.equal, false)
  assert.equal(comparison.counts.history.normalized, 1)
})
