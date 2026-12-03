import React from 'react'
import { materialPurchaseInfo, useServiceMaterialOrders } from '../application/service-material-orders.mjs'
import './service-materials-summary.css'

export default function ServiceMaterialsSummary({ materials, children, orderReference, materialOrders }) {
  const loadedOrders = useServiceMaterialOrders(orderReference, Boolean(materials?.length))
  const orders = materialOrders ?? loadedOrders
  if (!materials?.length && !children) return null
  return <section className="service-materials-summary" aria-label="Materiales del servicio">
    <h3>Materiales del servicio</h3>
    {materials?.length > 0 && <ul className="service-materials-summary-lines">
      {materials.map(line => {
        const { stock, pending, numbers } = materialPurchaseInfo(line, orders)
        return <li key={line.productId}>
          <div><strong>{line.name}</strong><small>{line.model}</small>
            <div className="service-material-breakdown">
              <span>{stock == null ? 'Stock sin verificar' : `En stock: ${stock}`}</span>
              {numbers.length > 0 && <span>Pedido al proveedor · {numbers.join(', ')}</span>}
              {pending > 0 && <span className="service-material-shortage">Por pedir: {pending}</span>}
              {orders?.loading && <span>Consultando pedidos…</span>}
              {orders?.error && <span>No se pudieron consultar los pedidos.</span>}
            </div>
          </div>
          <span>{line.quantity} {line.quantity === 1 ? 'unidad' : 'unidades'}</span>
        </li>
      })}
    </ul>}
    {children}
  </section>
}
