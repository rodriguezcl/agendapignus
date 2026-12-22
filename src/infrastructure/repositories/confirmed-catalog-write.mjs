import { incompleteResponse, transientFailure } from '../http/json-request.mjs'

const editable = {
  vehicles: ['brand', 'model', 'year', 'mileage', 'plate', 'insuranceExpiresOn'],
  services: ['name', 'description', 'estimatedMinutes', 'status', 'code', 'category']
}
function matchingRow(collection, rows, draft) {
  const row = rows?.find(item => String(item.id) === String(draft.id))
  if (!row) return null
  return editable[collection].every(key =>
    String(row[key] ?? '').trim() === String(draft[key] ?? '').trim()) ? row : null
}

// A committed write and the subsequent UI refresh have independent outcomes.
// Never resubmit a write just because a follow-up read failed.
export async function saveCatalogRecord({ collection, draft, previous, write, refresh, verify, actorId }) {
  let result
  for (let attempt = 0; ; attempt++) {
    try {
      result = await write()
      if (!Array.isArray(result?.[collection]) || !result[collection].some(item => String(item.id) === String(draft.id))) {
        throw incompleteResponse()
      }
      break
    } catch (error) {
      if ((!transientFailure(error) && error.status !== 409) || !refresh || actorId == null) throw error
      const state = await refresh().catch(() => null)
      if (String(state?.sessionUser?.id) !== String(actorId) || !Array.isArray(state?.[collection])) throw error
      const saved = matchingRow(collection, state[collection], draft)
      if (saved && (!verify || await verify(saved))) return { [collection]: state[collection], saved }
      // A create has a stable unique ID. An edit has a server-side baseline check.
      // Insurance uploads use a separate revision check and must not be replayed.
      const current = state[collection].find(item => String(item.id) === String(draft.id))
      if (attempt || error.status === 409 || verify || (previous ? !matchingRow(collection, state[collection], previous) : current)) throw error
    }
  }
  const saved = result[collection].find(item => String(item.id) === String(draft.id))
  if (refresh) {
    try { await refresh() }
    catch { return { ...result, saved, refreshFailed: true } }
  }
  return { ...result, saved }
}
