const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeStateForSave, validateState } = require('../api/_lib/core.cjs')
const { assertCompletedServiceChange } = require('../api/_lib/completed-service-policy.cjs')
const { saleFields } = require('../shared/installation-sale.cjs')
const { fixture, day } = require('./helpers/planning-click-fixture.cjs')

const snapshots = state => [state.history[0], state.agenda.weekly[day].teams[0].tasks[0], state.agenda.teams[0].tasks[0]]
const source = { saleAgentId: 'two', saleAgentName: 'two Técnico', saleResource: 'pignus_prospect' }
function installation() {
  const state = fixture()
  state.employees.find(employee => employee.id === 'two').canBeSalesAgent = true
  state.services.push({ id: 'alarm', code: 'alarm-installation', name: 'Instalación de alarma', estimatedMinutes: 60, status: 'Activo' })
  for (const record of snapshots(state)) record.serviceTypes = [{ id: 's', name: 'Servicio' }, { id: 'alarm', name: 'Instalación de alarma' }]
  return state
}

test('una instalación mixta acepta el cierre por otro colaborador y sincroniza historial y ambas agendas', () => {
  const old = installation(), input = structuredClone(old)
  Object.assign(snapshots(input)[1], { ...source, saleAgentName: 'Nombre indicado por el navegador' })
  const saved = normalizeStateForSave(input, old)
  validateState(saved, old)
  snapshots(saved).forEach(record => assert.deepEqual(saleFields(record), source))
  snapshots(old).forEach(record => assert.deepEqual(saleFields(record), {}))
  const later = structuredClone(saved)
  later.employees[1].lastName = 'Otro'
  later.employees[1].canBeSalesAgent = false
  for (const record of snapshots(later)) {
    for (const field of Object.keys(source)) delete record[field]
  }
  const kept = normalizeStateForSave(later, saved)
  snapshots(kept).forEach(record => assert.deepEqual(saleFields(record), source))
  const clear = structuredClone(kept)
  clear.history[0].saleAgentId = ''
  clear.history[0].saleResource = 'agent_source'
  const cleared = normalizeStateForSave(clear, kept)
  snapshots(normalizeStateForSave(cleared, kept)).forEach(record => assert.deepEqual(saleFields(record), { saleAgentId: '', saleResource: 'agent_source' }))
  const changedType = structuredClone(saved)
  for (const record of snapshots(changedType)) delete record.serviceTypes
  snapshots(normalizeStateForSave(changedType, saved)).forEach(record => assert.deepEqual(saleFields(record), {}))
})

test('solo las instalaciones admiten ambos datos de venta', () => {
  const { applyHistorySale } = require('../api/_lib/installation-sale.cjs')
  const prior = fixture(), input = structuredClone(prior)
  input.employees[1].canBeSalesAgent = true
  Object.assign(input.history[0], { ...source, saleAgentName: 'Nombre indicado por el navegador' })
  const saved = normalizeStateForSave(input, prior)
  validateState(saved, prior)
  for (const record of snapshots(saved)) assert.deepEqual(saleFields(record), {})
  for (const service of ['Instalación de cámaras', 'Instalación de cerco eléctrico', 'Reinstalación de alarma', 'Service de alarma']) {
    const record = applyHistorySale({ service, ...source }, null, saved)
    assert.deepEqual(saleFields(record), service.startsWith('Instalación de ') ? source : {})
  }
  const legacy = { ...saved.history[0], saleAgentId: 'two', saleAgentName: 'two Técnico', status: 'Completado' }
  assert.deepEqual(saleFields(applyHistorySale({ ...legacy }, legacy, saved)), saleFields(legacy))
})

test('corregir Agente y Recurso desde el cierre actualiza toda la instalación y una sola fila del reporte', async () => {
  const { prepareHistorySaleCorrection } = require('../api/_lib/installation-sale.cjs')
  const { installationsByAgent } = await import('../src/domain/dashboard/installations-by-agent.mjs')
  const state = installation()
  const root = state.history[0]
  Object.assign(root, { serviceJourney: { id: root.id, index: 1, total: 2 }, status: 'Avance registrado', technicalObservation: 'Primer informe', amount: '5000' })
  const last = { ...root, id: 'last', sourceTaskId: 'last-task', status: 'Completado',
    completedAt: `${day}T18:00:00Z`, technicalObservation: 'Informe final', serviceJourney: { ...root.serviceJourney, index: 2 } }
  state.history.push(last)
  const admin = { id: 'admin', roleCode: 'administrator' }
  const command = { recordId: last.id, base: { ...last }, saleAgentId: 'two', saleResource: 'pignus_prospect' }
  const result = prepareHistorySaleCorrection(state, command, admin)
  for (const [index, record] of result.state.history.entries()) assert.deepEqual(record, { ...state.history[index], ...source })
  assert.deepEqual(saleFields(state.history[0]), {})
  assert.deepEqual(saleFields(result.state.agenda.weekly[day].teams[0].tasks[0]), source)
  assert.deepEqual(saleFields(result.state.agenda.teams[0].tasks[0]), source)
  const report = next => installationsByAgent(next.history, next.services, day.slice(0, 7), day)
  assert.equal(report(result.state).total, 1)
  assert.equal(report(result.state).agents[0].name, 'two Técnico')
  assert.equal(report(result.state).agents[0].rows[0].resource, 'Prospecto de Pignus')
  assert.throws(() => prepareHistorySaleCorrection(state, { ...command, saleAgentId: 'one' }, admin), { statusCode: 400 })
  assert.throws(() => prepareHistorySaleCorrection(state, command, { id: 'tech', roleCode: 'technician' }), { statusCode: 403 })
  assert.throws(() => prepareHistorySaleCorrection(result.state, command, admin), { statusCode: 409 })
  const cleared = prepareHistorySaleCorrection(result.state, { ...command, base: result.after, saleAgentId: '', saleResource: '' }, admin)
  assert.equal(report(cleared.state).agents[0].name, 'Sin agente')
  assert.equal(report(cleared.state).agents[0].rows[0].resource, 'Sin informar')
})

