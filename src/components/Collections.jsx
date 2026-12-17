import AlphabeticalSelect from '../presentation/components/forms/AlphabeticalSelect.jsx'
import { useActionPermissions } from '../presentation/hooks/useActionPermissions.mjs'
import { usePermissions } from '../presentation/contexts/permissions-context.jsx'
import { canReadRecord, canWriteRecord } from '../domain/access/record-scope.mjs'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import ModuleIntroduction from './ModuleIntroduction.jsx'
import EditorModal from './ui/EditorModal.jsx'
import Icon from './ui/Icon.jsx'
import { cashRecipients, COLLECTION_PAYMENT_METHODS, collectionAssignable, collectionBase, collectionConfirmed, collectionVoided, collectionNeedsReview, collectionPending, collectionMoney, collectionRecords, collectionResponsible, collectionServiceResolver } from '../domain/collections/collections.mjs'
import './collections.css'
import { paymentRequiresReceipt } from '../domain/services/payment-methods.mjs'
import { parseCollectionAmount, displayCollectionAmount } from '../domain/collections/collection-amount.mjs'
import CollectionReceiptField from './CollectionReceiptField.jsx'
import { collectionSegments } from '../domain/collections/collection-segments.mjs'
import { currentLocalDate } from '../presentation/formatting.mjs'
import { collectionRepository } from '../infrastructure/repositories/collection-repository.mjs'

const dateLabel = value => value?.split('-').reverse().join('/') || 'Sin fecha'
const timestamp = value => new Date(value).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })
const terms = value => `${collectionMoney(value.amount)} · ${value.paymentMethod}${value.cashRecipient || value.collection?.cashRecipient ? ` · Recibe: ${value.cashRecipient || value.collection.cashRecipient}` : ''}`
const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export default function Collections({ history, employees = [], customers = [], canManage, onSave, openRequest, onOpenRequestHandled, setNotice }) {
  const { can, granular, user } = useActionPermissions()
  const { can: hasPermission } = usePermissions()
  canManage = granular ? ['collections.confirm', 'collections.amount', 'collections.method'].some(key => can(key)) : canManage
  const canView = hasPermission('collections.view') && hasPermission('records.financial')
  const [status, setStatus] = useState('pending')
  const [query, setQuery] = useState('')
  const [from, setFrom] = useState('')
  const [through, setThrough] = useState('')
  const [today, setToday] = useState(currentLocalDate)
  const [selection, setSelection] = useState(null)
  const resolveService = useMemo(() => collectionServiceResolver(history), [history])
  const records = useMemo(() => collectionRecords(history, resolveService).filter(record =>
    canReadRecord(record, user, customers) && canReadRecord(resolveService(record) || record, user, customers)
  ), [history, resolveService, user, customers])
  const schedule = record => resolveService(record) || record
  const mayManage = record => canManage && canWriteRecord(record, user, customers) && canWriteRecord(schedule(record), user, customers)
  useEffect(() => {
    const refreshDate = () => setToday(currentLocalDate())
    const timer = setInterval(refreshDate, 60_000)
    window.addEventListener('focus', refreshDate)
    document.addEventListener('visibilitychange', refreshDate)
    return () => { clearInterval(timer); window.removeEventListener('focus', refreshDate); document.removeEventListener('visibilitychange', refreshDate) }
  }, [])
  useEffect(() => {
    if (!openRequest) return
    if (openRequest.from && openRequest.through && !openRequest.id) {
      setSelection(null)
      setStatus('all')
      setQuery('')
      setFrom(openRequest.from)
      setThrough(openRequest.through)
      onOpenRequestHandled()
      return
    }
    const record = records.find(item => String(item.id) === String(openRequest.id))
    if (record) { setSelection(record); setStatus('all'); setQuery(''); setFrom(''); setThrough('') }
    else setNotice('La cobranza ya no está disponible. Revisá el listado actualizado.')
    onOpenRequestHandled()
  }, [openRequest, records, onOpenRequestHandled, setNotice])
  const searchIndex = useMemo(() => records.map(record => ({
    record, date: (resolveService(record) || record).date,
    text: normalize(`${record.client} ${record.service} ${(record.technicians || []).join(' ')} ${record.paymentMethod}`)
  })), [records, resolveService])
  const filtered = useMemo(() => {
    const term = normalize(query)
    return searchIndex.filter(({ record, date, text }) => (status === 'all' || (status === 'confirmed' ? collectionConfirmed(record) : status === 'void' ? collectionVoided(record) : status === 'review' ? collectionNeedsReview(record) : collectionPending(record)))
      && (!from || date >= from) && (!through || date <= through) && text.includes(term)).map(row => row.record)
  }, [searchIndex, query, status, from, through])
  const segments = useMemo(() => collectionSegments(filtered, { today, resolveService }), [filtered, today, resolveService])
  const filterKey = JSON.stringify([status, query, from, through, today])
  const selectedVisibleRecord = selection && records.find(record => String(record.id) === String(selection.id))
  if (!canView) return <div className="collections-page"><ModuleIntroduction><h1>Cobranzas</h1><p>La consulta de cobranzas requiere acceso al módulo y permiso para ver importes y medios de pago.</p></ModuleIntroduction></div>
  return <div className="collections-page">
    <ModuleIntroduction><h1>Cobranzas</h1><p>Revisá los pagos de cada servicio y confirmá su recepción.</p></ModuleIntroduction>
    <div className="collections-filters collections-filters-compact">
      <label>Buscar<input type="search" placeholder="Cliente, servicio o forma de pago" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <label>Estado del pago<AlphabeticalSelect value={status} onChange={event => setStatus(event.target.value)}><option value="pending">Pendientes</option><option value="review">En revisión</option><option value="void">Anuladas</option><option value="confirmed">Confirmados</option><option value="all">Todos</option></AlphabeticalSelect></label>
      <label>Servicio desde<input type="date" value={from} onChange={event => setFrom(event.target.value)} /></label>
      <label>Servicio hasta<input type="date" value={through} min={from || undefined} onChange={event => setThrough(event.target.value)} /></label>
      <p className="collections-filter-summary" role="status"><b>{filtered.length}</b> cobranza(s) · ambos segmentos</p>
    </div>
    <div className="collections-segments">{segments.map(segment => <CollectionSegment key={`${segment.id}:${filterKey}`} segment={segment} today={today} schedule={schedule} mayManage={mayManage} onSelect={setSelection} focusRecordId={selection?.id} />)}</div>
    {selectedVisibleRecord && <CollectionEditor employees={employees} key={selection.id} record={selection} currentRecord={selectedVisibleRecord} effectiveRecord={schedule(selectedVisibleRecord)} customers={customers} serviceDate={schedule(selection).date} canManage={mayManage(selectedVisibleRecord)} onSave={onSave} close={() => setSelection(null)} onSaved={message => { setSelection(null); setNotice(message) }} />}
  </div>
}

