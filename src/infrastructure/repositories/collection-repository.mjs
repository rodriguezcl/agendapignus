import { requestJson } from '../http/json-request.mjs'

const post = command => requestJson('/api/collections/manage', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command)
}, 'No se pudo guardar la cobranza.')

// Small selections use one request. Bigger batches transfer the files first,
// then submit only the references and payment terms in the final transaction.
async function manage(command) {
  const { receipts, ...terms } = command
  if (!receipts?.length) return post(command)
  const size = receipts.reduce((bytes, file) => bytes + file.data.length + 1024, 0)
  if (size + new TextEncoder().encode(JSON.stringify(terms)).length <= 4_090_000) return post(command)
  const batchId = receipts[0].id
  for (const receipt of receipts) {
    await post({ action: 'stageReceipt', recordId: command.recordId, batchId, receipt })
  }
  return post({ ...terms, batchId, receipts: receipts.map(({ id }) => ({ id })) })
}

export const collectionRepository = {
  responsibles: recordId => requestJson(`/api/collections/manage?recordId=${encodeURIComponent(recordId)}`, {
    cache: 'no-store'
  }, 'No se pudo cargar la lista de responsables.'),
  manage
}
