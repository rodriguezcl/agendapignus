import { noticeFreshness, scheduleNotices } from '../../infrastructure/http/notice-freshness.mjs'
import { useEffect, useState } from 'react'
import { requestJson } from '../../infrastructure/http/json-request.mjs'

export default function useTicketNotifications({ enabled, userKey }) {
  const [snapshot, setSnapshot] = useState({ userKey: null, items: [] })
  useEffect(() => {
    if (!enabled || !userKey) return
    setSnapshot({ userKey: null, items: [] })
    let disposed = false, running = false, invalidated = false
    const freshness = noticeFreshness()
    const refresh = async event => {
      if (freshness.skip(event)) return
      if (disposed || running || document.hidden) return
      poll.requested()
      running = true
      invalidated = false
      try {
        const result = await requestJson('/api/tickets?view=notifications', { credentials: 'same-origin' })
        if (!disposed && !invalidated && Array.isArray(result.notifications) &&
            result.notifications.every(item => item?.id && typeof item.title === 'string')) {
          freshness.received()
          setSnapshot({ userKey, items: result.notifications })
        }
      } catch (error) {
        // Preserve the last successful snapshot on transient failures.
        if (!disposed && [401, 403].includes(error.status)) setSnapshot({ userKey: null, items: [] })
      } finally {
        running = false
        if (invalidated && !disposed) void refresh()
      }
    }
    const changed = () => { invalidated = true; void refresh() }
    const poll = scheduleNotices('tickets', refresh, 60000)
    window.addEventListener('focus', refresh)
    window.addEventListener('tickets-changed', changed)
    return () => { disposed = true; poll.stop(); window.removeEventListener('focus', refresh); window.removeEventListener('tickets-changed', changed) }
  }, [enabled, userKey])
  return { items: enabled && snapshot.userKey === userKey ? snapshot.items : [], ready: Boolean(enabled && snapshot.userKey === userKey) }
}
