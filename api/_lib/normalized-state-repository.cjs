const { isDeepStrictEqual } = require('node:util')
const { rememberNormalizedCredentials, normalizedCredentialsUnchanged } = require('./normalized-credential-snapshot.cjs')
const { membershipAgendaPatch } = require('./membership-agenda-patch.cjs')

function payload(value) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}

async function queryRows(sql, statement, parameters = []) {
  const result = typeof sql.query === 'function' ? await sql.query(statement, parameters) : await sql.unsafe(statement, parameters)
  return result.rows || result
}

async function readNormalizedState(sql, { includeCredentials = false, includeControl = false, allowMissing = false, activeOnly = false } = {}) {
  // Reconstruct the complete application snapshot in one database round trip.
  // The previous implementation issued seven sequential queries; every state
  // write performed that work while holding the global revision row lock.
  // The aggregate is sent directly to the client. Avoid rebuilding the JSONB
  // tree of every already-normalized payload merely to serialize it again.
  const credentialsProjection = includeCredentials
    ? `coalesce((
        select json_agg(json_build_object(
          'employee_id', employee_id,
          'password_hash', password_hash
        ) order by employee_id)
        from normalized_shadow.employee_credentials
      ), '[]'::json)`
    : `'[]'::json`
  const [batch] = await queryRows(sql, `
    select
      ${includeControl ? `(select json_build_object('model', active_model, 'revision', active_revision) from normalized_shadow.storage_control where id = 1)` : 'null'} as storage_control,
      source_revision as revision,
      coalesce((
        select json_agg(json_build_object(
          'collection', collection,
          'original_payload', original_payload
        ) order by collection, source_position)
        from normalized_shadow.source_record_evidence
      ), '[]'::json) as evidence,
      ${credentialsProjection} as credentials,
      coalesce((
        select json_agg(original_payload order by source_position)
        from normalized_shadow.history_evidence
      ), '[]'::json) as history,
      coalesce((
        select json_agg(json_build_object(
          'scope', scope,
          'work_date', work_date::text,
          'original_payload', original_payload
        ) order by scope, work_date)
        from normalized_shadow.agenda_plan_evidence
      ), '[]'::json) as plans,
      coalesce((
        select json_agg(json_build_object(
          'config_key', config_key,
          'original_payload', original_payload
        ) order by config_key)
        from normalized_shadow.configuration_evidence
      ), '[]'::json) as configs,
      coalesce((
        select json_object_agg(preference_key, preference_value)
        from normalized_shadow.app_preferences
      ), '{}'::json) as preferences
    from normalized_shadow.import_batch
    where id = 1
    ${activeOnly ? "and (select active_model from normalized_shadow.storage_control where id = 1) is distinct from 'legacy'" : ''}
  `)
  if (!batch && allowMissing) return null
  if (!batch) { const error = new Error('El modelo normalizado todavía no tiene un lote importado.'); error.code = 'NORMALIZED_STATE_EMPTY'; throw error }
  const rows = value => {
    const parsed = payload(value)
    return Array.isArray(parsed) ? parsed : []
  }
  const evidence = rows(batch.evidence)
  const collection = name => evidence.filter(row => row.collection === name).map(row => payload(row.original_payload))
  const employees = collection('employees_without_credentials')
  if (includeCredentials) {
    const credentials = new Map(rows(batch.credentials).map(row => [String(row.employee_id), row.password_hash]))
    for (const employee of employees) if (credentials.has(String(employee.id))) employee.passwordHash = credentials.get(String(employee.id))
  }
  const history = rows(batch.history).map(payload)
  const plans = rows(batch.plans)
  const configs = rows(batch.configs)
  const weekly = Object.fromEntries(configs.map(row => [row.config_key, payload(row.original_payload)]))
  let daily = { date: '', teams: [] }
  for (const row of plans) {
    if (row.scope === 'weekly') weekly[row.work_date] = payload(row.original_payload)
    else daily = payload(row.original_payload)
  }
  const preferences = payload(batch.preferences) || {}
  const state = {
    revision: Number(batch.revision || 0),
    roles: collection('roles'), employees,
    services: collection('service_types'), vehicles: collection('vehicles'),
    customers: collection('customers'), history,
    agenda: { ...daily, weekly }, reviews: collection('reviews'), preferences
  }
  if (includeCredentials) rememberNormalizedCredentials(state)
  return includeControl ? { state, control: payload(batch.storage_control) } : state
}

