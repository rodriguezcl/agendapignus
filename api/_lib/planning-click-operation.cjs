const { isDeepStrictEqual: equal } = require('node:util')
const { applyStateOperations } = require('./state-operations.cjs')
const { authorizeIncomingState, normalizeStateForSave, stateSessionUser, validateState, visibleStateForUser } = require('./core.cjs')
const { synchronizeTeamServiceAssignments } = require('./team-service-assignments.cjs')
const { synchronizeVehicleControlAssignments } = require('./vehicle-control-assignment.cjs')
const { validateChangedAgendaSchedules } = require('./scheduling-validation.cjs')
const { assertCompletedServiceChange } = require('./completed-service-policy.cjs')
const permissions = require('./permission-catalog.cjs')
const { customerForRecord } = require('./granular-read-policy.cjs')

const plain = value => value && typeof value === 'object' && !Array.isArray(value)
const selector = value => plain(value) && value.key === 'teamId' && typeof value.id === 'string'
const withoutPreparation = ({ servicePreparation, ...record }) => record
const empty = { roles: [], employees: [], services: [], vehicles: [], customers: [], reviews: [], preferences: {} }
const needsDurationRepair = record => Boolean(record?.serviceId || record?.service) &&
  (!Number.isInteger(Number(record.estimatedMinutes)) || Number(record.estimatedMinutes) < 15 || Number(record.estimatedMinutes) > 720)

function preparationOperation(operations) {
  if (operations.length !== 1) return null
  const op = operations[0]
  if (!Array.isArray(op?.path) || op.path.length !== 2 || op.path[0] !== 'history' || op.path[1]?.key !== 'id' ||
      typeof op.path[1]?.id !== 'string' || !op.existed || !op.exists || !plain(op.before) || !plain(op.after) ||
      !plain(op.after.servicePreparation) || typeof op.after.servicePreparation.ready !== 'boolean') return null
  return equal(withoutPreparation(op.before), withoutPreparation(op.after)) ? op : null
}

const stringList = value => Array.isArray(value) && value.every(item => typeof item === 'string')
// Only fields of an ordinary, unstarted service qualify. Populated workflow
// fields (reports, collections, journeys, tickets, etc.) need full validation.
const schedulingFields = new Set((
  'id taskId sourceTaskId historyId date scheduledDate time scheduledTime order manualSlot teamId team technicianIds technicians ' +
  'serviceId service serviceTypes status estimatedMinutes estimatedMinutesCustomized customerId client clientAccount ' +
  'clientNameAtService address phone detail internalNote internalChecklist paymentMethod amount monthlyFee form formEmail installationZone ' +
  'createdAt createdBy createdById createdByName createdByRole updatedAt updatedBy updatedById updatedByName updatedByRole'
).split(' '))
const ordinaryService = row => plain(row) && (!row.status || row.status === 'Pendiente') && !needsDurationRepair(row) &&
  (!row.serviceTypes || Array.isArray(row.serviceTypes) && row.serviceTypes.length <= 1) &&
  Object.entries(row).every(([key, value]) => schedulingFields.has(key) || value == null || value === '' || value === false ||
    (key === 'frozenMonths' && value === 0) || (key === 'materials' && Array.isArray(value) && !value.length))

