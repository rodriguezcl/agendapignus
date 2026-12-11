const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), Module = require('node:module')
const { applyStateOperations } = require('../api/_lib/state-operations.cjs')

test('una respuesta demorada se puede confirmar consultando la habilitación guardada', async () => {
  const { employeeOperations } = await import('../src/features/state/application/employee-operations.mjs')
  const { stateOperationsConfirmed } = await import('../src/features/state/application/state-operations.mjs')
  const before = { id: 'agent', canBeSalesAgent: false }
  const after = { ...before, canBeSalesAgent: true }
  const operations = employeeOperations(before, { ...after, password: '' })
  assert.equal(stateOperationsConfirmed({ employees: [before] }, operations), false)
  assert.equal(stateOperationsConfirmed({ employees: [after] }, operations), true)
  const passwordChange = employeeOperations(before, { ...after, password: 'NewPassword1' })
  assert.equal(stateOperationsConfirmed({ employees: [after] }, passwordChange), false)
})

test('el alta de empleado no transporta agenda ni pierde cambios de otras sesiones', async () => {
  const { employeeOperations } = await import('../src/features/state/application/employee-operations.mjs')
  const current = { employees: [{ id: 'another', name: 'Editado por otro usuario' }], history: [{ id: 'service', detail: 'Cambio remoto' }], agenda: { weekly: {} } }
  const employee = { id: 'new', firstName: 'Operador', lastName: 'QA', roleId: 'd9d7a587-a581-44f2-88d2-bc2deb579a1e', role: 'Operador' }
  const operations = employeeOperations(null, employee)
  assert.equal(operations.length, 1)
  assert.equal(operations[0].path[0], 'employees')
  const next = applyStateOperations(current, operations)
  assert.deepEqual(next.history, current.history)
  assert.deepEqual(next.agenda, current.agenda)
  assert.deepEqual(next.employees, [...current.employees, employee])
  assert.throws(() => applyStateOperations(next, employeeOperations({ ...employee, lastName: 'Versión vieja' }, { ...employee, lastName: 'Intento de sobrescribir' })), { code: 'RECORD_WRITE_CONFLICT' })
})

