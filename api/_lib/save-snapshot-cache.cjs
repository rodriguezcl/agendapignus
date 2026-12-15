const { readApplicationState, preparedSnapshots, storageMode } = require('./storage-router.cjs')
const { rememberNormalizedCredentials } = require('./normalized-credential-snapshot.cjs')

// Process-local acceleration, never a source of truth. Every hit checks BOTH
// database revisions and the active model in a single fresh SQL snapshot.
// Password hashes are not cached: credential changes are read on every hit.
function createSaveSnapshotCache({ readFresh = readApplicationState } = {}) {
  let cached = null
  let filling = null
  function remember(state) {
    if (cached && Number(cached.revision) > Number(state.revision)) return
    cached = structuredClone(state)
    for (const employee of cached.employees || []) { delete employee.password; delete employee.passwordHash }
  }
  return {
    remember,
    // Only pool reads may wait for a concurrent cold load. Never queue a
    // transaction behind another connection while it may be holding locks.
    // Every waiter still verifies the active revisions and gets its own copy.
    forRequest(sql) { return this.read(sql, true) },
    async read(sql, poolRequest = false) {
      if (storageMode() !== 'persistent') cached = null
      if (cached) {
        const statement = `select
          (select active_model from normalized_shadow.storage_control where id=1) as model,
          (select active_revision from normalized_shadow.storage_control where id=1) as revision,
          (select source_revision from normalized_shadow.import_batch where id=1) as batch_revision,
          coalesce((select jsonb_object_agg(employee_id, password_hash) from normalized_shadow.employee_credentials), '{}'::jsonb) as credentials`
        const result = typeof sql.query === 'function' ? await sql.query(statement) : await sql.unsafe(statement)
        const [meta] = result.rows || result
        if (meta?.model === 'normalized' && Number(meta.revision) === Number(cached.revision) && Number(meta.batch_revision) === Number(cached.revision)) {
          const state = structuredClone(cached)
          const credentials = typeof meta.credentials === 'string' ? JSON.parse(meta.credentials) : meta.credentials
          for (const employee of state.employees || []) if (Object.hasOwn(credentials, String(employee.id))) employee.passwordHash = credentials[String(employee.id)]
          preparedSnapshots.add(state)
          rememberNormalizedCredentials(state)
          return state
        }
      }
      if (poolRequest && filling) {
        try { await filling } catch { /* validate independently below */ }
        return this.read(sql)
      }
      const pending = readFresh(sql)
      if (poolRequest) filling = pending
      try {
        const state = await pending
        if (preparedSnapshots.has(state)) remember(state)
        else cached = null
        return state
      } finally {
        if (poolRequest) filling = null
      }
    }
  }
}

module.exports = { createSaveSnapshotCache }
