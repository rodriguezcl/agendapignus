const { roleCode } = require('./permission-catalog.cjs')

const canConfigureSalesAgents = user => roleCode(user) === 'administrator'

function salesAgentOptions(employees = []) {
  return employees.filter(employee => employee.canBeSalesAgent === true && employee.status === 'Activo')
    .map(employee => ({ id: employee.id, name: [employee.firstName, employee.lastName].filter(Boolean).join(' ').trim() || employee.name || '' }))
    .filter(agent => agent.name)
    .sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }))
}

function assertSalesAgentChange(before, after, user) {
  if (!after || Object.is(before?.canBeSalesAgent, after.canBeSalesAgent)) return
  if (!canConfigureSalesAgents(user)) {
    throw Object.assign(new Error('Solo Administración puede habilitar agentes de ventas.'), { statusCode: 403 })
  }
  if (typeof after.canBeSalesAgent !== 'boolean') {
    throw Object.assign(new Error('La habilitación como agente de ventas debe estar marcada o desmarcada.'), { statusCode: 400 })
  }
}

module.exports = { canConfigureSalesAgents, assertSalesAgentChange, salesAgentOptions }
