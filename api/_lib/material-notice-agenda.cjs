const { storageMode } = require('./storage-router.cjs')

// Only the matching of legacy cards, the service permission checks and the
// calculation of stock use these fields. An omitted key must stay absent:
// pendingMaterialRows overlays the history record on its weekly card.
const historyKeys = ('id date scheduledDate time scheduledTime historyId sourceHistoryId taskId sourceTaskId customerId account clientAccount client ' +
  'serviceId service serviceTypes materials technicianIds status technicalStatus updatedAt technicalReportedAt completedAt ' +
  'vehicleControl technicianRequest awaitingConfirmation address phone detail internalNote internalChecklist').split(' ')
const customerKeys = ['customerId', 'account', 'cctvService']
const settings = ['_holidayOverrides', '_vehicleControls']
const latest = new WeakMap()
const prepared = new WeakSet()
const pick = (object, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(object, k)).map(k => [k, object[k]]))

function sqliteNoticeAgenda(db) {
  db.exec('BEGIN')
  try {
    const revision = db.prepare("SELECT value FROM preferences WHERE key='state_revision'").get()?.value
    const previous = latest.get(db)
    if (revision != null && previous?.version === revision) {
      db.exec('COMMIT')
      return previous.state
    }
    const rows = (table, keys) => db.prepare('SELECT data FROM ' + table + ' ORDER BY rowid').all().map(row => pick(JSON.parse(row.data), keys))
    const weekly = JSON.parse(db.prepare("SELECT data->'weekly' AS w FROM agendas WHERE id='current'").get()?.w || '{}') || {}
    const state = { history: rows('work_history', historyKeys), customers: rows('customers', customerKeys), agenda: { weekly: Object.fromEntries(
      Object.entries(weekly).filter(([key, day]) => settings.includes(key) || /^\d{4}-\d{2}-\d{2}$/.test(key) &&
        day?.teams?.some(team => team.tasks?.some(task => Array.isArray(task.materials)))))
    } }
    db.exec('COMMIT')
    if (revision != null) latest.set(db, { version: revision, state })
    return state
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function columnSubset(data, keys) {
  return "(SELECT coalesce(jsonb_object_agg(key,value),'{}'::jsonb) FROM jsonb_each(" + data + ") WHERE key IN ('" + keys.join("','") + "'))"
}
function projection(normalized) {
  const data = normalized ? 'original_payload' : 'data'
  const history = normalized ? 'normalized_shadow.history_evidence' : 'pignus_work_history'
  const customers = normalized ? "normalized_shadow.source_record_evidence WHERE collection='customers'" : 'pignus_customers'
  const materialDay = "value @? '$.teams[*].tasks[*].materials'"
  const plans = normalized
    ? "SELECT work_date::text AS key, original_payload AS value FROM normalized_shadow.agenda_plan_evidence WHERE scope='weekly' UNION ALL " +
      "SELECT config_key,original_payload FROM normalized_shadow.configuration_evidence WHERE config_key IN ('_holidayOverrides','_vehicleControls')"
    : "SELECT key,value FROM pignus_agendas CROSS JOIN LATERAL jsonb_each(data->'weekly') WHERE id='current'"
  return `jsonb_build_object('history', COALESCE((SELECT jsonb_agg(${columnSubset(data, historyKeys)} ORDER BY ${normalized ? 'source_position' : 'created_at,id'}) FROM ${history}), '[]'),
    'customers',COALESCE((SELECT jsonb_agg(${columnSubset(data, customerKeys)} ORDER BY ${normalized ? 'source_position' : 'created_at,account'}) FROM ${customers}), '[]'),
    'agenda', jsonb_build_object('weekly', COALESCE((SELECT jsonb_object_agg(key,value) FROM (${plans}) days
      WHERE key IN ('_holidayOverrides','_vehicleControls') OR ${materialDay}), '{}')))`
}
const legacyVersion = "(SELECT 'legacy:' || value FROM pignus_preferences WHERE key='state_revision')"
function statement(shadow) {
  const control = shadow ? `(SELECT source_revision FROM normalized_shadow.import_batch WHERE id=1) AS source_revision,
    (SELECT active_revision FROM normalized_shadow.storage_control WHERE id=1) AS revision,
    (SELECT active_model FROM normalized_shadow.storage_control WHERE id=1) AS model` : 'null::int AS source_revision,null::int AS revision,null::text AS model'
  const useNormalized = "source_revision IS NOT NULL AND model='normalized'"
  return `WITH control AS (SELECT ${control}), selection AS (SELECT *,
      CASE WHEN ${useNormalized} THEN 'normalized:'||revision ELSE ${legacyVersion} END AS version FROM control)
    SELECT version, model, revision, source_revision, CASE WHEN version=$1::text THEN NULL
      ${shadow ? 'WHEN ' + useNormalized + ' THEN ' + projection(true) : ''} ELSE ${projection(false)} END AS state FROM selection`
}
const legacySql = statement(false)
const mixedSql = statement(true)
async function readMaterialNoticeAgenda(connection, kind, issuedServiceIds) {
  if (issuedServiceIds) {
    const { readStockServiceRecords } = require('./inventory-stock.cjs')
    return { history: await readStockServiceRecords(connection, kind === 'sql', issuedServiceIds) }
  }
  if (kind === 'db') return sqliteNoticeAgenda(connection)
  let shadow = false
  if (storageMode() === 'persistent') {
    if (!prepared.has(connection)) {
      const [row] = await connection.unsafe("SELECT to_regclass('normalized_shadow.import_batch') IS NOT NULL AND to_regclass('normalized_shadow.storage_control') IS NOT NULL AS ready")
      if (row.ready) prepared.add(connection)
    }
    shadow = prepared.has(connection)
  }
  // A single database snapshot chooses both the revision and its data. On a
  // warm poll the CASE skips all collection scans. Other workers independently
  // check this same committed revision. Permissions are evaluated by the caller.
  const previous = latest.get(connection)
  const [result] = await connection.unsafe(shadow ? mixedSql : legacySql, [previous?.version ?? null])
  if (result.source_revision != null && (!result.model || result.model === 'normalized' && Number(result.revision) !== Number(result.source_revision))) {
    throw new Error('La revisión de los avisos de materiales no coincide con la revisión activa.')
  }
  if (!result.state) return previous.state
  if (result.version != null) latest.set(connection, { version: result.version, state: result.state })
  return result.state
}
module.exports = { readMaterialNoticeAgenda }
