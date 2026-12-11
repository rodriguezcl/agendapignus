const { SALE_FIELDS, SALE_RESOURCES, hasInstallationSale, isInstallationSale, saleFields, installationSaleContext } = require('../../shared/installation-sale.cjs')
const invalid = message => { throw Object.assign(new Error(message), { statusCode: 400 }) }

// On a retry or an unrelated edit the previously recorded name stays with the
// sale, even if the collaborator has since been renamed or left the company.
function resolveSaleFields(input, previous, employees) {
  const agentId = Object.hasOwn(input, 'saleAgentId') ? input.saleAgentId : previous?.saleAgentId
  const resource = Object.hasOwn(input, 'saleResource') ? input.saleResource : previous?.saleResource
  const result = {}
  if (agentId != null && agentId !== '') {
    if (typeof agentId !== 'string' && typeof agentId !== 'number') invalid('Elegí un agente de ventas válido.')
    result.saleAgentId = String(agentId)
    if (result.saleAgentId === String(previous?.saleAgentId ?? '') && previous.saleAgentName) {
      result.saleAgentName = previous.saleAgentName
    } else {
      const agent = employees.find(employee => String(employee.id) === result.saleAgentId)
      if (agent?.status !== 'Activo' || agent.canBeSalesAgent !== true) invalid('El agente seleccionado debe estar activo y habilitado como agente de ventas.')
      result.saleAgentName = [agent.firstName, agent.lastName].filter(Boolean).join(' ').trim() || agent.name
      if (!result.saleAgentName) invalid('El agente seleccionado no tiene un nombre registrado.')
    }
  } else if (previous?.saleAgentId != null) {
    // Keep an explicit clear distinct from omission by older clients. A second
    // normalization against the same base must not restore a cleared seller.
    result.saleAgentId = ''
  }
  if (resource != null && resource !== '') {
    if (typeof resource !== 'string' || !Object.hasOwn(SALE_RESOURCES, resource)) invalid('Elegí un recurso válido para la venta de la instalación.')
    result.saleResource = resource
  } else if (previous?.saleResource != null) result.saleResource = ''
  return result
}

// History is listed first and identifies the service even for older cards
// which have a taskId but lack their generated historyId.
const hasSaleFields = item => item != null && (item.saleAgentId !== undefined || item.saleAgentName !== undefined || item.saleResource !== undefined)
// Keep previously saved commercial data on non-installations during unrelated saves.
const priorNonInstallationFields = (record, services) => hasInstallationSale(record, services) ? {} : saleFields(record)
function setFields(copy, fields) {
  for (const field of SALE_FIELDS) {
    if (Object.hasOwn(fields, field)) copy[field] = fields[field]
    else delete copy[field]
  }
  return copy
}

function applyHistorySale(next, previous, state) {
  if (!hasSaleFields(next) && !hasSaleFields(previous)) return next
  return setFields(next, hasInstallationSale(next, state.services)
    ? resolveSaleFields(next, previous, state.employees)
    : priorNonInstallationFields(previous, state.services))
}

const planHasSale = plan => plan?.teams?.some(team => team.tasks?.some(hasSaleFields))
function hasInstallationSales(state) {
  return state?.history?.some(hasSaleFields) || planHasSale(state?.agenda) ||
    Object.entries(state?.agenda?.weekly || {}).some(([day, plan]) => !day.startsWith('_') && planHasSale(plan))
}