const TABLE_KEYS = {
  roles: ['id'], role_permissions: ['role_id', 'permission'], employees: ['id'], customers: ['id'], customer_import_fields: ['customer_id', 'field_name'],
  service_types: ['id'], vehicles: ['id'], daily_teams: ['work_date', 'team_key'], team_members: ['work_date', 'team_key', 'employee_id'], jobs: ['id'],
  vehicle_controls: ['job_id'], service_assignments: ['job_id', 'employee_id'], job_checklist_items: ['job_id', 'item_id'], job_events: ['job_id', 'event_kind'],
  job_reservations: ['job_id'], planned_days: ['scope', 'work_date'], planned_teams: ['scope', 'work_date', 'team_key'],
  planned_team_members: ['scope', 'work_date', 'team_key', 'employee_id'], planned_slots: ['id'], monthly_configurations: ['period'],
  monthly_default_times: ['period', 'source_kind', 'effective_from', 'position'], monthly_teams: ['period', 'team_key'],
  monthly_team_members: ['period', 'team_key', 'employee_id'], monthly_vehicle_assignments: ['period', 'position'], annual_guard_plans: ['plan_year'],
  annual_guard_rotation: ['plan_year', 'position'], holiday_overrides: ['work_date'], app_preferences: ['preference_key'],
  source_record_evidence: ['collection', 'record_id'], history_evidence: ['job_id'], agenda_plan_evidence: ['scope', 'work_date'], agenda_evidence: ['id'],
  configuration_evidence: ['config_key'], configuration_event_evidence: ['id'], reconciliation_cases: ['id']
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  return value
}
const equivalent = (left, right) => isDeepStrictEqual(left, right) || JSON.stringify(canonical(left)) === JSON.stringify(canonical(right))
const rowKey = (row, keys) => JSON.stringify(keys.map(key => row[key] == null ? null : String(row[key])))
const MAX_BATCH_PARAMETERS = 30_000
const MAX_DELETE_BATCH_ROWS = 1_000
const POSITIONAL_UNIQUE_BUCKETS = {
  planned_teams: ['scope', 'work_date'],
  planned_slots: ['scope', 'work_date', 'team_key'],
  monthly_teams: ['period']
}

const positionBucketKey = (row, keys) => rowKey(row, keys)

function changedPositionBuckets(beforeRows, nextRows, bucketKeys, identityKeys) {
  const byPosition = rows => new Map(rows.map(row => [JSON.stringify([positionBucketKey(row, bucketKeys), Number(row.position)]), rowKey(row, identityKeys)]))
  const before = byPosition(beforeRows), next = byPosition(nextRows), changed = new Set()
  // Vacate a bucket only when an incoming identity needs a position that
  // another row still owns. Appending or removing the last slot is conflict-free.
  for (const [position, identity] of next) {
    if (before.has(position) && before.get(position) !== identity) changed.add(JSON.parse(position)[0])
  }
  return changed
}

function preparePositionChanges(table, beforeRows, nextRows, identityKeys) {
  const bucketKeys = POSITIONAL_UNIQUE_BUCKETS[table]
  if (!bucketKeys) return { changed: new Set(), values: [] }
  const changed = changedPositionBuckets(beforeRows, nextRows, bucketKeys, identityKeys)
  const buckets = new Map(beforeRows.map(row => [positionBucketKey(row, bucketKeys), bucketKeys.map(key => row[key])]))
  return { changed, values: [...changed].filter(bucket => buckets.has(bucket)).map(bucket => buckets.get(bucket)) }
}

async function vacateChangedPositions(sql, table, valuesByBucket) {
  const bucketKeys = POSITIONAL_UNIQUE_BUCKETS[table]
  for (const values of valuesByBucket) {
    const conditions = bucketKeys.map((key, index) => `${key} = $${index + 2}`).join(' and ')
    // Free the final non-negative positions before swapping/replacing rows.
    // The enclosing transaction makes this temporary offset invisible.
    await queryRows(sql, `update normalized_shadow.${table} set position = position + $1 where ${conditions}`, [1_000_000, ...values])
  }
}

function transferredJobTaskOwnerIds(beforeRows, nextRows, identityKeys) {
  const ownerByTaskId = rows => new Map(rows
    .filter(row => row.source_task_id != null && String(row.source_task_id).trim())
    .map(row => [String(row.source_task_id), rowKey(row, identityKeys)]))
  const beforeOwners = ownerByTaskId(beforeRows)
  const nextOwners = ownerByTaskId(nextRows)
  const transferred = new Set([...nextOwners].filter(([taskId, owner]) => beforeOwners.has(taskId) && beforeOwners.get(taskId) !== owner).map(([taskId]) => taskId))
  return beforeRows
    .filter(row => transferred.has(String(row.source_task_id || '')))
    .map(row => row.id)
}

