import React, { lazy, Suspense, useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import ServiceMaterialsSummary, { MaterialDeliveryStatus } from '../../services/presentation/ServiceMaterialsSummary.jsx'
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

  return <section className="service-materials-field" aria-label="Materiales entregados al equipo">
    <header>
      <h3>Materiales entregados al equipo</h3>
      <button type="button" className="secondary small" aria-expanded={searchOpen} onClick={() => setSearchOpen(!searchOpen)}>
        <Icon name={searchOpen ? 'close' : 'plus'} size={15} />{searchOpen ? 'Cerrar búsqueda' : 'Agregar producto'}
      </button>
    </header>
    {materials.length > 0 && <p className="service-materials-help">Tildá los materiales entregados. Los que queden sin tildar están pendientes de pedir al proveedor.</p>}
    {searchOpen && <Suspense fallback={<small role="status">Cargando buscador…</small>}>
      <ServiceMaterialSearch onSelect={add} />
    </Suspense>}
    {materials.length > 0 && <ul className="service-materials-lines">
      {materials.map(line => <li key={line.productId}>
        <div className="service-material-description">
          <strong>{line.name}</strong><small>{line.model}</small>
          <MaterialDeliveryStatus line={line} onChange={delivered =>
            onChange(materials.map(item => item.productId === line.productId ? { ...item, delivered } : item))} />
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
