import { requestJson, readList } from '../http/json-request.mjs'

const readOptions = { cache: 'no-store', credentials: 'same-origin' }

export const auditRepository = {
  list: (limit = 100, signal) => readList(`/api/audit?limit=${encodeURIComponent(limit)}`, 'records', { ...readOptions, signal }, 'No se pudo cargar el registro de auditoría.'),
  findById: id => requestJson(`/api/audit/${encodeURIComponent(id)}`, readOptions, 'No se pudo cargar el detalle de auditoría.')
}