async function vacateTransferredJobTaskIds(sql, previousOwnerIds) {
  if (!previousOwnerIds.length) return
  const placeholders = previousOwnerIds.map((_, index) => `$${index + 1}`).join(',')
  // source_task_id is the stable identity of a service, but legacy repairs can
  // move it to a corrected history row. Free the old owner inside the same
  // transaction before inserting the replacement row.
  await queryRows(sql, `update normalized_shadow.jobs set source_task_id = null where id in (${placeholders})`, previousOwnerIds)
}

function* upsertBatches(table, keys, rows) {
  const groups = new Map()
  for (const row of rows) {
    const columns = Object.keys(row)
    const signature = columns.join('\u0000')
    const group = groups.get(signature) || { columns, rows: [] }
    group.rows.push(row)
    groups.set(signature, group)
  }
  for (const { columns, rows: groupRows } of groups.values()) {
    const updates = columns.filter(column => !keys.includes(column))
    const assignments = updates.map(column => table === 'jobs' && column === 'version'
      ? 'version = normalized_shadow.jobs.version + 1'
      : `${column} = excluded.${column}`)
    const batchSize = Math.max(1, Math.floor(MAX_BATCH_PARAMETERS / columns.length))
    for (let offset = 0; offset < groupRows.length; offset += batchSize) {
      yield { table, keys, columns, assignments, rows: groupRows.slice(offset, offset + batchSize) }
    }
  }
}

function upsertStatement({ table, keys, columns, assignments, rows }, parameters) {
  const values = rows.map(row => `(${columns.map(column => `$${parameters.push(row[column])}`).join(',')})`).join(',')
  return `insert into normalized_shadow.${table} (${columns.join(',')}) values ${values} on conflict (${keys.join(',')}) do ${assignments.length ? `update set ${assignments.join(',')}` : 'nothing'}`
}

async function bulkUpsertRows(sql, table, keys, rows) {
  for (const batch of upsertBatches(table, keys, rows)) {
    const parameters = []
    const statement = upsertStatement(batch, parameters)
    await queryRows(sql, statement, parameters)
  }
  return rows.length
}

const SERVICE_TABLES = new Set([
  'daily_teams', 'team_members', 'jobs', 'service_assignments', 'job_checklist_items', 'job_events', 'job_reservations',
  'planned_days', 'planned_teams', 'planned_team_members', 'planned_slots', 'history_evidence', 'agenda_plan_evidence', 'agenda_evidence'
])

function serviceUpsert(changes, membershipDay) {
  const statements = [], parameters = []
  let rowCount = 0
  for (const { table, keys, changed, removed, transferredOwnerIds } of changes) {
    if (!changed.length && !removed.length) continue
    if (!(SERVICE_TABLES.has(table) || (membershipDay && table === 'reconciliation_cases')) || transferredOwnerIds.length) return null
    for (const batch of upsertBatches(table, keys, changed)) {
      // Keep large/mixed-shape writes on the original bounded batches. A
      // data-modifying WITH must never address the same table twice here.
      if (parameters.length + batch.rows.length * batch.columns.length > MAX_BATCH_PARAMETERS || batch.rows.length !== changed.length) return null
      statements.push(`write_${table} as (${upsertStatement(batch, parameters)})`)
      rowCount += changed.length
    }
  }
  if (statements.length < 2) return null
  // Each upsert supplies its values from the prepared projection. Foreign
  // keys see the finished statement, including new parent rows in this WITH.
  return { statement: `with ${statements.join(', ')} select 1`, parameters, rowCount }
}

function deleteStatement(table, keys, rows, parameters) {
  const tuples = rows.map(row => {
    const placeholders = keys.map(key => `$${parameters.push(row[key])}`)
    return keys.length === 1 ? placeholders[0] : `(${placeholders.join(',')})`
  })
  const columns = keys.length === 1 ? keys[0] : `(${keys.join(',')})`
  return `delete from normalized_shadow.${table} where ${columns} in (${tuples.join(',')})`
}