test('corregir una instalación completada a otro tipo archiva ambos datos de venta', async () => {
  const { prepareCategoryCorrection } = require('../api/_lib/category-correction.cjs')
  const { correctServiceCategory } = await import('../src/domain/history/category-correction.mjs')
  const state = installation()
  for (const record of snapshots(state)) Object.assign(record, source, { status: 'Completado' })
  const { after, state: result } = await prepareCategoryCorrection(state, {
    recordId: 'work', base: state.history[0], serviceIds: ['s'], reason: 'Corrección del servicio realizado.'
  }, { id: 'admin', roleCode: 'administrator' }, correctServiceCategory)
  for (const record of snapshots(result)) assert.deepEqual(saleFields(record), {})
  assert.deepEqual(saleFields(after.categoryCorrections[0].before), source)
  assert.throws(() => assertCompletedServiceChange(after, { ...after, saleAgentId: 'two' }, { categoryCorrection: true }), { code: 'COMPLETED_SERVICE_LOCKED' })
})

test('el servidor exige un agente activo habilitado y un recurso válido, detecta conflictos y protege informes cerrados', () => {
  const old = installation()
  for (const saleAgentId of ['one', 'inexistente']) {
    const input = structuredClone(old)
    input.history[0].saleAgentId = saleAgentId
    assert.throws(() => normalizeStateForSave(input, old), { statusCode: 400 })
  }
  const inactive = structuredClone(old)
  inactive.employees[1].status = 'Inactivo'
  inactive.history[0].saleAgentId = 'two'
  assert.throws(() => normalizeStateForSave(inactive, old), /agente seleccionado/)
  const invalid = structuredClone(old)
  invalid.history[0].saleResource = 'otro'
  assert.throws(() => normalizeStateForSave(invalid, old), /recurso válido/)
  const conflict = structuredClone(old)
  conflict.history[0].saleResource = 'pignus_prospect'
  snapshots(conflict)[1].saleResource = 'agent_source'
  assert.throws(() => normalizeStateForSave(conflict, old), { statusCode: 409 })
  const completed = { ...source, status: 'Completado' }
  assert.throws(() => assertCompletedServiceChange(completed, { ...completed, saleAgentName: 'Cambio' }), { code: 'COMPLETED_SERVICE_LOCKED' })
})

test('planificar varias jornadas conserva la venta de origen, incluso después de deshabilitar al agente', async () => {
  const { planServiceJourneyOperations } = await import('../src/features/state/application/service-journeys.mjs')
  const { applyStateOperations } = require('../api/_lib/state-operations.cjs')
  const { synchronizeJourneyIdentity } = require('../api/_lib/journey-identity.cjs')
  const base = installation(), input = structuredClone(base)
  Object.assign(input.history[0], source)
  const state = normalizeStateForSave(input, base)
  state.employees[1].canBeSalesAgent = false
  const team = state.agenda.teams[0], record = state.history[0]
  const operations = planServiceJourneyOperations(state, {
    base: record, today: day, teamsForDate: () => [{ ...team, tasks: [] }], createId: () => 'visit-two',
    visits: [{ date: day, time: record.time, teamId: team.teamId, estimatedMinutes: 60 },
      { date: '2099-01-06', time: '14:00', teamId: team.teamId, estimatedMinutes: 60 }]
  })
  const journeys = normalizeStateForSave(applyStateOperations(state, operations), state)
  validateState(journeys, state)
  journeys.history.forEach(visit => assert.deepEqual(saleFields(visit), source))
  const edited = structuredClone(journeys)
  edited.history[0].saleResource = 'agent_source'
  const result = synchronizeJourneyIdentity(normalizeStateForSave(edited, journeys), journeys)
  assert.equal(result.history[1].saleResource, 'agent_source')
  assert.equal(result.agenda.weekly['2099-01-06'].teams[0].tasks[0].saleResource, 'agent_source')
})
