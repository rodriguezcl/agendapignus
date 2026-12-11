const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const types = [
  { id: 'alarm', name: 'Instalación de alarma' },
  { id: 'cameras', name: 'Instalación de cámaras' },
  { id: 'repair', name: 'Service de alarma' }
]
const [alarm, cameras, repair] = types
const today = '2026-12-31'
const record = (id, values = {}) => ({
  id, client: 'Cliente ' + id, date: '2026-12-07', status: 'Completado',
  serviceId: alarm.id, service: alarm.name, ...values
})

test('agrupa por agente y recurso y cuenta una instalación combinada una sola vez', async () => {
  const { installationsByAgent } = await import('../src/domain/dashboard/installations-by-agent.mjs')
  const history = [
    record('mixto', { serviceTypes: [alarm, repair, cameras], saleAgentId: 2, saleAgentName: 'Ana Nueva', saleResource: 'agent_source', date: '2026-12-09' }),
    record('cámaras', { serviceId: 'cameras', saleAgentId: '2', saleAgentName: 'Ana Anterior', saleResource: 'pignus_prospect' }),
    record('sin-agente', { installationZone: 'no-monitoreada' }),
    record('pendiente', { status: 'Pendiente' }),
    record('reserva', { subscriberReservation: true }),
    record('reparación', { serviceId: repair.id, service: repair.name })
  ]
  const report = installationsByAgent(history, types, '2026-12', today)
  assert.equal(report.total, 3)
  assert.deepEqual(report.agents.map(agent => [agent.name, agent.rows.length]), [['Ana Nueva', 2], ['Sin agente', 1]])
  assert.deepEqual(report.agents[0].types, [[cameras.name, 2], [alarm.name, 1]])
  assert.deepEqual(report.agents[0].resources, [['Fuente propia del agente', 1], ['Prospecto de Pignus', 1]])
  assert.deepEqual(report.agents[1].resources, [['Sin informar', 1]])
  assert.deepEqual(report.agents[0].rows.map(row => row.location), ['Residencial', 'No aplica'])
  assert.equal(report.agents[1].rows[0].location, 'Residencial')
})

test('la ubicación usa la zona de la instalación de alarma y recupera el dato de jornadas anteriores', async () => {
  const { installationsByAgent } = await import('../src/domain/dashboard/installations-by-agent.mjs')
  const history = [
    record('docta', { installationZone: 'docta', address: 'Nobu Town' }),
    record('nobu', { address: 'Nobu Town' }),
    record('camaras-solamente', { serviceId: cameras.id, service: cameras.name, installationZone: 'docta' }),
    record('inicio', { installationZone: 'nobu-town', status: 'Avance registrado', serviceJourney: { id: 'inicio', index: 1, total: 2 } }),
    record('cierre', { serviceTypes: [alarm, cameras], serviceJourney: { id: 'inicio', index: 2, total: 2 } })
  ]
  const { agents: [group] } = installationsByAgent(history, types, '2026-12', today)
  assert.deepEqual(Object.fromEntries(group.rows.map(({ id, location }) => [id, location])),
    { docta: 'Docta', nobu: 'Nobu Town', 'camaras-solamente': 'No aplica', cierre: 'Nobu Town' })
})

test('usa una jornada final vigente y el mes de cierre en Buenos Aires', async () => {
  const { installationsByAgent } = await import('../src/domain/dashboard/installations-by-agent.mjs')
  const journey = (id, index, values = {}) => record(id + index, {
    serviceJourney: { id, index, total: 3 }, ...values
  })
  const history = [
    journey('finalizada', 1, { status: 'Completado', date: '2026-11-25' }),
    journey('finalizada', 2, { date: '2026-11-29', journeyClosedAt: '2026-12-01T04:00:00Z' }),
    journey('finalizada', 3, { status: 'Cancelado' }),
    journey('vigente', 1),
    journey('vigente', 2, { status: 'Pendiente' }),
    journey('vigente', 3, { status: 'Cancelado' }),
    journey('proyectada', 2, { journeyActiveIndexes: [1, 2, 3] }),
    record('cierre-noviembre', { completedAt: '2026-12-01T01:00:00Z' })
  ]
  assert.deepEqual(installationsByAgent(history, types, '2026-12', today).agents[0].rows.map(row => row.id), ['finalizada2'])
  assert.deepEqual(installationsByAgent(history, types, '2026-11', today).agents[0].rows.map(row => row.id), ['cierre-noviembre'])
})

