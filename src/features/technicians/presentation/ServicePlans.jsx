import React, { lazy, Suspense, useEffect, useState } from 'react'
import { cctvRepository } from '../../../infrastructure/repositories/cctv-repository.mjs'
import { serviceTypesLabel } from '../../../domain/services/multi-service.mjs'
import Icon from '../../../components/ui/Icon.jsx'
import './service-plans.css'

const ServicePlanViewer = lazy(() => import('./ServicePlanViewer.jsx'))

export function isCameraService(record) {
  return !record.vehicleControl && !record.subscriberReservation && !record.awaitingConfirmation &&
    /\b(c[aá]maras?|cctv)\b/i.test(serviceTypesLabel(record))
}

export function useServicePlans(records, userId) {
  const key = JSON.stringify(records.map(record => [String(record.id), record.customerId, record.clientAccount, userId, record.startedAt]))
  const [result, setResult] = useState(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const ids = JSON.parse(key).map(([id]) => id)
    if (!ids.length) return
    const controller = new AbortController()
    const { signal } = controller
    let busy = false
    const refresh = async () => {
      if (busy || document.hidden) return
      busy = true
      try {
        const summaries = new Map()
        for (let i = 0; i < ids.length; i += 50) {
          const { services } = await cctvRepository.servicePlans(ids.slice(i, i + 50), { signal })
          if (signal.aborted) return
          for (const item of services) summaries.set(item.serviceId, item)
        }
        setResult({ key, summaries })
      } catch {
        if (!signal.aborted) setResult({ key, failed: true })
      } finally { busy = false }
    }
    void refresh()
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', refresh)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [key, retry])
  return {
    summary: id => result?.key === key ? result.summaries?.get(String(id)) : null,
    failed: result?.key === key && result.failed,
    refresh: () => setRetry(value => value + 1)
  }
}

export default function ServicePlans({ record, plans, pending = false }) {
  const [open, setOpen] = useState(false)
  const summary = plans.summary(record.id)
  if (plans.failed) return <div className="tech-plans">No se pudo consultar CCTV.
    <button title="Volvé a consultar las cámaras y los planos del objetivo." type="button" className="secondary" onClick={plans.refresh}>Reintentar</button>
  </div>
  if (!summary) return null
  const restricted = pending || summary.contactPendingStart
  return <div className="tech-plans">
    <span><Icon name="cctv" size={18} />Cámaras instaladas <strong>{summary.cameraCount ?? 'Sin informar'}</strong></span>
    {restricted && summary.planCount > 0 ? <small>Planos disponibles al iniciar el servicio.</small> : summary.planCount > 0 ? <button title="Abrí los planos vigentes de este objetivo sin salir del servicio." type="button" className="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Icon name="eye" size={17} />Ver planos ({summary.planCount})
    </button> : <small>Sin planos disponibles</small>}
    {open && !restricted && <Suspense fallback={<small role="status">Abriendo planos…</small>}>
      <ServicePlanViewer key={summary.customerId} summary={summary} client={record.client} onClose={() => setOpen(false)} />
    </Suspense>}
  </div>
}
