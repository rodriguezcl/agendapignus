import { requestJson } from '../../../infrastructure/http/json-request.mjs'

// Local to one Configuration screen and one permission snapshot. Keep only
// fields the mail selector uses, never credentials or the full response.
export function createTicketConfigurationReader(request = requestJson, now = Date.now) {
  let snapshot, pending
  const areaOptions = areas => (areas || []).map(({ id, name, active }) => ({ id, name, active }))
  function invalidate() {
    snapshot = undefined
    pending = undefined
  }
  function remember({ config, configVersion }) {
    snapshot = configVersion != null && Array.isArray(config?.areas) ? {
      version: configVersion,
      expires: now() + 15000,
      areas: areaOptions(config.areas)
    } : undefined
  }
  function read() {
    if (pending) return pending
    snapshot = undefined
    const current = request('/api/tickets/config?includeMailStatus=false').then(result => {
      if (pending === current) remember(result)
      return result
    }).finally(() => { if (pending === current) pending = undefined })
    pending = current
    return current
  }
  async function areas() {
    if (snapshot && now() < snapshot.expires) return snapshot.areas
    const result = await read()
    return areaOptions(result.config.areas)
  }
  return { read, areas, remember, invalidate }
}
