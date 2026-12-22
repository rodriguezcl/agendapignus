import { noticeFreshness } from '../../../infrastructure/http/notice-freshness.mjs'
import { useEffect, useRef, useState } from 'react'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import { materialOrdersChanged } from '../../services/application/service-material-orders.mjs'

export function useMaterialOrderNotices({ inventoryEnabled, ordersEnabled, userKey, revision }) {
  const [snapshot, setSnapshot] = useState(null)
  const refreshOrders = useRef(null)
  const lastRevision = useRef({ userKey, revision })

  useEffect(() => {
    if (!userKey || (!inventoryEnabled && !ordersEnabled)) { setSnapshot(null); return }
    const controller = new AbortController()
    const freshness = noticeFreshness()
    let active = false, queuedInventory = false, queuedOrders = false

    function publish(inventory, materialOrders) {
      if (controller.signal.aborted) return
      setSnapshot(previous => {
        const current = previous?.userKey === userKey ? previous : { userKey }
        const next = { userKey, inventory: Array.isArray(inventory) ? inventory : current.inventory,
          materialOrders: Array.isArray(materialOrders) ? materialOrders : current.materialOrders }
        return JSON.stringify(current) === JSON.stringify(next) ? current : next
      })
    }

    async function load(withInventory, withOrders, invalidate = false) {
      if (invalidate) freshness.invalidate()
      if (document.hidden || controller.signal.aborted || !(withInventory || withOrders)) return
      if (active) {
        // A saved change needs a fresh read after the request already in flight.
        // Multiple visibility/focus events for that same read do not.
        if (invalidate || withInventory && !active.inventory || withOrders && !active.orders) {
          queuedInventory ||= withInventory
          queuedOrders ||= withOrders
        }
        return
      }
      active = { inventory: withInventory, orders: withOrders }
      const together = withInventory && withOrders
      const endpoint = together ? '/api/inventory?notice=1&materials=1' :
        withInventory ? '/api/inventory?notice=1' : '/api/material-orders?notice=1'
      try {
        const result = await requestJson(endpoint, { signal: controller.signal, cache: 'no-store' })
        if (withInventory === inventoryEnabled && withOrders === ordersEnabled &&
            (together ? Array.isArray(result.inventory) && Array.isArray(result.materialOrders) : Array.isArray(result.items))) freshness.received()
        publish(together ? result.inventory : withInventory ? result.items : null, together ? result.materialOrders : withOrders ? result.items : null)
      } catch (failure) {
        if (!controller.signal.aborted && [401, 403].includes(failure.status)) publish(withInventory ? [] : null, withOrders ? [] : null)
      } finally {
        active = false
        const againInventory = queuedInventory, againOrders = queuedOrders
        queuedInventory = false; queuedOrders = false
        if (againInventory || againOrders) void load(againInventory, againOrders)
      }
    }
    const refresh = event => { if (!freshness.skip(event)) return load(inventoryEnabled, ordersEnabled) }
    const changed = () => load(inventoryEnabled, ordersEnabled, true)
    refreshOrders.current = () => load(false, ordersEnabled, true)
    // The initial request already covers the revision that enabled these notices.
    lastRevision.current = { userKey, revision }
    void refresh()
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener(materialOrdersChanged, changed)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      refreshOrders.current = null
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener(materialOrdersChanged, changed)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [inventoryEnabled, ordersEnabled, userKey])

  useEffect(() => {
    const previous = lastRevision.current
    lastRevision.current = { userKey, revision }
    if (previous.userKey === userKey && previous.revision !== revision) refreshOrders.current?.()
  }, [userKey, revision])

  function source(enabled, key) {
    const ready = Boolean(enabled && snapshot?.userKey === userKey && Array.isArray(snapshot[key]))
    return { ready, items: ready ? snapshot[key] : [] }
  }
  return { inventoryNoticeState: source(inventoryEnabled, 'inventory'), materialOrderNoticeState: source(ordersEnabled, 'materialOrders') }
}