// These are leaf tables. Removing obsolete assignments in one statement is
// safe after upserts (including any new employees/teams) have finished.
const membershipLeaves = new Set(['team_members', 'service_assignments', 'planned_team_members', 'reconciliation_cases'])
function membershipDeletes(changes) {
  const pending = changes.filter(change => change.removed.length)
  if (pending.length < 2 || !pending.every(({ table, removed }) => membershipLeaves.has(table) && removed.length <= MAX_DELETE_BATCH_ROWS)) return null
  if (pending.reduce((count, { keys, removed }) => count + keys.length * removed.length, 0) > MAX_BATCH_PARAMETERS) return null
  const parameters = []
  const statements = pending.map(({ table, keys, removed }) => `remove_${table} as (${deleteStatement(table, keys, removed, parameters)})`)
  return { statement: `with ${statements.join(', ')} select 1`, parameters, rowCount: pending.reduce((count, { removed }) => count + removed.length, 0) }
}

async function bulkDeleteRows(sql, table, keys, rows) {
  if (!rows.length) return 0
  const batchSize = Math.max(1, Math.min(MAX_DELETE_BATCH_ROWS, Math.floor(MAX_BATCH_PARAMETERS / keys.length)))
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize)
    const parameters = []
    await queryRows(sql, deleteStatement(table, keys, batch, parameters), parameters)
  }
  return rows.length
}

async function synchronizeCredentials(sql, employees) {
  let changedRows = 0
  const existing = new Map((await queryRows(sql, 'select employee_id, password_hash from normalized_shadow.employee_credentials')).map(row => [String(row.employee_id), row.password_hash]))
  const next = new Map((employees || []).filter(employee => employee.passwordHash).map(employee => [String(employee.id), employee.passwordHash]))
  for (const [employeeId, passwordHash] of next) {
    if (existing.get(employeeId) === passwordHash) continue
    await queryRows(sql, `insert into normalized_shadow.employee_credentials (employee_id, password_hash, changed_at) values ($1,$2,now())
      on conflict (employee_id) do update set password_hash=excluded.password_hash, changed_at=now()`, [employeeId, passwordHash])
    changedRows++
  }
  for (const employeeId of existing.keys()) if (!next.has(employeeId)) {
    await queryRows(sql, 'delete from normalized_shadow.employee_credentials where employee_id = $1', [employeeId])
    changedRows++
  }
  return changedRows
}

// Evidence reconstructs history in array order. A single deletion shifts the
// suffix by one; updating its positions in SQL avoids resending all its reports.
function historyRemovalPosition(before, after) {
  if (before.length !== after.length + 1) return null
  const position = after.findIndex((row, index) => row.job_id !== before[index].job_id)
  if (position < 0) return null // Removing the last service needs no shift.
  for (let i = position; i < after.length; i++) {
    if (after[i].job_id !== before[i + 1].job_id || after[i].source_position !== i ||
        before[i + 1].source_position !== i + 1) return null
  }
  return position
}

function prepareTableChanges(previous, next) {
  return Object.entries(TABLE_KEYS).map(([table, keys]) => {
    const beforeRows = previous.tables[table] || [], nextRows = next.tables[table] || []
    if (beforeRows === nextRows) return { table, keys, changed: [], removed: [], positionBuckets: [], transferredOwnerIds: [] }
    const positions = preparePositionChanges(table, beforeRows, nextRows, keys)
    const positionBucketKeys = POSITIONAL_UNIQUE_BUCKETS[table]
    const before = new Map(beforeRows.map(row => [rowKey(row, keys), row])), after = new Set()
    const shift = table === 'history_evidence' ? historyRemovalPosition(beforeRows, nextRows) : null
    let shiftedOnly = 0
    const changed = []
    for (const row of nextRows) {
      const identity = rowKey(row, keys), old = before.get(identity)
      after.add(identity)
      if (shift !== null && row.source_position >= shift && old && equivalent({ ...old, source_position: row.source_position }, row)) {
        shiftedOnly++
        continue
      }
      const positionVacated = positionBucketKeys && positions.changed.has(positionBucketKey(row, positionBucketKeys))
      if (!positionVacated && old && equivalent(old, row)) continue
      changed.push(row)
    }
    return {
      table, keys, changed,
      ...(shift !== null ? { shift, shiftedOnly } : {}),
      removed: [...before].filter(([identity]) => !after.has(identity)).map(([, row]) => row),
      positionBuckets: positions.values,
      transferredOwnerIds: table === 'jobs' ? transferredJobTaskOwnerIds(beforeRows, nextRows, keys) : []
    }
  })
}

