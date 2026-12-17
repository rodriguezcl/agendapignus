const { test } = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const Module = require('node:module')
const path = require('node:path')
const { buildSync } = require('esbuild')

const built = buildSync({
  entryPoints: [path.resolve(__dirname, '../src/features/technicians/presentation/ServicePlans.jsx')],
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react', 'react-dom', 'pdfjs-dist/*'],
  loader: { '.css': 'empty' }, logLevel: 'silent'
})
const compiled = new Module(__filename, module)
compiled.paths = module.paths
compiled._compile(built.outputFiles[0].text, __filename)
const { isCameraService, default: ServicePlans } = compiled.exports

test('Mis servicios reconoce cámaras y CCTV incluso en servicios combinados', () => {
  for (const service of ['Service de cámaras', 'Instalación de camaras', 'Mantenimiento CCTV']) {
    assert.equal(isCameraService({ service }), true)
    assert.equal(isCameraService({ serviceTypes: [{ name: 'Alarma' }, { name: service }] }), true)
    assert.equal(isCameraService({ service, subscriberReservation: true }), false)
  }
  assert.equal(isCameraService({ service: 'Instalación de alarma' }), false)
})

test('el acceso muestra el conteo, distingue cero de sin informar y no abre planos inexistentes', () => {
  const render = summary => renderToStaticMarkup(React.createElement(ServicePlans, { record: { id: 'work' }, plans: { summary: () => summary } }))
  assert.match(render({ cameraCount: 58, planCount: 2 }), /Cámaras instaladas.*58.*Ver planos \(2\)/)
  assert.match(render({ cameraCount: 0, planCount: 0 }), /<strong>0<\/strong>.*Sin planos disponibles/)
  assert.doesNotMatch(render({ cameraCount: null, planCount: 0 }), /<button/)
  assert.match(render({ cameraCount: null, planCount: 1 }), /Sin informar/)
  assert.equal(render(null), '')
})
