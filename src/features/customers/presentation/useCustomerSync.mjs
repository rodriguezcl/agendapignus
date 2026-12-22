import { createContext, useEffect, useMemo, useRef, useState } from 'react'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'

export const CustomerSyncContext = createContext(null)

const reasons = {
  AUTH_SIGNAL: ['Acceso a Agenda rechazado', 'Hubo un intento sin autorización. Comprobá la PC y su vinculación.'],
  OFFLINE: ['PC sin contacto reciente', 'Verificá la conexión y la tarea automática en Windows.'],
  STALE: ['Padrón sin verificar', 'Falta una sincronización correcta en las últimas dos horas.'],
  FAILED: ['Ejecución con problemas', 'Revisá el último resultado antes de volver a sincronizar.'],
  UNKNOWN: ['Estado sin verificar', 'No se pudo consultar la conexión. Volvé a abrir Estado.']
}

export function syncNotices(status, unavailable) {
  const codes = new Set(status?.alerts || [])
  if (unavailable) codes.add('UNKNOWN')
  return [...codes].filter(code => reasons[code]).map(code => ({
    id: 'customer-sync:' + code,
    soundKeys: ['customer-sync:' + code + ':' + (
      code === 'FAILED' ? status.failure?.since || status.job?.id :
      code === 'STALE' ? status.lastSuccess?.at || status.pairedAt :
      status?.lastSeen || status?.pairedAt || 0
    )],
    title: 'SoftGuard · ' + reasons[code][0],
    detail: code === 'FAILED' && status.failure?.imported
      ? 'Importación guardada. Falta verificar el cierre del informe.'
      : reasons[code][1],
    target: { type: 'customer-sync' }, tone: 'warning'
  }))
}

// One read stream for the admin bell and the accounts panel. Keep responses
// scoped to the session; a GET started before a user action must not undo it.
export function useCustomerSync(enabled, userKey, inAccounts) {
  const [view, setView] = useState(null)
  const [show, setShow] = useState(null)
  const refresh = useRef(null)
  const version = useRef(0)
  const valid = enabled && view?.key === userKey
  const status = valid ? view.status : null
  const unavailable = valid && view.unavailable
  const warn = unavailable && !view.silent
  const items = useMemo(() => syncNotices(status, warn), [status, warn])
  useEffect(() => {
    if (!enabled) { setView(null); return }
    let disposed = false, running = false, again = false, timer, failures = 0
    const controller = new AbortController()
    const poll = async () => {
      clearTimeout(timer)
      if (disposed || document.hidden) return
      if (running) { again = true; return }
      running = true
      const started = version.current
      try {
        const result = await requestJson('/api/customers/sync', { cache: 'no-store', signal: controller.signal })
        if (!disposed && started === version.current) {
          failures = 0
          setView({ key: userKey, status: result, unavailable: false })
        }
      } catch (error) {
        if (!disposed && started === version.current) {
          failures++
          const denied = [401, 403, 404].includes(error.status)
          setView(previous => ({ key: userKey, status: !denied && previous?.key === userKey ? previous.status : null,
            unavailable: true, silent: denied || failures < 2 }))
        }
      } finally {
        running = false
        if (!disposed) {
          timer = setTimeout(poll, again ? 0 : inAccounts ? 10000 : 60000)
          again = false
        }
      }
    }
    refresh.current = poll
    timer = setTimeout(poll, inAccounts ? 0 : 2400)
    document.addEventListener('visibilitychange', poll)
    return () => {
      disposed = true
      controller.abort()
      clearTimeout(timer)
      refresh.current = null
      document.removeEventListener('visibilitychange', poll)
    }
  }, [enabled, userKey, inAccounts])
  return {
    status, unavailable, items, ready: Boolean(valid && !view.silent),
    openRequested: enabled && show === userKey,
    requestOpen: () => setShow(userKey), consumeOpen: () => setShow(null),
    reload: () => refresh.current?.(),
    publish(result) {
      version.current++
      if (result) setView({ key: userKey, status: result, unavailable: false })
      else void refresh.current?.()
    }
  }
}
