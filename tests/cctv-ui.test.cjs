const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path'), Module = require('node:module')
const React = require('react'), { renderToStaticMarkup } = require('react-dom/server')
const { parseDocument } = require('htmlparser2')
let ui
test.before(() => {
  const root = path.resolve(__dirname, '..')
  const bundled = require('esbuild').buildSync({
    stdin: { contents: `export * from './src/features/cctv/presentation/CctvServices.jsx';
      export { default as CctvServices } from './src/features/cctv/presentation/CctvServices.jsx';
      export { NewTicket } from './src/features/tickets/Tickets.jsx';
      export { PermissionsProvider } from './src/presentation/contexts/permissions-context.jsx';`, resolveDir: root },
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react', 'react-dom'], loader: { '.css': 'empty' }, logLevel: 'silent'
  })
  const compiled = new Module(path.join(root, 'cctv-ui-render.cjs'), module)
  compiled.paths = module.paths; compiled._compile(bundled.outputFiles[0].text, compiled.id); ui = compiled.exports
})
const author = { id: 'supervisor', name: 'Supervisión CCTV' }, admin = { id: 'admin', name: 'Administración' }
const fixture = (edit = true, download = true) => ({ customer: { customerId: 'customer-1', account: 'CLI-1', name: 'Cuenta Norte', address: 'Av. Central 12', cctvRequirement: 'Requiere llave de ingreso' }, capabilities: { edit, download }, dossier: {
  version: 3, updatedAt: '2026-11-25T15:00:00Z',
  news: [{ id: 'news-1', title: 'Informe de cámaras', body: 'Cámara norte revisada', at: '2026-11-25T15:00:00Z', author, file: { id: 'pdf-1', fileName: 'informe.pdf', mimeType: 'application/pdf' } }],
  maintenance: { observation: 'Revisar árbol del ingreso', nextDate: '2026-12-10', author, at: '2026-11-25T15:00:00Z' },
  plans: [{ id: 'plan-1', version: 1, title: 'Sector norte', notes: 'Ubicación de cámaras', author, at: '2026-11-25T15:00:00Z', file: { id: 'plan-file', fileName: 'plano.pdf' } }],
  improvements: [{ id: 'improve-1', title: 'Cambiar soporte', description: 'Soporte del ingreso', priority: 'Alta', completed: true, author, at: '2026-11-25T12:00:00Z', completedBy: admin, completedAt: '2026-11-25T15:00:00Z' }], equipment: [],
  activity: [{ id: 'activity-1', action: 'addNews', summary: 'Informe incorporado', at: '2026-11-25T15:00:00Z', author }, { id: 'activity-2', action: 'saveMaintenance', at: '2026-11-25T15:01:00Z', author: admin, details: { before: { observation: 'Revisión pendiente' }, after: { observation: 'Poda coordinada', nextDate: '2026-12-10' } } }]
} })
function nodes(node, predicate) { return [...(predicate(node) ? [node] : []), ...(node.children || []).flatMap(child => nodes(child, predicate))] }
function render(tab, data = fixture()) { const html = renderToStaticMarkup(React.createElement(ui.CctvCustomerDetail, { customerId: 'customer-1', initialData: data, initialTab: tab })); return { html, document: parseDocument(html) } }

test('la ficha muestra la solapa de tickets, el requerimiento y una trazabilidad distinta por autor', () => {
  const { html, document } = render('general')
  assert.equal(nodes(document, node => node.attribs?.role === 'tab').length, 6)
  assert.match(render('tickets').html, /Cargando tickets de la cuenta/)
  assert.match(html, /Requiere llave de ingreso/)
  assert.match(html, /Supervisión CCTV/)
  assert.match(html, /Administración/)
  assert.match(html, /Revisión pendiente/)
  assert.match(html, /Poda coordinada/)
  const entries = nodes(document, node => node.name === 'article' && node.attribs?.class?.includes('cctv-entry'))
  assert.equal(new Set(entries.map(node => node.attribs.style)).size, 2)
})

