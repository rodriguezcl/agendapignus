import { useEffect, useRef, useState } from 'react'
import { requestJson } from '../../infrastructure/http/json-request.mjs'
import { currentLocalDate } from '../../presentation/formatting.mjs'

const endpoint = '/api/technician/agenda-notices'
const empty = []

export default function useTechnicianAgendaNotices({ enabled, userKey }) {
  const [snapshot, setSnapshot] = useState(null)
  const [opened, setOpened] = useState(null)
  const acknowledge = useRef(null)

  useEffect(() => {
    setSnapshot(null)
    setOpened(null)
    if (!enabled || !userKey) return
    const controller = new AbortController()
    const { signal } = controller
    let loading = false, refreshAfterPush = false, ackVersion = 0
    const handleFailure = error => {
      if (!signal.aborted && [401, 403].includes(error.status)) {
        ackVersion++
        setSnapshot(null)
        setOpened(null)
      }
    }
    const refresh = async () => {
      if (signal.aborted || document.hidden || loading) return
      const today = currentLocalDate()
      setSnapshot(previous => previous?.day === today ? previous : null)
      setOpened(previous => previous?.day === today ? previous : null)
      loading = true
      const version = ackVersion
      try {
        const data = await requestJson(endpoint, { signal, cache: 'no-store' })
        if (!signal.aborted && version === ackVersion && data.day === currentLocalDate() && Array.isArray(data.notifications)) {
          setSnapshot({ userKey, day: data.day, items: data.notifications })
        }
      } catch (error) {
        handleFailure(error)
      } finally {
        loading = false
        if (refreshAfterPush) { refreshAfterPush = false; void refresh() }
      }
    }
    const onPush = () => { if (loading) refreshAfterPush = true; else void refresh() }
    acknowledge.current = async id => {
      try {
        await requestJson(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }), signal })
        if (signal.aborted) return
        // An earlier GET must not restore a notice that was just read.
        ackVersion++
        setSnapshot(previous => previous && { ...previous, items: previous.items.filter(notice => notice.id !== id) })
      } catch (error) {
        handleFailure(error)
        // Keep the notice unread if the device could not confirm receipt.
      }
    }
    void refresh()
    const interval = window.setInterval(refresh, 20000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    window.addEventListener('pignus-push-open', onPush)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      acknowledge.current = null
      window.clearInterval(interval)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      window.removeEventListener('pignus-push-open', onPush)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [enabled, userKey])

  const today = currentLocalDate()
  const ready = Boolean(enabled && snapshot?.userKey === userKey && snapshot?.day === today)
  const items = ready ? snapshot.items : empty
  const open = notice => {
    if (!ready || snapshot.day !== currentLocalDate() || !items.some(item => item.id === notice.id)) return
    setOpened({ userKey, day: snapshot.day, notice })
    void acknowledge.current?.(notice.id)
  }
  const selected = enabled && opened?.userKey === userKey && opened?.day === today ? opened.notice : null
  return { enabled, items, ready, open, selected, dismiss: () => setOpened(null) }
}
