const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { buildSync } = require('esbuild')

let fields, components
test.before(async () => {
  fields = await import('../src/features/agenda/application/planning-permissions.mjs')
  const root = path.resolve(__dirname, '..')
  const contents = `
    export { PermissionsProvider } from './src/presentation/contexts/permissions-context.jsx'
    import React from 'react'
    import ServiceMaterialsSummary from './src/features/services/presentation/ServiceMaterialsSummary.jsx'
    export { ServiceMaterialsSummary }
    import { useLegacyPreparationDetails } from './src/features/services/presentation/LegacyPreparationDetails.jsx'
    export function MaterialsWithArchive({ task }) {
      const legacyDetails = useLegacyPreparationDetails()
      return <ServiceMaterialsSummary materials={task.materials}>{legacyDetails(task)}</ServiceMaterialsSummary>
    }
    export { ServiceExtraFields, CustomerAutocomplete, ServiceConfirmationButton } from './src/features/agenda/presentation/AgendaFields.jsx'
    export { default as ServicePreparationButton } from './src/components/ServicePreparationButton.jsx'
    export { default as InstallationSaleFields, InstallationSaleSummary } from './src/features/services/presentation/InstallationSaleFields.jsx'
    export { TechnicianPortal } from './src/features/technicians/presentation/TechnicianPortal.jsx'
    export { AgendaWorkspaceForm } from './src/features/agenda/presentation/DailyAgenda.jsx'
    export { WeeklyPlanner } from './src/features/agenda/presentation/WeeklyPlanner.jsx'
  `
  const built = buildSync({ stdin: { contents, loader: 'jsx', resolveDir: root }, bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react', 'react-dom'], loader: { '.css': 'empty' }, logLevel: 'silent' })
  const compiled = new Module(path.join(root, 'test-permissions-ui.cjs'), module)
  compiled.paths = module.paths
  compiled._compile(built.outputFiles[0].text, compiled.id)
  components = compiled.exports
})
const noop = () => {}
const allow = (...ids) => id => ids.includes(id)
function user(ids, extra = {}) {
  return { id: 'tech', roleCode: 'user', name: 'Usuario', permissions: { __catalogV2: true, 'budgets.view': false, ...Object.fromEntries(ids.map(id => [id, true])) }, ...extra }
}
const planning = ['weekly.view', 'agenda.view', 'records.read']
function render(name, ids, props, extra) {
  return renderToStaticMarkup(React.createElement(components.PermissionsProvider, { user: user(ids, extra) },
    React.createElement(components[name], props)))
}

test('el editor de ventas conserva al agente histórico y permite elegir el origen independientemente', () => {
  const agents = [{ id: 'z', name: 'Zulema' }, { id: 'a', name: 'Ana' }]
  const record = { saleAgentId: 'former', saleAgentName: 'Clara', saleResource: 'agent_source', service: 'Instalación de alarma' }
  const html = render('InstallationSaleFields', planning, { record, agents, onChange: noop })
  assert.ok(html.indexOf('Ana') < html.indexOf('Zulema'))
  assert.match(html, /value="former"[^>]*selected[^>]*>Clara \(asignado anteriormente\)/)
  assert.match(html, /value="agent_source"[^>]*selected[^>]*>Fuente propia del agente/)
  assert.match(render('InstallationSaleSummary', planning, { record }), /Agente.*Clara.*Recurso.*Fuente propia del agente/)
  for (const component of ['InstallationSaleSummary', 'InstallationSaleFields']) {
    const cameras = { ...record, service: 'Instalación de cámaras' }
    assert.match(render(component, planning, { record: cameras, agents, onChange: noop }), /Agente.*Clara.*Recurso.*Fuente propia del agente/)
    for (const service of ['Reinstalación de alarma', 'Service de alarma', 'Adicional de alarma']) {
      assert.equal(render(component, planning, { record: { ...record, service }, agents, onChange: noop }), '')
    }
  }
  const { saleAgentId, saleAgentName, saleResource } = record
  const patch = { saleAgentId, saleAgentName, saleResource }
  assert.deepEqual(fields.permittedPlanningPatch(patch, { can: allow('planning.edit'), existing: true }), {})
  assert.deepEqual(fields.permittedPlanningPatch(patch, { can: allow('planning.commercial'), existing: true }), patch)
})

test('general editing does not authorize independent notes, account, checklist, financial or confirmation patches', () => {
  const patch = { detail: 'Detalle nuevo', estimatedMinutes: 90, internalNote: 'Privada', internalChecklist: [], customerId: 'other', amount: '200', frozenMonths: 4, awaitingConfirmation: false }
  assert.deepEqual(fields.permittedPlanningPatch(patch, { can: allow('planning.edit'), existing: true }), { detail: 'Detalle nuevo', estimatedMinutes: 90 })
  assert.deepEqual(fields.permittedPlanningPatch(patch, { can: allow('planning.notes'), existing: true }), { internalNote: 'Privada' })
  assert.equal(fields.canSavePlanningFields(allow('planning.notes', 'planning.checklist'), true), false)
  assert.equal(fields.canSavePlanningFields(allow('planning.edit'), true), true)
  assert.equal(fields.canSavePlanningFields(allow('planning.notes'), false), false)
  assert.deepEqual(fields.permittedPlanningPatch({ time: '10:00' }, { can: allow('planning.edit'), existing: true }), {})
  assert.deepEqual(fields.permittedPlanningPatch({ time: '10:00' }, { can: allow('planning.edit', 'planning.reschedule'), existing: true }), { time: '10:00' })
  assert.deepEqual(fields.permittedPlanningPatch({ time: '10:00' }, { can: allow('planning.create'), existing: false }), { time: '10:00' })
  const training = { client: 'Capacitación cerco', address: 'Centro', phone: '123' }
  assert.deepEqual(fields.permittedPlanningPatch(training, { can: allow('planning.edit'), existing: true, action: 'planning.training' }), training)
  assert.deepEqual(fields.permittedPlanningPatch(training, { can: allow('planning.notes'), existing: true, action: 'planning.training' }), {})
})

test('reservations and creating customers do not grant broader editing or arbitrary linking', () => {
  const patch = { client: 'Reserva', customerId: '', subscriberReservation: true, amount: '500', detail: 'Otro detalle' }
  assert.deepEqual(fields.permittedPlanningPatch(patch, { can: allow('planning.reservation.create'), existing: true, action: 'planning.reservation.create' }),
    { client: 'Reserva', customerId: '', subscriberReservation: true })
  assert.deepEqual(fields.permittedPlanningPatch({ customerId: 'other' }, { can: allow('customers.create'), existing: true, action: 'customers.create' }), {})
  assert.deepEqual(fields.permittedPlanningPatch({ customerId: 'pig' }, { can: allow('planning.linkAccount'), existing: true, task: { subscriberReservation: true } }), {})
})

test('copying omits contact and financial fields without mutating the service', () => {
  const record = { id: 'r', client: 'Cliente', detail: 'Trabajo', address: 'Privada', phone: '123', amount: '500', paymentMethod: 'Efectivo', monthlyFee: '100', formEmail: 'private@test' }
  assert.deepEqual(fields.serviceCopyRecord(record, allow('planning.copy')), { id: 'r', client: 'Cliente', detail: 'Trabajo' })
  assert.equal(record.amount, '500')
  assert.equal(fields.serviceCopyRecord(record, allow('records.contact')).phone, '123')
})

test('ready and confirmation controls require their independent permissions, including configurable operator roles', () => {
  const record = { id: 'r', status: 'Pendiente', client: 'Cliente', technicianIds: ['tech'] }
  assert.equal(render('ServicePreparationButton', planning, { record }), '')
  assert.match(render('ServicePreparationButton', [...planning, 'planning.ready'], { record }, { roleCode: 'operator' }), /service-preparation-button/)
  assert.equal(render('ServiceConfirmationButton', planning, { task: record, day: '2099-01-05', onDraftChange: noop }), '')
  assert.match(render('ServiceConfirmationButton', [...planning, 'planning.confirm'], { task: record, day: '2099-01-05', onDraftChange: noop }), /Servicio a confirmar/)
  assert.equal(render('ServicePreparationButton', [...planning, 'planning.ready', 'scope.services.write.assigned'], { record: { ...record, technicianIds: ['other'] } }), '')
})

test('los registros de preparación anteriores se consultan solo dentro de materiales con acceso operativo', () => {
  const task = { internalNote: 'Preparación', internalChecklist: [{ id: 'check', text: 'Cable', completed: false }] }
  for (const permissions of [planning, [...planning, 'planning.checklist', 'planning.notes']]) {
    const markup = render('MaterialsWithArchive', permissions, { task })
    assert.match(markup, /Materiales del servicio[\s\S]*Preparación[\s\S]*Cable[\s\S]*Pendiente/)
    assert.doesNotMatch(markup, /<input|<textarea|Crear checklist/)
  }
  assert.equal(render('MaterialsWithArchive', planning, { task: {} }), '')
  assert.equal(render('MaterialsWithArchive', ['technical.view', 'records.read'], { task }), '')
  assert.equal(render('MaterialsWithArchive', planning, { task }, { roleCode: 'technician' }), '')
})

test('commercial fields require financial read', () => {
  const commercial = render('ServiceExtraFields', [...planning, 'planning.edit'], { task: { amount: '999', paymentMethod: 'Efectivo' }, service: { name: 'Servicio técnico' }, onChange: noop })
  assert.doesNotMatch(commercial, /999|Forma de pago|Abono mensual/)
})

test('technical completion is independent of start, cancellation and rescheduling permissions', () => {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' })
  const record = { id: 'r', date: today, time: '00:00', status: 'Pendiente', client: 'Cliente', service: 'Servicio técnico', technicianIds: ['tech'], startedAt: '2020-01-01T12:00:00Z', detail: 'Trabajo', paymentMethod: 'Efectivo', amount: '12345' }
  record.materials = [
    { productId: 'cable', model: 'C-10', name: 'Cable de alarma', quantity: 3, stockQuantity: 1 },
    { productId: 'sensor', model: 'S-10', name: 'Detector', quantity: 1, delivered: false }
  ]
  record.internalNote = 'Anotación administrativa privada'
  const ids = ['technical.view', 'records.read', 'technical.complete']
  const markup = render('TechnicianPortal', ids, { user: user(ids), history: [record], setHistory: noop, logout: noop })
  assert.match(markup, /Marcar completado/)
  assert.match(markup, /Materiales para llevar/)
  assert.match(markup, /class="service-material-thumbnail"/)
  assert.match(markup, /Cable de alarma<\/strong><small>C-10<\/small><\/div><span>3(?:<!-- -->)? (?:<!-- -->)?unidades/)
  assert.match(markup, /Detector<\/strong><small>S-10<\/small><\/div><span>1(?:<!-- -->)? (?:<!-- -->)?unidad/)
  assert.doesNotMatch(markup, /En stock|Stock sin verificar|Por pedir|Pedido al proveedor|Consultando pedidos/)
  assert.doesNotMatch(markup, /Anotación administrativa privada/)
  assert.doesNotMatch(markup, /Solicitar reprogramación|Informar cancelación|Ver historial del cliente/)
  const withoutReport = render('TechnicianPortal', ['technical.view', 'records.read', 'technical.start'], { user: user(ids), history: [record], setHistory: noop, logout: noop })
  assert.doesNotMatch(withoutReport, /Marcar completado|Solicitar reprogramación|Informar cancelación/)
  assert.doesNotMatch(markup, /Forma de pago/)
  const financial = render('TechnicianPortal', [...ids, 'records.financial'], { user: user(ids), history: [record], setHistory: noop, logout: noop })
  assert.match(financial, /Forma de pago/)
  assert.match(financial, /12.345/)
})

test('el servicio muestra el número del pedido y solo indica las unidades que todavía faltan pedir', () => {
  const material = { productId: 'camera', name: 'Cámara', model: 'CAM-1', quantity: 3, stockQuantity: 1 }
  const materialOrders = { materials: new Map([['camera', { quantity: 2, stock: 1, numbers: ['IR-751'] }]]) }
  const complete = render('ServiceMaterialsSummary', planning, { materials: [material], materialOrders })
  assert.match(complete, /Pedido al proveedor · IR-751/)
  assert.doesNotMatch(complete, /Por pedir/)
  const partial = render('ServiceMaterialsSummary', planning, { materials: [{ ...material, quantity: 4 }], materialOrders })
  assert.match(partial, /Pedido al proveedor · IR-751/)
  assert.match(partial, /Por pedir: 1/)
})

test('la campana de Mis servicios solo cuenta pendientes asignados al técnico de la sesión', t => {
  const browser = { window: globalThis.window, location: globalThis.location }
  Object.assign(globalThis, { window: { isSecureContext: false }, location: { href: 'https://agenda.example.test/' } })
  t.after(() => Object.assign(globalThis, browser))
  const ids = ['technical.view', 'records.read', 'technical.complete']
  const actor = user(ids, { roleCode: 'technician' })
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' })
  const service = { id: 'own', date, time: '09:00', service: 'Service', status: 'Pendiente', technicianIds: [actor.id] }
  const other = { ...service, id: 'other', date: '2026-01-01', technicianIds: ['otra-persona'] }
  const portal = history => render('TechnicianPortal', ids, {
    user: actor, history, setHistory: noop, logout: noop, agendaNoticeState: { enabled: true, items: [] }
  }, { roleCode: 'technician' })
  assert.match(portal([service, other]), /Notificaciones: 1 aviso activo"/)
  assert.match(portal([{ ...service, technicalStatus: 'Completado' }, other]), /Notificaciones: 0 avisos activos"/)
})
