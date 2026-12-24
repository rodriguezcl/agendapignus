import { noticeFreshness, scheduleNotices } from '../../infrastructure/http/notice-freshness.mjs'
import { useCallback, useEffect, useState } from 'react'
import { requestJson } from '../../infrastructure/http/json-request.mjs'

const emptyItems = []

export default function useBudgetNotifications({ enabled, userKey }) {
  const [snapshot, setSnapshot] = useState(null)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(value => value + 1), [])

  useEffect(() => {
    if (!enabled || !userKey) {
      setSnapshot(null)
      return
    }
    const controller = new AbortController()
    let loading = false
    const freshness = noticeFreshness()
    async function load(event) {
      if (freshness.skip(event)) return
      if (loading || document.hidden) return
      poll.requested()
      loading = true
      try {
        const { requests, completed = [] } = await requestJson('/api/budgets/pending', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
        if (controller.signal.aborted) return
        const items = requests.map(request => ({
          customerId: request.customer?.customerId || request.customer?.id,
          clientAccount: request.customer?.account,
          id: `budget:${request.id}`,
          title: request.customer?.name ? `Presupuesto pendiente · ${request.customer.name}` : 'Presupuesto pendiente',
          detail: [request.createdBy?.name, request.observations?.slice(0, 120)].filter(Boolean).join(' · '),
          target: { type: 'budget', id: request.id }
        }))
        const readyNotices = completed.map(request => ({
          customerId: request.customer?.customerId || request.customer?.id,
          clientAccount: request.customer?.account,
          id: `budget-ready:${request.id}`,
          title: request.customer?.name ? `Presupuesto listo · ${request.customer.name}` : 'Presupuesto listo para descargar',
          detail: request.processedBy?.name ? `${request.processedBy.name} adjuntó el PDF. Abrí la solicitud para descargarlo.` : 'Abrí la solicitud para descargar el PDF.',
          target: { type: 'budget', id: request.id }
        }))
        freshness.received()
        setSnapshot({ userKey, items: [...readyNotices, ...items] })
      } catch (error) {
        if (!controller.signal.aborted && [401, 403].includes(error.status)) setSnapshot(null)
      } finally {
        loading = false
      }
    }
    const poll = scheduleNotices('budgets', load, 60000)
    if (revision) void load()
    window.addEventListener('focus', load)
    window.addEventListener('online', load)
    document.addEventListener('visibilitychange', load)
    return () => {
      controller.abort()
      poll.stop()
      window.removeEventListener('focus', load)
      window.removeEventListener('online', load)
      document.removeEventListener('visibilitychange', load)
    }
  }, [enabled, userKey, revision])

  const ready = Boolean(enabled && userKey && snapshot?.userKey === userKey)
  return { ready, items: ready ? snapshot.items : emptyItems, refresh }
}
