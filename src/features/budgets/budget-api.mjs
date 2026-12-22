import { requestJson, readList } from '../../infrastructure/http/json-request.mjs'
import { encodeCctvFile } from '../../infrastructure/repositories/cctv-repository.mjs'

const endpoint = '/api/budgets'
const query = id => new URLSearchParams({ id }).toString()
const save = command => requestJson(endpoint, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(command),
}, 'No se pudo guardar la solicitud de presupuesto.')

export const budgetApi = {
  list: (signal, page) => readList(page ? endpoint + '?' + new URLSearchParams({ paged: '1', ...page }) : endpoint, 'requests', { signal }, 'No se pudieron cargar las solicitudes de presupuesto.'),
  detail: (id, signal) => requestJson(`${endpoint}?${query(id)}`, { signal }, 'No se pudo abrir la solicitud.'),
  create: command => save({ ...command, action: 'create' }),
  markSeen: id => save({ action: 'markSeen', id }),
  async process(id, pdf) {
    const { fileName, mimeType, data } = await encodeCctvFile(pdf)
    return save({ action: 'process', id, file: { name: fileName, mimeType, data } })
  },
  attachmentUrl: id => `${endpoint}/attachment?${query(id)}`,
}

export const accountLabel = customer => customer
  ? [customer.account, customer.name].filter(Boolean).join(' · ')
  : 'Sin cuenta vinculada'

const dateFormat = new Intl.DateTimeFormat('es-AR', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Cordoba',
})
export const budgetDate = value => value && Number.isFinite(Date.parse(value))
  ? dateFormat.format(new Date(value))
  : '—'
