import { useActionPermissions } from '../../../presentation/hooks/useActionPermissions.mjs'
import ModuleIntroduction from '../../../components/ModuleIntroduction.jsx'
import React, { useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import EditorModal from '../../../components/ui/EditorModal.jsx'
import RequiredLabel from '../../../presentation/components/forms/RequiredLabel.jsx'
import {
  MAX_SERVICE_ESTIMATED_MINUTES,
  normalizeServiceEstimatedMinutes
} from '../../../domain/agenda/service-scheduling.mjs'
import { formatServiceEstimatedTime } from '../../../domain/services/service.mjs'
import { sortServicesAlphabetically } from '../../../domain/services/service-order.mjs'
import {
  blankService,
  buildServiceRecord,
  editableService,
  serviceIsReferenced
} from '../../../domain/services/service-catalog.mjs'
import { saveCatalogRecord } from '../../../infrastructure/repositories/confirmed-catalog-write.mjs'
import { serviceCatalogRepository } from '../../../infrastructure/repositories/service-catalog-repository.mjs'

export default function ServiceTypes({ services, setServices, setNotice, ask, stateRevision, refreshRemoteState, history = [], teams = [], weekly = {} }) {
  const { can, user } = useActionPermissions()
  const canEdit = can('services.edit') || can('services.duration')
  refreshRemoteState = refreshRemoteState || globalThis.__pignusRefreshRemoteState
  const orderedServices = React.useMemo(() => sortServicesAlphabetically(services), [services])
  const draftId = React.useRef(null)
  const [form, setForm] = useState(blankService)
  const [editing, setEditing] = useState(null)
  const [open, setOpen] = useState(false)
  const duration = normalizeServiceEstimatedMinutes(form.estimatedMinutes)
  const durationHours = Math.floor(duration / 60)
  const durationMinutes = duration % 60

  const updateDuration = (hours, minutes) => {
    const total = Math.min(MAX_SERVICE_ESTIMATED_MINUTES, Math.max(15, Number(hours) * 60 + Number(minutes)))
    setForm(previous => ({ ...previous, estimatedMinutes: total }))
  }

  const save = event => {
    event.preventDefault()
    if (editing ? !canEdit : !can('services.create')) return
    let record
    try {
      record = buildServiceRecord(form, editing, () => draftId.current)
    } catch (error) {
      setNotice(error.message)
      return
    }
    const previous = editing ? services.find(service => String(service.id) === String(editing)) : null
    ask(editing ? 'Confirmar edición' : 'Confirmar alta', `¿Querés guardar el tipo de servicio ${record.name}?`, async () => {
      const payload = await saveCatalogRecord({
        collection: 'services', draft: record, previous, actorId: user?.id, refresh: refreshRemoteState,
        write: () => editing
          ? serviceCatalogRepository.update(record, previous, stateRevision)
          : serviceCatalogRepository.create(record, stateRevision)
      })
      if (!refreshRemoteState) setServices(payload.services)
      setOpen(false)
      setEditing(null)
      setNotice(payload.refreshFailed ? 'Tipo de servicio guardado. Actualizá el listado para ver el cambio.' : 'El tipo de servicio fue guardado correctamente.')
    })
  }

  const removeService = async service => {
    if (!can('services.delete')) return
    if (!can('services.status') && serviceIsReferenced(service.id, history, teams, weekly)) {
      setNotice('Este tipo de servicio tiene registros vinculados. Necesitás permiso para desactivarlo.')
      return
    }
    const payload = await serviceCatalogRepository.remove(service, stateRevision)
    if (refreshRemoteState) await refreshRemoteState()
    else setServices(payload.services || [])
    setNotice(payload.outcome === 'deactivated'
      ? 'El servicio tiene registros vinculados: se marcó como inactivo en lugar de eliminarlo.'
      : 'El tipo de servicio fue eliminado.')
  }

  const toggleStatus = async service => {
    if (!can('services.status')) return
    const payload = await serviceCatalogRepository.toggleStatus(service, stateRevision)
    if (refreshRemoteState) await refreshRemoteState()
    else setServices(payload.services || [])
    setNotice(`El tipo de servicio fue marcado como ${payload.service?.status?.toLowerCase() || 'actualizado'}.`)
  }

  const startCreate = () => {
    draftId.current = globalThis.crypto?.randomUUID?.() || Date.now()
    setForm(blankService())
    setEditing(null)
    setOpen(true)
  }

  const startEdit = service => {
    setForm(editableService(service))
    setEditing(service.id)
    setOpen(true)
  }

  return <>
    <div className="module-intro">
      <ModuleIntroduction><p className="eyebrow">CATÁLOGO OPERATIVO</p><h1>Tipos de servicio</h1><p>Administrá los servicios disponibles para planificar en la agenda técnica.</p></ModuleIntroduction>
      {can('services.create') && <button title="Creá un tipo de servicio para utilizarlo en la planificación." className="primary" onClick={startCreate}><Icon name="plus" />Nuevo servicio</button>}
    </div>
    {open && <EditorModal active={Boolean(editing)} title="Editar tipo de servicio" onClose={() => setOpen(false)}><form className="service-form" onSubmit={save}>
      <label><RequiredLabel>Nombre del servicio</RequiredLabel><input disabled={Boolean(editing) && !can('services.edit')} required value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
      <label>Descripción<input disabled={Boolean(editing) && !can('services.edit')} value={form.description} onChange={event => setForm({ ...form, description: event.target.value })} /></label>
      <div className="service-duration-field"><span><RequiredLabel>Tiempo estimado</RequiredLabel></span><div className="service-duration-inputs">
        <label><input aria-label="Horas estimadas" disabled={Boolean(editing) && !can('services.duration')} required type="number" inputMode="numeric" min="0" max="12" step="1" value={durationHours} onChange={event => updateDuration(event.target.value, durationMinutes)} /><small>h</small></label>
        <label><select aria-label="Minutos estimados" disabled={Boolean(editing) && !can('services.duration')} value={durationMinutes} onChange={event => updateDuration(durationHours, event.target.value)}><option value="0">00</option><option value="15">15</option><option value="30">30</option><option value="45">45</option></select><small>min</small></label>
      </div></div>
      <div className="service-form-actions">
      <button title="Guardá el nombre y la configuración de este tipo de servicio." className="primary"><Icon name="check" />{editing ? 'Guardar cambios' : 'Guardar servicio'}</button>
      <button title="Cerrá el formulario sin guardar los cambios del tipo de servicio." type="button" className="secondary" onClick={() => setOpen(false)}>Cancelar</button>
      </div>
    </form></EditorModal>}
    <div className="data-card services-table">
      <div className="table-head"><span>Servicio</span><span>Descripción</span><span>Tiempo estimado</span><span>Estado</span><span>Acciones</span></div>
      {orderedServices.map(service => <div className="service-row" key={service.id}>
        <b>{service.name}</b><span>{service.description || 'Sin descripción'}</span><strong className="service-duration-value">{formatServiceEstimatedTime(service.estimatedMinutes)}</strong>
        <div><button disabled={service.system || !can('services.status')} aria-label={`${service.status === 'Activo' ? 'Desactivar' : 'Activar'} ${service.name}`} aria-pressed={service.status === 'Activo'} title={service.system ? 'Este servicio interno está administrado por el sistema y no se puede desactivar aquí.' : service.status === 'Activo' ? 'Desactivá este tipo de servicio para dejar de ofrecerlo en nuevas planificaciones.' : 'Activá este tipo de servicio para poder seleccionarlo al planificar.'} className={`status ${service.status === 'Activo' ? 'on' : ''}`} onClick={() => ask('Cambiar estado', `¿Querés marcar ${service.name} como ${service.status === 'Activo' ? 'inactivo' : 'activo'}?`, () => toggleStatus(service))}>{service.status}</button></div>
        <div className="row-actions">{service.system ? <em className="system-service-chip">Servicio del sistema</em> : <>{canEdit && <button title="Modificá el nombre y la configuración de este tipo de servicio." aria-label={`Editar ${service.name}`} onClick={() => startEdit(service)}><Icon name="edit" size={16} /></button>}{can('services.delete') && <button className="delete" title="Solicitá eliminar este tipo de servicio del catálogo." aria-label={`Eliminar ${service.name}`} onClick={() => ask('Eliminar servicio', `¿Querés eliminar ${service.name}?`, () => removeService(service), true)}><Icon name="trash" size={16} /></button>}</>}</div>
      </div>)}
    </div>
  </>
}
