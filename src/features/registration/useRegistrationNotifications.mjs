import { useEffect, useState } from 'react'
import { readList } from '../../infrastructure/http/json-request.mjs'
import { isRegistrationNotice } from '../../../shared/registration/notifications.mjs'

const empty = { key: null, items: [], stale: false }
const valid = data => Array.isArray(data.items) && data.items.every(isRegistrationNotice)

export default function useRegistrationNotifications({ enabled, userKey }) {
  const [snapshot, setSnapshot] = useState(empty)
  useEffect(() => {
    setSnapshot(empty)
    if (!enabled || !userKey) return
    const controller = new AbortController()
    const { signal } = controller
    let running = false
    const refresh = async () => {
      if (signal.aborted || running || document.hidden) return
      running = true
      try {
        const data = await readList('/api/registration/forms?notices=1', valid, { signal })
        if (!signal.aborted) setSnapshot({ key: userKey, items: data.items, stale: false })
      } catch (error) {
        if (!signal.aborted) setSnapshot(previous => [401, 403].includes(error.status)
          ? empty : { ...previous, stale: true })
      } finally { running = false }
    }
    refresh()
    const timer = setInterval(refresh, 30000)
    const events = ['focus', 'registration-changed', 'tickets-changed', 'agenda-form-linked']
    for (const event of events) window.addEventListener(event, refresh)
    return () => {
      controller.abort()
      clearInterval(timer)
      for (const event of events) window.removeEventListener(event, refresh)
    }
  }, [enabled, userKey])
  const ready = enabled && snapshot.key === userKey
  return { items: ready ? snapshot.items : empty.items, ready, stale: enabled && snapshot.stale }
}
