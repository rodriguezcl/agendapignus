import { useEffect, useState } from 'react'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import { materialOrdersChanged } from '../../services/application/service-material-orders.mjs'

export function useMaterialOrderNotices({ enabled, userKey, revision, endpoint = '/api/material-orders?notice=1' }) {
  const [snapshot, setSnapshot] = useState(null)

  useEffect(() => {
    if (!enabled || !userKey) { setSnapshot(null); return }
    let request
    const refresh = async () => {
      if (document.hidden) return
      request?.abort()
      const controller = new AbortController()
      request = controller
      try {
        const { items } = await requestJson(endpoint, { signal: controller.signal, cache: 'no-store' })
        if (!controller.signal.aborted) setSnapshot({ userKey, items })
      } catch (error) {
        if (!controller.signal.aborted && [401, 403].includes(error.status)) setSnapshot(null)
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener(materialOrdersChanged, refresh)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      request?.abort()
      window.clearInterval(timer)
      window.removeEventListener(materialOrdersChanged, refresh)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [enabled, userKey, revision, endpoint])

  const ready = enabled && snapshot?.userKey === userKey
  return { ready, items: ready ? snapshot.items : [] }
}
