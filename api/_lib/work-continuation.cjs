const { isDeepStrictEqual } = require('node:util')
const { workGroups, selection, canLinkGroup, cancelled } = require('../../shared/work-continuation.cjs')
const { SALE_FIELDS } = require('../../shared/installation-sale.cjs')
const { validateServiceJourneys, ADVANCE } = require('./service-journeys.cjs')
const { assertCompletedServices } = require('./completed-service-policy.cjs')
const { can, roleCode } = require('./permission-catalog.cjs')
const { assertServiceAccess } = require('./endpoint-policy.cjs')
const { historyRecordMatchesTask } = require('./history-record-operation.cjs')

function fail(message, statusCode = 409) { throw Object.assign(new Error(message), { statusCode }) }
const copyFields = (row, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]))
const commercial = ['amount', 'paymentMethod', 'serviceCharges', 'monthlyFee', 'freezeMonthlyFee', 'frozenMonths']

function checkActor(user, action) {
  if (!['schedule', 'link'].includes(action)) fail('Operación de jornadas inválida.', 400)
  if (!can(user, 'planning.journeys') || (action === 'link'
    ? roleCode(user) !== 'administrator' || !can(user, 'history.edit')
    : !can(user, 'weekly.view') || !can(user, 'planning.create'))) fail('No tenés permiso para vincular estas jornadas.', 403)
}

async function continuationCalendar(input, user) {
  checkActor(user, input.action)
  if (input.action !== 'schedule') return []
  const date = input.visit?.date
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) fail('Fecha de continuación inválida.', 400)
  return require('./holidays.cjs').fetchNationalHolidays(Number(date.slice(0, 4)))
}

async function scheduledVisit(state, root, visit, user, holidays, now) {
  const { date, time, taskId, estimatedMinutes, detail, teamId } = visit
  const weekly = state.agenda?.weekly || {}
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' }).format(now)
  const decision = weekly._holidayOverrides?.[date]
  if (date < today || decision?.status === 'closed' ||
      (holidays.some(day => day.date === date) || decision?.transferredFrom) && decision?.status !== 'working') fail('Elegí una jornada operativa desde hoy.')
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !Number.isInteger(estimatedMinutes) || estimatedMinutes < 15 || estimatedMinutes > 720 ||
      typeof detail !== 'string' || !detail.trim() || detail.length > 10000) fail('Revisá hora, duración y detalle de la continuación.', 400)
  const teams = await require('./sales-booking.cjs').teamsFor(state, date)
  if (new Date(date + 'T12:00:00Z').getUTCDay() === 6) {
    const { findAdvancedSaturdayGuard } = await import('../../src/domain/agenda/weekend-guard.mjs')
    const friday = new Date(date + 'T12:00:00Z')
    friday.setUTCDate(friday.getUTCDate() - 1)
    if (findAdvancedSaturdayGuard({ fridayPlan: weekly[friday.toISOString().slice(0, 10)], saturdayPlan: weekly[date] })) fail('La guardia de este sábado fue adelantada al viernes.')
    if (!weekly[date]?.teams?.length && !weekly[date]?.removedTeams?.length) {
      const guard = require('./planning-guard.cjs').guardForPlanningDate(state, date)
      if (guard) teams.unshift({ teamId: 'history-guard-' + date, label: 'Equipo 1', memberIds: [guard.technicianId], members: [guard.name], tasks: [] })
    }
  }
  const { availableRescheduleTeams } = await import('../../src/domain/agenda/reschedule-availability.mjs')
  const team = availableRescheduleTeams(teams, { estimatedMinutes }, date, time, weekly)
    .find(item => String(item.teamId) === String(teamId) && !item.occupancyOnly && item.memberIds?.length)
  if (!team) fail('El equipo ya no está disponible para esa franja. Revisá la Agenda.')
  const record = { ...copyFields(root, ['customerId', 'client', 'clientAccount', 'clientNameAtService', 'address', 'phone',
    'service', 'serviceId', 'serviceTypes', 'installationZone', 'form', 'formEmail', 'visitLocation', ...commercial, ...SALE_FIELDS]),
    id: 'work-' + taskId, sourceTaskId: taskId, date, time, scheduledTime: time, estimatedMinutes, estimatedMinutesCustomized: true,
    detail: detail.trim(), status: 'Pendiente', teamId: team.teamId, team: team.label, technicians: team.members, technicianIds: team.memberIds,
    createdAt: now.toISOString(), createdBy: { id: user.id, name: user.name, role: user.role, at: now.toISOString() } }
  require('./softguard-presence.cjs').assertActiveService(null, record, state.customers)
  assertServiceAccess(user, record, state, { write: true, permission: 'planning.linkAccount' })
  return { record, team }
}

function syncTeams(teams = [], changed, added, team) {
  const rows = teams.map(current => ({ ...current, tasks: (current.tasks || []).map(task => {
    const row = changed.find(item => historyRecordMatchesTask(task, item))
    if (!row) return task
    return { ...task, serviceJourney: row.serviceJourney, status: row.status,
      ...copyFields(row, ['technicalStatus', 'journeyClosedAt']), ...(row.status === ADVANCE && { completedAt: '' }) }
  }) }))
  if (added) {
    let target = rows.find(row => String(row.teamId) === String(team.teamId))
    if (!target) { target = { ...team, tasks: [] }; rows.push(target) }
    target.tasks.push({ ...added, taskId: added.sourceTaskId, historyId: added.id })
    target.tasks.sort((a, b) => String(a.time).localeCompare(String(b.time)))
  }
  return rows
}

