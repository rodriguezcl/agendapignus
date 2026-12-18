const test = require('node:test')
const assert = require('node:assert/strict')
const { preparePlanningClick } = require('../api/_lib/planning-click-operation.cjs')
const { normalizeStateForSave, authorizeIncomingState, visibleStateForUser, validateState } = require('../api/_lib/core.cjs')
const { applyStateOperations } = require('../api/_lib/state-operations.cjs')
const { fixture, admin, day } = require('./helpers/planning-click-fixture.cjs')
const { toGranularPermissions } = require('../api/_lib/permission-catalog.cjs')

async function builders() {
  return {
    ...await import('../src/features/state/application/service-preparation.mjs'),
    ...await import('../src/features/state/application/weekly-team-members-save.mjs'),
    ...await import('../src/features/state/application/state-operations.mjs')
  }
}

async function removalOperations(state, actor) {
  const { weeklyTaskRemovalOperations } = await import('../src/features/state/application/weekly-task-removal.mjs')
  return weeklyTaskRemovalOperations(visibleStateForUser(state, actor), { day, teamId: 'team', taskId: 'task', historyId: 'work' })
}

test('isolated service removal matches full validation, audit input and the complete authorized delta', async () => {
  const { stateDelta, applyStateDelta } = await import('../src/domain/shared/state-delta.mjs')
  const actor = { ...admin, permissions: toGranularPermissions(admin) }
  const otherDate = '2099-02-06'
  for (const user of [admin, actor]) {
    const current = fixture()
    current.customers.push({ customerId: 'c', name: 'OBJETIVO', account: 'CLI-1', kind: 'client', cctvService: true })
    const record = current.history[0]
    Object.assign(record, { customerId: 'c', frozenMonths: 0, createdBy: { name: 'Coordinación' } })
    const neighbor = { ...record, id: 'another', sourceTaskId: 'another-task', time: '12:00' }
    for (const team of [current.agenda.weekly[day].teams[0], current.agenda.teams[0]]) {
      Object.assign(team.tasks[0], record)
      team.tasks.push({ ...neighbor, taskId: neighbor.sourceTaskId, historyId: neighbor.id })
    }
    current.agenda.weekly[day].removedTaskIds = ['task:earlier']
    current.agenda.weekly[otherDate] = { teams: [] }
    const otherRecords = Array.from({ length: 610 }, (_, i) => ({ ...record, id: 'other-' + i, sourceTaskId: 'task-' + i, date: otherDate }))
    current.history = [otherRecords[0], record, neighbor, ...otherRecords.slice(1)]
    const saved = structuredClone(current)
    const ops = await removalOperations(current, user)
    const fast = preparePlanningClick(current, ops, user, { canonical: true })
    assert.equal(fast?.kind, 'service_removal')
    const next = general(current, ops, user)
    assert.deepEqual(fast.state, next)
    assert.deepEqual(fast.changedHistory, [{ before: record, after: null }])
    const before = visibleStateForUser(current, user), after = visibleStateForUser({ ...next, revision: 2 }, user)
    const delta = stateDelta(...fast.deltaInputs(2))
    assert.deepEqual(delta, stateDelta(before, after))
    assert.deepEqual(delta.changes.history, { id: 'id', upsert: [], removed: ['work'] })
    assert.deepEqual(applyStateDelta(before, delta), after)
    assert.equal(fast.state.history[0], otherRecords[0])
    assert.equal(fast.state.agenda.weekly[otherDate], current.agenda.weekly[otherDate])
    assert.deepEqual(current, saved)
    assert.equal(preparePlanningClick(fast.state, ops, user, { canonical: true }), null)
    assert.deepEqual(general(fast.state, ops, user), next)
  }
})