function CollectionSegment({ segment, today, schedule, mayManage, onSelect, focusRecordId }) {
  const [page, setPage] = useState(1)
  const future = segment.id === 'future'
  const title = future ? 'Futuras' : 'Actuales y anteriores'
  const pages = Math.max(1, Math.ceil(segment.records.length / 25))
  const currentPage = Math.min(page, pages)
  useEffect(() => {
    if (focusRecordId == null) return
    const index = segment.records.findIndex(record => String(record.id) === String(focusRecordId))
    if (index >= 0) setPage(Math.floor(index / 25) + 1)
  }, [focusRecordId, segment.records])
  return <section className="collections-segment" data-segment={segment.id} aria-labelledby={`collections-${segment.id}-title`}>
    <header className="collections-segment-heading">
      <div className="collections-segment-title"><span className="collections-segment-icon"><Icon name={future ? 'calendar' : 'wallet'} size={21} /></span><div><h2 id={`collections-${segment.id}-title`}>{title}</h2><p>{future ? `Servicios posteriores al ${dateLabel(today)}. Incluye pagos anticipados.` : `Servicios de hoy y anteriores · hasta el ${dateLabel(today)} inclusive.`}</p></div></div>
      <div className="collections-segment-total"><strong>{segment.records.length} cobranza(s)</strong><span>Total del segmento: {collectionMoney(segment.total)}</span></div>
    </header>
    <dl className="collections-segment-summary" aria-label={`Importes de ${title.toLowerCase()}`}>
      <div data-status="pending"><dt>{future ? 'Pendiente de cobro futuro' : 'Pendiente de pago'}</dt><dd><strong>{collectionMoney(segment.pending.total)}</strong><small>{segment.pending.count} servicio(s)</small></dd></div>
      <div data-status="confirmed"><dt>{future ? 'Pagos anticipados confirmados' : 'Pagos confirmados'}</dt><dd><strong>{collectionMoney(segment.confirmed.total)}</strong><small>{segment.confirmed.count} servicio(s)</small></dd></div>
    </dl>
    <div className="collections-table-wrap"><table className="collections-table" aria-label={`Cobranzas ${title.toLowerCase()}`}>
      <colgroup><col className="collection-column-date" /><col /><col className="collection-column-owner" /><col className="collection-column-amount" /><col className="collection-column-method" /><col className="collection-column-recipient" /><col className="collection-column-status" /><col className="collection-column-actions" /></colgroup>
      <thead><tr>{['Fecha del servicio', 'Cliente y servicio', 'Responsable de cobranza', 'Monto', 'Forma de pago', 'Recibió el efectivo', 'Estado del pago', 'Acciones'].map(label => <th key={label}>{label}</th>)}</tr></thead>
      <tbody>{segment.records.slice((currentPage - 1) * 25, currentPage * 25).map(record => <tr key={record.id}>
        <td data-label="Fecha del servicio">{dateLabel(schedule(record).date)}<small>{schedule(record).time || 'Sin horario'}</small></td>
        <td data-label="Cliente y servicio"><strong>{record.client}</strong><small>{record.service}</small><small>{schedule(record).status} · {(schedule(record).technicians || []).join(' / ') || 'Sin técnicos asignados'}</small></td>
        <td data-label="Responsable de cobranza">{collectionResponsible(record)?.name || 'Sin responsable registrado'}</td>
        <td data-label="Monto"><strong>{collectionMoney(record.amount)}</strong></td>
        <td data-label="Forma de pago">{record.paymentMethod}</td>
        <td data-label="Recibió el efectivo">{record.paymentMethod === 'Efectivo' ? record.collection?.cashRecipient || 'Sin declarar' : 'No aplica'}</td>
        <td data-label="Estado del pago"><span className={`collection-status ${collectionConfirmed(record) ? 'confirmed' : future ? 'future' : ''}`}>{collectionVoided(record) ? 'Anulada · sin deuda' : collectionNeedsReview(record) ? 'En revisión' : collectionConfirmed(record) ? future ? 'Confirmado · anticipado' : 'Confirmado' : 'Pendiente de pago'}</span>{record.collection?.confirmedAt && <small>{timestamp(record.collection.confirmedAt)}</small>}</td>
        <td data-label="Acciones"><button title="Abrí el detalle del pago y las acciones de cobranza disponibles." type="button" className="secondary" aria-label={`${mayManage(record) ? 'Gestionar' : 'Ver'} cobranza de ${record.client}`} onClick={() => onSelect(record)}><Icon name={mayManage(record) ? 'edit' : 'eye'} />{mayManage(record) ? 'Gestionar' : 'Ver detalle'}</button></td>
      </tr>)}</tbody>
    </table>{!segment.records.length && <p className="empty-state">No hay cobranzas {future ? 'futuras' : 'actuales ni anteriores'} que coincidan con estos filtros.</p>}</div>
    {pages > 1 && <nav className="collections-pagination" aria-label={`Paginación de cobranzas ${title.toLowerCase()}`}><button title={`Consultá la página anterior de cobranzas ${title.toLowerCase()}.`} className="secondary" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>Anterior</button><span>{currentPage} de {pages}</span><button title={`Consultá la siguiente página de cobranzas ${title.toLowerCase()}.`} className="secondary" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}>Siguiente</button></nav>}
  </section>
}

