import { useEffect, useState } from 'react'
import materialStock from '../../../../shared/service-material-stock.cjs'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'

const { materialStockQuantity, materialOrderQuantity, pendingOrderQuantity } = materialStock
export const materialOrdersChanged = 'pignus-material-orders-changed'
export const serviceOrderReference = (historyId, taskId) => historyId ? `history:${historyId}` : taskId ? `task:${taskId}` : ''

export function useServiceMaterialOrders(reference, enabled) {
  const [result, setResult] = useState(null)
  useEffect(() => {
    if (!enabled || !reference) return
    let controller
    function load() {
      controller?.abort()
      const request = new AbortController()
      controller = request
      const query = new URLSearchParams({ service: reference })
      requestJson(`/api/material-orders?${query}`, { signal: request.signal, cache: 'no-store' }).then(({ materials }) => {
        if (!request.signal.aborted) setResult({ reference, materials: new Map(materials.map(item => [item.productId, item])) })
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
  }, [reference, enabled])
  if (!enabled || !reference) return null
  return result?.reference === reference ? result : { loading: true }
}

export function materialPurchaseInfo(line, orders) {
  const stock = materialStockQuantity(line)
  const shortage = materialOrderQuantity(line)
  const order = orders?.materials?.get(line.productId)
  const pending = orders?.loading || orders?.error ? null : pendingOrderQuantity(shortage, stock, order)
  return { stock, pending, numbers: order?.numbers || [] }
}