function membershipHistoryPositions(before, after, day) {
  if (!day || before.history.length !== after.history.length ||
      !membershipAgendaPatch(before.agenda, after.agenda, day) ||
      ['roles', 'employees', 'customers', 'services', 'vehicles', 'reviews', 'preferences'].some(key => before[key] !== after[key])) return null
  const positions = []
  for (let i = 0; i < before.history.length; i++) {
    const a = before.history[i], b = after.history[i]
    if (a.date === day) {
      if (a.id !== b.id || a.date !== b.date || a.sourceTaskId !== b.sourceTaskId) return null
      positions.push(i)
    } else if (a !== b) return null
  }
  return positions
}

// Foreign-date task links are rejected by preparePlanningClick. Keep the exact
// global analysis (including review cases and the content fingerprint), but
// project only rows that this single-day edit can actually write.
function membershipCandidate(state, day, positions, analysis) {
  const { buildShadowCandidate } = require('./normalization-rehearsal.cjs')
  const plan = state.agenda.weekly[day], weekly = plan ? { [day]: plan } : {}
  const scopedState = {
    roles: [], employees: [], customers: [], services: [], vehicles: [], reviews: [], preferences: state.preferences,
    history: positions.map(index => state.history[index]),
    agenda: state.agenda.date === day ? { ...state.agenda, weekly } : { weekly }
  }
  const { tables } = buildShadowCandidate(scopedState, undefined, {
    ...analysis, occurrences: analysis.occurrences.filter(item => item.date === day)
  })
  for (const row of tables.history_evidence) row.source_position = positions[row.source_position]
  return { analysis, tables, membershipDay: day }
}

function prepareNormalizedStateWrite(previousState, nextState, previousCandidate = null, membershipDay, { deltaOnly = false } = {}) {
  // Lazy import avoids a module cycle during isolated rehearsal startup.
  const { buildShadowCandidate } = require('./normalization-rehearsal.cjs')
  const { analyzeNormalization, stateFingerprint } = require('./normalization-analysis.cjs')
  const positions = membershipHistoryPositions(previousState, nextState, membershipDay)
  // Both snapshots are examined synchronously. Reuse the sorted JSON of their
  // shared records only for this call; later mutations still require a fresh hash.
  const memo = new WeakMap()
  const hashState = state => stateFingerprint(state, memo)
  // A revision alone is insufficient after a rollback or a concurrent write.
  const reusePrevious = previousCandidate && previousCandidate.analysis.revision === previousState.revision &&
    previousCandidate.analysis.sourceFingerprint === hashState(previousState)
  if (positions) {
    const previous = reusePrevious && previousCandidate.membershipDay === membershipDay ? previousCandidate
      : membershipCandidate(previousState, membershipDay, positions, reusePrevious ? previousCandidate.analysis : analyzeNormalization(previousState, hashState))
    const next = membershipCandidate(nextState, membershipDay, positions, analyzeNormalization(nextState, hashState))
    return { previous, next, changes: prepareTableChanges(previous, next) }
  }
  const referenceNames = ['roles', 'employees', 'customers', 'services', 'vehicles', 'reviews']
  const referencesUnchanged = referenceNames.every(name => isDeepStrictEqual(previousState[name], nextState[name]))
  // The write path consumes only table differences. If all reference rows
  // match, don't build two copies of the customer catalog just to discard it.
  // Keep full validation, evidence for jobs and both exact state fingerprints.
  const omit = deltaOnly && referencesUnchanged
  const project = (state, references) => {
    const result = buildShadowCandidate(state, references, analyzeNormalization(state, hashState))
    if (omit) result.omittedReferences = true
    return result
  }
  const previous = reusePrevious && !previousCandidate.membershipDay && Boolean(previousCandidate.omittedReferences) === omit
    ? previousCandidate : project(previousState, omit ? {} : undefined)
  const next = project(nextState, referencesUnchanged ? previous.tables : undefined)
  // Compute dependency-ordered differences before the caller acquires the
  // revision lock. Fingerprints and the database conflict checks remain exact.
  return { previous, next, changes: prepareTableChanges(previous, next) }
}

