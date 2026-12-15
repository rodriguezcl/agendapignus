import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import React, { useEffect, useState } from 'react'
import ModuleIntroduction from '../../../components/ModuleIntroduction.jsx'
import Icon from '../../../components/ui/Icon.jsx'
import { accountLabel, budgetApi, budgetDate } from '../budget-api.mjs'
import BudgetCreate from './BudgetCreate.jsx'
import BudgetDetail, { BudgetStatus } from './BudgetDetail.jsx'
import './budgets.css'

export default function Budgets({ initialRequestId = '', sourceTicket, openRequestKey, onChange, api = budgetApi }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  const [filter, setFilter] = useState('')
  const [cursor, setCursor] = useState(null)
  const [creating, setCreating] = useState(() => sourceTicket || false)
  const [selectedId, setSelectedId] = useState(initialRequestId)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (initialRequestId) {
      setCreating(false)
      setSelectedId(initialRequestId)
    } else if (sourceTicket) {
      setSelectedId('')
      setCreating(sourceTicket)
    }
  }, [initialRequestId, openRequestKey, sourceTicket])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    api.list(controller.signal, { status: filter, ...cursor }).then(result => {
      if (!controller.signal.aborted) setData(previous => {
        if (!cursor || !previous) return result
        const known = new Set(previous.requests.map(row => row.id))
        return { ...result, requests: [...previous.requests, ...result.requests.filter(row => !known.has(row.id))] }
      })
    }).catch(failure => {
      if (!controller.signal.aborted) {
        if (failure.status === 401 || failure.status === 403) setData(null)
        setError(failure.message)
      }
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [api, reload, filter, cursor])

  function saved(request) {
    setData(previous => previous && ({
      ...previous,
      requests: previous.requests.some(item => item.id === request.id)
        ? previous.requests.map(item => item.id === request.id ? request : item)
        : [request, ...previous.requests],
    }))
    setCreating(false)
    setNotice(request.status === 'processed' ? 'La solicitud fue procesada y el PDF quedó disponible.' : 'Solicitud de presupuesto creada.')
    setCursor(null)
    setReload(value => value + 1)
    onChange?.()
  }
  const visible = (data?.requests || []).filter(item => !filter || item.status === filter)

  return <div className="budgets-module">
    <ModuleIntroduction><p>Solicitá presupuestos y consultá los documentos que cargaron los responsables.</p></ModuleIntroduction>
    <div className="budgets-toolbar">
      <label className="budget-field">Estado
        <AlphabeticalSelect aria-label="Estado de la solicitud" value={filter} onChange={event => { setCursor(null); setFilter(event.target.value) }}>
          <option value="">Todas las solicitudes</option><option value="pending">Pendientes</option><option value="processed">Procesadas</option>
        </AlphabeticalSelect>
      </label>
      <div className="budget-actions">
        <button title="Volvé a cargar el listado de solicitudes." type="button" className="secondary" disabled={loading} onClick={() => { setCursor(null); setReload(value => value + 1) }}><Icon name="refresh" />Actualizar</button>
        <button title="Abrí el formulario de solicitud de presupuesto." type="button" className="primary" disabled={!data} onClick={() => { setNotice(''); setCreating(true) }}><Icon name="plus" />Nueva solicitud</button>
      </div>
    </div>
    {notice && <p className="budget-notice" role="status">{notice}</p>}
    {error && <p className="budget-error" role="alert">{error}</p>}
    <div className="budgets-table-wrap" aria-busy={loading}>
      <table className="budgets-table" aria-label="Solicitudes de presupuesto">
        <thead><tr><th scope="col">Fecha de solicitud</th><th scope="col">Cuenta y observaciones</th><th scope="col">Tipo de servicio</th><th scope="col">Solicitada por</th>
          <th scope="col">Responsables</th><th scope="col">Estado</th><th scope="col">Acciones</th></tr></thead>
        <tbody>{visible.map(item => <tr key={item.id}>
          <td data-label="Fecha de solicitud">{budgetDate(item.createdAt)}</td>
          <td className="budget-request-summary" data-label="Cuenta y observaciones"><strong>{accountLabel(item.customer)}</strong><span>{item.observations}</span></td>
          <td data-label="Tipo de servicio">{item.serviceType?.name || 'Sin especificar'}</td>
          <td data-label="Solicitada por">{item.createdBy.name}</td>
          <td data-label="Responsables">{item.assignees.map(person => person.name).join(', ')}</td>
          <td data-label="Estado"><BudgetStatus status={item.status} /></td>
          <td><button title="Consultá los datos y documentos de esta solicitud." type="button" className="secondary" onClick={() => { setNotice(''); setSelectedId(item.id) }}>Ver solicitud</button></td>
        </tr>)}</tbody>
      </table>
      {!visible.length && !error && <p className="budget-empty" role="status">{loading ? 'Cargando solicitudes…' : filter ? 'No hay solicitudes con este estado.' : 'Todavía no hay solicitudes de presupuesto.'}</p>}
    </div>
    {data?.more && !error && visible.length > 0 && <button type="button" className="secondary" disabled={loading}
      title="Cargá las siguientes solicitudes con el mismo filtro de estado."
      onClick={() => {
        const last = visible.at(-1)
        setCursor({ beforeAt: last.createdAt, beforeId: last.id })
      }}>Ver más solicitudes</button>}
    {creating && data && <BudgetCreate key={creating?.id || 'new'} sourceTicket={creating === true ? undefined : creating} customers={data.customers} assignees={data.assignees} serviceTypes={data.serviceTypes || []} api={api} onSaved={saved} onClose={() => setCreating(false)} />}
    {selectedId && <BudgetDetail key={selectedId} id={selectedId} api={api} onSaved={saved} onSeen={onChange} onClose={() => setSelectedId('')} />}
  </div>
}
