import React, { useEffect, useState } from 'react'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import { usePermissions } from '../../../presentation/contexts/permissions-context.jsx'
import '../../services/presentation/service-materials-summary.css'

const formatDate = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires'
})

export default function InstalledMaterials({ scope, id }) {
  const { user } = usePermissions()
  const permitted = user?.roleCode === 'administrator'
  const [result, setResult] = useState(null)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!permitted || !id) return
    const controller = new AbortController()
    const query = new URLSearchParams({ installedFor: scope, id: String(id) })
    const load = () => {
      requestJson('/api/inventory?' + query, { signal: controller.signal, cache: 'no-store' })
        .then(({ items }) => { if (!controller.signal.aborted) setResult({ scope, id, items }) })
        .catch(() => { if (!controller.signal.aborted) setResult({ scope, id, error: true }) })
    }
    load()
    window.addEventListener('pignus-inventory-changed', load)
    return () => { controller.abort(); window.removeEventListener('pignus-inventory-changed', load) }
  }, [scope, id, permitted, retry])
  if (!permitted || !id) return null
  const current = result?.scope === scope && result.id === id ? result : null
  return <section className="service-materials-summary" aria-label="Materiales instalados">
    <h3>Materiales instalados</h3>
    {!current ? <p role="status">Consultando instalaciones…</p> : current.error ? <>
      <p role="alert">No se pudieron consultar los materiales instalados.</p>
      <button title="Volvé a consultar los materiales instalados." type="button" className="secondary small" onClick={() => setRetry(n => n + 1)}>Reintentar</button>
    </> : current.items.length ? <ul className="service-materials-summary-lines">
      {current.items.map(item => <li key={item.id}>
        <div><strong>{item.name}</strong>{item.model && <small>{item.model}</small>}
          <small>{item.serviceName}{item.serviceDate && ' · ' + item.serviceDate.split('-').reverse().join('/')}</small>
          <small>Informó {item.actorName} · {formatDate.format(new Date(item.at))}</small>
          {item.custodianName && item.custodianName !== item.actorName && <small>A cargo de {item.custodianName}</small>}
        </div>
        <span>{item.quantity} {item.quantity === 1 ? 'unidad' : 'unidades'}</span>
      </li>)}
    </ul> : <p>Todavía no hay materiales informados como instalados desde Inventario.</p>}
  </section>
}
