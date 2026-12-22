import { serviceRecordFingerprint } from '../history/service-concurrency.mjs'
import { serviceChargesMatchAmount } from '../services/multi-service.mjs'
import { COLLECTION_PAYMENT_METHODS, paymentRequiresReceipt } from '../services/payment-methods.mjs'

export { COLLECTION_PAYMENT_METHODS } from '../services/payment-methods.mjs'

// Fixed rollout date agreed with administration. Never use a moving "today"
// cutoff: an unpaid service must remain visible on subsequent days.
export const COLLECTIONS_START_DATE = '2026-10-14'
export const cashRecipients = employees => [...new Set((employees || []).filter(employee => employee.canReceiveCash === true && employee.status === 'Activo').map(employee => employee.name || `${employee.firstName || ''} ${employee.lastName || ''}`.trim()).filter(Boolean))].sort((a,b) => a.localeCompare(b, 'es'))
export const collectionMoney = value => String(value ?? '').trim() === '' ? 'Sin registrar' : new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' }).format(Number(value) || 0)
export const collectionConfirmed = record => record?.collection?.status === 'confirmed'
export const collectionVoided = record => Boolean(record?.collectionCancellation)
export const collectionNeedsReview = record => Boolean(record?.collectionReview)
export const collectionPending = record => !collectionConfirmed(record) && !collectionVoided(record) && !collectionNeedsReview(record)
export const collectionResponsible = record => record?.collectionAssignment?.responsible || record?.createdBy || null
export const collectionAssignable = record => !collectionVoided(record) && (!collectionConfirmed(record) || collectionNeedsReview(record))
export const collectionAuditAction = action => ({
  assign: 'Cambió el responsable de cobranza', confirm: 'Confirmó pago', receipt: 'Actualizó comprobante de pago'
})[action] || 'Rectificó cobranza'
const cancelled = record => record?.status === 'Cancelado' || record?.technicalStatus === 'Cancelado'
const compareVisits = (a, b) => String(a.date).localeCompare(String(b.date)) || a.serviceJourney.index - b.serviceJourney.index

// Keep the original payment owner, even when the first planned visit is cancelled.
// The first remaining visit determines when the single shared receivable is due.
export function collectionService(record, history = [record]) {
  if (!record?.serviceJourney) return cancelled(record) ? null : record
  return history.filter(item => item.serviceJourney?.id === record.serviceJourney.id && !cancelled(item))
    .sort(compareVisits)[0] || null
}

// Share this snapshot resolver across filtering, sorting and rendering. Each
// active journey is ordered once, preserving the original stable date/index
// ordering. Rebuild it when history changes, including cancellations or dates.
export function collectionServiceResolver(history = []) {
  const journeys = new Map()
  for (const record of history) {
    if (!record?.serviceJourney || cancelled(record)) continue
    const id = record.serviceJourney.id
    if (!journeys.has(id)) journeys.set(id, [])
    journeys.get(id).push(record)
  }
  const firstVisits = new Map()
  for (const [id, visits] of journeys) firstVisits.set(id, visits.sort(compareVisits)[0])
  return record => {
    if (!record?.serviceJourney) return cancelled(record) ? null : record
    return firstVisits.get(record.serviceJourney.id) || null
  }
}

export function hasCollection(record, history = [record], resolveService = item => collectionService(item, history)) {
  // A multi-day job carries copied commercial fields on each visit. Its first
  // record owns the receivable; visits must not multiply the amount to collect.
  if (record?.serviceJourney && String(record.id) !== String(record.serviceJourney.id)) return false
  if (!collectionConfirmed(record) && !resolveService(record)) return false
  if (collectionVoided(record)) return true
  if (record?.collection) return true // Confirmed payments retain their audit after cancellation.
  if (!record?.id || record.vehicleControl || !/^\d{4}-\d{2}-\d{2}$/.test(record.date || '')) return false
  const originalDates = [record.date, record.rescheduledFrom, ...(record.reschedulingHistory || []).map(visit => visit.date)].filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date || ''))
  if (originalDates.some(date => date < COLLECTIONS_START_DATE)) return false
  if (record.paymentMethod === 'A confirmar' && Number(record.amount ?? 0) === 0) return true
  return Number(record.amount) > 0 && Number.isFinite(Number(record.amount)) && Boolean(String(record.paymentMethod || '').trim()) && record.paymentMethod !== 'No aplica'
}

export function collectionRecords(history = [], resolveService = collectionServiceResolver(history)) {
  const schedule = record => resolveService(record) || record
  return history.filter(record => hasCollection(record, history, resolveService)).sort((a, b) => String(schedule(a).date).localeCompare(String(schedule(b).date)) || String(schedule(a).time || '').localeCompare(String(schedule(b).time || '')) || String(a.id).localeCompare(String(b.id)))
}

export function collectionBase(record) {
  const keys = ['id', 'customerId', 'client', 'date', 'status', 'serviceJourney', 'amount', 'paymentMethod', 'collection', 'collectionCancellation', 'collectionReview', 'serviceCharges']
  if (record.collectionAssignment) keys.push('collectionAssignment')
  return Object.fromEntries(keys.map(key => [key, record[key] ?? null]))
}