test('removal uses atomic comparison and falls back for restricted, ambiguous or protected work', async () => {
  const actor = { ...admin, permissions: toGranularPermissions(admin) }
  const current = fixture(), ops = await removalOperations(current, actor)
  const run = (state, operations, user = actor) => preparePlanningClick(state, operations, user, { canonical: true })
  assert.equal(preparePlanningClick(current, ops, actor), null, 'legacy snapshots use complete normalization')
  assert.equal(run(current, ops, { ...actor, permissions: { ...actor.permissions, 'scope.services.write.assigned': true } }), null)
  const planner = { ...actor, roleCode: 'user', permissions: { ...actor.permissions, 'history.delete': false } }
  assert.equal(run(current, ops, planner), null)
  assert.throws(() => general(current, ops, planner), { code: 'PERMISSION_DENIED' })
  const revoked = structuredClone(current)
  revoked.employees.push({ ...revoked.employees[0], id: actor.id, status: 'Inactivo' })
  assert.equal(run(revoked, ops), null)
  const stale = structuredClone(current)
  stale.history[0].detail = 'modificado por otro usuario'
  assert.throws(() => run(stale, ops), { code: 'RECORD_WRITE_CONFLICT' })
  for (const patch of [
    { technicalStatus: 'Reprogramar' }, { startedAt: '2099-01-05T12:30Z' }, { sourceTicketId: 't' },
    { vehicleControl: true }, { collection: { status: 'confirmed' } }, { serviceJourney: { id: 'work', index: 1, total: 2 } },
    { workCompletion: {} }, { subscriberReservation: true }, { materials: [{ productId: 'p', quantity: 1 }] }
  ]) {
    const special = structuredClone(current)
    Object.assign(special.history[0], patch)
    assert.equal(run(special, ops), null, Object.keys(patch)[0])
  }
  const extraCopy = structuredClone(current)
  extraCopy.agenda.weekly['2099-01-06'] = structuredClone(current.agenda.weekly[day])
  assert.equal(run(extraCopy, ops), null)
  const monthlyCopy = structuredClone(current)
  monthlyCopy.agenda.weekly._monthlyTeams = { '2099-01': structuredClone(current.agenda.weekly[day]) }
  assert.equal(run(monthlyCopy, ops), null, 'monthly tasks whose visibility depends on this record need the complete projection')
  assert.equal(run(current, ops.slice(0, 3)), null, 'the authoritative daily card must also be removed')
  const mixed = [...ops, { path: ['preferences', 'theme'], before: 'light', after: 'dark', existed: true, exists: true }]
  assert.equal(run(current, mixed), null)
  const badMarkers = structuredClone(ops)
  badMarkers[1].after.push('task:another')
  assert.equal(run(current, badMarkers), null)

  const weeklyOnly = fixture()
  weeklyOnly.agenda.date = '2099-01-06'
  weeklyOnly.agenda.teams = []
  const weeklyOps = await removalOperations(weeklyOnly, actor)
  assert.equal(weeklyOps.length, 3)
  assert.deepEqual(run(weeklyOnly, weeklyOps).state, general(weeklyOnly, weeklyOps, actor))
})

