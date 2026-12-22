import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import Products from '../../products/presentation/Products.jsx'
import { productName } from '../../products/domain/product-name.mjs'
import { useInventory } from '../application/useInventory.mjs'
import './inventory-admin.css'

const InventoryPurchasing = lazy(() => import('./InventoryPurchasing.jsx'))
const InventoryAdminLocations = lazy(() => import('./InventoryAdminLocations.jsx'))
const InventoryAdminForm = lazy(() => import('./InventoryAdminForms.jsx'))
const details = () => import('./InventoryAdminDetails.jsx')
const Movements = lazy(() => details().then(module => ({ default: module.Movements })))
const Returns = lazy(() => details().then(module => ({ default: module.Returns })))
const StockDetails = lazy(() => details().then(module => ({ default: module.StockDetails })))

const tabs = { products: 'Productos y stock', locations: 'Depósitos y custodia',
  orders: 'Pedidos al proveedor', returns: 'Devoluciones', movements: 'Movimientos' }
const success = { archiveLocation: 'Ubicación archivada.', createKit: 'Kit creado.', receive: 'Ingreso registrado en Central.', reserve: 'Material reservado para el servicio.',
  release: 'Reserva liberada.', createLocation: 'Ubicación creada.', transfer: 'Entrega registrada.',
  requestReturn: 'Devolución solicitada.', confirmReturn: 'Recepción confirmada en Central.' }
const tabFor = value => ['pending', 'ordered'].includes(value) ? 'orders' : Object.hasOwn(tabs, value) ? value : 'products'

export default function InventoryAdmin({ initialTab = 'products', openRequest, employees, vehicles }) {
  const [tab, setTab] = useState(() => tabFor(initialTab)), [orderView, setOrderView] = useState(initialTab === 'ordered' ? 'ordered' : 'pending')
  const productTab = tab === 'products'
  const { readKey, inventory, loading, error, refresh, command } = useInventory(true, undefined, productTab ? 'stock' : 'balances')
  const catalogRef = useRef(null)
  const [dialog, setDialog] = useState(null), [notice, setNotice] = useState('')
  useEffect(() => {
    setTab(tabFor(initialTab))
    setOrderView(initialTab === 'ordered' ? 'ordered' : 'pending')
    setDialog(null); setNotice('')
  }, [initialTab, openRequest])
  const products = useMemo(() => new Map(inventory?.products?.map(row => [row.id, row])), [inventory])
  const locations = useMemo(() => new Map(inventory?.locations?.map(row => [row.id, row])), [inventory])
  const stock = useMemo(() => {
    if (!productTab || !inventory || error) return null
    const totals = new Map()
    for (const row of inventory?.balances || []) {
      const amount = totals.get(row.productId) || { central: 0, total: 0 }
      amount.total += row.quantity
      if (row.locationId === inventory.centralId) amount.central += row.available
      totals.set(row.productId, amount)
    }
    return totals
  }, [inventory, productTab, error])
  function select(next, view) {
    setTab(next); setDialog(null); setNotice('')
    if (view) setOrderView(view)
  }
  function open(value) {
    setNotice(''); setDialog(value)
  }
  const due = inventory?.returnQuantity ?? (inventory?.returns || []).reduce((sum, row) => sum + row.quantity, 0)
  return <section className="inventory-admin" aria-label="Inventario">
    <div className="inventory-topbar">
      <div className="inventory-shortcuts" role="group" aria-label="Pendientes de inventario">
        <button title="Consultá los materiales pendientes de pedir." type="button" className="secondary" onClick={() => select('orders', 'pending')}><Icon name="package" size={16} />Por pedir</button>
        <button title="Revisá los pedidos pendientes de recepción del proveedor." type="button" className="secondary" onClick={() => select('orders', 'ordered')}><Icon name="download" size={16} />Por recibir del proveedor</button>
        <button title="Consultá los materiales que deben volver a Central." type="button" className="secondary" onClick={() => select('returns')}><Icon name="history" size={16} />Devoluciones pendientes
          {due > 0 && <span className="inventory-count">{due}</span>}</button>
      </div>
      <button title="Actualizá los datos de inventario de esta sección." type="button" className="secondary" disabled={loading} onClick={() => { refresh(); catalogRef.current?.refresh() }}><Icon name="refresh" size={16} />Actualizar</button>
    </div>
    <nav className="inventory-tabs" aria-label="Secciones de Inventario">{Object.entries(tabs).map(([key, label]) =>
      <button title={`Abrí la sección de inventario ${label}.`} key={key} type="button" className={tab === key ? 'primary' : 'secondary'} aria-current={tab === key ? 'page' : undefined}
        onClick={() => select(key)}>{label}</button>)}</nav>
    <label className="inventory-section-picker">Sección de Inventario<select value={tab} onChange={event => select(event.target.value)}>
      {Object.entries(tabs).sort((a, b) => a[1].localeCompare(b[1], 'es-AR')).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></label>
    {notice && <p className="inventory-notice" role="status">{notice}</p>}
    {error && <p role="alert" className="field-error">{productTab && 'No se pudo consultar el stock. '}{error.message || String(error)}</p>}
    {productTab && <Products inventoryStock={stock} stockError={error} catalogRef={catalogRef} onCatalogChange={refresh}
      onStockDetails={product => open({ type: 'stock', product: { ...product, name: productName(product) } })} />}
    {!productTab && !inventory && loading && <p className="inventory-empty" role="status">Cargando inventario…</p>}
    {tab === 'movements' && (inventory || loading) && <Suspense fallback={null}>
      <Movements readKey={readKey} inventory={inventory} products={products} locations={locations} />
    </Suspense>}
    {inventory && <Suspense fallback={<p className="inventory-empty" role="status">Cargando detalle de inventario…</p>}>
      {tab === 'locations' && <InventoryAdminLocations inventory={inventory} products={products} onOpen={open} />}
      {tab === 'orders' && <InventoryPurchasing key={orderView} initialView={orderView} inventory={inventory} onCommand={command} />}
      {tab === 'returns' && <Returns inventory={inventory} products={products} locations={locations}
        onReceive={lines => open({ type: 'confirmReturn', lines })} />}
      {dialog?.type === 'stock' && stock && <StockDetails product={dialog.product} inventory={inventory} employees={employees}
        vehicles={vehicles} command={command} onClose={() => setDialog(null)}
        onSuccess={() => { setNotice('Stock de Central actualizado.'); setDialog(null) }} />}
      {dialog && dialog.type !== 'stock' && <InventoryAdminForm dialog={dialog} inventory={inventory} products={products} command={command}
        onClose={() => setDialog(null)} onSuccess={type => { setNotice(success[type]); setDialog(null) }} />}
    </Suspense>}
  </section>
}
