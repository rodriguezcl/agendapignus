import React, { lazy, Suspense, useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import ServiceMaterialsSummary from '../../services/presentation/ServiceMaterialsSummary.jsx'
import './service-materials-field.css'

const ServiceMaterialSearch = lazy(() => import('./ServiceMaterialSearch.jsx'))

export default function ServiceMaterialsField({ materials = [], readOnly, onChange, children }) {
  const [searchOpen, setSearchOpen] = useState(false)
  if (readOnly) return <ServiceMaterialsSummary materials={materials}>{children}</ServiceMaterialsSummary>

  function setQuantity(productId, quantity) {
    if (Number.isSafeInteger(quantity) && quantity > 0) {
      onChange(materials.map(line => {
        if (line.productId !== productId) return line
        if (quantity > line.quantity) return { ...line, quantity, delivered: false }
        return { ...line, quantity }
      }))
    }
  }
  function add(product) {
    const existing = materials.find(line => line.productId === product.productId)
    if (existing) setQuantity(existing.productId, existing.quantity + 1)
    else onChange([...materials, { ...product, delivered: false }])
  }
  function updateLine(productId, patch) {
    onChange(materials.map(line => line.productId === productId ? { ...line, ...patch } : line))
  }

  return <section className="service-materials-field" aria-label="Materiales entregados al equipo">
    <header>
      <h3>Materiales entregados al equipo</h3>
      <button type="button" className="secondary small" aria-expanded={searchOpen} onClick={() => setSearchOpen(!searchOpen)}>
        <Icon name={searchOpen ? 'close' : 'plus'} size={15} />{searchOpen ? 'Cerrar búsqueda' : 'Agregar producto'}
      </button>
    </header>
    {materials.length > 0 && <p className="service-materials-help">Marcá «Pedir al proveedor» solo para los artículos que falten comprar.</p>}
    {searchOpen && <Suspense fallback={<small role="status">Cargando buscador…</small>}>
      <ServiceMaterialSearch onSelect={add} />
    </Suspense>}
    {materials.length > 0 && <ul className="service-materials-lines">
      {materials.map(line => <li key={line.productId}>
        <div className="service-material-description">
          <strong>{line.name}</strong><small>{line.model}</small>
          <div className="service-material-controls">
            <label className="service-material-delivery is-delivered">
              <input type="checkbox" checked={line.delivered !== false}
                aria-label={`Entregado al equipo: ${line.name} (${line.model})`}
                onChange={event => updateLine(line.productId, { delivered: event.target.checked, orderFromSupplier: false })} />
              <span>Entregado al equipo</span>
            </label>
            <label className="service-material-delivery is-order">
              <input type="checkbox" checked={line.orderFromSupplier === true}
                aria-label={`Pedir al proveedor: ${line.name} (${line.model})`}
                onChange={event => updateLine(line.productId, event.target.checked ?
                  { orderFromSupplier: true, delivered: false } : { orderFromSupplier: false })} />
              <span>Pedir al proveedor</span>
            </label>
          </div>
        </div>
        <label className="service-material-quantity">Cantidad
          <input type="number" min="1" step="1" value={line.quantity}
            aria-label={`Cantidad de ${line.model}`} onFocus={event => event.target.select()}
            onChange={event => setQuantity(line.productId, event.target.valueAsNumber)} />
        </label>
        <button type="button" className="secondary small" aria-label={`Quitar ${line.model}`}
          title={`Quitar ${line.model}`} onClick={() => onChange(materials.filter(item => item.productId !== line.productId))}>
          <Icon name="trash" size={16} />
        </button>
      </li>)}
    </ul>}
    {children}
  </section>
}
