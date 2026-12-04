const test = require('node:test')
const assert = require('node:assert/strict')

test('Agenda y Cobranzas muestran las formas de pago de la A a la Z', async () => {
  const { PAYMENT_OPTIONS } = await import('../src/features/services/application/service-fields.mjs')
  const { COLLECTION_PAYMENT_METHODS, paymentRequiresReceipt } = await import('../src/domain/services/payment-methods.mjs')
  assert.deepEqual(PAYMENT_OPTIONS, ['A confirmar', 'Crédito', 'Débito', 'ECHEQ', 'Efectivo', 'No aplica', 'Transferencia'])
  assert.deepEqual(COLLECTION_PAYMENT_METHODS, ['Crédito', 'Débito', 'ECHEQ', 'Efectivo', 'Transferencia'])
  assert.equal(paymentRequiresReceipt('ECHEQ'), true)
})

test('el selector ordena por la etiqueta visible y conserva valores, selección y opciones deshabilitadas', () => {
  const path = require('node:path')
  const Module = require('node:module')
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const { buildSync } = require('esbuild')
  const root = path.resolve(__dirname, '..')
  const entry = path.join(root, 'src/presentation/components/forms/AlphabeticalSelect.jsx')
  const compiled = buildSync({ entryPoints: [entry], bundle: true, write: false, format: 'cjs', platform: 'node', external: ['react'] })
  const loaded = new Module(entry, module)
  loaded.paths = module.paths
  loaded._compile(compiled.outputFiles[0].text, loaded.id)

  const h = React.createElement
  const options = ['Equipo 10', 'Equipo 2'].map(label => h('option', { key: label, value: label }, label))
  const html = renderToStaticMarkup(h(loaded.exports.default, { value: 'z', onChange() {}, required: true },
    h('option', { value: 'z' }, 'Álvaro'),
    h('option', { value: '' }, 'Seleccionar equipo'),
    h(React.Fragment, null, options, h('option', { value: 'a', disabled: true }, 'Ñandú')),
    false,
  ))
  assert.match(html, /^<select required="">/)
  assert.deepEqual([...html.matchAll(/<option[^>]*>([^<]+)<\/option>/g)].map(match => match[1]), ['Seleccionar equipo', 'Álvaro', 'Equipo 2', 'Equipo 10', 'Ñandú'])
  assert.match(html, /<option value="z" selected="">Álvaro/)
  assert.match(html, /<option value="a" disabled="">Ñandú/)
})

test('empleados se ordenan por nombre en español sin modificar los originales', async () => {
  const { sortEmployeesAlphabetically } = await import('../src/domain/shared/catalog-order.mjs')
  const records = [{ name: 'Santos Díaz' }, { name: 'álvaro Pérez' }, { name: 'Mariano Díaz' }]
  const before = structuredClone(records)
  assert.deepEqual(sortEmployeesAlphabetically(records).map(x => x.name), ['álvaro Pérez', 'Mariano Díaz', 'Santos Díaz'])
  assert.deepEqual(records, before)
})

test('vehículos se ordenan por marca, modelo y matrícula sin mutar la flota', async () => {
  const { sortVehiclesAlphabetically } = await import('../src/domain/shared/catalog-order.mjs')
  const fleet = [{ brand: 'Renault', model: 'Kangoo', plate: 'NUG343' }, { brand: 'Peugeot', model: 'Partner', plate: 'AG841ZP' }, { brand: 'Ford', model: 'Ka', plate: 'B' }, { brand: 'Ford', model: 'Ka', plate: 'A' }]
  const before = structuredClone(fleet)
  assert.deepEqual(sortVehiclesAlphabetically(fleet).map(x => x.plate), ['A', 'B', 'AG841ZP', 'NUG343'])
  assert.deepEqual(fleet, before)
})