test('weekly creations with a manual slot, customer, trace and empty optional service fields qualify', async () => {
  const { blankTask, stampServiceRecord, serviceTrace } = await import('../src/features/agenda/application/agenda-model.mjs')
  const { applicableServiceExtras } = await import('../src/features/services/application/service-fields.mjs')
  const state = fixture(), actor = { ...admin, permissions: toGranularPermissions(admin) }
  state.customers = [{ account: 'CLI-1', customerId: 'c', kind: 'client', name: 'OBJETIVO', status: 'Activo', cctvService: true }]
  const service = state.services.find(row => row.id === 's')
  const fields = { taskId: 'task', time: '09:00', estimatedMinutes: 60, estimatedMinutesCustomized: false, manualSlot: true, order: 1,
    serviceTypes: [{ id: 's', name: service.name, code: service.code }], serviceId: 's', service: service.name, client: 'CLI-1 OBJETIVO',
    clientNameAtService: 'OBJETIVO', clientAccount: 'CLI-1', customerId: 'c', installationZone: 'docta', address: 'Calle 100',
    phone: '1234', detail: 'Revisar la instalación', internalNote: '', internalChecklist: [], materials: [] }
  const draft = { ...blankTask(), ...fields }
  const extras = applicableServiceExtras(draft, service)
  const traced = stampServiceRecord({ ...draft, ...extras }, admin)
  const card = { ...traced, historyId: 'work', status: 'Pendiente' }
  state.history[0] = { ...state.history[0], ...fields, ...serviceTrace(traced), ...extras, scheduledTime: traced.time,
    awaitingConfirmation: false, newAddress: '', servicePhotoAttached: false, servicePhotoUrl: '', servicePhotoAttachedAt: '' }
  for (const team of [state.agenda.teams[0], state.agenda.weekly[day].teams[0]]) team.tasks = [{ ...card }]
  state.agenda.weekly._monthlyTeams = { '2099-01': { teams: [{ ...state.agenda.teams[0], tasks: [] }] } }
  const current = JSON.parse(JSON.stringify(normalizeStateForSave(state, state)))
  const ops = await removalOperations(current, actor)
  const fast = preparePlanningClick(current, ops, actor, { canonical: true })
  assert.equal(fast?.kind, 'service_removal')
  const next = general(current, ops, actor)
  const json = value => JSON.parse(JSON.stringify(value))
  assert.deepEqual(json(fast.state), json(next))
  const { stateDelta } = await import('../src/domain/shared/state-delta.mjs')
  assert.deepEqual(stateDelta(...fast.deltaInputs(2)), stateDelta(visibleStateForUser(current, actor), visibleStateForUser({ ...next, revision: 2 }, actor)))
})
function general(current, operations, user = admin) {
  // Compare persistent state with the optimized helper. sessionUser belongs to
  // the final HTTP projection, whose full/delta behavior has integration tests.
  const { sessionUser, ...editable } = visibleStateForUser(current, user)
  const next = normalizeStateForSave(authorizeIncomingState(applyStateOperations(editable, operations), current, user), current, { allowEarlyCompletion: true })
  validateState(next, current)
  return next
}
function withoutStamp(value) {
  return JSON.parse(JSON.stringify(value, (key, item) => key === 'at' ? undefined : item))
}

test('quitar el servicio cancelado conserva su informe y el pendiente del mismo horario', async () => {
  const { prepareNormalizedStateWrite } = require('../api/_lib/normalized-state-repository.cjs')
  const { stateOperationsConfirmed } = await import('../src/features/state/application/state-operations.mjs')
  const actor = { ...admin, permissions: toGranularPermissions(admin) }
  for (const mirror of [true, false]) {
    const current = fixture()
    const cancelled = current.history[0]
    const replacement = { ...cancelled, id: 'replacement', sourceTaskId: 'new', client: 'Otro cliente' }
    Object.assign(cancelled, { status: 'Cancelado', technicalStatus: 'Cancelado', technicalReport: 'Constancia de la visita' })
    current.history.push(replacement)
    for (const team of [current.agenda.weekly[day].teams[0], current.agenda.teams[0]]) {
      team.tasks[0].status = 'Cancelado'
      team.tasks.push({ ...replacement, taskId: 'new', historyId: replacement.id })
    }
    if (!mirror) current.agenda.teams[0].tasks.shift()
    const ops = await removalOperations(current, actor)
    assert.equal(ops.some(op => op.path[0] === 'history'), false)
    const result = preparePlanningClick(current, ops, actor, { canonical: true })
    assert.equal(result?.kind, 'cancelled_card_removal')
    assert.deepEqual(result.state, general(current, ops, actor))
    assert.equal(result.state.history, current.history)
    assert.deepEqual(result.state.agenda.weekly[day].teams[0].tasks.map(task => task.historyId), [replacement.id])
    const next = { ...result.state, revision: 2 }
    assert.deepEqual(prepareNormalizedStateWrite(current, next, null, day).changes, prepareNormalizedStateWrite(current, next).changes)
    assert.equal(stateOperationsConfirmed(current, ops), false)
    assert.equal(stateOperationsConfirmed(next, ops), true)
    assert.deepEqual(general(next, ops, actor), next)
    const reopened = structuredClone(current)
    Object.assign(reopened.history[0], { status: 'Pendiente', technicalStatus: '' })
    assert.equal(preparePlanningClick(reopened, ops, actor, { canonical: true }), null)
  }
})

