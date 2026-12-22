import { requestJson, readList } from '../http/json-request.mjs'

export const CCTV_FILE_LIMIT = 3 * 1024 * 1024
const imageTypes = ['image/jpeg', 'image/png', 'image/webp']
const fileTypes = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }

export function validateCctvFile(file, { allowImages = false } = {}) {
  if (!file.size || file.size > CCTV_FILE_LIMIT) throw new Error('El archivo debe tener contenido y pesar hasta 3 MB.')
  const mimeType = file.type || fileTypes[String(file.name || '').split('.').at(-1).toLowerCase()]
  if (mimeType !== 'application/pdf' && !(allowImages && imageTypes.includes(mimeType))) {
    throw new Error(allowImages ? 'Elegí un archivo PDF, JPG, PNG o WEBP.' : 'Elegí un archivo PDF.')
  }
  return mimeType
}

export async function encodeCctvFile(file, options) {
  if (!file) return null
  const mimeType = validateCctvFile(file, options)
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.length > CCTV_FILE_LIMIT) throw new Error('El archivo supera los 3 MB.')
  let binary = ''
  for (let index = 0; index < bytes.length; index += 8192) binary += String.fromCharCode(...bytes.subarray(index, index + 8192))
  return { fileName: file.name, mimeType, data: btoa(binary) }
}

// Keep the same identifier after an uncertain network response. A changed
// draft or an explicitly refreshed version is a new, reviewable command.
export function createCctvCommandSession(createId = () => globalThis.crypto.randomUUID()) {
  const attempts = new Map()
  return {
    prepare(input) {
      const key = JSON.stringify(input)
      if (!attempts.has(key)) attempts.set(key, { ...structuredClone(input), commandId: createId() })
      return attempts.get(key)
    },
    accepted(command) {
      for (const [key, value] of attempts) if (value.commandId === command.commandId) attempts.delete(key)
    }
  }
}

export const cctvAttachmentUrl = (customerId, attachmentId) => '/api/cctv/attachments?' + new URLSearchParams({ customerId, attachmentId })

const REQUEST_LIMIT = 4_300_000
function postCommand(command) {
  const body = JSON.stringify(command)
  if (new TextEncoder().encode(body).byteLength > REQUEST_LIMIT) throw new Error('El archivo y el contenido juntos son demasiado grandes. Usá un archivo más liviano.')
  return requestJson('/api/cctv', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, 'No se pudo guardar la información de CCTV.')
}

async function savePlans(command) {
  const { plans, ...fields } = command.payload
  const metadata = plans.map(({ title, notes, previousId }) => ({ title, notes, previousId }))
  const batch = { ...command, payload: { ...fields, plans: metadata } }
  const encodedSize = plans.reduce((sum, { file }) => sum + 4 * Math.ceil(file.size / 3), 0)
  const overhead = new TextEncoder().encode(JSON.stringify(batch)).length
  // Keep small selections in one request. Larger ones are staged separately
  // and become visible together only when the final command commits.
  const stage = encodedSize + overhead + plans.length * 2048 > REQUEST_LIMIT
  for (const [index, plan] of plans.entries()) {
    try {
      const file = await encodeCctvFile(plan.file, { allowImages: true })
      if (!stage) metadata[index].file = file
      else {
        const result = await postCommand({ ...command, action: 'stagePlan', payload: { index, file } })
        if (!result.uploadId) throw new Error('No se pudo confirmar la carga del archivo.')
        metadata[index].uploadId = result.uploadId
      }
    } catch (error) {
      error.message = `${plan.file.name}: ${error.message}`
      throw error
    }
  }
  return postCommand(batch)
}

export const cctvRepository = {
  servicePlans: (ids, { includePlans = false, signal } = {}) => requestJson('/api/cctv?' + new URLSearchParams({
    serviceIds: JSON.stringify(ids), ...(includePlans && { includePlans: '1' })
  }), { signal }, 'No se pudieron consultar los planos del servicio.'),
  list: signal => readList('/api/cctv', 'customers', { signal }, 'No se pudieron cargar las cuentas de CCTV.'),
  detail: customerId => requestJson('/api/cctv?' + new URLSearchParams({ customerId }), {}, 'No se pudo cargar la ficha de CCTV.'),
  saveRequirement: command => requestJson('/api/cctv/requirement', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command)
  }, 'No se pudo guardar el requerimiento de CCTV.'),
  save: command => command.action === 'savePlans' ? savePlans(command) : postCommand(command)
}
