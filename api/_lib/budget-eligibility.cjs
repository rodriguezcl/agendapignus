const { roleCode } = require('./permission-catalog.cjs')

const initialNames = new Set(['martin french', 'benjamin french'])
const fullName = employee => employee.firstName && employee.lastName
  ? `${employee.firstName} ${employee.lastName}`
  : String(employee.name || '')
const identity = employee => fullName(employee).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ')

function canManageBudgets(employee, employees, roles) {
  if (typeof employee.canManageBudgets === 'boolean') return employee.canManageBudgets
  const name = identity(employee)
  const administrator = item => roleCode(roles.find(role => String(role.id) === String(item.roleId)) ||
    { roleCode: item.roleCode, role: item.role }) === 'administrator'
  return initialNames.has(name) && administrator(employee) &&
    employees.filter(item => item.status === 'Activo' && administrator(item) && identity(item) === name).length === 1
}

const canConfigureBudgetManagers = user => roleCode(user) === 'administrator'

function assertBudgetEmployeeChange(before, after, user) {
  if (!after || Object.is(before?.canManageBudgets, after.canManageBudgets)) return
  if (!canConfigureBudgetManagers(user)) {
    throw Object.assign(new Error('Solo Administración puede cambiar quién gestiona presupuestos.'), { statusCode: 403 })
  }
  if (typeof after.canManageBudgets !== 'boolean') throw Object.assign(new Error('Habilitación de presupuestos inválida.'), { statusCode: 400 })
}

module.exports = { canManageBudgets, canConfigureBudgetManagers, assertBudgetEmployeeChange }