function simpleRemoval(current, operations) {
  if (operations.length < 2 || operations.length > 4) return null
  const [card, marker, third, fourth] = operations
  const history = third?.path?.[0] === 'history' ? third : null
  const mirror = history ? fourth : third
  if (!history && fourth) return null
  const deletion = op => op?.existed === true && op.exists === false && op.after === null && plain(op.before)
  if (!deletion(card) || (history && !deletion(history)) || (mirror && !deletion(mirror))) return null
  const path = card.path, team = path?.[4], task = path?.[6], day = path?.[2]
  if (!Array.isArray(path) || !selector(team) || !team.id || task?.key !== 'taskId' || typeof task.id !== 'string' || !task.id ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day) || !equal(path, ['agenda', 'weekly', day, 'teams', team, 'tasks', task])) return null
  const historyKey = history ? history.path?.[1] : { key: 'id', id: card.before.historyId }
  if (historyKey?.key !== 'id' || typeof historyKey.id !== 'string' || !historyKey.id || (history && !equal(history.path, ['history', historyKey]))) return null
  if (mirror && (current.agenda?.date !== day || !equal(mirror.path, ['agenda', 'teams', team, 'tasks', task]))) return null
  const plan = current.agenda?.weekly?.[day]
  if (!plan || !marker || marker.exists !== true || !equal(marker.path, ['agenda', 'weekly', day, 'removedTaskIds'])) return null
  const previous = plan.removedTaskIds ?? []
  const aliases = [`task:${task.id}`, `history:${historyKey.id}`]
  if (!stringList(previous) || aliases.some(alias => previous.includes(alias)) || !equal(marker.after, [...previous, ...aliases])) return null

  const matchesTask = row => [row.taskId, row.sourceTaskId].includes(task.id) || [row.historyId, row.sourceHistoryId].includes(historyKey.id)
  const matchesRecord = row => row.id === historyKey.id || [row.taskId, row.sourceTaskId].includes(task.id)
  const records = current.history.filter(matchesRecord)
  const record = records[0]
  if (records.length !== 1 || record.id !== historyKey.id || record.sourceTaskId !== task.id || (record.taskId && record.taskId !== task.id) || record.date !== day ||
      (record.teamId && record.teamId !== team.id)) return null
  if (history ? record.status !== 'Pendiente' || !ordinaryService(record)
    : record.status !== 'Cancelado' && record.technicalStatus !== 'Cancelado') return null
  if (!history && (record.vehicleControl || record.vehicleId || record.serviceJourney)) return null
  const exactCopy = (teams, expected) => {
    const copies = (teams || []).flatMap(item => (item.tasks || []).filter(matchesTask).map(row => ({ row, teamId: item.teamId })))
    if (!expected) return copies.length === 0
    if (copies.length !== 1 || copies[0].teamId !== team.id) return false
    const copy = copies[0].row
    return copy.taskId === task.id && copy.historyId === historyKey.id && (!copy.sourceTaskId || copy.sourceTaskId === task.id) &&
      (!copy.date || copy.date === day) && (!copy.teamId || copy.teamId === team.id) &&
      (history ? ordinaryService(copy) : !copy.vehicleControl && !copy.vehicleId && !copy.serviceJourney)
  }
  if (!exactCopy(plan.teams, true) || !exactCopy(current.agenda.teams, Boolean(mirror))) return null
  if (Object.values(current.agenda.weekly?._monthlyTeams || {}).some(month => month.teams?.some(item => item.tasks?.some(matchesTask)))) return null
  return { day, memberIds: [], members: [], record, keepHistory: !history, taskId: task.id, teamId: team.id, marker: marker.after, mirror: Boolean(mirror) }
}

const emptyTeamFields = new Set(['teamId', 'label', 'memberIds', 'members', 'tasks', 'monthlyStaffingOverride', 'guardOverride'])
function emptyStaffingTeam(team) {
  return plain(team) && typeof team.teamId === 'string' && team.teamId && typeof team.label === 'string' &&
    Object.keys(team).every(key => emptyTeamFields.has(key)) && stringList(team.memberIds) && stringList(team.members) &&
    Array.isArray(team.tasks) && !team.tasks.length && ['monthlyStaffingOverride', 'guardOverride'].every(key => !Object.hasOwn(team, key) || team[key] === true)
}