test('cada solapa describe su contenido al seleccionarla, también en una ficha de consulta', () => {
  const topics = {
    general: /dirección.*contacto/, news: /informes en PDF/, maintenance: /poda y mantenimiento/,
    plans: /cantidad de cámaras.*marca y modelo.*imagen o PDF/i, improvements: /prioridad/, tickets: /reclamos y solicitudes/
  }
  for (const [tab, topic] of Object.entries(topics)) {
    const { document } = render(tab, fixture(false, true))
    const [panel] = nodes(document, node => node.attribs?.role === 'tabpanel')
    const descriptions = nodes(document, node => node.attribs?.class === 'cctv-tab-description')
    assert.equal(descriptions.length, 1, tab)
    assert.equal(panel.attribs['aria-describedby'], descriptions[0].attribs.id, tab)
    assert.match(descriptions[0].children[0].data, topic, tab)
  }
})

test('ambos accesos muestran una sola ficha con cantidad de cámaras, adjunto y un único guardado', () => {
  for (const entry of ['plans', 'equipment']) {
    const { document } = render(entry)
    const [panel] = nodes(document, node => node.attribs?.role === 'tabpanel')
    const active = nodes(document, node => node.attribs?.role === 'tab' && node.attribs['aria-selected'] === 'true')
    assert.equal(active.length, 1)
    assert.equal(active[0].children[0].data, 'Ficha técnica y planimetría')
    assert.equal(active[0].attribs['aria-controls'], panel.attribs.id)
    const forms = nodes(panel, node => node.name === 'form')
    assert.equal(forms.length, 1)
    const inputs = nodes(forms[0], node => node.name === 'input')
    assert.deepEqual(inputs.slice(0, 2).map(node => node.attribs.type), ['number', 'file'])
    assert.equal(inputs[1].attribs.accept, '.pdf,.jpg,.jpeg,.png,.webp')
    assert.ok(Object.hasOwn(inputs[1].attribs, 'multiple'))
    const submits = nodes(forms[0], node => node.name === 'button' && node.attribs.type !== 'button')
    assert.equal(submits.length, 1)
    assert.ok(submits[0].children.some(child => child.data === 'Guardar ficha técnica'))
    assert.equal(nodes(panel, node => node.attribs?.class === 'cctv-technical-section').length, 1)
  }
})

test('las revisiones se agrupan debajo del plano vigente sin mezclar planos independientes', () => {
  const data = fixture(false, true)
  const first = data.dossier.plans[0]
  data.dossier.plans.push(
    { ...first, id: 'independent', title: 'Otro sector', file: { id: 'otro', fileName: 'otro.pdf' } },
    { ...first, id: 'revision', seriesId: first.id, previousId: first.id, version: 2, file: { id: 'nuevo', fileName: 'nuevo.pdf' } }
  )
  const { document, html } = render('plans', data)
  assert.match(html, /Planos guardados \(2\)/)
  const groups = nodes(document, node => node.attribs?.class === 'cctv-plan-series')
  assert.equal(groups.length, 2)
  assert.deepEqual(nodes(groups[1], n => n.name === 'a').map(n => n.attribs.download), ['nuevo.pdf', 'plano.pdf'])
  assert.equal(nodes(groups[0], n => n.name === 'details').length, 0)
  assert.equal(nodes(groups[1], n => n.name === 'details').length, 1)
})

test('la consulta de novedades permite descargar sin mostrar opciones de edición', () => {
  const { html, document } = render('news', fixture(false, true))
  assert.equal(nodes(document, node => node.name === 'form').length, 0)
  assert.equal(nodes(document, node => node.name === 'input' && node.attribs?.type === 'file').length, 0)
  assert.match(html, /informe\.pdf/)
  const link = nodes(document, node => node.name === 'a')[0]
  assert.equal(link.attribs.href, '/api/cctv/attachments?customerId=customer-1&attachmentId=pdf-1')
  assert.match(html, /Buscar novedad/)
  assert.match(html, /Desde/)
  assert.match(html, /Hasta/)
  assert.equal(nodes(render('news', fixture(false, false)).document, node => node.name === 'a').length, 0)
})

