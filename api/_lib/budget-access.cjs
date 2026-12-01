const policy = require('./permission-catalog.cjs')
const read = require('./granular-read-policy.cjs')
const { userForEmployee } = require('./core.cjs')

const responsibleNames = ['martin french', 'benjamin french']
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }) }
const person = user => ({
  id: String(user.id),
  name: String(user.firstName && user.lastName ? [user.firstName, user.lastName].join(' ') : user.name || 'Usuario')
})
const normalizedName = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ')

function assertBudgetAccess(user, state) {
  const employee = state?.employees?.find(item => String(item.id) === String(user?.id))
  if (user?.id == null || user.status === 'Inactivo' || (employee && employee.status !== 'Activo') || !policy.can(user, 'budgets.view')) {
    fail('No tenés permiso para consultar Presupuestos.', 403)
  }
}

function assigneeOptions(state) {
  const active = (state.employees || []).filter(employee => employee.id != null && employee.status === 'Activo')
  return responsibleNames.flatMap(name => {
    const matches = active.filter(employee => normalizedName(person(employee).name) === name)
    // A homonym must not silently acquire access to a colleague's requests.
    if (matches.length !== 1) return []
    const employee = matches[0]
    const subject = state.roles?.length ? userForEmployee(employee, state.roles) : employee
    return subject && policy.can(subject, 'budgets.view') ? [person(employee)] : []
  })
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

function creationFields(input) {
  if (typeof input.commandId !== 'string' || !/^[\w.-]{1,150}$/.test(input.commandId)) fail('El identificador de la solicitud no es válido.')
  const observations = typeof input.observations === 'string' ? input.observations.trim() : ''
  if (!observations || observations.length > 10000) fail('Completá las observaciones con un máximo de 10.000 caracteres.')
  if (!Array.isArray(input.assigneeIds) || !input.assigneeIds.length || input.assigneeIds.length > responsibleNames.length) fail('Seleccioná uno o dos responsables.')
  const ids = input.assigneeIds.map(id => {
    if (!['string', 'number'].includes(typeof id) || !String(id).trim() || String(id).length > 200) fail('Revisá los responsables seleccionados.')
    return String(id)
  })
  if (new Set(ids).size !== ids.length) fail('Seleccioná cada responsable una sola vez.')
  if (input.customerId != null && (!['string', 'number'].includes(typeof input.customerId) || String(input.customerId).length > 200)) fail('La cuenta no es válida.')
  return { observations, assigneeIds: ids.sort(), customerId: String(input.customerId ?? '').trim() }
}

module.exports = { assertBudgetAccess, assigneeOptions, customerOptions, budgetCustomerScope, creationFields, person, fail }
