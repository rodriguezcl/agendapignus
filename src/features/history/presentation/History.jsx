import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import { useActionPermissions } from '../../../presentation/hooks/useActionPermissions.mjs'
import { canWriteRecord } from '../../../domain/access/record-scope.mjs'
import { canCompleteHistoryRecord, historyStatusPermission } from '../application/history-action-permissions.mjs'
import '../../../history-layout.css'
import React, { useState, useEffect, useMemo } from "react";
import HistorySegments from "./HistorySegments.jsx";
import { historyReminderRecords, historyStatusLabel } from "../../../domain/dashboard/dashboard-metrics.mjs";
import controlPause from "../../../../api/_lib/vehicle-controls-pause.cjs";
import { normalizeRoleName, readScope } from "../../../domain/access/permissions.mjs";
import { createHistorySearchIndex, filterHistoryRecords } from "../../../domain/history/history-query.mjs";
import { stampServiceRecord } from "../../agenda/application/agenda-model.mjs";
import ModuleIntroduction from "../../../components/ModuleIntroduction.jsx";
import Icon from "../../../components/ui/Icon.jsx";
import { prettyDate } from "../../../presentation/formatting.mjs";
import { serviceTypesLabel, serviceTypesFor } from "../../../domain/services/multi-service.mjs";
import { HistoryDetail } from "./HistoryDetail.jsx";
import { normalizeSearchText } from "../../../domain/shared/normalization.mjs";
import { serviceRecordFingerprint } from "../../../domain/history/service-concurrency.mjs";
import { serviceColorClass } from "../../services/application/service-fields.mjs";
import { HistoryManagementDetail } from "./HistoryManagementDetail.jsx";

export function History({ history: allHistory, setHistory, customers, services, employees, saleAgents, authUser, canManage = false, persistHistoryContact, persistHistoryRecord, persistHistoryRecordRemoval, historyScheduling, initialFilter = null }) {
  const { can, granular } = useActionPermissions()
  canManage = granular ? ['history.edit', 'history.complete', 'history.reopen', 'history.cancel', 'history.delete', 'history.category', 'planning.linkAccount', 'planning.reservation.link', 'planning.confirm', 'planning.reschedule'].some(key => can(key)) : canManage
  const [reminderFilter, setReminderFilter] = useState(initialFilter)
  useEffect(() => { setReminderFilter(initialFilter) }, [initialFilter])
  const weekly = historyScheduling?.weekly
  const paused = controlPause.vehicleControlsPaused(weekly)
  const history = useMemo(() => {
    const visible = paused
      ? allHistory.filter(record => !controlPause.pausedVehicleControl(record, weekly))
      : allHistory
    return historyReminderRecords(visible, reminderFilter, authUser?.id)
  }, [allHistory, paused, reminderFilter, authUser?.id])
  const supervisorView = granular ? readScope(authUser, 'services') === 'cctv' : (authUser?.roleCode === 'supervisor' || normalizeRoleName(authUser?.role) === 'supervisor')
  const clearReminderFilter = () => setReminderFilter(null)
  return <>{canManage
    ? <HistoryManagement {...{ history, setHistory, customers, services, employees, saleAgents, authUser, persistHistoryRecord, persistHistoryRecordRemoval, historyScheduling, reminderFilter, clearReminderFilter }} />
    : <HistoryReadOnly persistHistoryContact={persistHistoryContact} history={history} customers={customers} supervisorView={supervisorView} reminderFilter={reminderFilter} clearReminderFilter={clearReminderFilter} />}</>
}