test('la solapa permite iniciar un ticket sólo con permiso de alta', () => {
  const detail = React.createElement(ui.CctvCustomerDetail, {
    customerId: 'customer-1', initialData: fixture(), initialTab: 'tickets'
  })
  for (const allowed of [true, false]) {
    const user = { id: 'user', roleCode: 'custom', permissions: { __catalogV2: true, 'tickets.view': true, 'tickets.create': allowed } }
    const html = renderToStaticMarkup(React.createElement(ui.PermissionsProvider, { user }, detail))
    assert.match(html, /Cargando tickets de la cuenta/)
    assert.equal(html.includes('Nuevo ticket'), allowed)
  }
})

test('el alta desde la ficha conserva la cuenta visible y el alta general permite elegir otra', () => {
  const customer = { id: 'customer-1', name: 'Cuenta Norte', account: 'CLI-1', address: 'Av. Central 12' }
  const metadata = { config: { categories: [
    { id: 'cameras', name: 'Revisión de cámaras', customerPolicy: 'required' },
    { id: 'internal', name: 'Trámite sin cuenta', customerPolicy: 'none' }
  ] } }
  const form = props => renderToStaticMarkup(React.createElement(ui.NewTicket, { metadata, ...props }))
  const fixed = form({ fixedCustomer: customer })
  assert.match(fixed, /CLI-1 Cuenta Norte/)
  assert.match(fixed, /Av\. Central 12/)
  assert.match(fixed, /Revisión de cámaras/)
  assert.doesNotMatch(fixed, /Cambiar cuenta|type="search"|Trámite sin cuenta/)
  const ordinary = form({ initial: { customerId: customer.id, customer } })
  assert.match(ordinary, /Cambiar cuenta/)
  assert.match(ordinary, /name="ticket-scope"/)
  assert.match(ordinary, /Trámite sin cuenta/)
})

test('una mejora realizada conserva la propuesta, el autor y la fecha de realización', () => {
  const { html, document } = render('improvements', fixture(false, true))
  assert.match(html, /role="tab"[^>]*>Mejoras propuestas<\/button>/)
  assert.match(html, /<h3>Mejoras propuestas<\/h3>/)
  assert.equal(nodes(document, node => node.name === 's').length, 1)
  const checkbox = nodes(document, node => node.name === 'input' && node.attribs?.type === 'checkbox')[0]
  assert.ok(Object.hasOwn(checkbox.attribs, 'checked'))
  assert.ok(Object.hasOwn(checkbox.attribs, 'disabled'))
  assert.match(html, /Realizada por Administración/)
  assert.match(html, /25\/11\/26, 12:00/)
})

test('los formularios mantienen los datos actuales y los planos anteriores quedan descargables', () => {
  const { document } = render('maintenance')
  assert.equal(nodes(document, node => node.name === 'textarea').length, 1)
  assert.equal(nodes(document, node => node.name === 'input' && node.attribs?.type === 'date')[0].attribs.value, '2026-12-10')
  for (const download of [true, false]) {
    const data = fixture(false, download)
    data.dossier.equipment = [{ id: 'cam-1', category: 'cctv', kind: 'ip_camera', model: 'Cámara del portón', quantity: 1 }]
    const readonly = render('plans', data)
    assert.match(readonly.html, /Cámara del portón/)
    assert.match(readonly.html, /Sector norte/)
    assert.match(readonly.html, /Versión 1/)
    assert.equal(readonly.html.includes('attachmentId=plan-file'), download)
    assert.equal(nodes(readonly.document, node => node.name === 'form').length, 0)
  }
})