// The most common undo after "Agregar otro equipo" removes the last empty
// team. Anything involving renumbering, monthly crews or services goes
// through the general save with all of its dependencies.
function emptyTeamRemoval(current, operations) {
  const [drop, markers, slots, mirror] = operations
  const day = drop?.path?.[2], key = drop?.path?.[4]
  if (![3, 4].includes(operations.length) || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !selector(key) ||
      !equal(drop.path, ['agenda', 'weekly', day, 'teams', key])) return null
  const plan = current.agenda.weekly?.[day], team = plan?.teams?.at(-1)
  const emptyUnassigned = row => emptyStaffingTeam(row) && !row.memberIds.length && !row.members.length
  const deletes = op => op?.existed === true && op.exists === false && op.after === null
  if (!emptyUnassigned(team) || team.teamId !== key.id || !deletes(drop) ||
      !/^Equipo [1-9]\d*$/.test(team.label) ||
      current.history.some(row => row.date === day && String(row.teamId) === key.id) ||
      current.agenda.weekly._monthlyTeams?.[day.slice(0, 7)]?.teams?.some(row => row.teamId === key.id)) return null
  const daily = current.agenda.date === day && current.agenda.teams?.find(row => row.teamId === key.id)
  if (daily ? !emptyUnassigned(daily) || !deletes(mirror) || !equal(mirror.path, ['agenda', 'teams', key]) : mirror) return null
  const marker = { id: 'team:' + key.id, teamId: key.id, teamNumber: Number(team.label.slice(7)) }
  const previous = plan.removedTeams || []
  if (previous.some(item => item.id === marker.id) || markers?.exists !== true || slots?.exists !== true ||
      !equal(markers.path, ['agenda', 'weekly', day, 'removedTeams']) || !equal(markers.after, [...previous, marker]) ||
      !equal(slots.path, ['agenda', 'weekly', day, 'removedTaskIds']) || !equal(slots.after, plan.removedTaskIds || [])) return null
  return { day, memberIds: [], members: [] }
}

function membershipChange(current, operations) {
  let selectedDay
  const memberIds = [], members = []
  for (const op of operations) {
    const path = op?.path
    if (!Array.isArray(path) || path[0] !== 'agenda' || op.exists !== true) return null
    const weekly = path.length === 6 && path[1] === 'weekly' && path[3] === 'teams' && selector(path[4])
    const daily = path.length === 4 && path[1] === 'teams' && selector(path[2])
    const addDay = !op.existed && path.length === 3 && path[1] === 'weekly'
    const addTeam = !op.existed && path.length === 5 && path[1] === 'weekly' && path[3] === 'teams' && selector(path[4])
    if (!weekly && !daily && !addDay && !addTeam) return null
    const day = daily ? current.agenda?.date : path[2]
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day || '') || selectedDay && day !== selectedDay) return null
    selectedDay = day
    // The first member selection can also materialize an empty monthly team
    // or day. Real services, tombstones and concurrent structural merges need
    // the complete validator.
    if (addDay || addTeam) {
      const plan = current.agenda?.weekly?.[day]
      if (addDay && (plan || !plain(op.after) || Object.keys(op.after).length !== 1 || !Array.isArray(op.after.teams))) return null
      if (addTeam && (op.after?.teamId !== path[4].id || plan?.teams?.some(team => String(team.teamId) === path[4].id))) return null
      const teams = addDay ? op.after.teams : [op.after]
      if (!teams.every(emptyStaffingTeam) || !teams.some(team => team.monthlyStaffingOverride === true) ||
          new Set(teams.map(team => team.teamId)).size !== teams.length) return null
      for (const team of teams) { memberIds.push(...team.memberIds); members.push(...team.members) }
      continue
    }
    const field = path.at(-1)
    if (['memberIds', 'members'].includes(field)) {
      if (!stringList(op.after)) return null
      if (field === 'memberIds') memberIds.push(...op.after)
      else members.push(...op.after)
    } else if (!['monthlyStaffingOverride', 'guardOverride'].includes(field) || op.after !== true) return null
  }
  return { day: selectedDay, memberIds, members }
}