test('alta y edición usan el modal y el éxito ocurre después de la respuesta del servidor', () => {
  const React = require('react'), { renderToString } = require('react-dom/server')
  const root = path.resolve(__dirname, '..')
  const source = fs.readFileSync(path.join(root, 'src/features/employees/presentation/Employees.jsx'), 'utf8')
  const contents = `${source}\nexport { EmployeeForm };\nexport { PermissionsProvider } from '../../../presentation/contexts/permissions-context.jsx';`
  const bundle = require('esbuild').buildSync({ stdin: { contents, loader: 'jsx', resolveDir: path.join(root, 'src/features/employees/presentation') }, bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react', 'react-dom'], loader: { '.css': 'empty' }, logLevel: 'silent' })
  const compiled = new Module(path.join(root, 'employee-render.cjs'), module)
  compiled.paths = module.paths
  compiled._compile(bundle.outputFiles[0].text, path.join(root, 'employee-render.cjs'))
  for (const editing of [null, 'existing']) {
    const html = renderToString(React.createElement(compiled.exports.EmployeeForm, { form: { roleId: 'operator', password: '' }, roles: [{ id: 'operator', name: 'Operador', code: 'operator' }], editing, canEnableTechnical: true, setForm() {}, save() {}, cancel() {} }))
    assert.match(html, /catalog-editor-modal/)
    assert.match(html, editing ? /Editar colaborador/ : /Nuevo colaborador/)
    assert.match(html, /Este rol es de solo lectura/)
    assert.match(html, /type="checkbox" disabled=""/)
  }
  const { EmployeeForm, PermissionsProvider } = compiled.exports
  const role = { id: 'admin', code: 'administrator', name: 'Administrador del sistema' }
  const collaborator = { id: 'colaborador', roleId: role.id, role: role.name }
  const renderCheckbox = (user, description) => {
    const markup = renderToString(React.createElement(PermissionsProvider, { user },
      React.createElement(EmployeeForm, { form: collaborator, editing: collaborator.id, roles: [role], setForm() {}, save() {}, cancel() {} })))
    return markup.match(new RegExp('<input\\b[^>]*aria-describedby="' + description + '"[^>]*>'))?.[0]
  }
  const administrator = { id: 'actor', name: 'Nombre personal', roleCode: 'administrator', role: role.name }
  const granularAdministrator = { ...administrator, permissions: { __catalogV2: true, 'employees.view': true, 'employees.edit': true } }
  const editor = { ...granularAdministrator, role: 'Editor', roleCode: 'user' }
  for (const description of ['employee-budget-help', 'employee-sales-agent-help']) {
    for (const user of [administrator, granularAdministrator]) assert.doesNotMatch(renderCheckbox(user, description), /\bdisabled\b/)
    assert.match(renderCheckbox(editor, description), /\bdisabled\b/)
  }
  const save = source.slice(source.indexOf('  const save = event =>', source.indexOf('function Employees(')), source.indexOf('  const removeEmployee', source.indexOf('function Employees(')))
  assert.ok(save.indexOf('await persistEmployee(baseline, record)') < save.indexOf("setNotice('El colaborador fue guardado correctamente.')"))
  assert.ok(save.indexOf('await persistEmployee(baseline, record)') < save.indexOf('setOpen(false)'))
  assert.doesNotMatch(save, /setEmployees\(/)
})

test('un administrador puede habilitar y quitar a un colaborador del listado de responsables', () => {
  const { applyEmployeeOperation } = require('../api/_lib/employee-operation.cjs')
  const { assigneeOptions } = require('../api/_lib/budget-access.cjs')
  const role = { id: 'admin', code: 'administrator', name: 'Administrador del sistema' }
  const before = { id: 'employee', firstName: 'Colaborador', lastName: 'Prueba', name: 'Colaborador Prueba',
    email: 'colaborador@example.test', roleId: role.id, role: role.name, status: 'Activo' }
  const current = { roles: [role], employees: [before], history: [], agenda: { weekly: {} } }
  const actor = { id: 'actor', name: 'Nombre personal', roleCode: 'administrator', role: role.name }
  const command = (record, canManageBudgets) => [{
    path: ['employees', { key: 'id', id: record.id }], existed: true, exists: true,
    before: record, after: { ...record, canManageBudgets }
  }]
  const enabled = applyEmployeeOperation(current, command(before, true), actor)
  assert.deepEqual(assigneeOptions(enabled).map(candidate => candidate.id), [before.id])
  const disabled = applyEmployeeOperation(enabled, command(enabled.employees[0], false), actor)
  assert.deepEqual(assigneeOptions(disabled), [])
})

test('el guardado de empleado valida permisos, contraseña y duplicados sin tocar servicios completados', () => {
  const { applyEmployeeOperation } = require('../api/_lib/employee-operation.cjs')
  const role = { id: 'uuid-role', code: 'operator', name: 'Operador' }
  const current = { roles: [role], employees: [], history: [{ id: 'old', status: 'Completado', detail: 'Conservar' }], agenda: { weekly: {} } }
  const record = { id: 'new', firstName: 'QA', lastName: 'Operador', email: 'qa@example.test', roleId: role.id, status: 'Activo', password: 'Prueba1234', technicalEnabled: true }
  const op = after => [{ path: ['employees', { key: 'id', id: after.id }], existed: false, exists: true, before: null, after }]
  const admin = { roleCode: 'administrator' }
  const next = applyEmployeeOperation(current, op(record), admin)
  assert.deepEqual(next.history, current.history)
  assert.equal(next.employees[0].password, undefined)
  assert.ok(next.employees[0].passwordHash)
  assert.equal(next.employees[0].technicalEnabled, false)
  assert.equal(applyEmployeeOperation(current, op({ ...record, canManageBudgets: true }), admin).employees[0].canManageBudgets, true)
  const editor = { roleCode: 'user', permissions: { employees: true } }
  const granularEditor = { ...editor, permissions: { __catalogV2: true, 'employees.view': true, 'employees.create': true, 'employees.role': true } }
  const salesAgent = applyEmployeeOperation(current, op({ ...record, canBeSalesAgent: true }), admin)
  assert.equal(salesAgent.employees[0].canBeSalesAgent, true)
  const before = require('../api/_lib/employee-credentials.cjs').publicEmployee(salesAgent.employees[0])
  const disable = [{ path: ['employees', { key: 'id', id: record.id }], before, after: { ...before, canBeSalesAgent: false }, existed: true, exists: true }]
  assert.equal(applyEmployeeOperation(salesAgent, disable, admin).employees[0].canBeSalesAgent, false)
  assert.throws(() => applyEmployeeOperation(current, op({ ...record, canBeSalesAgent: 'true' }), admin), { statusCode: 400 })
  for (const actor of [editor, granularEditor]) {
    assert.throws(() => applyEmployeeOperation(current, op({ ...record, canBeSalesAgent: true }), actor), { statusCode: 403 })
    assert.throws(() => applyEmployeeOperation(salesAgent, disable, actor), { statusCode: 403 })
    assert.throws(() => applyEmployeeOperation(current, op({ ...record, canManageBudgets: true }), actor),
      { statusCode: 403, message: /Solo Administración/ })
  }
  assert.throws(() => applyEmployeeOperation(current, op(record), { roleCode: 'operator' }), { statusCode: 403 })
  assert.throws(() => applyEmployeeOperation(current, op({ ...record, password: 'weak' }), admin), /contraseñas/)
  assert.throws(() => applyEmployeeOperation(next, op({ ...record, id: 'another' }), admin), /Ya existe/)
})
