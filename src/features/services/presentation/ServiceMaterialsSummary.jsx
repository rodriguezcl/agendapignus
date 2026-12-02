import React from 'react'
import './service-materials-summary.css'

export function MaterialDeliveryStatus({ line, onChange }) {
  const delivered = line.delivered !== false
  const status = delivered ? 'Entregado al equipo' : 'Pedir al proveedor'
  const statusText = <span className="service-material-status-text">{status}</span>
  const className = 'service-material-delivery' + (delivered ? ' is-delivered' : ' is-pending')
  if (!onChange) return <span className={className}>
    <span className="service-material-check" aria-hidden="true">{delivered ? '✓' : ''}</span>
    {statusText}
  </span>

  return <label className={className}>
    <input type="checkbox" checked={delivered}
      aria-label={`Entregado al equipo: ${line.name} (${line.model})`}
      onChange={event => onChange(event.target.checked)} />
    {statusText}
  </label>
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