test('removing a newly created empty team validates and persists the affected day', async () => {
  const { weeklyTeamRemovalOperations } = await import('../src/features/state/application/weekly-team-removal.mjs')
  const { prepareNormalizedStateWrite } = require('../api/_lib/normalized-state-repository.cjs')
  const actor = { ...admin, permissions: toGranularPermissions(admin) }
  for (const dailyMirror of [false, true]) {
    const current = fixture()
    const target = { label: 'Equipo 2', teamId: 'new', memberIds: [], members: [], tasks: [] }
    current.agenda.weekly[day].teams.push(target)
    if (dailyMirror) current.agenda.teams.push(structuredClone(target))
    current.agenda.weekly['2099-01-06'] = { teams: [structuredClone(target)] }
    const operations = weeklyTeamRemovalOperations(visibleStateForUser(current, actor), { day, teamId: target.teamId })
    const prepare = state => preparePlanningClick(state, operations, actor, { canonical: true })
    const result = prepare(current)
    assert.equal(result?.kind, 'empty_team_removal')
    assert.deepEqual(result.state, general(current, operations, actor))
    assert.equal(result.state.history, current.history)
    const next = { ...result.state, revision: 2 }
    assert.deepEqual(prepareNormalizedStateWrite(current, next, null, day).changes, prepareNormalizedStateWrite(current, next).changes)
    const concurrent = structuredClone(current)
    concurrent.history.push({ ...current.history[0], id: 'concurrent', teamId: target.teamId })
    assert.equal(prepare(concurrent), null)
    assert.throws(() => general(concurrent, operations, actor), { code: 'TEAM_HAS_SERVICES' })
    assert.equal(prepare(result.state), null)
    assert.deepEqual(general(result.state, operations, actor), result.state)
  }
})

test('ready click matches general policy and keeps unrelated collections by reference', async () => {
  const { servicePreparationOperations } = await builders()
  for (const user of [admin, { id: 'planner', name: 'Planificador', roleCode: 'user', permissions: { weekly: true, history: true } }]) {
    const current = fixture(), saved = structuredClone(current)
    const ops = servicePreparationOperations(current, { base: current.history[0], ready: true })
    const fast = preparePlanningClick(current, ops, user)
    assert.equal(fast.kind, 'service_preparation')
    assert.deepEqual(withoutStamp(fast.state), withoutStamp(general(current, ops, user)))
    for (const key of ['customers', 'employees', 'roles', 'services', 'vehicles', 'reviews']) assert.equal(fast.state[key], current[key])
    assert.deepEqual(current, saved, 'preparation must not mutate its baseline')
    const replay = preparePlanningClick(fast.state, ops, user)
    assert.equal(replay.state.history, fast.state.history)
    assert.equal(replay.state.agenda, fast.state.agenda)
    const unrelatedEdit = structuredClone(fast.state); unrelatedEdit.history[0].detail = 'another writer'
    assert.throws(() => preparePlanningClick(unrelatedEdit, ops, user), { code: 'RECORD_WRITE_CONFLICT' })
  }
})

test('la asignación manual permite administradores y agentes habilitados sin incorporarlos a la plantilla mensual', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  for (const [code, name] of [['administrator', 'Administrador del sistema'], ['agent', 'Agente']]) {
    const state = fixture()
    state.roles.push({ id: code, code, name, permissions: {} })
    Object.assign(state.employees[1], { roleId: code, role: name, technicalEnabled: true })
    const team = state.agenda.weekly[day].teams[0]
    const month = day.slice(0, 7)
    state.agenda.weekly._monthlyTeams = { [month]: { teams: [{ ...structuredClone(team), tasks: [] }] } }
    const ops = weeklyTeamMemberOperations(state, {
      day, teamId: team.teamId, teamIndex: 0, baseMemberIds: team.memberIds, baseMembers: team.members,
      memberIds: ['one', 'two'], members: ['one Técnico', 'two Técnico']
    })
    const saved = preparePlanningClick(state, ops, admin).state
    assert.deepEqual(saved, general(state, ops, admin))
    assert.equal(saved.agenda.weekly[day].teams[0].monthlyStaffingOverride, true)
    assert.deepEqual(saved.history[0].technicianIds, ['one', 'two'])
    assert.deepEqual(saved.agenda.weekly._monthlyTeams[month].teams[0].memberIds, ['one'])
  }
})

