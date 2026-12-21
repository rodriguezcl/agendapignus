const { test, before } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const Module = require('node:module')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

let inventoryUi
before(async () => {
  const root = path.resolve(__dirname, '..')
  const result = await require('esbuild').build({
    stdin: {
      contents: `export { default as Inventory } from './src/features/inventory/presentation/InventoryAdmin.jsx'
        export { setStock } from './src/features/inventory/application/useInventory.mjs'`,
      loader: 'jsx', resolveDir: root
    },
    platform: 'node', format: 'cjs', bundle: true, write: false, external: ['react', 'react-dom'], loader: { '.css': 'empty' },
    plugins: [{ name: 'independent-catalog-and-stock', setup(build) {
      build.onLoad({ filter: /useInventory\.mjs$/ }, () => ({ loader: 'js', contents: `
        let stock
        export const setStock = value => { stock = value }
        export function useInventory(enabled, serviceId, view) {
          if (view !== 'stock') throw Error('El catálogo pidió inventario completo')
          return stock
        }` }))
      build.onLoad({ filter: /useProductCatalog\.mjs$/ }, () => ({ loader: 'js', contents: `
        const item = { id:'demo', model:'CÁMARA-123', brand:'Demo', category:'cctv', kind:'ip', active:true }
        export const useProductCatalog = () => ({ products:[item], canManage:true, loading:false })` }))
    } }]
  })
  const compiled = new Module(path.join(root, 'inventory-catalog-ui.cjs'), module)
  compiled.paths = module.paths
  compiled._compile(result.outputFiles[0].text, compiled.id)
  inventoryUi = compiled.exports
})
function render(read) {
  inventoryUi.setStock(read)
  return renderToStaticMarkup(React.createElement(inventoryUi.Inventory))
}
test('el catálogo y sus acciones están disponibles mientras carga el stock o falla su consulta', () => {
  for (const [read, label] of [
    [{ loading: true, inventory: null }, 'Consultando stock…'],
    [{ loading: false, inventory: null, error: 'Sin conexión' }, 'Stock no disponible']
  ]) {
    const html = render(read)
    assert.ok(html.includes('CÁMARA-123') && html.includes('Nuevo producto') && html.includes(label))
    assert.doesNotMatch(html, /Sin recuento inicial|disponibles en Central|Ver stock por ubicación/)
  }
})
test('una consulta confirmada distingue cero contado de un producto sin recuento', () => {
  const stock = { centralId: 'central', locations: [], balances: [] }
  assert.match(render({ inventory: stock }), /Sin recuento inicial/)
  const html = render({ inventory: { ...stock, balances: [{ locationId: 'central', productId: 'demo', quantity: 3, available: 1, reserved: 2 }] } })
  assert.match(html, /1 disponible en Central/)
  assert.match(html, /3 en total/)
  assert.match(html, />Editar stock</)
  assert.match(render({ inventory: { ...stock, balances: [{ locationId: 'central', productId: 'demo', quantity: 0, available: 0 }] } }), /0 disponibles en Central/)
})