export function HistoryReadOnly({ history, customers = [], supervisorView = false, persistHistoryContact, reminderFilter = null, clearReminderFilter = () => {} }) {
  const { can } = useActionPermissions()
  const [contactSaving, setContactSaving] = useState(null)
  const [contactError, setContactError] = useState('')
  const saveContact = async (record, checked) => {
    if (contactSaving !== null || !persistHistoryContact) return
    setContactSaving(record.id); setContactError('')
    try { await persistHistoryContact(record, checked) }
    catch (error) { setContactError(error.message || 'No se pudo guardar Contactado OK. Intentá nuevamente.') }
    finally { setContactSaving(null) }
  }
  const requirementFor = record => customers.find(customer => String(customer.customerId) === String(record.customerId) || customer.account === (record.clientAccount || String(record.client || '').split(' ')[0]))?.cctvRequirement
  const [search, setSearch] = useState('')
  const [detail, setDetail] = useState(null)
  useEffect(() => {
    if (detail && !history.some(record => record.id === detail.id)) setDetail(null)
  }, [detail, history])
  const searchIndex = useMemo(() => createHistorySearchIndex(history), [history])
  const records = useMemo(() => filterHistoryRecords(searchIndex, { search }), [searchIndex, search])
  return <><ModuleIntroduction><p className="eyebrow">{supervisorView ? 'SEGUIMIENTO DE CUENTAS' : 'TRABAJOS REALIZADOS'}</p><h1>{supervisorView ? 'Seguimiento de CCTV' : 'Historial técnico'}</h1><p>{supervisorView ? 'Seguimiento de los abonados y clientes marcados con Servicio de CCTV. Marcá Contactado OK cuando hayas contactado al cliente.' : 'Consulta de solo lectura.'}</p></ModuleIntroduction><div className="accounts-bar history-toolbar"><div className="history-toolbar-footer"><div className="history-toolbar-count"><b>{records.length}</b> {records.length === history.length ? 'trabajos registrados' : 'trabajos encontrados'}</div>{(reminderFilter || search) && <button title="Quitá los filtros de búsqueda para volver a mostrar el listado completo." className="secondary" onClick={() => { setSearch(''); clearReminderFilter() }}><Icon name="close" size={16} />Limpiar filtros</button>}</div><label><Icon name="search" size={16} /><input placeholder="Buscar cliente, servicio o técnico..." value={search} onChange={event => setSearch(event.target.value)} /></label></div>
    {contactError && <p className="field-error" role="alert">{contactError}</p>}
    <HistorySegments records={records} filters={[search, reminderFilter]}>{visibleRecords =>
      <div className={supervisorView ? 'data-card history-table history-supervisor' : 'data-card history-table'}><div className="table-head"><span>Fecha</span><span>Cliente</span><span>Servicio</span><span>Estado</span>{supervisorView && <span>Contactado OK</span>}<span>Detalle</span></div>{visibleRecords.length ? visibleRecords.map(record => { const recordStatus = historyStatusLabel(record); return <div className="history-row" key={record.id}><b>{prettyDate(record.date)}</b><div className="history-client"><strong>{record.client}</strong>{supervisorView && requirementFor(record) && <small>Requerimiento: {requirementFor(record)}</small>}{record.awaitingConfirmation === true && <span className="service-confirmation-label">(A CONFIRMAR)</span>}{can('records.contact') && <small>{record.address || 'Sin dirección'}</small>}</div><div><em className="role-chip">{serviceTypesLabel(record)}</em></div><div><span className={`work-status ${recordStatus.toLowerCase().replace(/\s/g, '-')}`}>{recordStatus}</span></div>{supervisorView && <div className="history-contact-cell"><input type="checkbox" aria-label={'Contactado OK: ' + record.client + ' · ' + record.service + ' · ' + record.date} title="Marcá si ya contactaste al cliente de este servicio." checked={record.contactedOk === true} disabled={contactSaving !== null || !persistHistoryContact} onChange={event => saveContact(record, event.target.checked)} /></div>}<div>{can('records.read') && <button title="Abrí los datos del servicio y las observaciones registradas." className="secondary detail-button" onClick={() => setDetail(record)}><Icon name="eye" size={16} />Ver detalle</button>}</div></div> }) : <div className="empty-state">{supervisorView ? 'No hay servicios de CCTV en este grupo.' : 'No hay trabajos para mostrar.'}</div>}</div>}
    </HistorySegments>
    {detail && <HistoryDetail customers={customers} record={detail} hideInternal={supervisorView} close={() => setDetail(null)} />}</>
}

