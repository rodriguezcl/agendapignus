import React, { lazy, Suspense } from 'react'
import { materialPurchaseInfo, useServiceMaterialOrders } from '../application/service-material-orders.mjs'
import './service-materials-summary.css'

const ServiceMaterialThumbnail = lazy(() => import('./ServiceMaterialThumbnail.jsx'))

export default function ServiceMaterialsSummary({ materials, children, orderReference, materialOrders, packingList = false }) {
  const loadedOrders = useServiceMaterialOrders(orderReference, !packingList && Boolean(materials?.length))
  const orders = materialOrders ?? loadedOrders
  if (!materials?.length && !children) return null
  const title = packingList ? 'Materiales para llevar' : 'Materiales del servicio'
  return <section className="service-materials-summary" aria-label={title}>
    <h3>{title}</h3>
    {materials?.length > 0 && <ul className="service-materials-summary-lines">
      {materials.map(line => {
        const purchase = packingList ? null : materialPurchaseInfo(line, orders)
        return <li key={line.productId} className={packingList ? 'packing-material-line' : undefined}>
          {packingList && <div className="service-material-thumbnail">
            <Suspense fallback={null}><ServiceMaterialThumbnail material={line} /></Suspense>
          </div>}
          <div><strong>{line.name}</strong><small>{line.model}</small>
            {purchase && <div className="service-material-breakdown">
              <span>{purchase.managed ? `Asignadas al servicio: ${purchase.stock}` : purchase.stock == null ? 'Stock sin verificar' : `En stock: ${purchase.stock}`}</span>
              {purchase.toReserve > 0 && <span>Por reservar en Central: {purchase.toReserve}</span>}
              {purchase.numbers.length > 0 && <span>Pedido al proveedor · {purchase.numbers.join(', ')}</span>}
              {purchase.pending > 0 && <span className="service-material-shortage">Por pedir: {purchase.pending}</span>}
              {orders?.loading && <span>Consultando pedidos…</span>}
              {orders?.error && <span>No se pudieron consultar los pedidos.</span>}
            </div>}
          </div>
          <span>{line.quantity} {line.quantity === 1 ? 'unidad' : 'unidades'}</span>
        </li>
      })}
    </ul>}
    {children}
  </section>
}
