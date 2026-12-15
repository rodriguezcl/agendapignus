const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture, admin } = require('./helpers/planning-click-fixture.cjs')
const { statePersistenceChanged, auditChanges, publicEmployee, normalizeStateForSave } = require('../api/_lib/core.cjs')
const { applyEmployeeOperation } = require('../api/_lib/employee-operation.cjs')
const { applyServiceCatalogOperation } = require('../api/_lib/service-catalog-operation.cjs')

test('Colaboradores conserva la agenda actual, las credenciales privadas y el conflicto de perfil', async () => {
  const { employeeOperations } = await import('../src/features/state/application/employee-operations.mjs')
  const { stateOperationsConfirmed } = await import('../src/features/state/application/state-operations.mjs')
  const current = fixture()
  current.employees[0].passwordHash = 'private'
  const before = publicEmployee(current.employees[0])
  const operations = employeeOperations(before, { ...before, canBeSalesAgent: true })
  current.history[0].detail = 'Cambio de otra sesión'
  current.revision++
  const next = applyEmployeeOperation(current, operations, admin)
  assert.equal(next.employees[0].passwordHash, 'private')
  assert.equal(stateOperationsConfirmed({ employees: next.employees.map(publicEmployee) }, operations), true)
  assert.equal(next.history[0].detail, 'Cambio de otra sesión')
  const entries = auditChanges(current.employees, next.employees, 'id', 'Empleado', admin)
  assert.equal(entries.length, 1)
  assert.ok(!JSON.stringify(entries).includes('private'))
  assert.equal(entries[0].after.canBeSalesAgent, true)
  const other = structuredClone(current)
  other.employees[0].phone = '1234'
  assert.throws(() => applyEmployeeOperation(other, operations, admin), { statusCode: 409 })
  assert.throws(() => applyEmployeeOperation(current, operations, { roleCode: 'technician' }), { statusCode: 403 })
})

test('La comparación conserva igualdad canónica, orden y cambios en todas las colecciones', () => {
  const state = fixture()
  const copy = structuredClone(state)
  copy.history[0] = Object.fromEntries(Object.entries(copy.history[0]).reverse())
  copy.revision++
  assert.equal(statePersistenceChanged(state, copy), false)
  for (const key of ['employees', 'history', 'roles', 'vehicles', 'services', 'customers', 'reviews']) {
    assert.equal(statePersistenceChanged(state, { ...copy, [key]: [...copy[key], { id: 'new' }] }), true, key)
  }
  assert.equal(statePersistenceChanged(state, { ...copy, employees: copy.employees.slice().reverse() }), true)
  assert.equal(statePersistenceChanged(state, { ...copy, preferences: { theme: 'dark' } }), true)
  copy.agenda.weekly[copy.agenda.date].teams[0].label = 'Otro'
  assert.equal(statePersistenceChanged(state, copy), true)
  const unrelated = { history: state.history, employees: state.employees, agenda: { get payload() { throw Error('agenda recorrida') } } }
  assert.equal(statePersistenceChanged(unrelated, { employees: [], history: state.history }), true)
})

test('Tipos de servicio conserva jornadas completadas, duraciones propias y referencias mensuales', async () => {
  const { serviceIsReferenced } = await import('../src/domain/services/service-catalog.mjs')
  const state = fixture()
  const base = state.services.find(service => service.id === 's')
  const source = state.history[0]
  state.history = Array.from({ length: 500 }, (_, i) => ({
    ...source, id: String(i), sourceTaskId: 'job-' + i,
    status: i % 3 === 0 ? 'Completado' : 'Pendiente',
    estimatedMinutes: i % 3 === 1 ? 45 : 60, estimatedMinutesCustomized: i % 3 === 1
  }))
  const change = applyServiceCatalogOperation(state, { operation: 'update', serviceId: 's', base, service: { ...base, estimatedMinutes: 90 } })
  const next = normalizeStateForSave({ ...state, services: change.services }, state)
  assert.ok(statePersistenceChanged(state, next))
  assert.deepEqual(next.history.map(r => r.estimatedMinutes), state.history.map((r, i) => [60, 45, 90][i % 3]))
  assert.equal(applyServiceCatalogOperation(state, { operation: 'delete', serviceId: 's', base }).outcome, 'deactivated')
  const config = { teams: [{ tasks: [{ serviceId: 7 }] }] }
  assert.ok(serviceIsReferenced('7', [], [], { _monthlyTeams: { '2026-12': config } }))
  assert.equal(serviceIsReferenced('7', [], [], { _unrelated: config }), false)
})

test('Flota respeta la fecha argentina durante doce meses, también a medianoche UTC', async () => {
  const { mileageStatistics } = await import('../src/domain/vehicles/mileage-statistics.mjs')
  const records = Array.from({ length: 13 }, (_, month) => ({
    vehicleId: 'a', vehicleControl: true, vehicleMileage: 500 * month,
    vehicleControlReportedAt: new Date(Date.UTC(2025, month, 2, 1)).toISOString()
  }))
  const result = mileageStatistics(records, 'a', '2026-01-02')
  assert.equal(result.completeMonths, 12)
  assert.equal(result.average, 500)
  assert.equal(result.rows[0].month, '2025-12')
  assert.equal(result.rows.at(-1).month, '2025-01')
})

test('Auditoría consulta resúmenes ordenados y conserva el detalle íntegro en PostgreSQL', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const { readAuditSummaries } = require('../api/_lib/database.cjs')
  const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  await pg.exec(`create table pignus_audit_log (occurred_at int, data jsonb);
    insert into pignus_audit_log select i, jsonb_build_object('id', i, 'before', repeat('a', 8000),
      'after', repeat('b', 8000), 'user', jsonb_build_object('name', 'QA')) from generate_series(1,100) as i`)
  const statements = []
  const rows = await readAuditSummaries(pgliteAdapter(pg, statements), 100)
  assert.equal(statements.length, 1)
  assert.deepEqual(rows.map(row => row.data), Array.from({ length: 100 }, (_, i) => ({ id: 100 - i, user: { name: 'QA' } })))
  assert.deepEqual(await readAuditSummaries(pgliteAdapter(pg), 3), rows.slice(0, 3))
  const detail = (await pg.query('select data from pignus_audit_log where occurred_at = 100')).rows[0].data
  assert.equal(detail.before.length, 8000)
  assert.equal(detail.after.length, 8000)
})