async function continueWork(state, input, user, holidays = [], now = new Date()) {
  checkActor(user, input.action)
  const groups = workGroups(state.history)
  const original = groups.find(group => String(group.root.id) === input.original?.id)
  if (!original) fail('El trabajo original cambió. Volvé a seleccionarlo.')
  const checkScope = row => { assertServiceAccess(user, row, state); assertServiceAccess(user, row, state, { write: true }) }
  original.visits.forEach(checkScope)
  let visits = [...original.visits], created
  const additions = input.additions
  if (input.action === 'schedule') {
    const visit = input.visit
    if (!visit || typeof visit.detail !== 'string' || !/^[a-zA-Z0-9-]{8,100}$/.test(visit.taskId || '')) fail('Falta identificar la nueva jornada.', 400)
    const existing = state.history.find(row => row.id === 'work-' + visit.taskId)
    if (existing?.serviceJourney?.id === original.root.id && existing.date === visit.date && existing.time === visit.time &&
        String(existing.teamId) === String(visit.teamId) && existing.detail === visit.detail.trim() && existing.estimatedMinutes === visit.estimatedMinutes) return { state, changed: [] }
    if (existing || visit.date <= original.lastDate) fail('La continuación debe tener una fecha posterior a las jornadas existentes.')
    created = await scheduledVisit(state, original.root, visit, user, holidays, now)
    visits.push(created.record)
  } else {
    if (!Array.isArray(additions) || !additions.length || additions.length > 19 || new Set(additions.map(item => item.id)).size !== additions.length) fail('Seleccioná las jornadas que corresponden a este trabajo.', 400)
    const currentIds = new Set(original.visits.map(row => String(row.id)))
    if (additions.every(selected => selected.visits?.length && currentIds.has(selected.id) &&
      selected.visits.every(([id]) => currentIds.has(id)))) return { state, changed: [] }
    for (const selected of additions) {
      const group = groups.find(item => String(item.root.id) === selected.id)
      if (!group || !canLinkGroup(original, group, state.services) || !isDeepStrictEqual(selection(group), selected)) fail('Una jornada cambió o pertenece a otra cuenta o tipo de instalación.')
      group.visits.forEach(checkScope)
      if (group.visits.some(row => row.collection || row.collectionAssignment || row.collectionCancellation || row.collectionReview || Number(row.amount || 0) !== 0 ||
        Number(row.monthlyFee || 0) !== 0 || row.serviceCharges?.some(charge => Number(charge.amount || 0) !== 0))) fail('Hay importes o cobranzas en una jornada seleccionada. Revisalos en Cobranzas antes de vincularla.')
      if (group.visits.some(row => SALE_FIELDS.some(key => row[key] && row[key] !== original.root[key]))) fail('La atribución de venta difiere de la instalación original. Revisá la selección.')
      visits.push(...group.visits)
    }
  }
  if (!isDeepStrictEqual(input.original, selection(original))) fail('La instalación cambió mientras la consultabas. Volvé a seleccionarla.')
  visits.sort((a, b) => a.date.localeCompare(b.date))
  if (visits.length > 20 || new Set(visits.map(row => row.date)).size !== visits.length) fail('El plan admite hasta 20 jornadas, cada una en una fecha distinta.')
  const last = visits.filter(row => !cancelled(row)).at(-1)
  const changed = visits.map((before, index) => {
    const historicalTerms = before.serviceJourney?.historicalTerms || input.action === 'link' && !original.visits.includes(before)
    const after = { ...before, serviceJourney: { id: String(original.root.id), index: index + 1, total: visits.length,
      ...(historicalTerms && { historicalTerms: true }) } }
    if (before !== last && before.status === 'Completado') {
      after.status = ADVANCE
      if (before.technicalStatus === 'Completado') after.technicalStatus = ADVANCE
      after.journeyClosedAt = before.journeyClosedAt || before.completedAt || before.technicalReportedAt || ''
      delete after.completedAt
    }
    return after
  })
  const byId = new Map(changed.map(row => [row.id, row]))
  const history = state.history.map(row => byId.get(row.id) || row)
  const added = created && byId.get(created.record.id)
  if (added) history.push(added)
  const agenda = { ...state.agenda, weekly: { ...state.agenda?.weekly } }
  for (const date of new Set(changed.map(row => row.date))) {
    const plan = agenda.weekly[date], addition = added?.date === date ? added : null
    if (plan || addition) agenda.weekly[date] = { ...plan, teams: syncTeams(plan?.teams, changed, addition, created?.team) }
    if (agenda.date === date) agenda.teams = syncTeams(agenda.teams, changed, addition, created?.team)
  }
  const next = { ...state, history, agenda }
  try {
    validateServiceJourneys(next, state, new Set(changed.map(row => String(row.id))))
    assertCompletedServices(next, state)
    if (added) require('./scheduling-validation.cjs').validateChangedAgendaSchedules(next, state)
  } catch (error) { error.statusCode ||= 409; throw error }
  return { state: next, changed }
}

module.exports = { continueWork, continuationCalendar }
