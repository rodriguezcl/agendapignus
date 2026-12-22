import { requestJson, incompleteResponse, transientFailure } from '../../../infrastructure/http/json-request.mjs'

export const validStock = data => Boolean(data.centralId && Array.isArray(data.locations) && Array.isArray(data.balances))

// Both inventory stores deduplicate an identical command by actor, id and digest.
export async function submitMovement(endpoint, command, signal, fetcher = globalThis.fetch) {
  const body = JSON.stringify(command)
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      const data = await requestJson(endpoint, { method: 'POST', signal, headers: { 'Content-Type': 'application/json' }, body },
        'No se pudo confirmar el movimiento.', fetcher)
      if (!validStock(data)) throw incompleteResponse()
      return data
    } catch (error) {
      if (attempt || signal.aborted || !command.commandId || command.expectedActorId == null || !transientFailure(error)) throw error
      await new Promise(resolve => setTimeout(resolve, 300))
    }
  }
}