test('existing weekly and daily membership matches general policies, with idempotent replay and conflicts', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  const planner = { id: 'planner', roleCode: 'user', permissions: { weekly: true, history: true, agenda: true } }
  for (const user of [admin, planner, ...[admin, planner].map(actor => ({ ...actor, permissions: toGranularPermissions(actor) }))]) {
    const current = fixture(), saved = structuredClone(current)
    const team = current.agenda.weekly[day].teams[0]
    const ops = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, baseMemberIds: team.memberIds, baseMembers: team.members, memberIds: ['two'], members: ['two Técnico'] })
    const fast = preparePlanningClick(current, ops, user)
    assert.equal(fast.kind, 'team_membership')
    assert.deepEqual(fast.state, general(current, ops, user))
    assert.deepEqual(fast.state.history[0].technicianIds, ['two'])
    assert.deepEqual(current, saved)
    const replay = preparePlanningClick(fast.state, ops, user)
    assert.equal(replay.state.history, fast.state.history)
    assert.equal(replay.state.agenda, fast.state.agenda)
    const concurrent = structuredClone(current); concurrent.agenda.weekly[day].teams[0].memberIds = []
    assert.throws(() => preparePlanningClick(concurrent, ops, user), { code: 'RECORD_WRITE_CONFLICT' })
    const technician = { ...user, roleCode: 'technician' }
    if (user.permissions?.__catalogV2) assert.equal(preparePlanningClick(current, ops, technician), null)
    else assert.throws(() => preparePlanningClick(current, ops, technician), /Ruta de guardado|registro cambió/)
  }
})

test('mixed, structural and legacy-duration requests keep the general save pipeline', async () => {
  const { servicePreparationOperations, stateOperations, weeklyTeamMemberOperations } = await builders()
  const current = fixture()
  const ops = servicePreparationOperations(current, { base: current.history[0], ready: true })
  const other = structuredClone(current); other.history[0].detail = 'also editing'
  assert.equal(preparePlanningClick(current, stateOperations(current, other), admin), null)
  assert.equal(preparePlanningClick(current, [...ops, ...stateOperations(current, other)], admin), null)
  const legacy = structuredClone(current); delete legacy.history[0].estimatedMinutes
  assert.equal(preparePlanningClick(legacy, ops, admin), null)
  const empty = structuredClone(current); empty.agenda.weekly[day].teams = []
  const structural = weeklyTeamMemberOperations(empty, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: [], members: [], materializeTeam: true, fallbackPlan: current.agenda.weekly[day] })
  assert.equal(preparePlanningClick(empty, structural, admin), null)
  const membership = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: [], members: [] })
  for (const field of ['estimatedMinutes', 'status']) {
    const incomplete = structuredClone(current)
    delete incomplete.history[0][field]
    assert.equal(preparePlanningClick(incomplete, membership, admin), null)
  }
  const incompleteTask = structuredClone(current)
  delete incompleteTask.agenda.weekly[day].teams[0].tasks[0].estimatedMinutes
  assert.equal(preparePlanningClick(incompleteTask, membership, admin), null)
})

test('granular membership delta is identical to the complete authorized response, with private fields and other weeks', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  const { stateDelta, applyStateDelta } = await import('../src/domain/shared/state-delta.mjs')
  const current = fixture()
  const second = '2099-01-06'
  current.agenda.weekly[second] = { teams: [] }
  current.customers.push({ customerId: 'customer', account: 'CLI-1', name: 'OBJETIVO', kind: 'client', cctvService: true })
  Object.assign(current.history[0], { customerId: 'customer', technicalObservation: 'informe privado', amount: 150, paymentMethod: 'Efectivo', collection: { receipts: ['comprobante privado'] } })
  current.history.push({ ...current.history[0], id: 'other', sourceTaskId: 'other-task', date: second },
    { ...fixture().history[0], id: 'pending', sourceTaskId: 'pending-task' })
  for (const team of [current.agenda.teams[0], current.agenda.weekly[day].teams[0]]) Object.assign(team.tasks[0], current.history[0])
  const operations = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: [], members: [] })
  const planner = { id: 'planner', roleCode: 'user', permissions: { weekly: true, history: true, agenda: true } }
  planner.permissions = { ...toGranularPermissions(planner), 'service.documents.read': false, 'records.financial': false }
  const fast = preparePlanningClick(current, operations, planner)
  const expected = general(current, operations, planner)
  assert.deepEqual(fast.state, expected)
  const delta = stateDelta(...fast.deltaInputs(2))
  assert.deepEqual(delta, stateDelta(visibleStateForUser(current, planner), visibleStateForUser({ ...expected, revision: 2 }, planner)))
  assert.deepEqual(applyStateDelta(visibleStateForUser(current, planner), delta), visibleStateForUser({ ...expected, revision: 2 }, planner))
  assert.doesNotMatch(JSON.stringify(delta), /informe privado|comprobante privado|other-task/)
  assert.deepEqual(fast.state.agenda.weekly[day].teams[0].memberIds, [])
  assert.deepEqual(fast.state.history[0].technicianIds, ['one'], 'the existing technician report keeps its crew')
  assert.deepEqual(fast.state.history[2].technicianIds, [])
  const restricted = { ...planner, permissions: { ...planner.permissions, 'scope.services.read.assigned': true } }
  assert.equal(preparePlanningClick(current, operations, restricted), null)
  const denied = { ...planner, permissions: { ...planner.permissions, 'planning.technicians': false } }
  assert.throws(() => preparePlanningClick(current, operations, denied), { code: 'PERMISSION_DENIED' })
})

