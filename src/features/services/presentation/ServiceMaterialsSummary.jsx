import React from 'react'
import materialStock from '../../../../shared/service-material-stock.cjs'
import './service-materials-summary.css'

const { materialStockQuantity, materialOrderQuantity } = materialStock

export default function ServiceMaterialsSummary({ materials, children }) {
  if (!materials?.length && !children) return null
  return <section className="service-materials-summary" aria-label="Materiales del servicio">
    <h3>Materiales del servicio</h3>
    {materials?.length > 0 && <ul className="service-materials-summary-lines">
      {materials.map(line => {
        const stock = materialStockQuantity(line)
        const order = materialOrderQuantity(line)
        return <li key={line.productId}>
          <div><strong>{line.name}</strong><small>{line.model}</small>
            <div className="service-material-breakdown">
              {stock == null ? <span>Stock sin verificar</span> : <>
                <span>En stock: {stock}</span>
                <span className={order > 0 ? 'service-material-shortage' : undefined}>Por pedir: {order}</span>
              </>}
            </div>
          </div>
          <span>{line.quantity} {line.quantity === 1 ? 'unidad' : 'unidades'}</span>
        </li>
      })}
    </ul>}
    {children}
  </section>
}