test('mantenimiento admite PDF y muestra cada informe en el historial con el permiso de descarga', () => {
  const data = fixture()
  const report = { id: 'maintenance-report', fileName: 'poda.pdf', mimeType: 'application/pdf' }
  data.dossier.activity[1].details.after.file = report
  const editable = render('maintenance', data)
  assert.match(editable.html, /Informe PDF \(opcional\)/)
  assert.equal(nodes(editable.document, node => node.attribs?.type === 'file')[0].attribs.accept, '.pdf')
  assert.match(editable.html, /attachmentId=maintenance-report/)

  data.capabilities = { edit: false, download: true }
  data.dossier.maintenance.file = { ...report, id: 'latest-report', fileName: 'revisión.pdf' }
  const readonly = render('maintenance', data)
  assert.doesNotMatch(readonly.html, /type="file"/)
  assert.match(readonly.html, /attachmentId=latest-report/)
  assert.match(readonly.html, /attachmentId=maintenance-report/)

  data.capabilities.download = false
  const restricted = render('maintenance', data)
  assert.match(restricted.html, /poda\.pdf/)
  assert.doesNotMatch(restricted.html, /attachmentId=/)
})

test('las búsquedas ignoran acentos y las fechas de novedades respetan Buenos Aires', () => {
  const customers = [{ customerId: '1', account: 'CLI-1', name: 'Córdoba Norte', address: 'Central 12', pendingImprovements: 2 }, { customerId: '2', account: 'PIG-2', name: 'Sur', pendingImprovements: 0 }]
  assert.equal(ui.filterCctvCustomers(customers, 'cordoba')[0].customerId, '1')
  assert.equal(ui.filterCctvCustomers(customers, '', true).length, 1)
  const news = [{ id: 'early', title: 'Cámara', body: 'Ingreso', at: '2026-11-26T01:00:00Z', file: { fileName: 'norte.pdf' } }, { id: 'late', title: 'Otro', at: '2026-11-26T15:00:00Z' }]
  assert.deepEqual(ui.filterCctvNews(news, { search: 'norte.pdf', from: '2026-11-25', to: '2026-11-25' }).map(item => item.id), ['early'])
  assert.deepEqual(ui.filterCctvNews(news).map(item => item.id), ['late', 'early'])
})

test('la ficha permite adjuntar versiones externas y consultar los esquemas anteriores', () => {
  const data = fixture()
  data.dossier.plans[0].drawing = { width: 1000, height: 650, elements: [{ id: 'cam', type: 'camera', x: 5, y: 20 }] }
  data.dossier.cameraCount = 0
  const { html, document } = render('plans', data)
  assert.match(html, /Ver esquema/)
  assert.doesNotMatch(html, /Herramientas del plano|Usar como base/)
  assert.equal(nodes(document, n => n.attribs?.type === 'file')[0].attribs.accept, '.pdf,.jpg,.jpeg,.png,.webp')
  assert.equal(nodes(document, n => n.attribs?.type === 'number')[0].attribs.value, '0')
  const readonly = render('plans', { ...data, capabilities: { edit: false, download: false } })
  assert.match(readonly.html, /Ver esquema/)
  assert.doesNotMatch(readonly.html, /type="file"|Guardar ficha técnica/)
})

test('el listado distingue cero cámaras, una cantidad registrada y una cuenta sin informar', () => {
  const customers = [0, 8, null].map((cameraCount, id) => ({ customerId: String(id), cameraCount, equipmentCount: 12 }))
  const html = renderToStaticMarkup(React.createElement(ui.CctvServices, { initialCustomers: customers, embedded: true }))
  const cells = nodes(parseDocument(html), node => node.attribs?.['data-label'] === 'Cámaras')
  assert.deepEqual(cells.map(cell => cell.children[0].data), ['0', '8', 'Sin informar'])
})

