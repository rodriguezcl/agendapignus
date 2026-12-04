import { requestJson } from '../http/json-request.mjs'

export const collectionRepository = {
  responsibles: recordId => requestJson(`/api/collections/manage?recordId=${encodeURIComponent(recordId)}`, {
    cache: 'no-store'
  }, 'No se pudo cargar la lista de responsables.'),
  manage: command => requestJson('/api/collections/manage', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command)
  }, 'No se pudo guardar la cobranza.')
}
