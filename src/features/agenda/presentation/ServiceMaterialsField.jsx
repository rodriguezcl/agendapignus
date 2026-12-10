import React, { lazy, Suspense, useState } from 'react'
import materialStock from '../../../../shared/service-material-stock.cjs'
import Icon from '../../../components/ui/Icon.jsx'
import { usePermissions } from '../../../presentation/contexts/permissions-context.jsx'
import { useInventory } from '../../inventory/application/useInventory.mjs'
import ServiceMaterialsSummary from '../../services/presentation/ServiceMaterialsSummary.jsx'
import { materialPurchaseInfo, useServiceMaterialOrders } from '../../services/application/service-material-orders.mjs'
import './service-materials-field.css'

const ServiceMaterialSearch = lazy(() => import('./ServiceMaterialSearch.jsx'))
const { materialStockQuantity } = materialStock

export default function ServiceMaterialsField({ materials = [], readOnly, onChange, children, orderReference }) {
  const [searchOpen, setSearchOpen] = useState(false)
  const orders = useServiceMaterialOrders(orderReference, Boolean(materials.length), !readOnly)
  const { user } = usePermissions()
  const serviceId = orderReference?.startsWith('history:') ? orderReference.slice(8) : ''
  const { command } = useInventory(false, serviceId)
  const [reserving, setReserving] = useState(false)
  const [reserveNotice, setReserveNotice] = useState('')
  async function reserve(productId, quantity) {
    setReserving(true)
    try {
      await command({ type: 'reserve', serviceId, productId, quantity })
      setReserveNotice('Reserva registrada en Depósito central.')
    } catch (failure) { setReserveNotice(failure.message) }
    finally { setReserving(false) }
  }
  if (readOnly) return <ServiceMaterialsSummary materials={materials} materialOrders={orders}>{children}</ServiceMaterialsSummary>

  function setQuantity(productId, quantity) {
    if (Number.isSafeInteger(quantity) && quantity > 0) {
      onChange(materials.map(line => {
        if (line.productId !== productId) return line
        const stock = materialStockQuantity(line)
        return { ...line, quantity, stockQuantity: stock == null ? null : Math.min(stock, quantity) }
      }))
    }
  }
  function add(product) {
    const existing = materials.find(line => line.productId === product.productId)
    if (existing) setQuantity(existing.productId, existing.quantity + 1)
    else onChange([...materials, { ...product, stockQuantity: null }])
  }
  function setStock(line, input) {
    const stockQuantity = input.value === '' && !input.validity.badInput ? null : input.valueAsNumber
    if (stockQuantity !== null && (!Number.isSafeInteger(stockQuantity) || stockQuantity < 0 || stockQuantity > line.quantity)) return
    onChange(materials.map(item => item.productId === line.productId ? { ...item, stockQuantity } : item))
  }

  return <section className="service-materials-field" aria-label="Materiales del servicio">
    <header>
      <h3>Materiales del servicio</h3>
      <button type="button" className="secondary small" aria-expanded={searchOpen} onClick={() => setSearchOpen(!searchOpen)}>
        <Icon name={searchOpen ? 'close' : 'plus'} size={15} />{searchOpen ? 'Cerrar búsqueda' : 'Agregar producto'}
      </button>
    </header>
    {materials.length > 0 && <p className="service-materials-help">Indicá cuántas unidades necesitás. Los artículos con conteo en Inventario muestran la disponibilidad de Central.</p>}
    {reserveNotice && <p role="status">{reserveNotice}</p>}
    {orders?.loading && <p className="service-materials-help" role="status">Consultando pedidos…</p>}
    {orders?.error && <p className="service-materials-help" role="status">No se pudieron consultar los pedidos.</p>}
    {searchOpen && <Suspense fallback={<small role="status">Cargando buscador…</small>}>
      <ServiceMaterialSearch onSelect={add} />
    </Suspense>}
    {materials.length > 0 && <ul className="service-materials-lines">
      {materials.map(line => {
        const { managed, stock, central, toReserve, pending, numbers } = materialPurchaseInfo(line, orders)
        return <li key={line.productId}>
        <div className="service-material-description"><strong>{line.name}</strong><small>{line.model}</small></div>
        <div className="service-material-controls">
          <label>Cantidad necesaria
            <input type="number" min="1" step="1" value={line.quantity} inputMode="numeric"
              aria-label={`Cantidad necesaria de ${line.model}`} onFocus={event => event.target.select()}
              onChange={event => setQuantity(line.productId, event.target.valueAsNumber)} />
          </label>
          {managed ? <div className="service-material-to-order"><span>Asignadas a este servicio</span><output>{stock}</output>
            <small>{central} disponibles en Central</small>
            {toReserve > 0 && serviceId && user?.roleCode === 'administrator' && <button type="button" className="secondary small"
              disabled={reserving || orders?.loading} onClick={() => reserve(line.productId, toReserve)}>Reservar {toReserve}</button>}
            {!serviceId && <small>Guardá el servicio para reservar unidades.</small>}
          </div> : <label>En stock
            <input type="number" min="0" max={line.quantity} step="1" value={materialStockQuantity(line) ?? ''} inputMode="numeric"
              disabled={Boolean(orders?.loading || orders?.error)}
              aria-label={`En stock de ${line.model}`} onFocus={event => event.target.select()}
              onChange={event => setStock(line, event.currentTarget)} />
          </label>}
          <div className="service-material-to-order">
            <span>{pending > 0 ? 'Por pedir' : numbers.length ? 'Pedido al proveedor' : 'Estado del pedido'}</span>
            <output aria-label={`Estado del pedido de ${line.model}`}>
              {pending > 0 ? pending : numbers.length ? numbers.join(', ') : pending === 0 ? 'Sin pendientes' : 'Sin verificar'}
            </output>
            {pending > 0 && numbers.length > 0 && <small>Pedido al proveedor · {numbers.join(', ')}</small>}
          </div>
        </div>
        <button type="button" className="secondary small" aria-label={`Quitar ${line.model}`}
          title={`Quitar ${line.model}`} onClick={() => onChange(materials.filter(item => item.productId !== line.productId))}>
          <Icon name="trash" size={16} />
        </button>
      </li>})}
    </ul>}
    {children}
  </section>
}