test('suma montos por agente, incluye pendientes de cobro y cuenta el importe de varias jornadas una sola vez', async () => {
  const { installationsByAgent } = await import('../src/domain/dashboard/installations-by-agent.mjs')
  const agent = { saleAgentId: 'a', saleAgentName: 'Ana' }
  const mixed = { ...agent, serviceTypes: [alarm, repair], amount: '650000' }
  const history = [
    record('a1', { ...agent, amount: '2000000', paymentMethod: 'Transferencia' }),
    record('multi', { ...agent, amount: '2000000', status: 'Avance registrado', serviceJourney: { id: 'multi', index: 1, total: 2 } }),
    record('cierre', { ...agent, amount: '0', serviceJourney: { id: 'multi', index: 2, total: 2 } }),
    record('repartido', { ...mixed, serviceCharges: [{ id: 'alarm', amount: '600000' }, { id: 'repair', amount: '50000' }] }),
    record('sin-repartir', mixed),
    record('revisar', { ...agent, amount: '1000', collectionReview: {} }),
    record('sin-cargo', { paymentMethod: 'No aplica' })
  ]
  const { agents: [ana, unassigned] } = installationsByAgent(history, types, '2026-12', today, { includeBilling: true })
  assert.equal(ana.billedCents, 460000000)
  assert.equal(ana.rows.find(row => row.id === 'cierre').billedCents, 200000000)
  assert.equal(ana.missingAmountCount, 2)
  assert.equal(unassigned.billedCents, 0)
  const { agents: [withoutBilling] } = installationsByAgent(history, types, '2026-12', today)
  assert.equal('billedCents' in withoutBilling, false)
  assert.equal('billedCents' in withoutBilling.rows[0], false)
})

test('el cuadro muestra la cantidad, el detalle y la facturación cuando corresponde', async () => {
  const { installationsByAgent } = await import('../src/domain/dashboard/installations-by-agent.mjs')
  const result = await require('esbuild').build({
    entryPoints: [path.join(__dirname, '../src/features/dashboard/presentation/InstallationsByAgent.jsx')],
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react'], loader: { '.css': 'empty' }
  })
  const bundle = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, bundle, bundle.exports)
  const model = installationsByAgent([record('de prueba', { amount: '2000000' })], types, '2026-12', today, { includeBilling: true })
  const props = { model, periodLabel: 'diciembre de 2026' }
  const html = renderToStaticMarkup(React.createElement(bundle.exports.default, props))
  assert.match(html, /<details><summary><span>Sin agente<\/span>.*<strong>1 instalación<\/strong>/)
  assert.match(html, /Por tipo de servicio.*Instalación de alarma.*Por recurso.*Sin informar.*Fecha de cierre.*Cliente de prueba/)
  assert.match(html, /Tipo de instalación<\/th><th scope="col">Ubicación<\/th>.*<td>Residencial<\/td>/)
  assert.doesNotMatch(html, /Facturación|2\.000\.000/)
  const withBilling = renderToStaticMarkup(React.createElement(bundle.exports.default, { ...props, showBilling: true, onExport() {} }))
  assert.match(withBilling, /2\.000\.000,00 facturados.*Facturación.*Cliente de prueba.*2\.000\.000,00/)
  assert.match(withBilling, /Descargar instalaciones por agente en Excel/)
  assert.match(withBilling, /Descargar instalaciones por agente en PDF/)
  assert.doesNotMatch(html, /Editar datos comerciales/)

  const withActions = installationsByAgent([
    record('editable'), record('fuera de alcance'),
    record('asignada', { saleAgentId: 'ana', saleAgentName: 'Ana' }),
    record('asignada fuera de alcance', { saleAgentId: 'ana', saleAgentName: 'Ana' })
  ], types, '2026-12', today)
  const editable = renderToStaticMarkup(React.createElement(bundle.exports.default, {
    ...props, model: withActions, canEdit: id => ['editable', 'asignada'].includes(id), onEdit() {}
  }))
  assert.match(editable, /Acciones/)
  assert.match(editable, /aria-label="Editar datos comerciales de Cliente editable"/)
  assert.match(editable, /aria-label="Editar datos comerciales de Cliente asignada"/)
  assert.doesNotMatch(editable, /Editar datos comerciales de Cliente (fuera de alcance|asignada fuera de alcance)/)
})
