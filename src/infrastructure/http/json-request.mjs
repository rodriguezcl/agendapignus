export const JSON_REQUEST_TIMEOUT_MS = 30_000

export async function requestJson(url, options = {}, fallbackMessage = 'No se pudo completar la solicitud.', fetcher = globalThis.fetch, timeoutMs = JSON_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController()
  const requestSignal = options.signal && globalThis.AbortSignal?.any
    ? AbortSignal.any([options.signal, controller.signal])
    : options.signal || controller.signal
  let timedOut = false
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      reject(new Error('La conexión demoró demasiado. Volvé a intentarlo.'))
    }, timeoutMs)
  })
  try {
    return await Promise.race([(async () => {
      const response = await fetcher(url, { ...options, signal: requestSignal })
      if (response.ok && (response.status === 204 || response.status === 205 || options.method === 'HEAD')) return {}
      const payload = await response.json().catch(error => {
        if (timedOut || error?.name === 'AbortError') throw error
        if (response.ok) throw incompleteResponse(error)
        return {}
      })
      if (!response.ok) {
        const error = new Error(payload?.error || fallbackMessage)
        error.status = response.status
        error.payload = payload
        throw error
      }
      if (payload == null) throw incompleteResponse()
      return payload
    })(), timeout])
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error('La conexión demoró demasiado. Volvé a intentarlo.', { cause: error })
      timeoutError.code = 'REQUEST_TIMEOUT'
      throw timeoutError
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export function incompleteResponse(cause) {
  return Object.assign(new Error('La respuesta del servidor llegó incompleta.', { cause }), { code: 'INCOMPLETE_RESPONSE' })
}

export function transientFailure(error) {
  if (error?.status) return [408, 500, 502, 503, 504].includes(error.status)
  return error?.name === 'TypeError' || ['REQUEST_TIMEOUT', 'INCOMPLETE_RESPONSE'].includes(error?.code)
}

// Only for side-effect-free lists. Never replay a payment, login or mutation here.
export async function readList(url, field, options = {}, message, fetcher = globalThis.fetch, budget = JSON_REQUEST_TIMEOUT_MS) {
  if ((options.method || 'GET').toUpperCase() !== 'GET' || options.body != null) throw new Error('Se requiere una consulta GET.')
  const { signal } = options
  const deadline = Date.now() + budget
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted()
    try {
      const timeout = attempt ? Math.max(1, deadline - Date.now()) : Math.ceil(budget * 0.65)
      const data = await requestJson(url, { cache: 'no-store', ...options }, message, fetcher, timeout)
      signal?.throwIfAborted()
      if (!(typeof field === 'function' ? field(data) : Array.isArray(data[field]))) throw incompleteResponse()
      return data
    } catch (error) {
      const delay = Math.min(300, Math.floor(budget / 10))
      if (attempt || signal?.aborted || !transientFailure(error) || Date.now() + delay >= deadline) throw error
      await new Promise(resolve => setTimeout(resolve, delay))
      signal?.throwIfAborted()
      if (Date.now() >= deadline) throw error
    }
  }
}
