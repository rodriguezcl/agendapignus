import { requestJson } from '../http/json-request.mjs'
import { applyStateDelta } from '../../domain/shared/state-delta.mjs'
import sale from '../../../shared/installation-sale.cjs'

export const HISTORY_WRITE_TIMEOUT_MS = 40_000
const HISTORY_WRITE_RETRY_DELAY_MS = 500
// A 503 from these endpoints is emitted only after PostgreSQL rolls the
// transaction back, so repeating the exact operation cannot duplicate it.
const transientWriteFailure = error => error?.status === 503
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

export async function writeHistoryRequest(url, options, fallbackMessage, { fetcher = globalThis.fetch, retryDelay = HISTORY_WRITE_RETRY_DELAY_MS, requestTimeout = HISTORY_WRITE_TIMEOUT_MS } = {}) {
  let lastError
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await requestJson(url, options, fallbackMessage, fetcher, requestTimeout)
    } catch (error) {
      lastError = error
      if (!transientWriteFailure(error) || attempt === 1) throw error
      if (retryDelay > 0) await wait(retryDelay)
    }
  }
  throw lastError
}

function saleConfirmed(state, base, fields, snapshot) {
  if (!Number.isSafeInteger(state?.revision) || state.revision <= snapshot?.revision ||
      snapshot?.sessionUser?.id == null || state.sessionUser?.id !== snapshot.sessionUser.id || !Array.isArray(state.history)) return false
  const record = state.history.find(row => String(row.id) === String(base.id))
  if (!record || String(record.serviceJourney?.id ?? '') !== String(base.serviceJourney?.id ?? '')) return false
  const { visits } = sale.installationSaleContext(record, state.history)
  return visits.every(visit => String(visit.saleAgentId ?? '') === fields.saleAgentId && (visit.saleResource || '') === fields.saleResource)
}

export async function correctSale(base, { saleAgentId, saleResource }, snapshot, { fetcher = globalThis.fetch, requestTimeout, confirmationTimeout = 8_000 } = {}) {
  const fields = { saleAgentId, saleResource }
  const command = { recordId: base.id, base, ...fields }
  if (snapshot?.sessionUser?.id != null && Number.isSafeInteger(snapshot.revision)) {
    Object.assign(command, { revision: snapshot.revision, responseMode: 'delta-v1', expectedActorId: snapshot.sessionUser.id })
  }
  let failure
  try {
    const payload = await writeHistoryRequest('/api/history/sale-correction', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command)
    }, 'No se pudieron guardar los datos comerciales.', { fetcher, requestTimeout })
    if (payload?.ok && payload.delta && payload.revision === payload.delta.revision) {
      try { payload.state = applyStateDelta(snapshot, payload.delta) } catch { /* Verify an unusable response by reading the saved state. */ }
    }
    if (payload?.ok && Number.isSafeInteger(payload.revision) && payload.state?.revision === payload.revision &&
        Array.isArray(payload.state.history) && (!command.expectedActorId || payload.state.sessionUser?.id === command.expectedActorId)) return payload
  } catch (error) {
    if (error.code !== 'REQUEST_TIMEOUT' && error.name !== 'TypeError' && ![408, 502, 504].includes(error.status)) throw error
    failure = error
  }
  const state = await requestJson('/api/state', { cache: 'no-store', credentials: 'same-origin' },
    'No se pudo verificar el guardado.', fetcher, confirmationTimeout).catch(() => null)
  if (saleConfirmed(state, base, fields, snapshot)) return { ok: true, revision: state.revision, state }
  throw Object.assign(new Error('No se pudo confirmar el guardado de Agente y Recurso. La selección sigue en el formulario para que puedas volver a intentarlo.', { cause: failure }),
    { code: 'SALE_WRITE_UNCONFIRMED' })
}

export const historyRecordRepository = {
  continueWork: payload => writeHistoryRequest('/api/history/work-continuation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  }, 'No se pudieron guardar las jornadas.'),
  assignReschedule: payload => writeHistoryRequest('/api/history/reschedule-assignment', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  }, 'No se pudo guardar el responsable de la reprogramación.'),
  setContacted: (record, contactedOk) => writeHistoryRequest('/api/history/contacted', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recordId: record.id, contactedOk })
  }, 'No se pudo guardar Contactado OK.'),
  correctCompletion: (base, correction) => writeHistoryRequest('/api/history/completion-correction', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recordId: base.id, base, ...correction })
  }, 'No se pudo corregir el resultado.'),
  correctCategory: (base, correction) => writeHistoryRequest('/api/history/category-correction', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ recordId: base.id, base, ...correction })
  }, 'No se pudo corregir la categoría.'),
  correctSale,
  update: (base, record) => writeHistoryRequest(`/api/history/${encodeURIComponent(String(record.id))}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base, record })
  }, 'No se pudo actualizar el servicio.'),
  updateMany: updates => writeHistoryRequest('/api/history/bulk', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ updates })
  }, 'No se pudieron actualizar los servicios seleccionados.'),
  remove: base => writeHistoryRequest(`/api/history/${encodeURIComponent(String(base.id))}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base })
  }, 'No se pudo eliminar el servicio.')
}
