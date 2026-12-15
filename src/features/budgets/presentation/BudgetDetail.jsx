import React, { useEffect, useRef, useState } from 'react'
import EditorModal from '../../../components/ui/EditorModal.jsx'
import { accountLabel, budgetDate } from '../budget-api.mjs'
import { usePermissions } from '../../../presentation/contexts/permissions-context.jsx'

export function BudgetStatus({ status }) {
  const processed = status === 'processed'
  return <span className={`budget-status ${processed ? 'budget-status-done' : 'budget-status-pending'}`}>
    {processed ? 'Procesada' : 'Pendiente'}
  </span>
}

export default function BudgetDetail({ id, api, onSaved, onSeen, onClose }) {
  const { user, can } = usePermissions()
  const [request, setRequest] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError('')
    setRequest(null)
    api.detail(id, controller.signal).then(({ request: current }) => {
      if (!controller.signal.aborted) setRequest(current)
    }).catch(failure => {
      if (!controller.signal.aborted) setLoadError(failure.message)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [id, api, retry])

  useEffect(() => {
    if (request?.status !== 'processed' || String(user?.id) !== request.createdBy.id) return
    void api.markSeen(id).then(onSeen).catch(() => {
      // If acknowledgment fails, the notice stays available for a later visit.
    })
  }, [api, id, onSeen, request, user?.id])

  async function process(event) {
    event.preventDefault()
    if (!request?.canProcess || !file || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const { request: processed } = await api.process(id, file)
      setRequest(processed)
      setFile(null)
      onSaved(processed)
    } catch (failure) {
      setError(failure.message)
      if (failure.status === 409 || failure.status === 403 || failure.status === 404) {
        setFile(null)
        setRetry(value => value + 1)
      }
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <EditorModal active title="Solicitud de presupuesto" eyebrow="PRESUPUESTOS" onClose={onClose} busy={busy} dirty={Boolean(file)}>
    {loading && <p role="status">Cargando solicitud…</p>}
    {loadError && <div className="budget-error" role="alert">{loadError} <button title="Volvé a consultar los datos de la solicitud." type="button" className="secondary" onClick={() => setRetry(value => value + 1)}>Reintentar</button></div>}
    {request && <div className="budget-detail">
      <div className="budget-detail-heading"><strong>{accountLabel(request.customer)}</strong><BudgetStatus status={request.status} /></div>
      <dl className="budget-metadata">
        {request.ticket && <div><dt>Ticket de origen</dt><dd>
          {can('tickets.view') && user?.roleCode === 'administrator'
            ? <button title="Abrí el ticket vinculado a esta solicitud." type="button" className="secondary" onClick={() => window.dispatchEvent(new CustomEvent('open-ticket', { detail: { ticketId: request.ticket.id } }))}>Ticket#{request.ticket.number}</button>
            : `Ticket#${request.ticket.number}`}
        </dd></div>}
        <div><dt>Tipo de servicio</dt><dd>{request.serviceType?.name || 'Sin especificar'}</dd></div>
        <div><dt>Solicitada por</dt><dd>{request.createdBy.name}</dd></div>
        <div><dt>Fecha de solicitud</dt><dd>{budgetDate(request.createdAt)}</dd></div>
        <div><dt>Responsables</dt><dd>{request.assignees.map(person => person.name).join(', ')}</dd></div>
      </dl>
      <section><h3>Observaciones</h3><p className="budget-observations">{request.observations}</p></section>
      {request.status === 'processed' && <section className="budget-document">
        <h3>Presupuesto procesado</h3>
        <p>{request.processedBy.name} · {budgetDate(request.processedAt)}</p>
        <a href={api.attachmentUrl(id)} download={request.file.fileName}>Descargar PDF · {request.file.fileName}</a>
      </section>}
      {request.status === 'pending' && request.canProcess && <form className="budget-form budget-resolution" onSubmit={process}>
        <label className="budget-field">Presupuesto en PDF
          <input type="file" accept=".pdf,application/pdf" required disabled={busy} onChange={event => {
            setFile(event.target.files[0] || null)
            setError('')
          }} />
          <small>Hasta 3 MB.</small>
        </label>
        <div className="budget-actions">
          <button title="Procesá la solicitud con el PDF seleccionado." className="primary" disabled={busy || !file}>{busy ? 'Procesando…' : 'Adjuntar PDF y procesar'}</button>
        </div>
      </form>}
    </div>}
    {error && <p className="budget-error" role="alert">{error}</p>}
  </EditorModal>
}
