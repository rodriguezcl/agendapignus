import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import React, { useMemo, useRef, useState } from 'react'
import EditorModal from '../../../components/ui/EditorModal.jsx'
import { normalizeSearchText } from '../../../domain/shared/normalization.mjs'
import { accountLabel } from '../budget-api.mjs'

export default function BudgetCreate({ customers, assignees, serviceTypes, api, onSaved, onClose, sourceTicket }) {
  const [search, setSearch] = useState('')
  const [customer, setCustomer] = useState(() => customers.find(item => item.customerId === String(sourceTicket?.customerId)) || null)
  const [responsibles, setResponsibles] = useState([])
  const [serviceId, setServiceId] = useState('')
  const [observations, setObservations] = useState(() => sourceTicket?.title || '')
  const initialDraft = useRef({ customer, observations })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const attempt = useRef(null)
  const submitting = useRef(false)
  const matches = useMemo(() => {
    const term = normalizeSearchText(search)
    if (!term) return []
    return customers.filter(item => normalizeSearchText(accountLabel(item)).includes(term)).slice(0, 12)
  }, [customers, search])

  const chooseCustomer = item => {
    setCustomer(item)
    setSearch('')
  }
  const toggle = id => setResponsibles(ids => ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id])
  const ready = serviceTypes.some(type => type.id === serviceId) && observations.trim() && responsibles.length > 0 && !search.trim()
  async function submit(event) {
    event.preventDefault()
    if (!ready || submitting.current) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const draft = { customerId: customer?.customerId || '', serviceId, observations: observations.trim(), assigneeIds: [...responsibles].sort() }
      if (sourceTicket) draft.ticketId = sourceTicket.id
      const key = JSON.stringify(draft)
      if (attempt.current?.key !== key) attempt.current = { key, commandId: crypto.randomUUID() }
      const { request } = await api.create({ ...draft, commandId: attempt.current.commandId })
      onSaved(request)
    } catch (failure) {
      setError(failure.message)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <EditorModal active title="Nueva solicitud de presupuesto" eyebrow="PRESUPUESTOS" onClose={onClose}
    busy={busy} dirty={Boolean(observations !== initialDraft.current.observations || serviceId || responsibles.length || customer !== initialDraft.current.customer || search)}>
    {({ requestClose }) => <form className="budget-form" onSubmit={submit}>
      {sourceTicket && <p className="budget-notice">Solicitud vinculada a {sourceTicket.number}</p>}
      <div className="budget-field">
        {customer ? <>
          <span>Cuenta vinculada</span>
          <div className="budget-customer-choice"><strong>{accountLabel(customer)}</strong>
            <button title="Quitá la cuenta vinculada a la solicitud." type="button" className="secondary" disabled={busy} onClick={() => chooseCustomer(null)}>Quitar cuenta</button>
          </div>
        </> : <>
          <label htmlFor="budget-customer">Cuenta (opcional)</label>
          <input id="budget-customer" type="search" aria-label="Cuenta (opcional)" value={search} disabled={busy} placeholder="Buscar por código o nombre"
            onChange={event => setSearch(event.target.value)} />
          {search.trim() && <div className="budget-customer-results">
            {matches.map(item => <button title="Vinculá esta cuenta al presupuesto que estás cargando." type="button" key={item.customerId} className="secondary" disabled={busy}
              onClick={() => chooseCustomer(item)}>{accountLabel(item)}</button>)}
            {!matches.length && <p role="status">No se encontraron cuentas.</p>}
            <button title="Continuá la solicitud sin vincular una cuenta." type="button" className="secondary" disabled={busy} onClick={() => chooseCustomer(null)}>Continuar sin cuenta</button>
          </div>}
        </>}
      </div>
      <div className="budget-field">
        <label htmlFor="budget-service-type">Tipo de servicio</label>
        <AlphabeticalSelect id="budget-service-type" required value={serviceId} disabled={busy || !serviceTypes.length} onChange={event => setServiceId(event.target.value)}>
          <option value="">Seleccioná el tipo de servicio</option>
          {serviceTypes.map(type => <option key={type.id} value={type.id}>{type.name}</option>)}
        </AlphabeticalSelect>
        {!serviceTypes.length && <small>No hay tipos de servicio activos en el catálogo.</small>}
      </div>
      <label className="budget-field">Observaciones
        <textarea required rows={5} maxLength={10000} value={observations} disabled={busy}
          placeholder="Detallá qué necesita el cliente. Si aún no tiene cuenta, incluí su nombre y contacto."
          onChange={event => setObservations(event.target.value)} />
      </label>
      <fieldset className="budget-assignees" disabled={busy}>
        <legend>Responsables</legend>
        {assignees.map(person => <label key={person.id}>
          <input type="checkbox" checked={responsibles.includes(person.id)} onChange={() => toggle(person.id)} />{person.name}
        </label>)}
        <small>{assignees.length ? 'Elegí uno o más responsables. Cada uno verá el recordatorio hasta que alguno procese la solicitud con el PDF.' : 'No hay responsables habilitados para recibir solicitudes.'}</small>
      </fieldset>
      {error && <p className="budget-error" role="alert">{error}</p>}
      <div className="budget-actions">
        <button title="Cerrá el formulario sin crear la solicitud." type="button" className="secondary" disabled={busy} onClick={requestClose}>Cancelar</button>
        <button title="Registrá la solicitud y avisá a los responsables elegidos." className="primary" disabled={busy || !ready}>{busy ? 'Guardando…' : 'Crear solicitud'}</button>
      </div>
    </form>}
  </EditorModal>
}