test('La ficha técnica muestra el mismo código y nombre completo que Productos', async () => {
  const { productName } = await import('../src/features/products/domain/product-name.mjs')
  const { baseProducts } = require('../shared/product-catalog.cjs')
  const product = baseProducts.find(item => item.brand === 'Hikvision' && item.model === 'DS-7632NI-K2')
  const data = fixture()
  const item = { id: 'grabador-1', category: product.category, kind: product.kind, label: 'Grabador de portería', brand: product.brand, model: product.model, location: 'Sala norte', quantity: 2 }
  data.dossier.equipment = [item]
  const choiceText = (form, id) => {
    const [option] = nodes(form, node => node.name === 'option' && node.attribs.value === id)
    assert.ok(option, id)
    return option.children.map(child => child.data).join('')
  }
  const expected = product.model + ' · ' + productName(product)
  const editorForms = () => nodes(render('plans', data).document, node => node.name === 'form')
  const [inventory] = editorForms()
  assert.equal(choiceText(inventory, product.id), expected)
  item.model = 'Modelo manual'
  const [manualInventory] = editorForms()
  assert.match(choiceText(manualInventory, 'saved-model'), /^Modelo manual · Hikvision · Grabador NVR$/)
})

test('una nueva versión conserva ubicaciones e historial al cambiar el modelo, reducir la cantidad o quitar un equipo de la ficha', async () => {
  const { reconcilePlanEquipment } = await import('../src/features/cctv/domain/plan-equipment.mjs')
  const item = { id: 'lote-1', category: 'cctv', kind: 'ip_camera', brand: 'Dahua', model: 'Modelo actualizado', label: 'Ingreso', quantity: 1 }
  const first = { id: 'cam-1', type: 'camera', x: 100, y: 200, label: 'Portón', rotation: 45, equipmentId: item.id, brand: 'Dahua', model: 'Modelo original' }
  const second = { ...first, id: 'cam-2', label: 'Portería', x: 210 }
  const removed = { id: 'grabador', type: 'recorder', equipmentId: 'equipo-retirado', brand: 'Otra marca', model: 'Grabador original', label: 'Sala', x: 420, y: 308 }
  const manual = { id: 'texto', type: 'text', label: 'Acceso', x: 245, y: 107 }
  const saved = { width: 1000, height: 650, elements: [first, second, removed, manual] }
  const before = structuredClone(saved)
  const { drawing, notice } = reconcilePlanEquipment(saved, [item])
  const detach = ({ equipmentId, ...rest }) => rest
  assert.deepEqual(drawing.elements, [{ ...first, model: item.model }, detach(second), detach(removed), manual])
  assert.ok(notice)
  assert.deepEqual(saved, before)
})

test('datos generales incluye contactos y el historial conserva ambos inventarios sin editores', () => {
  const data = fixture(false)
  Object.assign(data.customer, { phone: '111', contact: 'Guardia', contactName: 'Persona del ingreso', contactPhone: '222' })
  const base = { id: 'camera-1', category: 'cctv', kind: 'camera', quantity: 1, details: {}, label: 'Ingreso' }
  data.dossier.activity.push({ id: 'equipment-history', action: 'saveEquipment', at: '2026-11-25T15:05:00Z', author, details: { before: [{ ...base, model: 'Modelo anterior' }], after: [{ ...base, model: 'Modelo nuevo' }] } })
  const { html, document } = render('general', data)
  for (const text of ['Guardia', 'Persona del ingreso', 'Teléfono del contacto', '111', 'Inventario registrado', 'Inventario anterior', 'Modelo anterior', 'Modelo nuevo']) assert.ok(html.includes(text), text)
  assert.doesNotMatch(html, />222</)
  assert.equal(nodes(document, node => node.name === 'input' || node.name === 'textarea' || node.name === 'select').length, 0)
  assert.doesNotMatch(html, /Quitar equipo|Agregar equipo/)
})

test('Datos generales ofrece un solo teléfono editable', () => {
  const data = fixture()
  data.capabilities.editContact = true
  data.customer.phone = '3510000000'
  const { html, document } = render('general', data)
  const phones = nodes(document, node => node.name === 'input' && node.attribs.type === 'tel')
  assert.deepEqual(phones.map(node => node.attribs.value), ['3510000000'])
  assert.match(html, /Teléfono del contacto/)
  assert.doesNotMatch(html, /Teléfono de la cuenta/)
})

