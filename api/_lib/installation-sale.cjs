const { SALE_FIELDS, SALE_RESOURCES, canAssignSaleAgent, isAlarmInstallationSale } = require('../../shared/installation-sale.cjs')
const invalid = message => { throw Object.assign(new Error(message), { statusCode: 400 }) }

// On a retry or an unrelated edit the previously recorded name stays with the
// sale, even if the collaborator has since been renamed or left the company.
function resolveSaleFields(input, previous, employees, withResource) {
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
  if (withResource && resource != null && resource !== '') {
    if (typeof resource !== 'string' || !Object.hasOwn(SALE_RESOURCES, resource)) invalid('Elegí un recurso válido para la venta de la instalación.')
    result.saleResource = resource
  } else if (withResource && previous?.saleResource != null) result.saleResource = ''
  return result
}

// History is listed first and identifies the service even for older cards
// which have a taskId but lack their generated historyId.
const hasSaleFields = item => item != null && (item.saleAgentId !== undefined || item.saleAgentName !== undefined || item.saleResource !== undefined)
const includesSale = (record, services) => isAlarmInstallationSale(record, services) ||
  record.workCompletion?.items?.length && isAlarmInstallationSale({ serviceTypes: record.workCompletion.items }, services)
function setFields(copy, fields) {
  for (const field of SALE_FIELDS) {
    if (Object.hasOwn(fields, field)) copy[field] = fields[field]
    else delete copy[field]
  }
  return copy
}

function applyHistorySale(next, previous, state) {
  if (!hasSaleFields(next) && !hasSaleFields(previous)) return next
  return setFields(next, canAssignSaleAgent(next) ? resolveSaleFields(next, previous, state.employees, includesSale(next, state.services)) : {})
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
    let fields = {}
    // Partial technical completion can narrow serviceTypes to completed work;
    // the original sale still belongs to the alarm installation in the report.
    if (canAssignSaleAgent(record)) {
      const edited = {}
      const withResource = includesSale(record, state.services)
      for (const field of withResource ? ['saleAgentId', 'saleResource'] : ['saleAgentId']) {
        const changes = copies.filter(copy => Object.hasOwn(copy, field) && (copy[field] ?? '') !== (before?.[field] ?? ''))
        if (!changes.length) continue
        const value = changes[0][field]
        if (changes.some(copy => copy[field] !== value)) throw Object.assign(new Error('Los datos de venta de la agenda y el historial difieren. Volvé a abrir el servicio.'), { statusCode: 409 })
        edited[field] = value
      }
      fields = resolveSaleFields(edited, before, state.employees || [], withResource)
    }
    // The caller supplies the detached proposal. Never mutate the prior state.
    for (const copy of copies) setFields(copy, fields)
  }
  return state
}

module.exports = { applyInstallationSales, applyHistorySale, resolveSaleFields }