const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }) }

// A receipt alone never changes the schedule. For changes to the amount or
// payment method, copy only the branches containing a linked task. Legacy
// calendars may also store copies outside weekly[day].teams.
function syncCollectionAgenda(agenda, recordIds, taskIds, patch) {
  if (!Object.keys(patch).length) return agenda
  function sync(value) {
    if (!value || typeof value !== 'object') return value
    let next = value
    if ((value.historyId && recordIds.has(String(value.historyId))) ||
        (value.taskId && taskIds.has(String(value.taskId)))) next = { ...value, ...patch }
    const patched = next !== value
    for (const key of Object.keys(value)) {
      if (patched && Object.hasOwn(patch, key)) continue
      const child = value[key]
      if (!child || typeof child !== 'object') continue
      const updated = sync(child)
      if (updated === child) continue
      if (next === value) next = Array.isArray(value) ? value.slice() : { ...value }
      next[key] = updated
    }
    return next
  }
  return sync(agenda)
}

// Receipt evidence is supplied separately by the server after validating the
// upload or reading the stored file. Client-provided metadata is never evidence.
export function manageCollection(state, input, user, now = new Date().toISOString(), { receipt = null, receiptUploaded = false, uploadedReceipts } = {}) {
  const before = state.history?.find(record => String(record.id) === String(input?.recordId))
  if (!before || !hasCollection(before, state.history)) fail('La cobranza ya no está disponible. Actualizá el listado.', 404)
  if (serviceRecordFingerprint(collectionBase(before)) !== serviceRecordFingerprint(input.base)) fail('La cobranza cambió en otra sesión. Cerrá la ficha, actualizá y revisá los datos antes de guardar.', 409)
  if (collectionVoided(before)) fail('La cobranza fue anulada y se conserva únicamente como antecedente.', 409)
  if ((input.receipt != null || input.receipts != null) && !['confirm', 'correct', 'receipt'].includes(input.action)) fail('Guardá los comprobantes desde las acciones de pago.')
  if (input.action === 'assign') {
    if (!collectionAssignable(before)) fail('El pago ya fue confirmado y la cobranza no requiere gestión.', 409)
    const employee = (state.employees || []).find(item => String(item.id) === String(input.responsibleId) && item.status === 'Activo')
    if (!employee) fail('Seleccioná un colaborador activo para gestionar la cobranza.')
    const previous = collectionResponsible(before)
    if (String(previous?.id) === String(employee.id)) fail('Esta persona ya es responsable de la cobranza.')
    const responsible = { id: String(employee.id), name: employee.name || [employee.firstName, employee.lastName].filter(Boolean).join(' ') }
    const actor = { id: String(user.id), name: user.name }
    const previousResponsible = previous && { id: previous.id, name: previous.name }
    const event = { action: 'assign', at: now, actor, before: { responsible: previousResponsible }, after: { responsible } }
    const after = { ...before, collectionAssignment: { responsible, events: [...(before.collectionAssignment?.events || []), event] } }
    return { before, after, recordIds: [String(before.id)], state: { ...state, history: state.history.map(record => record === before ? after : record) } }
  }
  if (input.action === 'void') {
    if (collectionConfirmed(before)) fail('Un pago confirmado no puede anularse como deuda pendiente.', 409)
    const reason = String(input.note || '').trim()
    if (!reason || reason.length > 1000) fail('Indicá el motivo de la anulación (hasta 1000 caracteres).')
    const actor = { id: String(user.id), name: user.name }
    const cancellation = { at: now, actor, reason, original: { amount: before.amount, paymentMethod: before.paymentMethod } }
    const recordIds = state.history.filter(r => r === before || before.serviceJourney && r.serviceJourney?.id === before.serviceJourney.id).map(r => String(r.id))
    const patch = { amount: '0', paymentMethod: 'No aplica', serviceCharges: undefined, collectionReview: undefined, collectionCancellation: cancellation }
    const after = { ...before, ...patch }
    const ids = new Set(recordIds)
    const taskIds = new Set(state.history.filter(r => ids.has(String(r.id))).map(r => String(r.sourceTaskId || '')).filter(Boolean))
    const history = state.history.map(r => ids.has(String(r.id)) ? { ...r, ...patch } : r)
    return { before, after, recordIds, state: { ...state, history, agenda: syncCollectionAgenda(state.agenda, ids, taskIds, patch) } }
  }
  if (collectionNeedsReview(before) && input.action !== 'correct') fail('Rectificá el monto correspondiente a lo realizado o anulá la cobranza antes de confirmar un pago.', 409)
  if (collectionNeedsReview(before) && !String(input.note || '').trim()) fail('Indicá el motivo y qué trabajos estás cobrando.')
  if (!['correct', 'confirm', 'receipt'].includes(input.action)) fail('La acción de cobranza no es válida.')
  if (input.action === 'confirm' && collectionConfirmed(before)) fail('Este pago ya fue confirmado.', 409)
  if (input.action === 'receipt' && !collectionConfirmed(before)) fail('El respaldo histórico corresponde a una cobranza confirmada.')
  const raw = String(input.amount ?? '').trim().replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || Number(raw) <= 0 || Number(raw) > 999999999.99) fail('Ingresá un monto mayor a cero, sin separadores de miles y con hasta dos decimales.')
  if (!COLLECTION_PAYMENT_METHODS.includes(input.paymentMethod)) fail('Seleccioná la forma de pago efectiva.')
  const cashRecipient = input.paymentMethod === 'Efectivo' ? String(input.cashRecipient ?? before.collection?.cashRecipient ?? '') : ''
  if (cashRecipient && cashRecipient !== before.collection?.cashRecipient && !cashRecipients(state.employees).includes(cashRecipient)) fail('Seleccioná una persona autorizada para recibir efectivo.')
  const note = String(input.note || '').trim()
  if (note.length > 1000) fail('La observación no puede superar los 1000 caracteres.')
  const amount = String(Number(raw))
  const previous = { ...(before.collection?.cashRecipient ? { cashRecipient: before.collection.cashRecipient } : {}), amount: String(before.amount ?? ''), paymentMethod: before.paymentMethod, status: collectionConfirmed(before) ? 'confirmed' : 'pending' }
  const next = { ...(cashRecipient ? { cashRecipient } : {}), amount, paymentMethod: input.paymentMethod, status: input.action === 'confirm' ? 'confirmed' : previous.status }
  if (input.action === 'confirm' && paymentRequiresReceipt(next.paymentMethod) && !receipt) fail('Adjuntá el comprobante del pago para confirmar esta cobranza.')
  if (input.action === 'correct' && collectionConfirmed(before) && next.paymentMethod !== previous.paymentMethod && paymentRequiresReceipt(next.paymentMethod) && !receiptUploaded) fail('Adjuntá un nuevo comprobante que respalde el cambio de medio de pago.')
  if (input.action === 'receipt') {
    if (!receiptUploaded || !receipt) fail('Seleccioná el comprobante que querés adjuntar.')
    if (Number(previous.amount) !== Number(amount) || previous.paymentMethod !== next.paymentMethod || (previous.cashRecipient || '') !== cashRecipient) fail('Para cambiar el importe o el medio de pago, usá la rectificación de cobranza.')
  }
  if (receiptUploaded && !receipt) fail('El comprobante no pudo verificarse.')
  if (input.action === 'correct' && !collectionNeedsReview(before) && Number(previous.amount) === Number(amount) && previous.paymentMethod === next.paymentMethod && (previous.cashRecipient || '') === cashRecipient) fail('No hay cambios en el monto ni en la forma de pago.')
  const actor = { id: String(user.id), name: user.name }
  // A legacy single upload represents a replacement. New batches append to
  // current evidence, without promoting superseded versions from the timeline.
  const previousFiles = before.collection?.activeReceipts || (before.collection?.receipt ? [before.collection.receipt] : [])
  const added = uploadedReceipts || (receiptUploaded ? [receipt] : [])
  const active = uploadedReceipts && next.paymentMethod === previous.paymentMethod ? [...previousFiles, ...added] : added
  const receiptChange = receiptUploaded ? { receiptBefore: before.collection?.receipt?.id || null, receiptAfter: added.length > 1 ? added.map(file => file.id) : receipt.id } : {}
  const receipts = receiptUploaded ? [...new Map([...(before.collection?.receipts || []), ...previousFiles, ...added].map(file => [file.id, file])).values()] : undefined
  const collection = {
    ...before.collection,
    status: next.status,
    cashRecipient,
    original: before.collection?.original || { ...previous, date: before.date, client: before.client },
    events: [...(before.collection?.events || []), { action: input.action, at: now, actor, before: previous, after: next, note, ...receiptChange }],
    ...(receiptUploaded ? { receipt, receipts } : {}),
    ...(input.action === 'confirm' ? { confirmedAt: now, confirmedBy: actor } : {})
  }
  // Confirming the same total (or changing only the payment method) does not
  // change what each service earned. A new total or review needs a new split.
  if (receiptUploaded) {
    if (active.length > 1) collection.activeReceipts = active
    else delete collection.activeReceipts
  }
  const keepCharges = Number(before.amount) === Number(amount) && !collectionNeedsReview(before) &&
    serviceChargesMatchAmount(before, amount)
  const patch = input.action === 'receipt' ? {} : { amount, paymentMethod: next.paymentMethod, serviceCharges: keepCharges ? before.serviceCharges : undefined, collectionReview: undefined }
  const after = { ...before, ...patch, collection }
  const related = state.history.filter(record => record === before || (input.action !== 'receipt' && before.serviceJourney && record.serviceJourney?.id === before.serviceJourney.id))
  const recordIds = new Set(related.map(record => String(record.id)))
  const taskIds = new Set(related.map(record => String(record.sourceTaskId || '')).filter(Boolean))
  return { before, after, recordIds: [...recordIds], state: { ...state, history: state.history.map(record => record === before ? after : recordIds.has(String(record.id)) ? { ...record, ...patch } : record), agenda: syncCollectionAgenda(state.agenda, recordIds, taskIds, patch) } }
}