async function synchronizeNormalizedStateInTransaction(sql, previousState, nextState, prepared, membershipDay, serviceEdit = false) {
  const projection = prepared || prepareNormalizedStateWrite(previousState, nextState, null, membershipDay, { deltaOnly: true })
  const { previous, next } = projection
  const changes = projection.changes || prepareTableChanges(previous, next)
  const syncCredentials = () => normalizedCredentialsUnchanged(previousState, nextState)
    ? 0 : synchronizeCredentials(sql, nextState.employees)
  const [batch] = await queryRows(sql, 'select source_fingerprint, source_revision from normalized_shadow.import_batch where id = 1 for update')
  if (!batch) { const error = new Error('El modelo normalizado todavía no tiene un lote importado.'); error.code = 'NORMALIZED_STATE_EMPTY'; throw error }
  if (batch.source_fingerprint === next.analysis.sourceFingerprint && Number(batch.source_revision) === Number(next.analysis.revision)) {
    const credentialChanges = await syncCredentials()
    return { revision: next.analysis.revision, sourceFingerprint: next.analysis.sourceFingerprint, previousSourceFingerprint: previous.analysis.sourceFingerprint, idempotent: true, changedRows: credentialChanges }
  }
  if (batch.source_fingerprint !== previous.analysis.sourceFingerprint || Number(batch.source_revision) !== Number(previous.analysis.revision)) {
    const error = new Error('El modelo normalizado cambió o no coincide con la revisión base. No se aplicaron cambios.')
    error.code = 'NORMALIZED_WRITE_CONFLICT'
    throw error
  }
  let changedRows = 0
  const singleService = Math.abs(nextState.history?.length - previousState.history?.length) === 1
  const grouped = (singleService || membershipDay || serviceEdit) && serviceUpsert(changes, membershipDay)
  // Release any occupied unique positions before inserting their new owners.
  // Other mutations retain their original dependency-ordered batches.
  for (const { table, keys, changed, positionBuckets, transferredOwnerIds, shift, shiftedOnly } of changes) {
    await vacateChangedPositions(sql, table, positionBuckets)
    if (table === 'jobs') await vacateTransferredJobTaskIds(sql, transferredOwnerIds)
    if (shift !== undefined) {
      await queryRows(sql, 'update normalized_shadow.history_evidence set source_position = source_position - 1 where source_position > $1', [shift])
      changedRows += shiftedOnly
    }
    if (!grouped) changedRows += await bulkUpsertRows(sql, table, keys, changed)
  }
  if (grouped) {
    await queryRows(sql, grouped.statement, grouped.parameters)
    changedRows += grouped.rowCount
  }
  // Credentials reference employees. New parent rows must exist before their
  // password hashes are inserted; credentials for removed employees must be
  // deleted before the reverse dependency pass removes those employees.
  changedRows += await syncCredentials()
  // Once every surviving row points at its final parent, children and then
  // obsolete parents can be removed in reverse dependency order.
  const deletes = membershipDay && membershipDeletes(changes)
  if (deletes) {
    await queryRows(sql, deletes.statement, deletes.parameters)
    changedRows += deletes.rowCount
  } else {
    for (const { table, keys, removed } of [...changes].reverse()) changedRows += await bulkDeleteRows(sql, table, keys, removed)
  }
  await queryRows(sql, "update normalized_shadow.import_batch set source_fingerprint = $1, source_revision = $2, status = case when (select active_model from normalized_shadow.storage_control where id = 1) = 'normalized' then 'active' else 'shadow' end, report = $3 where id = 1",
    [next.analysis.sourceFingerprint, next.analysis.revision, next.analysis.summary])
  return { revision: next.analysis.revision, sourceFingerprint: next.analysis.sourceFingerprint, previousSourceFingerprint: previous.analysis.sourceFingerprint, idempotent: false, changedRows }
}

async function synchronizeNormalizedState(sql, previousState, nextState) {
  if (typeof sql.begin === 'function') {
    return sql.begin(transaction => synchronizeNormalizedStateInTransaction(transaction, previousState, nextState))
  }
  if (typeof sql.exec !== 'function') {
    const error = new Error('El adaptador normalizado no permite iniciar una transacción atómica.')
    error.code = 'NORMALIZED_TRANSACTION_UNAVAILABLE'
    throw error
  }
  await sql.exec('begin')
  try {
    const result = await synchronizeNormalizedStateInTransaction(sql, previousState, nextState)
    await sql.exec('commit')
    return result
  } catch (error) {
    await sql.exec('rollback')
    throw error
  }
}

module.exports = { bulkDeleteRows, bulkUpsertRows, prepareNormalizedStateWrite, readNormalizedState, synchronizeNormalizedState, synchronizeNormalizedStateInTransaction }