test('Datos generales permite editar el requerimiento guardado y conserva la vista de consulta', () => {
  const { document } = render('general')
  const [select] = nodes(document, node => node.name === 'select')
  const options = nodes(select, node => node.name === 'option')
  assert.deepEqual(options.map(option => option.attribs.value), ['', 'Otro', 'Requiere llave de ingreso'])
  assert.equal(options.find(option => 'selected' in option.attribs).attribs.value, 'Requiere llave de ingreso')
  const [save] = nodes(document, node => node.name === 'button' && node.children?.some(child => child.data === 'Guardar requerimiento'))
  assert.ok('disabled' in save.attribs)
  const readonly = render('general', fixture(false))
  assert.match(readonly.html, /Requiere llave de ingreso/)
  assert.doesNotMatch(readonly.html, /Guardar requerimiento/)
  assert.equal(nodes(document, node => node.name === 'textarea').length, 0)
  const other = fixture()
  other.customer.cctvRequirement = 'Otro'
  other.customer.cctvRequirementDetail = 'Coordinar con portería'
  const renderedOther = render('general', other)
  assert.match(renderedOther.html, /Detalle del requerimiento.*<textarea[^>]*>Coordinar con portería<\/textarea>/s)
  other.capabilities.edit = false
  assert.match(render('general', other).html, /Coordinar con portería/)
})

test('los nombres accesibles de selectores y observaciones no dependen del contenido guardado', () => {
  const data = fixture()
  data.dossier.equipment = [{ id: 'cam-1', category: 'cctv', kind: 'camera', quantity: 1, notes: 'Ingreso revisado', details: { technology: 'IP' } }]
  for (const tab of ['news', 'maintenance', 'plans', 'improvements']) {
    const fields = nodes(render(tab, data).document, node => node.name === 'textarea' || node.name === 'select')
    assert.ok(fields.length > 0)
    for (const field of fields) assert.ok(field.attribs['aria-label'], `${tab}: ${field.name} requiere un nombre estable`)
  }
  const maintenance = nodes(render('maintenance', data).document, node => node.name === 'textarea')[0]
  assert.equal(maintenance.attribs['aria-label'], 'Observaciones')
  const type = nodes(render('plans', data).document, node => node.name === 'select' && node.attribs['aria-label'] === 'Tipo de equipo')
  assert.equal(type.length, 1)
})

const cleanDrafts = () => ({ news: { title: '', body: '', file: null }, plans: [], cameras: { value: '' }, improvements: { title: '', description: '', priority: 'Normal' }, maintenance: { observation: 'Observación original', nextDate: '', file: null }, equipment: [{ id: 'old', model: 'Equipo original' }] })

test('actualizar un conflicto conserva la novedad sin guardar y renueva el inventario que no se había editado', () => {
  const baseline = cleanDrafts(), drafts = structuredClone(baseline)
  drafts.news = { title: 'Inspección nueva', body: 'Texto sin guardar', file: { fileName: 'informe.pdf', data: 'ZmlsZQ==' } }
  const dossier = { equipment: [{ id: 'new', model: 'Equipo agregado por otra sesión' }], maintenance: { observation: 'Mantenimiento actualizado', nextDate: '2026-12-15' } }
  const result = ui.rebaseCctvDrafts({ drafts, baseline, dossier })
  assert.deepEqual(result.drafts.news, drafts.news)
  assert.deepEqual(result.baseline.news, baseline.news)
  assert.deepEqual(result.drafts.equipment, dossier.equipment)
  assert.deepEqual(result.baseline.equipment, dossier.equipment)
  assert.deepEqual(result.drafts.maintenance, { ...dossier.maintenance, file: null })
  assert.deepEqual(baseline.equipment, [{ id: 'old', model: 'Equipo original' }])
  result.drafts.equipment[0].model = 'Edición local posterior'
  assert.equal(result.baseline.equipment[0].model, 'Equipo agregado por otra sesión')
  assert.equal(dossier.equipment[0].model, 'Equipo agregado por otra sesión')
})

