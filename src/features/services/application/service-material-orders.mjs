import { useEffect, useState } from 'react'
import materialStock from '../../../../shared/service-material-stock.cjs'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'

const { materialStockQuantity, materialOrderQuantity, pendingOrderQuantity } = materialStock
export const materialOrdersChanged = 'pignus-material-orders-changed'
export const serviceOrderReference = (historyId, taskId) => historyId ? `history:${historyId}` : taskId ? `task:${taskId}` : ''

export function useServiceMaterialOrders(reference, enabled, includeAvailability = false) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (!enabled || (!reference && !includeAvailability)) return
    let controller
    function load() {
      controller?.abort()
      const request = new AbortController()
      controller = request
      const get = params => requestJson('/api/material-orders?' + new URLSearchParams(params), { signal: request.signal, cache: 'no-store' })
      Promise.all([reference ? get({ service: reference }) : {},
        includeAvailability ? get({ availability: '1' }) : {}]).then(([detail, balances]) => {
        if (!request.signal.aborted) setResult({ reference, materials: new Map((detail.materials || []).map(item => [item.productId, item])),
          tracked: new Set(balances.trackedProductIds), central: new Map((balances.availableCentral || []).map(item => [item.productId, item.quantity])) })
      }).catch(() => {
        if (!request.signal.aborted) setResult({ reference, error: true })
      })
    }
    load()
    window.addEventListener(materialOrdersChanged, load)
    return () => {
      controller?.abort()
      window.removeEventListener(materialOrdersChanged, load)
    }
  }, [reference, enabled, includeAvailability])
  if (!enabled || (!reference && !includeAvailability)) return null
  return result?.reference === reference ? result : { loading: true }
}

export function materialPurchaseInfo(line, orders) {
  const stock = materialStockQuantity(line)
  const shortage = materialOrderQuantity(line)
  const order = orders?.materials?.get(line.productId)
  if (order?.managed || orders?.tracked?.has(line.productId)) {
    return { managed: true, stock: order?.covered || 0, toReserve: order?.toReserve || 0, pending: order?.pending ?? null,
      central: orders?.central?.get(line.productId) || 0, numbers: order?.numbers || [] }
  }
  const pending = orders?.loading || orders?.error ? null : pendingOrderQuantity(shortage, stock, order)
  return { stock, pending, numbers: order?.numbers || [] }
}