function restoreUnchanged(before, after) {
  if (equal(before, after)) return before
  // Authorization may add absent optional fields with value undefined. JSON
  // storage omits those keys; they must not turn a replay into another write.
  const canonical = value => Array.isArray(value) ? value.map(canonical) : plain(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
  return JSON.stringify(canonical(before)) === JSON.stringify(canonical(after)) ? before : after
}

// This recognizes a closed set of field changes, not a client supplied command
// label. Changes carrying service data besides preparation, and unknown
// structures, use the complete pipeline.
function preparePlanningClick(current, operations, user, { canonical = false } = {}) {
  if (!Array.isArray(operations) || !operations.length || operations.length > 32) return null
  const granular = permissions.isGranular(user)
  const preparation = preparationOperation(operations)
  if (preparation) {
    if (granular) return null
    const record = current.history.find(item => String(item.id) === preparation.path[1].id)
    // Legacy duration repair stays in the general pipeline.
    if (record && (!record.status || needsDurationRepair(record))) return null
    const scope = { ...empty, history: record ? [record] : [], agenda: current.agenda }
    const visible = visibleStateForUser(scope, user)
    let operation = preparation
    // The authoritative attribution is added by the server. A lost-response
    // replay with the same desired flag is a no-op only if all other record
    // fields still match; an unrelated edit of this service still conflicts.
    if (record && record.servicePreparation?.ready === preparation.after.servicePreparation.ready &&
        equal(withoutPreparation(record), withoutPreparation(preparation.after))) operation = { ...preparation, after: record }
    const authorized = authorizeIncomingState(applyStateOperations(visible, [operation]), scope, user)
    const updated = restoreUnchanged(record, authorized.history[0])
    return {
      kind: 'service_preparation',
      state: { ...current, history: updated === record ? current.history : current.history.map(item => item === record ? updated : item), agenda: restoreUnchanged(current.agenda, authorized.agenda) }
    }
  }
  const removal = canonical && simpleRemoval(current, operations)
  const teamRemoval = canonical && emptyTeamRemoval(current, operations)
  const change = removal || teamRemoval || membershipChange(current, operations)
  if (!change) return null
  const { day, memberIds, members } = change
  const actor = permissions.permissionSnapshot(stateSessionUser(current, user))
  if (permissions.isGranular(actor) !== granular) return null
  if (teamRemoval && (permissions.roleCode(actor) !== 'administrator' || permissions.roleCode(user) !== 'administrator' ||
      !['weekly.view', 'planning.teams.delete'].every(key => permissions.can(actor, key)))) return null
  if (removal && (!user.id || permissions.roleCode(user) !== 'administrator' || permissions.roleCode(actor) !== 'administrator' ||
      !['weekly.view', 'records.read', 'planning.remove'].every(key => permissions.can(actor, key)) ||
      (!removal.keepHistory && !permissions.can(actor, 'history.delete')))) return null
  // Related-account permissions and technician agenda gates need history across
  // multiple dates. Keep the complete projection for those restricted scopes.
  if (granular && (permissions.roleCode(actor) === 'technician' ||
      permissions.readScope(actor, 'customers') !== 'all' ||
      permissions.readScope(actor) !== 'all' || permissions.writeScope(actor) !== 'all')) return null
  const agenda = current.agenda || {}
  // All teams in the day remain present for overlap and vehicle responsibility
  // checks. Other days and catalog records cannot be changed by this command.
  const weekly = Object.fromEntries(Object.entries(agenda.weekly || {}).filter(([key]) => key.startsWith('_') || key === day))
  const scopedAgenda = { ...agenda, teams: agenda.date === day ? agenda.teams : [], weekly }
  const dayTasks = [...(weekly[day]?.teams || []), ...scopedAgenda.teams].flatMap(team => team.tasks || [])
  const historyAliases = new Set(dayTasks.flatMap(task => [task.historyId, task.sourceHistoryId]).filter(Boolean).map(String))
  const taskAliases = new Set(dayTasks.flatMap(task => [task.taskId, task.sourceTaskId]).filter(Boolean).map(String))
  const history = []
  // Legacy cards linked to another date require the complete schedule resolver.
  for (const record of current.history) {
    if (record.date === day) history.push(record)
    else if (historyAliases.has(String(record.id)) || record.taskId && taskAliases.has(String(record.taskId)) ||
        record.sourceTaskId && taskAliases.has(String(record.sourceTaskId))) return null
  }
  if (removal && [...history, ...dayTasks].some(row => row.serviceJourney || (!removal.keepHistory && (row.vehicleControl || row.vehicleId)))) return null
  // A report can live on an earlier agenda copy even when the history row
  // is on this day. The general synchronizer protects the original crew.
  const dayRecordIds = new Set(history.map(record => String(record.id)))
  const dayRecordTasks = new Set(history.flatMap(record => [record.taskId, record.sourceTaskId]).filter(Boolean).map(String))
  const linksDayHistory = plan => plan?.teams?.some(team => team.tasks?.some(task =>
    (task.historyId && dayRecordIds.has(String(task.historyId))) ||
    (task.sourceHistoryId && dayRecordIds.has(String(task.sourceHistoryId))) ||
    (task.taskId && dayRecordTasks.has(String(task.taskId))) ||
    (task.sourceTaskId && dayRecordTasks.has(String(task.sourceTaskId)))))
  if (history.length) {
    if (agenda.date !== day && linksDayHistory(agenda)) return null
    for (const key of Object.keys(agenda.weekly || {})) {
      if (key !== day && !key.startsWith('_') && linksDayHistory(agenda.weekly[key])) return null
    }
  }
  if (history.some(record => !record.status || needsDurationRepair(record)) ||
      dayTasks.some(needsDurationRepair)) return null
  const inactiveEmployees = current.employees.filter(employee => employee.status === 'Inactivo')
  if (inactiveEmployees.length) {
    const inactiveIds = new Set(inactiveEmployees.map(employee => String(employee.id)))
    const nameKey = name => String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
    const inactiveNames = new Set(inactiveEmployees.map(employee => nameKey(employee.name || [employee.firstName, employee.lastName].filter(Boolean).join(' '))))
    if (memberIds.some(id => inactiveIds.has(id)) || members.some(name => inactiveNames.has(nameKey(name)))) return null
  }
  const customers = granular || removal || teamRemoval ? [...new Set([...history, ...dayTasks].map(record => customerForRecord(record, current)).filter(Boolean))] : []
  const scope = { ...empty, roles: current.roles, customers, employees: current.employees, services: current.services, history, agenda: scopedAgenda,
    ...((teamRemoval || removal?.keepHistory) && { vehicles: current.vehicles }) }
  const visible = visibleStateForUser(scope, actor)
  const edited = applyStateOperations(removal ? { history: visible.history, agenda: visible.agenda } : { agenda: visible.agenda }, operations)
  // Granular authorization restores private fields against the same raw day.
  // Send its visible projection, exactly as a normal save would.
  if (removal) {
    // Other journeys/vehicles may change what the actor sees on other dates.
    // Normalize and validate only when all resulting changes can be reconciled
    // to this single day and the expected history (retained for cancellations).
    let next
    try {
      const authorized = authorizeIncomingState({ ...visible, ...edited }, scope, actor)
      next = normalizeStateForSave(authorized, scope)
      validateState(next, scope)
    } catch { return null } // Let the complete validator decide with all dependencies present.
    const survivors = removal.keepHistory ? history : history.filter(row => row !== removal.record)
    if (restoreUnchanged(survivors, next.history) !== survivors) return null
    // In particular, removing the last Friday task may trigger wider team or
    // guard reconciliation. Only accept the exact card and marker edits here.
    const dropCard = teams => teams.map(team => team.teamId === removal.teamId
      ? { ...team, tasks: team.tasks.filter(task => task.taskId !== removal.taskId) } : team)
    const nextPlan = { ...weekly[day], teams: dropCard(weekly[day].teams), removedTaskIds: removal.marker }
    const nextTeams = removal.mirror ? dropCard(scopedAgenda.teams) : scopedAgenda.teams
    const expectedAgenda = { ...scopedAgenda, teams: nextTeams, weekly: { ...weekly, [day]: nextPlan } }
    if (restoreUnchanged(expectedAgenda, next.agenda) !== expectedAgenda) return null
    const nextAgenda = { ...agenda, weekly: { ...agenda.weekly, [day]: nextPlan },
      ...(removal.mirror ? { teams: nextTeams } : {}) }
    if (removal.keepHistory) return {
      kind: 'cancelled_card_removal', day, state: { ...current, agenda: nextAgenda }, changedHistory: []
    }
    const project = (agenda, history, revision) => {
      const visible = visibleStateForUser({ ...scope, history, agenda: { ...agenda, weekly: { [day]: agenda.weekly[day] } } }, actor)
      return { revision, history: visible.history, agenda: visible.agenda }
    }
    return {
      kind: 'service_removal',
      state: { ...current, agenda: nextAgenda, history: current.history.filter(row => row !== removal.record) },
      changedHistory: [{ before: removal.record, after: null }],
      deltaInputs: revision => [project(scopedAgenda, history, current.revision), project(next.agenda, survivors, revision)]
    }
  }
  const authorized = authorizeIncomingState({ ...(granular ? visible : scope), agenda: edited.agenda }, scope, actor)
  if (teamRemoval) {
    // Check normal scheduling rules on the complete day. Only take the
    // shortcut if normalization produced precisely the requested deletion.
    const expected = applyStateOperations({ agenda: scopedAgenda }, operations).agenda
    let normalized
    try {
      normalized = normalizeStateForSave(authorized, scope)
      validateState(normalized, scope)
    } catch { return null }
    if (restoreUnchanged(history, normalized.history) !== history ||
        restoreUnchanged(expected, normalized.agenda) !== expected) return null
    const nextAgenda = { ...agenda, weekly: { ...agenda.weekly, [day]: expected.weekly[day] } }
    if (operations.length === 4) nextAgenda.teams = expected.teams
    return { kind: 'empty_team_removal', day, changedHistory: [], state: { ...current, agenda: nextAgenda } }
  }
  const employees = new Set(current.employees.map(employee => String(employee.id)))
  if (memberIds.some(id => !employees.has(id))) throw new Error('El equipo contiene un técnico inexistente.')
  let next = synchronizeTeamServiceAssignments(authorized, scope)
  next = require('./friday-solo-teams.cjs').unifyFridaySoloTeams(next, scope)
  next = synchronizeVehicleControlAssignments(next, scope)
  for (const record of next.history) {
    const before = history.find(item => String(item.id) === String(record.id))
    if (equal(before, record)) continue
    assertCompletedServiceChange(before, record)
    if ((record.technicianIds || []).some(id => !employees.has(String(id)))) throw new Error('El servicio contiene un técnico inexistente.')
  }
  validateChangedAgendaSchedules(next, scope)
  const nextHistory = new Map(next.history.map(record => [String(record.id), record]))
  const mergedHistory = current.history.map(record => nextHistory.has(String(record.id)) ? restoreUnchanged(record, nextHistory.get(String(record.id))) : record)
  let mergedWeekly = agenda.weekly
  for (const [key, value] of Object.entries(next.agenda.weekly || {})) {
    const saved = restoreUnchanged(agenda.weekly?.[key], value)
    if (saved === agenda.weekly?.[key]) continue
    if (mergedWeekly === agenda.weekly) mergedWeekly = { ...agenda.weekly }
    mergedWeekly[key] = saved
  }
  const teams = agenda.date === day ? restoreUnchanged(agenda.teams, next.agenda.teams) : agenda.teams
  const mergedAgenda = mergedWeekly === agenda.weekly && teams === agenda.teams ? agenda : { ...agenda, weekly: mergedWeekly, teams }
  // A history/agenda-only delta is sufficient for an unrestricted planner.
  // Vehicle visibility, related accounts and journey indexes may depend on
  // other dates. For those cases project the complete state as usual.
  const ordinaryDay = !['inactive', 'operator', 'supervisor', 'technician'].includes(permissions.roleCode(actor)) &&
    (!granular || permissions.can(actor, 'weekly.view') && permissions.can(actor, 'records.read') &&
      ![...history, ...dayTasks].some(record => record.serviceJourney || record.vehicleId)) &&
    Object.keys(next.agenda.weekly || {}).every(key => key === day || mergedWeekly?.[key] === agenda.weekly?.[key])
  const project = (state, dayHistory, revision) => {
    const { history, agenda: projected } = visibleStateForUser({ ...scope, history: dayHistory,
      agenda: { ...state, weekly: state.weekly?.[day] ? { [day]: state.weekly[day] } : {}, teams: day === state.date ? state.teams : [] }
    }, actor)
    return { revision, history, agenda: projected }
  }
  return {
    kind: 'team_membership', day,
    ...(ordinaryDay ? { deltaInputs: revision => [project(agenda, history, current.revision), project(mergedAgenda, next.history, revision)] } : {}),
    state: { ...current, history: mergedHistory.every((record, index) => record === current.history[index]) ? current.history : mergedHistory, agenda: mergedAgenda }
  }
}

module.exports = { preparePlanningClick }
