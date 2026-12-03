import React from 'react'
import './service-materials-summary.css'

function MaterialDeliveryStatus({ line }) {
  const order = line.orderFromSupplier === true
  const delivered = line.delivered !== false
  const status = order ? 'Pedir al proveedor' : delivered ? 'Entregado al equipo' : 'Pendiente de entrega'
  const mode = order ? 'is-order' : delivered ? 'is-delivered' : 'is-pending'
  return <span className={`service-material-delivery ${mode}`}>
    <span className="service-material-check" aria-hidden="true">{order || delivered ? '✓' : ''}</span>
    {status}
  </span>
}

export default function ServiceMaterialsSummary({ materials, children }) {
  if (!materials?.length && !children) return null
  return <section className="service-materials-summary" aria-label="Materiales entregados al equipo">
    <h3>Materiales entregados al equipo</h3>
    {materials?.length > 0 && <ul className="service-materials-summary-lines">
      {materials.map(line => <li key={line.productId}>
        <div><strong>{line.name}</strong><small>{line.model}</small><MaterialDeliveryStatus line={line} /></div>
        <span>{line.quantity} {line.quantity === 1 ? 'unidad' : 'unidades'}</span>
      </li>)}
    </ul>}
    {children}
  </section>
}