test('first staffing selection materializes an empty team with canonical day and team creation permissions', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  const actor = { ...admin, permissions: toGranularPermissions(admin) }
  for (const addDay of [true, false]) {
    const current = fixture()
    const fallback = structuredClone(current.agenda.weekly[day])
    fallback.teams[0].tasks = []
    current.agenda.teams = []; current.history = []
    current.agenda.weekly[day].teams = []
    if (addDay) delete current.agenda.weekly[day]
    const operations = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, materializeTeam: true,
      fallbackPlan: fallback, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: ['two'], members: ['two Técnico'] })
    const fast = preparePlanningClick(current, operations, actor)
    assert.deepEqual(fast.state, general(current, operations, actor))
    assert.deepEqual(fast.state.agenda.weekly[day].teams[0].memberIds, ['two'])
    assert.equal(preparePlanningClick(fast.state, operations, actor), null, 'materialized concurrent additions are merged by the general path')
    const denied = { id: 'u', roleCode: 'user', permissions: { ...actor.permissions, 'planning.teams.create': false } }
    assert.throws(() => preparePlanningClick(current, operations, denied), { code: 'PERMISSION_DENIED' })
  }
})

test('changes involving inactive technicians or a cross-day journey use the full cleanup or response', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  const current = fixture()
  const operations = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: ['two'], members: ['two Técnico'] })
  current.employees.find(employee => employee.id === 'two').status = 'Inactivo'
  assert.equal(preparePlanningClick(current, operations, admin), null)
  current.employees.find(employee => employee.id === 'two').status = 'Activo'
  current.history[0].serviceJourney = { groupId: 'g', day: 1, total: 2 }
  const actor = { ...admin, permissions: toGranularPermissions(admin) }
  assert.equal(preparePlanningClick(current, operations, actor).deltaInputs, undefined)
  const empty = fixture()
  empty.agenda.teams[0].tasks = []; empty.agenda.weekly[day].teams[0].tasks = []; empty.history = []
  const invalid = weeklyTeamMemberOperations(empty, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: ['missing'], members: ['Desconocido'] })
  assert.throws(() => preparePlanningClick(empty, invalid, actor), /técnico inexistente/)
})

test('membership rejects technician overlap and nonexistent assignments exactly as ordinary validation', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  const current = fixture()
  const second = { ...structuredClone(current.agenda.weekly[day].teams[0]), teamId: 'other', memberIds: ['two'], members: ['two Técnico'] }
  second.tasks = [{ ...second.tasks[0], taskId: 'other-task', historyId: 'other-work', technicianIds: ['two'], technicians: ['two Técnico'] }]
  current.agenda.weekly[day].teams.push(second); current.agenda.teams.push(structuredClone(second))
  current.history.push({ ...current.history[0], id: 'other-work', sourceTaskId: 'other-task', teamId: 'other', technicianIds: ['two'], technicians: ['two Técnico'] })
  for (const id of ['two', 'missing']) {
    const ops = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: [id], members: [`${id} Técnico`] })
    assert.throws(() => general(current, ops), id === 'two' ? /incompatibles/ : /inexistente/)
    assert.throws(() => preparePlanningClick(current, ops, admin), id === 'two' ? /incompatibles/ : /inexistente/)
  }
})