function CollectionEditor({ employees, record, currentRecord, effectiveRecord, customers, serviceDate, canManage, onSave, close, onSaved }) {
  const { can, user } = useActionPermissions()
  const { can: hasPermission } = usePermissions()
  const canView = hasPermission('collections.view') && hasPermission('records.financial')
  const writable = canWriteRecord(currentRecord, user, customers) && canWriteRecord(effectiveRecord, user, customers)
  const canConfirm = writable && can('collections.confirm', canManage)
  const canAmount = writable && can('collections.amount', canManage)
  const canMethod = writable && can('collections.method', canManage)
  const canCorrect = canAmount || canMethod
  const voided = collectionVoided(record), needsReview = collectionNeedsReview(record)
  canManage = !voided && (canConfirm || canCorrect)
  const initialAmount = String(record.amount ?? '')
  const [amount, setAmount] = useState(initialAmount)
  const [amountFocused, setAmountFocused] = useState(false)
  const [method, setMethod] = useState(record.paymentMethod)
  const recipients = cashRecipients(employees)
  const [cashRecipient, setCashRecipient] = useState(record.collection?.cashRecipient || '')
  const [voiding, setVoiding] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [receipt, setReceipt] = useState(null)
  const [preparingReceipt, setPreparingReceipt] = useState(false)
  const [editingResponsible, setEditingResponsible] = useState(false)
  const [responsibleOptions, setResponsibleOptions] = useState(null)
  const [responsibleId, setResponsibleId] = useState('')
  const [loadingResponsible, setLoadingResponsible] = useState(false)
  const [responsibleError, setResponsibleError] = useState('')
  const saving = useRef(false), preparing = useRef(false)
  const normalizedAmount = parseCollectionAmount(amount)
  const amountChanged = normalizedAmount === null ? amount !== initialAmount : Number(normalizedAmount) !== Number(record.amount)
  const termsChanged = amountChanged || method !== record.paymentMethod || (method === 'Efectivo' ? cashRecipient : '') !== (record.collection?.cashRecipient || '')
  const changed = needsReview || termsChanged
  const canAssignResponsible = canManage && user?.roleCode === 'administrator' && collectionAssignable(currentRecord)
  const assigning = canAssignResponsible && editingResponsible
  const responsible = collectionResponsible(record)
  const receiptDraft = Boolean(receipt) || preparingReceipt
  const paymentDraft = voiding || amount !== initialAmount || method !== record.paymentMethod || cashRecipient !== (record.collection?.cashRecipient || '') || Boolean(note) || receiptDraft
  const responsibleChanged = assigning && Boolean(responsibleOptions) && responsibleId !== responsibleOptions.responsibleId
  const collectionEvents = [...(record.collectionAssignment?.events || []), ...(record.collection?.events || [])].reverse().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
  const confirmed = collectionConfirmed(record)
  const canVoid = canAmount && canMethod && !confirmed && !voided
  const changeMethod = event => {
    const value = event.target.value
    setError('')
    setVoiding(canVoid && value === 'No aplica')
    if (value !== 'No aplica') setMethod(value)
  }
  const currentReceipt = record.collection?.receipt
  const receiptRequired = paymentRequiresReceipt(method)
  const needsNewReceipt = confirmed && method !== record.paymentMethod && receiptRequired
  const missingConfirmationReceipt = receiptRequired && !receipt && !currentReceipt
  const missingCorrectionReceipt = needsNewReceipt && !receipt
  const prepareReceipt = value => { preparing.current = value; setPreparingReceipt(value) }
  const changeReceipt = value => { setReceipt(value); setError('') }
  const editResponsible = async () => {
    if (!canAssignResponsible || saving.current || paymentDraft) return
    setEditingResponsible(true)
    setResponsibleOptions(null)
    setResponsibleError('')
    setLoadingResponsible(true)
    try {
      const data = await collectionRepository.responsibles(record.id)
      setResponsibleOptions(data)
      setResponsibleId(data.responsibleId)
    } catch (failure) { setResponsibleError(failure.message) }
    finally { setLoadingResponsible(false) }
  }
  const saveResponsible = async event => {
    event.preventDefault()
    if (!canAssignResponsible || !responsibleChanged || saving.current || !responsibleOptions.candidates.some(person => person.id === responsibleId)) return
    saving.current = true; setBusy(true); setResponsibleError('')
    try {
      await onSave({ recordId: record.id, base: collectionBase(record), action: 'assign', responsibleId })
      onSaved('Responsable de cobranza actualizado.')
    } catch (failure) { setResponsibleError(failure.message || 'No se pudo guardar el responsable.') }
    finally { saving.current = false; setBusy(false) }
  }
  const save = async event => {
    event.preventDefault()
    if (saving.current || preparing.current || !canView || assigning) return
    const action = voiding ? 'void' : event.nativeEvent.submitter?.value || (confirmed && receipt && !changed ? 'receipt' : 'correct')
    if (action === 'void') {
      if (!canVoid || !note.trim() || receipt) { setError('Indicá el motivo de la anulación y quitá cualquier comprobante pendiente.'); return }
      saving.current = true; setBusy(true); setError('')
      try { await onSave({ recordId: record.id, base: collectionBase(record), action: 'void', amount: record.amount, paymentMethod: record.paymentMethod, note }); onSaved('Cobranza anulada. Se conservó el antecedente y se retiró la deuda.') } catch (failure) { setError(failure.message) } finally { saving.current = false; setBusy(false) }
      return
    }
    if ((action === 'confirm' && !canConfirm) || (action === 'correct' && !canCorrect) || (action === 'receipt' && (!canConfirm || !confirmed))) return
    if (receipt && !canConfirm) { setError('Ya no tenés permiso para guardar comprobantes.'); return }
    if (action === 'receipt' && (!receipt || changed)) { setError('Para adjuntar el comprobante, conservá el importe y la forma de pago del registro.'); return }
    if (normalizedAmount === null) {
      setError('Ingresá un monto mayor a cero y hasta 999.999.999,99, con un máximo de dos decimales. Podés usar coma o punto.')
      return
    }
    if ((!canAmount && Number(normalizedAmount) !== Number(record.amount)) || (!canMethod && method !== record.paymentMethod)) return
    if (action === 'confirm' && missingConfirmationReceipt) { setError('Adjuntá el comprobante antes de confirmar este pago.'); return }
    if (action === 'correct' && missingCorrectionReceipt) { setError('Adjuntá un comprobante nuevo para la nueva forma de pago.'); return }
    if (action === 'correct' && !changed) { setError('No hay cambios en el importe ni en la forma de pago.'); return }
    saving.current = true; setBusy(true); setError('')
    try {
      await onSave({
        recordId: record.id, base: collectionBase(record), action, amount: normalizedAmount, paymentMethod: method, cashRecipient: method === 'Efectivo' ? cashRecipient : '', note,
        ...(receipt ? { receipts: receipt.map(({ id, name, data }) => ({ id, name, data })) } : {})
      })
      onSaved(action === 'confirm' ? 'Pago confirmado. La notificación de cobranza fue resuelta.' : action === 'receipt' ? 'Comprobantes guardados. El pago conserva su confirmación.' : 'Corrección guardada en el historial de la cobranza.')
    } catch (failure) { setError(failure.message || 'No se pudo guardar. Intentá nuevamente.') }
    finally { saving.current = false; setBusy(false) }
  }
  if (!canView) return null
  const receiptField = <CollectionReceiptField recordId={record.id} current={currentReceipt} active={record.collection?.activeReceipts} versions={record.collection?.receipts || []}
    value={receipt} onChange={changeReceipt} onPreparing={prepareReceipt} editable={canConfirm} disabled={busy}
    required={receiptRequired} confirmed={confirmed} needsReplacement={needsNewReceipt} showHistory={can('collections.timeline')} />
  return <div className="collections-editor"><EditorModal active title={canManage ? 'Gestionar cobranza' : 'Detalle de cobranza'} eyebrow={voided ? 'COBRANZA ANULADA' : needsReview ? 'IMPORTE EN REVISIÓN' : confirmed ? 'PAGO CONFIRMADO' : 'PENDIENTE DE PAGO'} onClose={close} dirty={responsibleChanged || canManage && (changed || paymentDraft)} busy={busy || preparingReceipt}>
    <p><strong>{record.client}</strong><br />{record.service} · {dateLabel(serviceDate)}{record.serviceJourney && <><br />Cobranza única del servicio, desde su primera jornada vigente.</>}</p>
    <section className="collection-owner" aria-label="Responsable de cobranza">
      <span>Responsable de cobranza</span>
      <strong>{responsible?.name || 'Sin responsable registrado'}</strong>
      {!record.collectionAssignment && record.createdBy?.name && <small>Cargó el servicio en la agenda semanal.</small>}
      {canAssignResponsible && !assigning && <button type="button" className="secondary collection-owner-change" disabled={busy || paymentDraft} title={paymentDraft ? 'Guardá los cambios del pago antes de cambiar el responsable.' : 'Elegí quién se encargará de gestionar la cobranza.'} onClick={editResponsible}>Cambiar responsable</button>}
      {assigning && <form className="collection-owner-form" onSubmit={saveResponsible}>
        {loadingResponsible ? <small role="status">Cargando responsables…</small> : responsibleOptions && <label>Nuevo responsable
          <AlphabeticalSelect value={responsibleId} disabled={busy || !responsibleOptions.candidates.length} onChange={event => { setResponsibleId(event.target.value); setResponsibleError('') }}>
            {!responsibleOptions.candidates.some(person => person.id === responsibleOptions.responsibleId) && <option value={responsibleOptions.responsibleId} disabled>{responsible?.name || 'Seleccionar colaborador'}</option>}
            {responsibleOptions.candidates.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
          </AlphabeticalSelect>
        </label>}
        {responsibleOptions && !responsibleOptions.candidates.length && <small>No hay colaboradores habilitados para gestionar esta cobranza.</small>}
        {responsibleError && <p className="collection-error" role="alert">{responsibleError}</p>}
        <div className="collection-actions">
          <button type="button" className="secondary" disabled={busy || loadingResponsible} title="Volvé al detalle sin cambiar el responsable." onClick={() => setEditingResponsible(false)}>Cancelar</button>
          {!loadingResponsible && !responsibleOptions ? <button type="button" className="secondary" title="Volvé a cargar la lista de responsables." onClick={editResponsible}>Reintentar</button> : <button type="submit" className="primary" title="Guardá el nuevo responsable de esta cobranza." disabled={busy || !responsibleChanged}>{busy ? 'Guardando…' : 'Guardar responsable'}</button>}
        </div>
      </form>}
    </section>
    {record.collection?.confirmedAt && <p>Confirmado por {record.collection.confirmedBy?.name} · {timestamp(record.collection.confirmedAt)}</p>}
    {canManage ? <form onSubmit={save}><fieldset disabled={busy || assigning}>
      {needsReview && <p role="status" className="collections-help">{record.collectionReview.reason} {confirmed ? 'El dinero recibido conserva su confirmación. Revisá la imputación del pago y dejá constancia de la gestión.' : 'Esta suma no se considera deuda exigible. Rectificá únicamente lo realizado o anulá la cobranza si no corresponde cobrar.'}</p>}
      <div className="collection-fields">
        {!voiding && <label>Monto {confirmed ? 'cobrado' : 'a cobrar'} ($)<input disabled={!canAmount} required type="text" inputMode="decimal" value={amountFocused ? amount : displayCollectionAmount(amount)} onFocus={() => { setAmountFocused(true); if (normalizedAmount !== null) setAmount(normalizedAmount.replace('.', ',')) }} onChange={event => setAmount(event.target.value)} onBlur={() => setAmountFocused(false)} /></label>}
        <label>Forma de pago<AlphabeticalSelect disabled={!canMethod} required value={voiding ? 'No aplica' : method} onChange={changeMethod}>
          {!COLLECTION_PAYMENT_METHODS.includes(method) && !(canVoid && method === 'No aplica') && <option value={method} disabled>{method || 'Seleccionar'}</option>}
          {COLLECTION_PAYMENT_METHODS.map(value => <option key={value} value={value}>{value}</option>)}
          {canVoid && <option value="No aplica">No aplica</option>}
        </AlphabeticalSelect></label>
        {!voiding && method === 'Efectivo' && <label>Recibe el efectivo<select disabled={!canMethod} value={cashRecipient} onChange={event => setCashRecipient(event.target.value)}><option value="">Seleccionar persona</option>{cashRecipient && !recipients.includes(cashRecipient) && <option value={cashRecipient} disabled>{cashRecipient} (registro anterior)</option>}{recipients.map(name => <option key={name} value={name}>{name}</option>)}</select></label>}
      </div>
      {(!voiding || receiptDraft) && receiptField}
      {missingCorrectionReceipt && !canConfirm && <p className="collections-help" role="status">El cambio de forma de pago requiere un comprobante nuevo. Tu rol no permite adjuntarlo.</p>}
      <label>{voiding || needsReview ? 'Motivo de la gestión (obligatorio)' : 'Observación (opcional)'}<textarea required={voiding || needsReview} maxLength={1000} rows={2} value={note} onChange={event => setNote(event.target.value)} placeholder="Por ejemplo: transfirió en lugar de pagar en efectivo" /></label>
      {!voiding && <p className="collections-help">{confirmed ? 'La rectificación conserva el pago confirmado y registra los valores anteriores.' : 'Guardar una corrección mantiene el pago pendiente. Confirmá sólo después de verificar que se recibió el dinero.'}</p>}
      {error && <p className="collection-error" role="alert">{error}</p>}
      <div className="collection-actions">{voiding ? <><p>Se retirará la deuda pendiente. El importe original y el motivo quedarán en el historial.</p><button type="button" className="secondary" disabled={busy} onClick={() => setVoiding(false)} title="Volvé a la gestión sin anular la cobranza.">Volver</button><button type="submit" value="void" formNoValidate className="danger-button" disabled={busy || !note.trim() || Boolean(receipt)} title="Anulá la deuda pendiente conservando su historial.">Confirmar anulación</button></> : <>{canAmount && canMethod && !confirmed && <button type="button" className="secondary" disabled={busy} onClick={() => setVoiding(true)} title="Anulá una deuda pendiente por trabajo no realizado o cobro que no corresponde.">Anular cobranza</button>}{canCorrect && <button title="Guardá la corrección del importe, medio de pago y observaciones." className="secondary" type="submit" value="correct" disabled={!changed || normalizedAmount === null || !COLLECTION_PAYMENT_METHODS.includes(method) || busy || preparingReceipt || missingCorrectionReceipt}>Guardar corrección</button>}{canConfirm && !confirmed && !needsReview && <button title={missingConfirmationReceipt ? 'Adjuntá el comprobante para habilitar la confirmación del pago.' : 'Confirmá el pago recibido y registrá la cobranza.'} className="primary" type="submit" value="confirm" disabled={busy || normalizedAmount === null || preparingReceipt || missingConfirmationReceipt || !COLLECTION_PAYMENT_METHODS.includes(method)}><Icon name="check" />{busy ? 'Guardando…' : 'Confirmar pago'}</button>}{canConfirm && confirmed && <button title="Guardá los comprobantes conservando el importe, la forma de pago y la confirmación original." className="primary collection-receipt-submit" type="submit" value="receipt" disabled={busy || preparingReceipt || !receipt || changed}><Icon name="upload" size={16} />{busy ? 'Guardando…' : receipt?.length > 1 ? 'Adjuntar comprobantes' : 'Adjuntar comprobante'}</button>}</>}</div>
    </fieldset></form> : <><p>{terms(record)}</p>{receiptField}</>}
    {voided && <p className="collections-help">Esta cobranza está anulada y no genera deuda ni avisos de pago.</p>}
    {can('collections.timeline') && <section className="collection-trace" aria-label="Historial de la cobranza"><h3>Historial de la cobranza</h3>
      <p>Datos iniciales: {terms(record.collection?.original || record.collectionCancellation?.original || record)}</p>{record.collectionCancellation && <p><b>Anulación:</b> {record.collectionCancellation.reason}<br /><small>{timestamp(record.collectionCancellation.at)} · {record.collectionCancellation.actor?.name}</small></p>}
      {collectionEvents.length ? <ol>{collectionEvents.map((entry, index) => <li key={`${entry.at}-${index}`}><strong>{entry.action === 'assign' ? 'Cambio de responsable' : entry.action === 'confirm' ? 'Pago confirmado' : entry.action === 'receipt' ? 'Comprobante registrado' : 'Datos rectificados'}</strong><small>{timestamp(entry.at)} · {entry.actor.name}</small>{entry.action === 'assign' ? <p>{entry.before.responsible?.name || 'Sin responsable registrado'} → {entry.after.responsible.name}</p> : entry.action !== 'receipt' && <p>{terms(entry.before)} → {terms(entry.after)}</p>}{entry.note && <p>{entry.note}</p>}</li>)}</ol> : <p className="collections-help">Todavía no se registraron gestiones de esta cobranza.</p>}
    </section>}
  </EditorModal></div>
}
