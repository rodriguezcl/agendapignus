const test = require('node:test')
const assert = require('node:assert/strict')
const { continueWork } = require('../api/_lib/work-continuation.cjs')
const { workGroups, selection } = require('../shared/work-continuation.cjs')
const { validateServiceJourneys, assertJourneyReport } = require('../api/_lib/service-journeys.cjs')
const admin = { id: 'admin', roleCode: 'administrator', name: 'Administración' }

function fixture() {
  const service = { id: 'cam', name: 'Instalación de cámaras' }
  const history = ['01', '02', '03', '04', '07', '10'].map((day, i) => ({
    id: 'v' + i, sourceTaskId: 't' + i, customerId: 'lucas', clientAccount: 'CLI-0190', client: 'CLI-0190 Lucas Flores',
    serviceId: service.id, service: service.name, status: i < 3 ? 'Avance registrado' : 'Completado',
    date: '2026-12-' + day, time: '09:00', estimatedMinutes: 60, teamId: 'team', team: 'Equipo 1',
    technicians: ['Técnico'], technicianIds: ['tech'], technicalObservation: 'Informe ' + i,
    ...(i < 4 && { serviceJourney: { id: 'v0', index: i + 1, total: 4 } })
  }))
  Object.assign(history[0], { amount: '250000', saleAgentId: 'agent', saleAgentName: 'Agente' })
  const team = { teamId: 'team', label: 'Equipo 1', memberIds: ['tech'], members: ['Técnico'] }
  const weekly = Object.fromEntries(history.map(row => [row.date, { teams: [{ ...team, tasks: [{ ...row, historyId: row.id, taskId: row.sourceTaskId }] }] }]))
  return { history, services: [service], customers: [], employees: [], agenda: { weekly, date: history[5].date, teams: weekly[history[5].date].teams } }
}

function link(state) {
  const groups = workGroups(state.history)
  return { action: 'link', original: selection(groups.find(g => g.root.id === 'v0')),
    additions: groups.filter(g => g.root.id !== 'v0').map(selection) }
}

test('agrupa un plan de cuatro jornadas y dos visitas históricas, preserva informes y cuenta el cierre una vez', async () => {
  const initial = fixture()
  const { state } = await continueWork(initial, link(initial), admin)
  assert.deepEqual(state.history.map(row => row.serviceJourney.index), [1,2,3,4,5,6])
  assert.deepEqual(state.history.map(row => row.technicalObservation), initial.history.map(row => row.technicalObservation))
  assert.equal(state.history.filter(row => row.status === 'Completado').length, 1)
  assert.equal(state.agenda.teams[0].tasks[0].serviceJourney.index, 6)
  assert.equal(state.agenda.weekly['2026-12-07'].teams[0].tasks[0].status, 'Avance registrado')
  assert.doesNotThrow(() => validateServiceJourneys(state, state))
  assert.throws(() => validateServiceJourneys(state, initial))
  const { installationsByAgent } = await import('../src/domain/dashboard/installations-by-agent.mjs')
  const report = installationsByAgent(state.history, state.services, '2026-12', '2026-12-31', { includeBilling: true })
  assert.equal(report.total, 1)
  assert.equal(report.agents[0].name, 'Agente')
  assert.equal(report.agents[0].billedCents, 25000000)
})

test('rechaza una selección desactualizada, otra cuenta, una cobranza independiente o un rol sin permiso', async () => {
  for (const change of [s => { s.history[4].status = 'Pendiente' }, s => { s.history[4].customerId = 'otro' },
    s => { s.history[4].amount = 1200 }]) {
    const initial = fixture(), command = link(initial)
    change(initial)
    await assert.rejects(continueWork(initial, command, admin))
    assert.equal(initial.history[4].serviceJourney, undefined)
  }
  const initial = fixture()
  await assert.rejects(continueWork(initial, link(initial), { id: 'tech', roleCode: 'technician' }), { statusCode: 403 })
})

test('conserva la cobranza confirmada del original y los datos comerciales históricos de una visita sin cargo', async () => {
  const initial = fixture()
  initial.history = [initial.history[0], initial.history[5]]
  const root = initial.history[0]
  delete root.serviceJourney
  Object.assign(root, { status: 'Completado', paymentMethod: 'Transferencia', collection: { status: 'confirmed' } })
  const { state } = await continueWork(initial, link(initial), admin)
  assert.deepEqual(state.history[0].collection, root.collection)
  assert.equal(state.history[1].amount, undefined)
  const { collectionRecords } = await import('../src/domain/collections/collections.mjs')
  assert.equal(collectionRecords(state.history).length, 1)
  require('../api/_lib/completed-service-policy.cjs').assertCompletedServices(state, state)
})

test('agenda una continuación de un trabajo cerrado y admite reintentar sin duplicar la reserva', async () => {
  const initial = fixture(), date = '2099-01-06'
  initial.agenda.weekly[date] = { teams: [{ teamId: 'team', label: 'Equipo 1', members: ['Técnico'], memberIds: ['tech'], tasks: [] }] }
  const command = { action: 'schedule', original: selection(workGroups(initial.history).find(g => g.root.id === 'v0')),
    visit: { date, time: '10:00', teamId: 'team', estimatedMinutes: 60, taskId: 'new-task-123', detail: 'Terminar el cableado' } }
  const { state } = await continueWork(initial, command, admin)
  const last = state.history.at(-1)
  assert.equal(last.serviceJourney.index, 5)
  assert.equal(last.status, 'Pendiente')
  assert.equal(last.technicalObservation, undefined)
  assert.equal(last.saleAgentName, 'Agente')
  assert.equal(state.history[3].status, 'Avance registrado')
  assert.doesNotThrow(() => assertJourneyReport(last, 'Completado', state.history))
  assert.equal((await continueWork(state, command, admin)).changed.length, 0)
  await assert.rejects(continueWork(initial, command, admin, [{ date }]), /operativa/)
  initial.agenda.weekly[date].teams[0].tasks.push({ service: 'Otro', time: '10:15', estimatedMinutes: 30 })
  await assert.rejects(continueWork(initial, command, admin), /disponible/)
})