export function HistoryBulkView({ history, setHistory, customers, services, employees, saleAgents, authUser, persistHistoryRecord, persistHistoryRecordRemoval, historyScheduling, reminderFilter = null, clearReminderFilter = () => {} }) {
  const { can, user, granular } = useActionPermissions()
  const canBulk = can('history.bulk')
  const writable = record => canWriteRecord(record, user, customers)
  const bulkOptions = ['Completado', 'Cancelado', 'Reprogramado'].filter(status => can(historyStatusPermission(status)))
  const [search, setSearch] = useState('')
  const [detail, setDetail] = useState(null)
  const [selected, setSelected] = useState([])
  const selectedIds = useMemo(() => new Set(selected), [selected])
  const [bulkOpen, setBulkOpen] = useState(false)
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState(false)
  const [bulkStatus, setBulkStatus] = useState(() => bulkOptions[0] || '')
  const [bulkSaving, setBulkSaving] = useState(false)
  const [rescheduleDate, setRescheduleDate] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [serviceFilter, setServiceFilter] = useState('')
  const hasActiveFilters = Boolean(reminderFilter || search || fromDate || toDate || statusFilter !== 'all' || serviceFilter)
  const clearFilters = () => {
    setSearch(''); setFromDate(''); setToDate(''); setStatusFilter('all'); setServiceFilter('')
    setSelected([]); clearReminderFilter()
    document.querySelectorAll('.history-date-filters input').forEach(input => { input.value = '' })
    const selects = document.querySelectorAll('.history-date-filters select')
    if (selects[0]) selects[0].value = 'all'
    if (selects[1]) selects[1].value = ''
  }
  const historyServiceOptions = useMemo(() => [...new Map(history.flatMap(record => serviceTypesFor(record).map(type => [normalizeSearchText(type.name), String(type.name).trim()]))).entries()].sort((a, b) => a[1].localeCompare(b[1], 'es')), [history])
  const minimumRescheduleDate = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' })
  const searchIndex = useMemo(() => createHistorySearchIndex(history), [history])
  const matchingRecords = useMemo(() => filterHistoryRecords(searchIndex, { search, fromDate, toDate, serviceFilter, statusFilter }), [searchIndex, search, fromDate, toDate, serviceFilter, statusFilter])
  const technicianNames = record => record.technicians?.map(name => String(name).trim()).filter(Boolean).join(' / ') || 'Sin asignar'
  const status = record => historyStatusLabel(record)
  const detailId = detail?.id
  const liveDetail = useMemo(() => detailId == null ? null : history.find(record => String(record.id) === String(detailId)), [history, detailId])
  useEffect(() => { setSelected([]) }, [search, fromDate, toDate, statusFilter, serviceFilter, reminderFilter])
  useEffect(() => {
    setSelected(previous => {
      if (!previous.length) return previous
      const ids = new Set(history.map(record => record.id))
      const available = previous.filter(id => ids.has(id))
      return available.length === previous.length ? previous : available
    })
  }, [history])
  useEffect(() => {
    if (!detail) return
    if (!liveDetail) { setDetail(null); return }
    if (serviceRecordFingerprint(detail) !== serviceRecordFingerprint(liveDetail)) setDetail(liveDetail)
  }, [detail, liveDetail])
  const toggle = id => canBulk && setSelected(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id])
  const applyBulk = async () => {
    if (!canBulk || !can(historyStatusPermission(bulkStatus), true) || bulkSaving || !selected.length || (bulkStatus === 'Reprogramado' && (!rescheduleDate || rescheduleDate < minimumRescheduleDate))) return
    const selectedRecords = history.filter(record => selectedIds.has(record.id))
    if (selectedRecords.some(record => !writable(record) || (granular && bulkStatus === 'Completado' && !canCompleteHistoryRecord(record, can)))) return
    if (bulkStatus !== 'Reprogramado' && persistHistoryRecord) {
      const updates = selectedRecords.map(base => ({
        base,
        record: stampServiceRecord({ ...base, status: bulkStatus, scheduledDate: '' }, authUser)
      }))
      setBulkSaving(true)
      try {
        await persistHistoryRecord(updates)
        setSelected([])
        setBulkOpen(false)
        setRescheduleDate('')
      } finally {
        setBulkSaving(false)
      }
      return
    }
    if (bulkStatus === 'Reprogramado') selectedRecords.forEach(record => {
      window.dispatchEvent(new CustomEvent('pignus:reschedule-service', { detail: { record, nextDate: rescheduleDate, sourceDate: record.date } }))
    })
    setHistory(previous => previous.map(record => {
      if (!selectedIds.has(record.id)) return record
      // Una reprogramación mueve la visita al nuevo día para que Agenda técnica la recupere.
      if (bulkStatus === 'Reprogramado') return stampServiceRecord({ ...record, date: rescheduleDate, status: 'Pendiente', scheduledDate: '', rescheduledFrom: record.date, reprogrammedAt: new Date().toISOString() }, authUser)
      return stampServiceRecord({ ...record, status: bulkStatus, scheduledDate: '' }, authUser)
    }))
    setSelected([]); setBulkOpen(false); setRescheduleDate('')
  }
  // Eliminar en lote requiere una confirmación independiente para evitar borrados accidentales.
  const deleteSelected = () => {
    if (!canBulk || !can('history.delete') || history.some(record => selectedIds.has(record.id) && (!writable(record) || record.serviceJourney || (record.vehicleControl && !can('vehicle.controls.delete'))))) return
    setHistory(previous => previous.filter(record => !selectedIds.has(record.id)))
    setSelected([])
    setBulkOpen(false)
    setBulkDeleteConfirm(false)
  }
  useEffect(() => {
    if (!canBulk || !can('history.delete') || !bulkOpen || !selected.length) return undefined
    const actions = document.querySelector('.bulk-modal .modal-actions')
    if (!actions || actions.querySelector('.bulk-delete-button')) return undefined
    const button = document.createElement('button'); button.title = "Solicitá eliminar los registros seleccionados; esta acción no se puede deshacer."
    button.type = 'button'
    button.className = 'danger-button bulk-delete-button'
    button.textContent = `Eliminar ${selected.length} registro(s)`
    button.onclick = () => setBulkDeleteConfirm(true)
    actions.prepend(button)
    return () => button.remove()
  }, [bulkOpen, selected.length])
  useEffect(() => {
    if (!canBulk || !can('history.delete') || !bulkDeleteConfirm) return undefined
    const layer = document.createElement('div')
    layer.className = 'modal-layer bulk-delete-confirmation'
    layer.innerHTML = `<div class="modal confirm-modal"><span class="confirm-icon danger">🗑</span><h2>Eliminar registros</h2><p>¿Querés eliminar ${selected.length} servicio(s) seleccionados? Esta acción no se puede deshacer.</p><div class="confirm-actions"><button title="Volvé al historial sin eliminar los registros seleccionados." type="button" class="secondary"><Icon name="close" size={16} />Cancelar</button><button title="Eliminá definitivamente los registros seleccionados; no se puede deshacer." type="button" class="danger-button"><Icon name="trash" size={16} />Sí, eliminar</button></div></div>`
    const [cancelButton, confirmButton] = layer.querySelectorAll('button')
    cancelButton.onclick = () => setBulkDeleteConfirm(false)
    confirmButton.onclick = deleteSelected
    document.body.append(layer)
    return () => layer.remove()
  }, [bulkDeleteConfirm, selected])
  useEffect(() => {
    const toolbar = document.querySelector('.history-toolbar')
    if (!toolbar) return undefined
    const filters = document.createElement('div'); filters.className = 'history-date-filters'
    const createDateInput = (label, value, update) => {
      const field = document.createElement('label'); field.textContent = label
      const input = document.createElement('input'); input.type = 'date'; input.value = value
      input.onchange = event => update(event.target.value)
      field.append(input)
      return { field, input }
    }
    const from = createDateInput('Desde', fromDate, setFromDate)
    const to = createDateInput('Hasta', toDate, setToDate)
    const statusField = document.createElement('label'); statusField.textContent = 'Estado'
    const statusSelect = document.createElement('select')
    ;[['all', 'Todos'], ['Pendiente', 'Pendiente'], ['Avance registrado', 'Avance registrado'], ['Completado', 'Completado'], ['Requiere revisión', 'Requiere revisión'], ['Reprogramado', 'Reprogramado'], ['Cancelado', 'Cancelado']].forEach(([value, label]) => {
      const option = document.createElement('option'); option.value = value; option.textContent = label; statusSelect.append(option)
    })
    statusSelect.value = statusFilter
    statusSelect.onchange = event => setStatusFilter(event.target.value)
    statusField.append(statusSelect)
    const serviceField = document.createElement('label'); serviceField.textContent = 'Tipo de servicio'
    const serviceSelect = document.createElement('select'); serviceSelect.className = 'history-service-filter'; serviceSelect.setAttribute('aria-label', 'Filtrar por tipo de servicio')
    serviceSelect.onchange = event => setServiceFilter(event.target.value)
    serviceField.append(serviceSelect)
    filters.append(from.field, to.field, statusField, serviceField)
    toolbar.prepend(filters)
    return () => filters.remove()
    // Los inputs permanecen montados mientras se usa el selector nativo de iOS.
  }, [])
  useEffect(() => {
    const select = document.querySelector('.history-service-filter')
    if (!select) return
    select.replaceChildren()
    const all = document.createElement('option'); all.value = ''; all.textContent = 'Todos los servicios'; select.append(all)
    historyServiceOptions.forEach(([value, label]) => {
      const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option)
    })
    if (serviceFilter && !historyServiceOptions.some(([value]) => value === serviceFilter)) setServiceFilter('')
    select.value = serviceFilter
  }, [historyServiceOptions, serviceFilter])
  return <><ModuleIntroduction><p className="eyebrow">TRABAJOS REALIZADOS</p><h1>Historial técnico</h1></ModuleIntroduction><div className="accounts-bar history-toolbar"><div className="history-toolbar-footer"><div className="history-toolbar-count"><b>{matchingRecords.length}</b> {matchingRecords.length === history.length ? 'trabajos registrados' : 'trabajos encontrados'}</div><div className="history-header-actions">{selected.length > 0 && <><span role="status">{selected.length} seleccionado(s) entre páginas</span><button type="button" className="secondary" title="Quitá todos los servicios seleccionados, también los de otras páginas." onClick={() => setSelected([])}>Quitar selección</button></>}{hasActiveFilters && <button title="Quitá los filtros de búsqueda para volver a mostrar el listado completo." className="secondary" onClick={clearFilters}><Icon name="close" size={16} />Limpiar filtros</button>}{canBulk && <button title="Abrí las acciones para modificar en conjunto los servicios seleccionados." className="primary" disabled={!selected.length} onClick={() => setBulkOpen(true)}><Icon name="check" />{selected.length ? `Gestionar ${selected.length} seleccionados` : 'Gestionar selección'}</button>}</div></div><label><Icon name="search" size={16} /><input placeholder="Buscar cliente, servicio o técnico..." value={search} onChange={event => setSearch(event.target.value)} /></label></div>
    <HistorySegments records={matchingRecords} filters={[search, fromDate, toDate, statusFilter, serviceFilter, reminderFilter]}
      management selection={canBulk && { writable, selected, setSelected }}>
      {(records, title) => <div className="data-card history-table history-bulk" role="table" aria-label={`Historial técnico · ${title}`}>
        <div className="table-head" role="row"><span role="columnheader" aria-hidden="true" /><span role="columnheader">Fecha</span><span role="columnheader">Hora</span><span role="columnheader">Cliente</span><span role="columnheader">Servicio</span><span role="columnheader">Técnicos asignados</span><span role="columnheader">Estado</span><span role="columnheader">Acciones</span></div>
        {records.length ? records.map(record => <div className="history-row" role="row" key={record.id}><span role="cell">{canBulk && writable(record) && <input aria-label={`Seleccionar ${record.client}`} type="checkbox" checked={selectedIds.has(record.id)} onChange={() => toggle(record.id)} />}</span><b role="cell">{prettyDate(record.date)}</b>
          <div role="cell" className="history-time" aria-label={`Hora asignada: ${record.time || record.scheduledTime ? `${record.time || record.scheduledTime} Hs` : 'A confirmar'}`}>{record.time || record.scheduledTime ? `${record.time || record.scheduledTime} Hs` : 'A confirmar'}</div>
          <div role="cell" className="history-client"><strong>{record.client}</strong>{record.awaitingConfirmation === true && <span className="service-confirmation-label">(A CONFIRMAR)</span>}{can('records.contact') && <small>{record.address || 'Sin dirección'}</small>}</div>
          <div role="cell"><em className={`role-chip ${serviceColorClass(serviceTypesLabel(record))}`} title={serviceTypesLabel(record)}>{serviceTypesLabel(record)}</em></div>
          <div role="cell" className="history-technicians" title={record.technicians?.join(' / ') || 'Sin asignar'}><span>{technicianNames(record)}</span></div>
          <div role="cell"><span className={`work-status ${status(record).toLowerCase().replace(/\s/g, '-')}`}>{status(record)}</span>{record.scheduledDate && <small className="scheduled-date">Para: {prettyDate(record.scheduledDate)}</small>}</div>
          <div role="cell">{can('records.read') && <button title="Abrí el servicio para revisar sus datos, informes y acciones disponibles." className="secondary detail-button" onClick={() => setDetail(record)}><Icon name="eye" size={16} />Gestionar</button>}</div></div>) : <div className="empty-state">No hay trabajos para mostrar.</div>}</div>}
    </HistorySegments>
    {canBulk && bulkOpen && <div className="modal-layer"><div className="modal bulk-modal"><button title="Cerrá esta ventana y volvé a la pantalla anterior." className="close-modal" onClick={() => setBulkOpen(false)}><Icon name="close" /></button><p className="eyebrow">GESTIÓN MÚLTIPLE</p><h2>{selected.length} servicio(s) seleccionados</h2><p>La modificación se aplicará a todos los servicios elegidos.</p><label>Nuevo estado<AlphabeticalSelect value={bulkStatus} onChange={event => setBulkStatus(event.target.value)}>{bulkOptions.map(option => <option key={option}>{option}</option>)}</AlphabeticalSelect></label>{bulkStatus === 'Reprogramado' && <label>Reprogramar para<input type="date" min={minimumRescheduleDate} value={rescheduleDate} onChange={event => setRescheduleDate(event.target.value)} /></label>}<div className="modal-actions"><button title="Cancelá esta operación sin aplicar los cambios del formulario." className="secondary" onClick={() => setBulkOpen(false)}><Icon name="close" size={16} />Cancelar</button><button title="Aplicá el estado elegido a todos los servicios seleccionados." className="primary" disabled={!bulkOptions.includes(bulkStatus) || (bulkStatus === 'Reprogramado' && (!rescheduleDate || rescheduleDate < minimumRescheduleDate))} onClick={applyBulk}><Icon name="check" size={16} />Aplicar cambios</button></div></div></div>}{detail && <HistoryManagementDetail record={detail} setHistory={setHistory} close={() => setDetail(null)} customers={customers} services={services} employees={employees} saleAgents={saleAgents} authUser={authUser} persistHistoryRecord={persistHistoryRecord} persistHistoryRecordRemoval={persistHistoryRecordRemoval} historyScheduling={historyScheduling} />}</>
}

export function HistoryManagement({ history, setHistory, customers, services, employees, saleAgents, authUser, persistHistoryRecord, persistHistoryRecordRemoval, historyScheduling, reminderFilter = null, clearReminderFilter = () => {} }) {
  return <HistoryBulkView {...{ history, setHistory, customers, services, employees, saleAgents, authUser, persistHistoryRecord, persistHistoryRecordRemoval, historyScheduling, reminderFilter, clearReminderFilter }} />


}