test('un inventario modificado se conserva completo al revisar un conflicto, sin mezclar equipos remotos', () => {
  const baseline = cleanDrafts(), drafts = structuredClone(baseline)
  drafts.equipment.push({ id: 'local', model: 'Equipo sin guardar' })
  const result = ui.rebaseCctvDrafts({ drafts, baseline, dossier: { equipment: [{ id: 'remote', model: 'Otro equipo' }] } })
  assert.deepEqual(result.drafts.equipment, drafts.equipment)
  assert.deepEqual(result.baseline.equipment, baseline.equipment)
  assert.notDeepEqual(result.drafts.equipment, result.baseline.equipment)
})

test('guardar una sección limpia su borrador, renueva los apartados intactos y conserva otras ediciones', () => {
  const baseline = cleanDrafts(), drafts = structuredClone(baseline)
  drafts.news = { title: 'Novedad enviada', body: 'Observación', file: null }
  drafts.plans = [{ id: 'one', title: 'Plano todavía sin guardar', notes: 'Mantener', previousId: '' }]
  const dossier = { equipment: [{ id: 'server', model: 'Inventario actual' }], maintenance: { observation: 'Observación vigente', nextDate: '2027-01-05' } }
  const result = ui.rebaseCctvDrafts({ drafts, baseline, dossier, savedSection: 'news' })
  assert.deepEqual(result.drafts.news, baseline.news)
  assert.deepEqual(result.drafts.news, result.baseline.news)
  assert.deepEqual(result.drafts.plans, drafts.plans)
  assert.deepEqual(result.baseline.plans, baseline.plans)
  assert.deepEqual(result.drafts.equipment, dossier.equipment)
  assert.deepEqual(result.drafts.maintenance, { ...dossier.maintenance, file: null })
  const draftFile = { fileName: 'mantenimiento.pdf', data: 'ZmlsZQ==' }
  const maintenanceDrafts = { ...drafts, maintenance: { ...drafts.maintenance, file: draftFile } }
  assert.deepEqual(ui.rebaseCctvDrafts({ drafts: maintenanceDrafts, baseline, dossier }).drafts.maintenance.file, draftFile)
  assert.equal(ui.rebaseCctvDrafts({ drafts: maintenanceDrafts, baseline, dossier, savedSection: 'maintenance' }).drafts.maintenance.file, null)
  const savedEquipment = ui.rebaseCctvDrafts({ drafts: { ...drafts, equipment: [{ id: 'local', model: 'Guardando' }] }, baseline, dossier, savedSection: 'equipment' })
  assert.deepEqual(savedEquipment.drafts.equipment, dossier.equipment)
  assert.deepEqual(savedEquipment.baseline.equipment, dossier.equipment)
  assert.deepEqual(savedEquipment.drafts.plans, drafts.plans)
  const unsavedEquipment = [{ id: 'local', model: 'Cambio de modelo sin guardar' }]
  const savedPlan = ui.rebaseCctvDrafts({ drafts: { ...drafts, equipment: unsavedEquipment }, baseline, dossier, savedSection: 'plans' })
  assert.deepEqual(savedPlan.drafts.plans, baseline.plans)
  assert.deepEqual(savedPlan.drafts.equipment, unsavedEquipment)
  assert.deepEqual(savedPlan.baseline.equipment, baseline.equipment)
  const combined = ui.rebaseCctvDrafts({
    drafts: { ...drafts, equipment: unsavedEquipment, cameras: { value: '058' }, plans: [{ ...drafts.plans[0], file: draftFile }] },
    baseline, dossier: { ...dossier, cameraCount: 58 }, savedSection: 'technical'
  })
  assert.deepEqual(combined.drafts.equipment, dossier.equipment)
  assert.deepEqual(combined.drafts.cameras, { value: '58' })
  assert.deepEqual(combined.drafts.plans, baseline.plans)
  assert.deepEqual(combined.drafts.news, drafts.news)
})