function groupedCopies(state, onlyRecorded = false) {
  const groups = new Map()
  let historyByTask
  function add(key, item) {
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  for (const record of state?.history || []) {
    if (!onlyRecorded || hasSaleFields(record)) add('history:' + record.id, record)
  }
  function addTasks(day, teams) {
    for (const team of teams || []) {
      for (const task of team.tasks || []) {
        if (onlyRecorded && !hasSaleFields(task)) continue
        if (task.historyId) { add('history:' + task.historyId, task); continue }
        if (!task.taskId) { add(task, task); continue }
        historyByTask ??= new Map((state?.history || []).filter(row => row.sourceTaskId)
          .map(row => [row.date + '/' + row.sourceTaskId, 'history:' + row.id]))
        const alias = day + '/' + task.taskId
        add(historyByTask.get(alias) || 'task:' + alias, task)
      }
    }
  }
  for (const [day, plan] of Object.entries(state?.agenda?.weekly || {})) {
    if (!day.startsWith('_')) addTasks(day, plan?.teams)
  }
  addTasks(state?.agenda?.date, state?.agenda?.teams)
  return groups
}

function applyInstallationSales(state, previous) {
  if (!hasInstallationSales(state) && !hasInstallationSales(previous)) return state
  const groups = groupedCopies(state)
  const old = groupedCopies(previous, true)
  for (const [key, copies] of groups) {
    const record = copies[0]
    // A visit created from an existing service inherits the original sale,
    // including the saved name of an agent who is no longer selectable.
    const before = old.get(key)?.[0] || (record.serviceJourney && old.get('history:' + record.serviceJourney.id)?.[0])
    if (!before && !copies.some(hasSaleFields)) continue
    let fields = priorNonInstallationFields(before, previous?.services)
    // Partial technical completion can narrow serviceTypes to completed work;
    // the original sale still belongs to the alarm installation in the report.
    if (hasInstallationSale(record, state.services)) {
      const edited = {}
      for (const field of ['saleAgentId', 'saleResource']) {
        const changes = copies.filter(copy => Object.hasOwn(copy, field) && (copy[field] ?? '') !== (before?.[field] ?? ''))
        if (!changes.length) continue
        const value = changes[0][field]
        if (changes.some(copy => copy[field] !== value)) throw Object.assign(new Error('Los datos de venta de la agenda y el historial difieren. Volvé a abrir el servicio.'), { statusCode: 409 })
        edited[field] = value
      }
      fields = resolveSaleFields(edited, before, state.employees || [])
    }
    // The caller supplies the detached proposal. Never mutate the prior state.
    for (const copy of copies) setFields(copy, fields)
  }
  return state
}

function prepareHistorySaleCorrection(current, input, user) {
  const permissions = require('./permission-catalog.cjs')
  const { userCan } = require('./core.cjs')
  const policy = require('./endpoint-policy.cjs')
  const completed = require('./completed-service-policy.cjs')
  const denied = () => { throw Object.assign(new Error('No tenés permiso para corregir los datos comerciales.'), { statusCode: 403 }) }
  if (permissions.isGranular(user) ? !permissions.can(user, 'history.edit') || !permissions.can(user, 'planning.commercial')
    : user.roleCode !== 'administrator' || !userCan(user, 'historyManage')) denied()

  const before = current.history.find(record => String(record.id) === String(input.recordId))
  if (!before) throw Object.assign(new Error('La instalación ya no está disponible.'), { statusCode: 404 })
  policy.assertServiceAccess(user, before, current, { write: true, permission: 'history.edit' })
  if (!completed.isCompleted(before) || before.status === 'Cancelado' || before.technicalStatus === 'Cancelado' ||
      before.subscriberReservation || !isInstallationSale(before, current.services)) invalid('Seleccioná una instalación completada.')
  if (!input.base || !policy.recordBaseMatches(before, input.base, user)) {
    throw Object.assign(new Error('El servicio cambió desde otra sesión. Volvé a abrir el detalle.'), { statusCode: 409 })
  }
  if (typeof input.saleAgentId !== 'string' || typeof input.saleResource !== 'string') invalid('Revisá el agente y el recurso de la instalación.')

  const { visits, fields: previousSale } = installationSaleContext(before, current.history)
  for (const visit of visits) policy.assertServiceAccess(user, visit, current, { write: true, permission: 'history.edit' })
  const fields = resolveSaleFields({ saleAgentId: input.saleAgentId, saleResource: input.saleResource }, previousSale, current.employees || [])
  if (!input.saleAgentId && !previousSale.saleAgentId && previousSale.saleAgentName) fields.saleAgentName = previousSale.saleAgentName
  const ids = new Set(visits.map(visit => String(visit.id)))
  const history = current.history.map(visit => ids.has(String(visit.id)) ? setFields({ ...visit }, fields) : visit)
  const { historyRecordMatchesTask } = require('./history-record-operation.cjs')
  const syncTeams = (teams, day) => teams.map(team => ({ ...team, tasks: (team.tasks || []).map(task => {
    const linked = task.historyId ? ids.has(String(task.historyId))
      : visits.some(visit => visit.date === day && historyRecordMatchesTask(task, visit))
    return linked ? setFields({ ...task }, fields) : task
  }) }))
  const agenda = current.agenda || {}
  const weekly = Object.fromEntries(Object.entries(agenda.weekly || {}).map(([day, plan]) =>
    [day, day.startsWith('_') || !Array.isArray(plan?.teams) ? plan : { ...plan, teams: syncTeams(plan.teams, day) }]))
  const state = { ...current, history, agenda: { ...agenda, weekly, ...(agenda.teams && { teams: syncTeams(agenda.teams, agenda.date) }) } }
  const policyOptions = { saleCorrectionIds: [...ids], unchangedJourneys: true }
  completed.assertCompletedServices(state, current, policyOptions)
  return { state, before, after: history.find(visit => visit.id === before.id), conversions: [], policyOptions }
}

module.exports = { applyInstallationSales, applyHistorySale, resolveSaleFields, prepareHistorySaleCorrection }
