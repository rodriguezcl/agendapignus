import { noticeFreshness, scheduleNotices } from '../../infrastructure/http/notice-freshness.mjs'
import { useEffect, useState } from 'react'
import { readList } from '../../infrastructure/http/json-request.mjs'
import { affectsRegistration, isRegistrationNotice, registrationDetail, registrationRefreshMs } from '../../../shared/registration/notifications.mjs'

const empty = { key: null, items: [], stale: false }
const valid = data => Array.isArray(data.items) && data.items.every(isRegistrationNotice)

export default function useRegistrationNotifications({ enabled, userKey }) {
  const [snapshot, setSnapshot] = useState(empty)
  useEffect(() => {
    setSnapshot(empty)
    if (!enabled || !userKey) return
    const controller = new AbortController()
    const { signal } = controller
    let running = false, invalidated = false
    const freshness = noticeFreshness()
    const refresh = async event => {
      if (freshness.skip(event)) return
      if (signal.aborted || running || document.hidden) return
      poll.requested()
      running = true
      invalidated = false
      try {
        const data = await readList('/api/registration/forms?notices=1', valid, { signal })
        if (!signal.aborted && !invalidated) {
          freshness.received()
          setSnapshot({
            key: userKey, items: data.items, stale: false,
            legacyDetails: data.legacyDetails, receivedAt: Date.now()
          })
        }
      } catch (error) {
        if (!signal.aborted) setSnapshot(previous => [401, 403].includes(error.status)
          ? empty : { ...previous, stale: true })
      } finally {
        running = false
        if (invalidated) refresh()
      }
    }
    const changed = event => {
      if (!affectsRegistration(event)) return
      invalidated = true
      setSnapshot(previous => ({ ...previous, legacyDetails: undefined }))
      refresh()
    }
    const poll = scheduleNotices('forms', refresh, registrationRefreshMs)
    window.addEventListener('focus', refresh)
    const events = ['registration-changed', 'tickets-changed', 'agenda-form-linked']
    for (const event of events) window.addEventListener(event, changed)
    return () => {
      controller.abort()
      poll.stop()
      window.removeEventListener('focus', refresh)
      for (const event of events) window.removeEventListener(event, changed)
    }
  }, [enabled, userKey])
  const ready = enabled && snapshot.key === userKey
  return { items: ready ? snapshot.items : empty.items, ready, stale: enabled && snapshot.stale,
    detailFor: target => ready ? registrationDetail(snapshot, userKey, target) : undefined }
}
