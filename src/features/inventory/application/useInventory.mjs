import { useCallback, useEffect, useRef, useState } from 'react'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import { materialOrdersChanged } from '../../services/application/service-material-orders.mjs'
import { usePermissions } from '../../../presentation/contexts/permissions-context.jsx'

export const inventoryChanged = 'pignus-inventory-changed'
export function useInventory(enabled = true, serviceId, view) {
  const { user } = usePermissions()
  const actorId = user?.id
  const [read, setRead] = useState(null)
  const [revision, setRevision] = useState(0)
  const attempt = useRef(null)
  const submitting = useRef(false)
  const reading = useRef(null)
  const source = useRef({})
  const refresh = useCallback(() => setRevision(value => value + 1), [])
  const query = new URLSearchParams()
  if (serviceId) query.set('service', serviceId)
  if (view || serviceId) query.set('view', view || 'balances')
  const endpoint = '/api/inventory' + (query.size ? '?' + query : '')
  const scope = JSON.stringify([actorId, endpoint])
  const current = enabled && read?.scope === scope ? read : null
  const retryKey = actorId == null ? null : 'pignus:inventory:pending:' + actorId + ':' + (serviceId || '')

  useEffect(() => {
    attempt.current = null
  }, [endpoint, enabled, actorId])
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    reading.current = { controller, scope }
    setRead(previous => ({ scope, inventory: previous?.scope === scope ? previous.inventory : null, error: '', loading: true }))
    // React can unmount and immediately remount this effect before the first request starts.
    queueMicrotask(async () => {
      if (controller.signal.aborted) return
      try {
        const result = await requestJson(endpoint, { signal: controller.signal, cache: 'no-store' })
        if (view === 'stock' && (!result.centralId || !Array.isArray(result.balances) || !Array.isArray(result.locations))) {
          throw new Error('La respuesta de stock está incompleta.')
        }
        if (!controller.signal.aborted) setRead({ scope, inventory: result, loading: false, error: '' })
      } catch (failure) {
        if (!controller.signal.aborted) setRead(previous => ({ scope, inventory: view === 'stock' ? null : previous?.inventory,
          loading: false, error: failure.message }))
      } finally {
        if (reading.current?.controller === controller) reading.current = null
      }
    })
    return () => {
      controller.abort()
      if (reading.current?.controller === controller) reading.current = null
    }
  }, [enabled, endpoint, scope, revision, view])
  useEffect(() => {
    if (!enabled) return
    const onFocus = () => { if (!document.hidden && !reading.current && !submitting.current) refresh() }
    const onOrdersChanged = event => {
      if (event.detail?.source !== source.current || event.detail.scope !== scope) refresh()
    }
    window.addEventListener(materialOrdersChanged, onOrdersChanged)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener(materialOrdersChanged, onOrdersChanged)
      window.removeEventListener('focus', onFocus)
    }
  }, [enabled, refresh, scope])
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
      const writeEndpoint = view === 'stock' ? '/api/inventory?view=balances' : endpoint
      const result = await requestJson(writeEndpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, commandId: attempt.current.id }) })
      if (reading.current?.scope === scope) {
        reading.current.controller.abort()
        reading.current = null
      }
      setRead(previous => previous?.scope === scope ? { scope, inventory: result, loading: false, error: '' } : previous)
      attempt.current = null
      try { if (retryKey) sessionStorage.removeItem(retryKey) } catch { /* Private browsing. */ }
      window.dispatchEvent(new Event(inventoryChanged))
      window.dispatchEvent(new CustomEvent(materialOrdersChanged, { detail: { source: source.current, scope } }))
      return result
    } catch (failure) {
      if (failure.status === 409) refresh()
      throw failure
    } finally {
      submitting.current = false
    }
  }, [endpoint, scope, refresh, retryKey, view])
  return { inventory: current?.inventory ?? null, loading: enabled && (current?.loading ?? true), error: current?.error || '', refresh, command }
}
