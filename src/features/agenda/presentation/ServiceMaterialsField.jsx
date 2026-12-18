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
  const [picker, setPicker] = useState(null)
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
  function add(product, name) {
    const existing = materials.find(line => line.productId === product.id)
    const quantity = (existing?.quantity ?? 0) + 1
    if (!Number.isSafeInteger(quantity)) return { error: 'Se alcanzó la cantidad máxima para este producto.' }
    if (existing) setQuantity(product.id, quantity)
    else onChange([...materials, { productId: product.id, model: product.model, brand: product.brand, name, quantity, stockQuantity: null }])
    return { message: `${product.model} · Cantidad necesaria: ${quantity}` }
  }
  function setStock(line, input) {
    const stockQuantity = input.value === '' && !input.validity.badInput ? null : input.valueAsNumber
    if (stockQuantity !== null && (!Number.isSafeInteger(stockQuantity) || stockQuantity < 0 || stockQuantity > line.quantity)) return
    onChange(materials.map(item => item.productId === line.productId ? { ...item, stockQuantity } : item))
  }

  return <section className="service-materials-field" aria-label="Materiales del servicio">
    <header>
      <h3>Materiales del servicio</h3>
      <div className="service-material-picker-actions">
        <button title="Mostrá u ocultá el buscador de productos para este servicio." type="button" className="secondary small" aria-expanded={picker === 'search'} onClick={() => setPicker(picker === 'search' ? null : 'search')}>
          <Icon name={picker === 'search' ? 'close' : 'plus'} size={15} />{picker === 'search' ? 'Cerrar búsqueda' : 'Agregar producto'}
        </button>
        <button title="Abrí o cerrá el escáner de productos del servicio." type="button" className="secondary small" aria-expanded={picker === 'scan'} onClick={() => setPicker(picker === 'scan' ? null : 'scan')}>
          {picker === 'scan' ? 'Cerrar escáner' : 'Escanear productos'}
        </button>
      </div>
    </header>
    {materials.length > 0 && <p className="service-materials-help">Indicá cuántas unidades necesitás. Los artículos con conteo en Inventario muestran la disponibilidad de Central.</p>}
    {reserveNotice && <p role="status">{reserveNotice}</p>}
    {orders?.loading && <p className="service-materials-help" role="status">Consultando pedidos…</p>}
    {orders?.error && <p className="service-materials-help" role="status">No se pudieron consultar los pedidos.</p>}
    {picker && <Suspense fallback={<small role="status">Cargando catálogo…</small>}>
      <ServiceMaterialSearch key={picker} mode={picker} onSelect={add} />
    </Suspense>}
    {materials.length > 0 && <ul className="service-materials-lines">
      {materials.map(line => {
        const { managed, stock, central, toReserve, pending, numbers } = materialPurchaseInfo(line, orders)
        return <li key={line.productId}>
        <div className="service-material-description"><strong>{line.name}</strong><small>{line.model}</small></div>
        <div className="service-material-controls">
          <label>Necesarias
            <input type="number" min="1" step="1" value={line.quantity} inputMode="numeric"
              aria-label={`Cantidad necesaria de ${line.model}`} onFocus={event => event.target.select()}
              onChange={event => setQuantity(line.productId, event.target.valueAsNumber)} />
          </label>
          {managed ? <div className="service-material-to-order"><span>Asignadas</span>
            <output aria-label={`Asignadas a este servicio de ${line.model}`}>{stock}</output>
          </div> : <label>En stock
            <input type="number" min="0" max={line.quantity} step="1" value={materialStockQuantity(line) ?? ''} inputMode="numeric"
              disabled={Boolean(orders?.loading || orders?.error)}
              aria-label={`En stock de ${line.model}`} onFocus={event => event.target.select()}
              onChange={event => setStock(line, event.currentTarget)} />
          </label>}
          <div className="service-material-to-order" data-pending={pending > 0}>
            <span>Por pedir</span>
            <output aria-label={`Estado del pedido de ${line.model}`}>
              {pending ?? 'Sin verificar'}
            </output>
          </div>
        </div>
        <button type="button" className="secondary small" aria-label={`Quitar ${line.model}`}
          title={`Quitar ${line.model}`} onClick={() => onChange(materials.filter(item => item.productId !== line.productId))}>
          <Icon name="trash" size={16} />
        </button>
        {(managed || numbers.length > 0) && <div className="service-material-availability">
          {managed && <>
            <small>{central} disponibles en Central</small>
            {toReserve > 0 && serviceId && user?.roleCode === 'administrator' && <button title="Reservá para este servicio las unidades disponibles en Central." type="button" className="secondary small"
              disabled={reserving || orders?.loading} onClick={() => reserve(line.productId, toReserve)}>Reservar {toReserve}</button>}
            {!serviceId && <small>Guardá el servicio para reservar unidades.</small>}
          </>}
          {numbers.length > 0 && <small>Pedido al proveedor · {numbers.join(', ')}</small>}
        </div>}
      </li>})}
    </ul>}
    {children}
  </section>
}
