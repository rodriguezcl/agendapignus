import { useCallback, useEffect, useRef, useState } from 'react'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import { materialOrdersChanged } from '../../services/application/service-material-orders.mjs'
import { usePermissions } from '../../../presentation/contexts/permissions-context.jsx'

export const inventoryChanged = 'pignus-inventory-changed'
export function useInventory(enabled = true, serviceId) {
  const { user } = usePermissions()
  const actorId = user?.id
  const [inventory, setInventory] = useState(null)
  const [loading, setLoading] = useState(Boolean(enabled))
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const attempt = useRef(null)
  const submitting = useRef(false)
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  const endpoint = '/api/inventory' + (serviceId ? '?' + new URLSearchParams({ service: serviceId }) : '')
  const retryKey = actorId == null ? null : 'pignus:inventory:pending:' + actorId + ':' + (serviceId || '')

  useEffect(() => {
    setInventory(null)
    attempt.current = null
  }, [endpoint, enabled, actorId])
  useEffect(() => {
    if (!enabled) { setLoading(false); return }
    const controller = new AbortController()
    setLoading(true)
    setError('')
    requestJson(endpoint, { signal: controller.signal, cache: 'no-store' })
      .then(result => { if (!controller.signal.aborted) setInventory(result) })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [enabled, endpoint, revision, actorId])
  useEffect(() => {
    if (!enabled) return
    const onFocus = () => { if (!document.hidden) refresh() }
    window.addEventListener(materialOrdersChanged, refresh)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener(materialOrdersChanged, refresh)
      window.removeEventListener('focus', onFocus)
    }
  }, [enabled, refresh])
  const command = useCallback(async input => {
    if (submitting.current) throw new Error('Esperá a que termine el movimiento en curso.')
    const key = JSON.stringify(input)
    if (attempt.current?.key !== key) {
      let saved
      try { if (retryKey) saved = JSON.parse(sessionStorage.getItem(retryKey)) } catch { /* Session storage is optional. */ }
      attempt.current = saved?.key === key && saved.id ? saved : { key, id: crypto.randomUUID() }
      try { if (retryKey) sessionStorage.setItem(retryKey, JSON.stringify(attempt.current)) } catch { /* The in-memory retry still works. */ }
    }
    submitting.current = true
    try {
      const result = await requestJson(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, commandId: attempt.current.id }) })
      setInventory(result)
      attempt.current = null
      try { if (retryKey) sessionStorage.removeItem(retryKey) } catch { /* Private browsing. */ }
      window.dispatchEvent(new Event(inventoryChanged))
      window.dispatchEvent(new Event(materialOrdersChanged))
      return result
    } catch (failure) {
      if (failure.status === 409) refresh()
      throw failure
    } finally {
      submitting.current = false
    }
  }, [endpoint, refresh, retryKey])
  return { inventory, loading, error, refresh, command }
}
