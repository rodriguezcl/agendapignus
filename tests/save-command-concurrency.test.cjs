const { frontendSource } = require('./helpers/frontend-source.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const tick = () => new Promise(resolve => setImmediate(resolve))

async function harness() {
  const { createSaveActivity, operationScopes } = await import('../src/features/state/application/save-activity.mjs')
  const { stateOperations } = await import('../src/features/state/application/state-operations.mjs')
  const { alignOperationBaselines } = await import('../src/features/state/application/operation-baselines.mjs')
  const source = frontendSource()
  const code = source.slice(source.indexOf('  const persistStateCommand ='), source.indexOf('  const persistWeeklyService ='))
  const ref = current => ({ current })
  const snapshot = { history: [{ id: 'a' }, { id: 'b' }], agenda: {} }
  const requests = [], applied = []
  const context = {
    createSaveActivity, operationScopes, stateOperations, alignOperationBaselines,
    saveSessionEpochRef: ref(1), saveActivityRef: ref(createSaveActivity()), pendingConfirmedSavesRef: ref(0), saveBatchRef: ref(null),
    currentSnapshotRef: ref(JSON.stringify(snapshot)), lastPersistedSnapshotRef: ref(JSON.stringify(snapshot)), lastServerSnapshotRef: ref({ ...snapshot, revision: 1 }),
    currentDisplaySnapshotRef: ref(snapshot), quickCommandBaseRef: ref({ serialized: null, value: null }),
    confirmedSaveRef: ref(false), stateSaveTimerRef: ref(null), pendingStateSaves: ref(0), stateSaveGenerationRef: ref(0), stateSaveQueue: ref(Promise.resolve()),
    stateRevisionRef: ref(1), saveDraftConflictRef: ref(false), setConfirmedSaving() {}, window: { clearTimeout() {} },
    stateRepository: { commit: (ops, revision) => new Promise((resolve, reject) => requests.push({ ops, revision, resolve, reject })) },
    applyRemoteState: (state, options) => applied.push({ state, options })
  }
  const run = vm.runInNewContext(code + '\npersistStateCommand', context)
  return { context, requests, applied, run, snapshot }
}
const command = id => () => [{ path: ['history', { key: 'id', id }], before: { id }, after: { id, detail: 'saved' }, existed: true, exists: true }]

test('el reintento manual del alta usa exactamente las operaciones originales aunque cambie la revisión', async () => {
  const { run, requests, context, snapshot } = await harness()
  const options = { combinePendingState: true, independentService: true, creationAttempt: {} }
  const first = run(command('a'), options)
  await tick()
  requests[0].reject(Object.assign(new Error('Confirmación perdida'), { code: 'STATE_WRITE_UNCONFIRMED' }))
  await assert.rejects(first, { code: 'STATE_WRITE_UNCONFIRMED' })
  context.stateRevisionRef.current = 2
  const retry = run(() => assert.fail('No corresponde reconstruir un alta incierta'), options)
  await tick()
  assert.equal(requests[1].ops, requests[0].ops)
  assert.equal(requests[1].revision, requests[0].revision)
  requests[1].resolve({ state: { ...snapshot, revision: 2 } })
  await retry
  context.saveSessionEpochRef.current++
  await assert.rejects(run(command('a'), options), /sesión cambió/)
  assert.equal(requests.length, 2)
})

test('guardar un servicio independiente excluye borradores ajenos y respeta su eliminación remota', async () => {
  const { applyStateOperations } = require('../api/_lib/state-operations.cjs')
  const { preserveLocalDraft } = await import('../src/features/state/application/save-activity.mjs')
  const { run, requests, applied, context, snapshot } = await harness()
  const local = structuredClone(snapshot)
  local.history[0].detail = 'Edición local de otro servicio'
  context.currentSnapshotRef.current = JSON.stringify(local)
  const pending = run(command('b'), { combinePendingState: true, independentService: true })
  await tick()
  assert.equal(requests[0].ops.length, 1)
  assert.equal(requests[0].ops[0].path[1].id, 'b')
  const remote = { history: [{ id: 'b' }], agenda: {} }
  const stored = applyStateOperations(remote, requests[0].ops)
  assert.deepEqual(stored.history, [{ id: 'b', detail: 'saved' }])
  requests[0].resolve({ state: { ...stored, revision: 2 } })
  await pending
  const preserved = preserveLocalDraft(applied[0].options.preserveFrom, local, stored)
  assert.equal(preserved.conflict, true)
  assert.equal(preserved.state.history.find(item => item.id === 'a').detail, 'Edición local de otro servicio')
  assert.equal(stored.history.some(item => item.id === 'a'), false)
})

test('la baja semanal envía solo la eliminación, conserva borradores ajenos y retoma su guardado si falla la red', async () => {
  const { weeklyTaskRemovalOperations } = await import('../src/features/state/application/weekly-task-removal.mjs')
  const { preserveLocalDraft } = await import('../src/features/state/application/save-activity.mjs')
  const { applyStateOperations } = require('../api/_lib/state-operations.cjs')
  const source = frontendSource()
  const code = source.slice(source.indexOf('  const persistWeeklyService ='), source.indexOf('  const persistWeeklyConfiguration ='))
  const day = '2099-01-07'
  const task = { taskId: 'task', historyId: 'b', time: '10:00' }
  const team = { teamId: 'team', tasks: [task] }
  const base = { history: [{ id: 'a' }, { id: 'b', date: day }], agenda: { weekly: { [day]: { teams: [team] } } } }
  const removal = { operation: 'task-remove', day, teamId: team.teamId, taskId: task.taskId, historyId: task.historyId }
  const local = { ...base, history: [{ id: 'a', detail: 'Borrador de otro servicio' }, base.history[1]] }

  for (const networkError of [false, true]) {
    const { run, context, requests, applied } = await harness()
    let resumed = 0
    Object.assign(context, {
      persistStateCommand: run, weeklyTaskRemovalOperations, setSaveHydrationVersion: () => resumed++,
      stateOperations: () => assert.fail('Se recorrió todo el estado para eliminar un servicio guardado')
    })
    context.currentDisplaySnapshotRef.current = local
    context.currentSnapshotRef.current = JSON.stringify(local)
    context.lastPersistedSnapshotRef.current = JSON.stringify(base)
    context.lastServerSnapshotRef.current = { ...base, revision: 1 }
    const remove = vm.runInNewContext(code + '\npersistWeeklyService', context)
    const pending = remove(removal)
    await tick()
    assert.equal(requests.length, 1)
    assert.deepEqual(structuredClone(requests[0].ops), weeklyTaskRemovalOperations(base, removal))
    if (networkError) {
      requests[0].reject(new Error('sin conexión'))
      await assert.rejects(pending, /sin conexión/)
      assert.equal(applied.length, 0)
      assert.equal(resumed, 1)
      assert.deepEqual(context.currentDisplaySnapshotRef.current, local)
    } else {
      const stored = applyStateOperations(base, requests[0].ops)
      requests[0].resolve({ state: { ...stored, revision: 2 } })
      await pending
      assert.equal(stored.history[0].detail, undefined)
      const preserved = preserveLocalDraft(applied[0].options.preserveFrom, local, stored)
      assert.equal(preserved.conflict, false)
      assert.deepEqual(preserved.state.history, [local.history[0]])
      assert.deepEqual(preserved.state.agenda.weekly[day].teams[0].tasks, [])
    }
  }
})

test('actual App command sends independent saves concurrently and hydrates newest response once', async () => {
  const { run, requests, applied, context, snapshot } = await harness()
  const a = run(command('a'), { combinePendingState: true })
  const b = run(command('b'), { combinePendingState: true })
  await tick()
  assert.equal(requests.length, 2)
  const newest = { ...snapshot, revision: 3 }
  requests[1].resolve({ state: newest }); await b
  assert.equal(applied.length, 0)
  assert.equal(context.confirmedSaveRef.current, true)
  requests[0].resolve({ state: { ...snapshot, revision: 2 } }); await a
  assert.equal(applied.length, 1)
  assert.equal(applied[0].state, newest)
  assert.equal(context.confirmedSaveRef.current, false)
  assert.equal(context.saveActivityRef.current.size, 0)
})

test('una baja que alcanza el borrador del mismo registro conserva el orden de las comprobaciones', async () => {
  const { run, context, requests, snapshot } = await harness()
  const changed = { id: 'b', detail: 'Datos locales del servicio solicitado' }
  const local = { ...snapshot, history: [snapshot.history[0], changed] }
  context.currentSnapshotRef.current = JSON.stringify(local)
  context.currentDisplaySnapshotRef.current = local
  const pending = run(current => [{
    path: ['history', { key: 'id', id: 'b' }], before: current.history[1], after: null, existed: true, exists: false
  }], { combinePendingState: true, separateUnrelatedDrafts: true, quickAction: true })
  await tick()
  const { ops } = requests[0]
  assert.equal(ops.length, 2)
  assert.deepEqual(structuredClone(ops[0].before), snapshot.history[1])
  assert.deepEqual(ops[0].after, changed)
  assert.deepEqual(ops[1].before, changed)
  assert.equal(ops[1].exists, false)
  requests[0].resolve({ state: { ...snapshot, history: [snapshot.history[0]], revision: 2 } })
  await pending
})

test('actual App rejects duplicate service saves and releases failed requests', async () => {
  const { run, requests, context } = await harness()
  const first = run(command('a'), { combinePendingState: true })
  await tick()
  await assert.rejects(run(command('a'), { combinePendingState: true }), /ya se está guardando/)
  assert.equal(requests.length, 1)
  requests[0].reject(new Error('offline'))
  await assert.rejects(first, /offline/)
  assert.equal(context.confirmedSaveRef.current, false)
  assert.equal(context.saveActivityRef.current.size, 0)
})

test('actual App does not apply a save response after its session has ended', async () => {
  const { run, requests, applied, context, snapshot } = await harness()
  const pending = run(command('a'), { combinePendingState: true })
  await tick()
  context.saveSessionEpochRef.current++
  context.saveBatchRef.current = null
  requests[0].resolve({ state: { ...snapshot, revision: 2 } })
  await pending
  assert.equal(applied.length, 0)
})

test('actual App aligns display baselines only with the matching server revision', async () => {
  for (const revision of [1, 2]) {
    const { run, requests, context } = await harness()
    const displayed = { history: [{ id: 'a', detail: 'Display enrichment' }], agenda: {} }
    context.currentSnapshotRef.current = JSON.stringify(displayed)
    context.lastPersistedSnapshotRef.current = JSON.stringify(displayed)
    context.lastServerSnapshotRef.current = { history: [{ id: 'a' }], agenda: {}, revision }
    const pending = run(() => [{ path: ['history', { key: 'id', id: 'a' }], before: displayed.history[0], after: { id: 'a', detail: 'Edited' }, existed: true, exists: true }], { combinePendingState: true, alignDisplayBaselines: true })
    await tick()
    assert.deepEqual(requests[0].ops[0].before, revision === 1 ? { id: 'a' } : displayed.history[0])
    requests[0].resolve({ state: { ...displayed, revision: 3 } })
    await pending
  }
})

test('quick commands reuse the immutable display and parsed baseline without submitting other drafts', async () => {
  const { run, requests, context, snapshot } = await harness()
  const local = { ...snapshot, history: [{ id: 'a', detail: 'Unsaved unrelated draft' }, snapshot.history[1]] }
  context.currentSnapshotRef.current = JSON.stringify(local)
  context.currentDisplaySnapshotRef.current = local
  let observed
  const first = run(current => { observed = current; return command('b')() }, {
    combinePendingState: true, independentService: true, quickAction: true
  })
  await tick()
  assert.equal(observed, local)
  assert.equal(requests[0].ops.length, 1)
  assert.equal(requests[0].ops[0].path[1].id, 'b')
  const cached = context.quickCommandBaseRef.current.value
  requests[0].resolve({ state: { ...snapshot, revision: 2 } })
  await first
  const second = run(command('b'), { combinePendingState: true, independentService: true, quickAction: true })
  await tick()
  assert.equal(context.quickCommandBaseRef.current.value, cached)
  requests[1].resolve({ state: { ...snapshot, revision: 3 } })
  await second
  context.lastPersistedSnapshotRef.current = JSON.stringify({ ...snapshot, revision: 3 })
  const third = run(command('b'), { combinePendingState: true, independentService: true, quickAction: true })
  await tick()
  assert.notEqual(context.quickCommandBaseRef.current.value, cached)
  requests[2].resolve({ state: { ...snapshot, revision: 4 } })
  await third
})

test('un alta con la agenda al día usa la versión visible como base y conserva un borrador posterior', async () => {
  const { run, requests, context, applied, snapshot } = await harness()
  const pending = run(command('a'), { combinePendingState: true, independentService: true, quickAction: true })
  await tick()
  assert.equal(context.quickCommandBaseRef.current.value, snapshot)
  const draft = { ...snapshot, history: [snapshot.history[0], { ...snapshot.history[1], detail: 'nota local' }] }
  context.currentSnapshotRef.current = JSON.stringify(draft)
  context.currentDisplaySnapshotRef.current = draft
  requests[0].resolve({ state: { ...snapshot, revision: 2 } })
  await pending
  assert.equal(applied[0].options.preserveFrom, snapshot)
  assert.equal(context.quickCommandBaseRef.current.value.history[1].detail, undefined)
})

test('un guardado concilia solo los borradores editados durante la espera', async () => {
  for (const editWhileSaving of [false, true]) {
    const { run, requests, applied, context, snapshot } = await harness()
    const pending = run(command('a'), { combinePendingState: true, quickAction: true })
    await tick()
    if (editWhileSaving) {
      const edited = { ...snapshot, history: [snapshot.history[0], { ...snapshot.history[1], detail: 'nuevo borrador' }] }
      context.currentSnapshotRef.current = JSON.stringify(edited)
      context.currentDisplaySnapshotRef.current = edited
    }
    requests[0].resolve({ state: { ...snapshot, revision: 2 } })
    await pending
    assert.equal(applied[0].options.preserveFrom, editWhileSaving ? snapshot : null)
  }
})
