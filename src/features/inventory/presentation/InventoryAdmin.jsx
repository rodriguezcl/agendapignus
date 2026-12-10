import React, { useEffect, useMemo, useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import Products from '../../products/presentation/Products.jsx'
import { useInventory } from '../application/useInventory.mjs'
import InventoryPurchasing from './InventoryPurchasing.jsx'
import InventoryAdminLocations from './InventoryAdminLocations.jsx'
import InventoryAdminForm from './InventoryAdminForms.jsx'
import { Movements, Returns, StockDetails } from './InventoryAdminDetails.jsx'
import './inventory-admin.css'

const tabs = { products: 'Productos y stock', locations: 'Depósitos y custodia',
  orders: 'Pedidos al proveedor', returns: 'Devoluciones', movements: 'Movimientos' }
const success = { archiveLocation: 'Ubicación archivada.', createKit: 'Kit creado.', receive: 'Ingreso registrado en Central.', reserve: 'Material reservado para el servicio.',
  release: 'Reserva liberada.', createLocation: 'Ubicación creada.', transfer: 'Entrega registrada.',
  requestReturn: 'Devolución solicitada.', confirmReturn: 'Recepción confirmada en Central.' }
const tabFor = value => ['pending', 'ordered'].includes(value) ? 'orders' : Object.hasOwn(tabs, value) ? value : 'products'

export default function InventoryAdmin({ initialTab = 'products', openRequest }) {
  const { inventory, loading, error, refresh, command } = useInventory()
  const [tab, setTab] = useState(() => tabFor(initialTab)), [orderView, setOrderView] = useState(initialTab === 'ordered' ? 'ordered' : 'pending')
  const [dialog, setDialog] = useState(null), [notice, setNotice] = useState('')
  useEffect(() => {
    setTab(tabFor(initialTab))
    setOrderView(initialTab === 'ordered' ? 'ordered' : 'pending')
    setDialog(null); setNotice('')
  }, [initialTab, openRequest])
  const products = useMemo(() => new Map(inventory?.products?.map(row => [row.id, row])), [inventory])
  const locations = useMemo(() => new Map(inventory?.locations?.map(row => [row.id, row])), [inventory])
  const stock = useMemo(() => {
    const totals = new Map()
    for (const row of inventory?.balances || []) {
      const amount = totals.get(row.productId) || { central: 0, total: 0 }
      amount.total += row.quantity
      if (row.locationId === inventory.centralId) amount.central += row.available
      totals.set(row.productId, amount)
    }
    return totals
  }, [inventory])
  function select(next, view) {
    setTab(next); setNotice('')
    if (view) setOrderView(view)
  }
  function open(value) {
    setNotice(''); setDialog(value)
  }
  const due = (inventory?.returns || []).reduce((sum, row) => sum + row.quantity, 0)
  return <section className="inventory-admin" aria-label="Inventario">
    <div className="inventory-topbar">
      <div className="inventory-shortcuts" role="group" aria-label="Pendientes de inventario">
        <button type="button" className="secondary" onClick={() => select('orders', 'pending')}><Icon name="package" size={16} />Por pedir</button>
        <button type="button" className="secondary" onClick={() => select('orders', 'ordered')}><Icon name="download" size={16} />Por recibir del proveedor</button>
        <button type="button" className="secondary" onClick={() => select('returns')}><Icon name="history" size={16} />Devoluciones pendientes
          {due > 0 && <span className="inventory-count">{due}</span>}</button>
      </div>
      <button type="button" className="secondary" disabled={loading} onClick={refresh}><Icon name="refresh" size={16} />Actualizar</button>
    </div>
    <nav className="inventory-tabs" aria-label="Secciones de Inventario">{Object.entries(tabs).map(([key, label]) =>
      <button key={key} type="button" className={tab === key ? 'primary' : 'secondary'} aria-current={tab === key ? 'page' : undefined}
        onClick={() => select(key)}>{label}</button>)}</nav>
    <label className="inventory-section-picker">Sección de Inventario<select value={tab} onChange={event => select(event.target.value)}>
      {Object.entries(tabs).sort((a, b) => a[1].localeCompare(b[1], 'es-AR')).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select></label>
    {notice && <p className="inventory-notice" role="status">{notice}</p>}
    {error && <p role="alert" className="field-error">{error.message || String(error)}</p>}
    {!inventory && loading && <p className="inventory-empty" role="status">Cargando inventario…</p>}
    {inventory && <>
      {tab === 'products' && <Products inventoryStock={stock} onCatalogChange={refresh} onStockDetails={product => open({
        type: 'stock', product: products.get(product.id) || product
      })} />}
      {tab === 'locations' && <InventoryAdminLocations inventory={inventory} products={products} onOpen={open} />}
      {tab === 'orders' && <InventoryPurchasing key={orderView} initialView={orderView} inventory={inventory} onCommand={command} />}
      {tab === 'returns' && <Returns inventory={inventory} products={products} locations={locations}
        onReceive={lines => open({ type: 'confirmReturn', lines })} />}
      {tab === 'movements' && <Movements inventory={inventory} products={products} locations={locations} />}
      {dialog?.type === 'stock' && <StockDetails product={dialog.product} inventory={inventory} onClose={() => setDialog(null)} />}
      {dialog && dialog.type !== 'stock' && <InventoryAdminForm dialog={dialog} inventory={inventory} products={products} command={command}
        onClose={() => setDialog(null)} onSuccess={type => { setNotice(success[type]); setDialog(null) }} />}
    </>}
  </section>
}