test('membership preserves vehicle-control responsibility policy and monthly exceptions', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  for (const status of ['Pendiente', 'Completado']) {
    const current = fixture()
    const service = current.services.find(item => item.code === 'vehicle-weekly-control')
    const record = { ...current.history[0], vehicleControl: true, vehicleId: 'v', vehicleControlScheduledFriday: day,
      serviceId: service.id, service: service.name, status, ...(status === 'Completado' ? { completedAt: '2026-01-05T12:00:00Z' } : {}) }
    current.vehicles = [{ id: 'v', brand: 'Ford', model: 'Ka', year: 2020, plate: 'AA000AA', mileage: 0 }]
    current.history = [record]
    for (const plan of [current.agenda, current.agenda.weekly[day]]) plan.teams[0].tasks = [{ ...record, taskId: 'task', historyId: 'work' }]
    current.agenda.weekly._monthlyTeams = { '2099-01': { vehicleAssignments: [{ vehicleId: 'v', technicianId: 'one' }], teams: [] } }
    const ops = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: ['two'], members: ['two Técnico'] })
    const saved = structuredClone(current)
    const fast = preparePlanningClick(current, ops, admin)
    assert.deepEqual(fast.state, general(current, ops))
    assert.deepEqual(current, saved)
    assert.deepEqual(fast.state.history[0].technicianIds, status === 'Pendiente' ? ['two'] : ['one'])
    if (status === 'Pendiente') assert.deepEqual(fast.state.agenda.weekly._monthlyTeams['2099-01'].vehicleAssignments[0].weeklyOverrides, { [day]: 'two' })
  }
})

test('optional configuration keys added by authorization do not turn a persisted replay into a change', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  const current = fixture()
  current.agenda.weekly._monthlyTeams = { '2099-01': { teams: [], defaultTimes: ['09:00'] } }
  const user = { id: 'planner', roleCode: 'user', permissions: { weekly: true, history: true, weeklyHours: true } }
  const operations = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: ['two'], members: ['two Técnico'] })
  const first = preparePlanningClick(current, operations, user)
  const persisted = JSON.parse(JSON.stringify(first.state))
  const replay = preparePlanningClick(persisted, operations, user)
  assert.equal(replay.state.history, persisted.history)
  assert.equal(replay.state.agenda, persisted.agenda)
})

test('legacy cards linked to resolved history on another date keep complete schedule resolution', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  for (const alias of ['historyId', 'sourceHistoryId', 'taskId', 'sourceTaskId']) {
    const current = fixture()
    const closed = { ...current.history[0], id: 'other-work', sourceTaskId: 'other-task', date: '2099-01-06', status: 'Completado', completedAt: '2026-10-20T12:00:00Z' }
    current.history.push(closed)
    const stale = { ...closed, date: day, status: 'Pendiente' }
    delete stale.completedAt; delete stale.sourceTaskId
    stale[alias] = alias.toLowerCase().includes('history') ? 'other-work' : 'other-task'
    for (const plan of [current.agenda, current.agenda.weekly[day]]) plan.teams[0].tasks.push(structuredClone(stale))
    const operations = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: ['two'], members: ['two Técnico'] })
    assert.doesNotThrow(() => general(current, operations), `closed service resolves the ${alias} copy`)
    assert.equal(preparePlanningClick(current, operations, admin), null, `${alias} requires full history`)
  }
})

test('a prior agenda copy containing the technician report protects the original crew', async () => {
  const { weeklyTeamMemberOperations } = await builders()
  const current = fixture()
  current.agenda.weekly['2099-01-04'] = structuredClone(current.agenda.weekly[day])
  current.agenda.weekly['2099-01-04'].teams[0].tasks[0].technicalObservation = 'Informe de la visita anterior'
  const operations = weeklyTeamMemberOperations(current, { day, teamId: 'team', teamIndex: 0, baseMemberIds: ['one'], baseMembers: ['one Técnico'], memberIds: [], members: [] })
  assert.equal(preparePlanningClick(current, operations, admin), null)
  assert.deepEqual(general(current, operations).history[0].technicianIds, ['one'])
})
