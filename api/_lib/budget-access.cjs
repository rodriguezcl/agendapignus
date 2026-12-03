const policy = require('./permission-catalog.cjs')
const read = require('./granular-read-policy.cjs')
const { userForEmployee } = require('./core.cjs')
const { canManageBudgets } = require('./budget-eligibility.cjs')

const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }) }
const person = user => ({
  id: String(user.id),
  name: String(user.firstName && user.lastName ? [user.firstName, user.lastName].join(' ') : user.name || 'Usuario')
})

function assertBudgetAccess(user, state) {
  const employee = state?.employees?.find(item => String(item.id) === String(user?.id))
  if (user?.id == null || user.status === 'Inactivo' || (employee && employee.status !== 'Activo') || !policy.can(user, 'budgets.view')) {
    fail('No tenés permiso para consultar Presupuestos.', 403)
  }
}

function assigneeOptions(state) {
  const active = (state.employees || []).filter(employee => employee.id != null && employee.status === 'Activo')
  const roles = state.roles || []
  return active.filter(employee => {
    if (!canManageBudgets(employee, active, roles)) return false
    const subject = state.roles?.length ? userForEmployee(employee, state.roles) : employee
    return subject && policy.can(subject, 'budgets.view')
  }).map(person).sort((left, right) => left.name.localeCompare(right.name, 'es', { sensitivity: 'base' }))
}

function budgetCustomerScope(user) {
  const actor = policy.permissionSnapshot(user)
  const canSearchTickets = policy.can(actor, 'tickets.view') && ['tickets.create', 'tickets.fromService', 'tickets.classify'].some(key => policy.can(actor, key))
  if (canSearchTickets && policy.can(actor, 'tickets.customers.all')) return 'all'
  if (canSearchTickets || ['accounts.view', 'map.view', 'planning.create', 'planning.linkAccount', 'planning.reservation.link', 'history.edit'].some(key => policy.can(actor, key))) return policy.readScope(actor, 'customers')
  return policy.can(actor, 'technical.view') ? 'assigned' : 'none'
}

function customerOptions(user, state) {
  const actor = policy.permissionSnapshot(user), scope = budgetCustomerScope(actor)
  const customers = state.customers || []
  let visible
  if (scope === 'all') visible = customers
  else if (scope === 'cctv' || scope === 'related') {
    visible = customers.filter(customer => read.customerReadable(customer, actor, state))
  } else if (scope === 'assigned') {
    const assigned = (state.history || []).filter(record => record.technicianIds?.some(id => String(id) === String(actor.id)) && record.awaitingConfirmation !== true && read.serviceReadable(record, actor, state))
    visible = [...new Set(assigned.map(record => read.customerForRecord(record, state)).filter(Boolean))].filter(customer => read.customerReadable(customer, actor, state))
  } else visible = []
  return visible.filter(customer => customer.customerId != null && customer.softguardPresence?.status !== 'inactive').map(customer => ({
    customerId: String(customer.customerId), account: customer.account || '', name: customer.name || ''
  }))
}

function budgetServiceTypes(state) {
  return (state.services || [])
    .filter(service => service.status === 'Activo' && service.id != null && typeof service.name === 'string' && service.name.trim())
    .map(service => ({ id: String(service.id), name: service.name.trim() }))
    .sort((left, right) => left.name.localeCompare(right.name, 'es', { sensitivity: 'base' }))
}

function creationFields(input) {
  if (typeof input.commandId !== 'string' || !/^[\w.-]{1,150}$/.test(input.commandId)) fail('El identificador de la solicitud no es válido.')
  const observations = typeof input.observations === 'string' ? input.observations.trim() : ''
  if (!observations || observations.length > 10000) fail('Completá las observaciones con un máximo de 10.000 caracteres.')
  if (!Array.isArray(input.assigneeIds) || !input.assigneeIds.length) fail('Seleccioná al menos un responsable.')
  const ids = input.assigneeIds.map(id => {
    if (!['string', 'number'].includes(typeof id) || !String(id).trim() || String(id).length > 200) fail('Revisá los responsables seleccionados.')
    return String(id)
  })
  if (new Set(ids).size !== ids.length) fail('Seleccioná cada responsable una sola vez.')
  if (input.customerId != null && (!['string', 'number'].includes(typeof input.customerId) || String(input.customerId).length > 200)) fail('La cuenta no es válida.')
  if (input.ticketId != null && (typeof input.ticketId !== 'string' || !input.ticketId.trim() || input.ticketId.length > 150)) fail('El ticket no es válido.')
  if (input.serviceId != null && (typeof input.serviceId !== 'string' || input.serviceId.length > 200)) fail('El tipo de servicio no es válido.')
  const serviceId = input.serviceId?.trim()
  return {
    observations, assigneeIds: ids.sort(), customerId: String(input.customerId ?? '').trim(),
    ...(input.ticketId ? { ticketId: input.ticketId } : {}),
    ...(serviceId ? { serviceId } : {})
  }
}

module.exports = { assertBudgetAccess, assigneeOptions, customerOptions, budgetCustomerScope, budgetServiceTypes, creationFields, person, fail }
