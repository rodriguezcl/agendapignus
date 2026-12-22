const { storageMode, readApplicationState } = require('./storage-router.cjs')
const { roleCode, readScope } = require('./permission-catalog.cjs')

// The caller holds a repeatable-read snapshot. Retain all visits, including
// out-of-scope ones needed to detect ambiguous matches before applying access.
const serviceFields = [
  'id', 'date', 'time', 'serviceJourney', 'service', 'serviceType', 'serviceTypes',
  'client', 'clientNameAtService', 'account', 'customerId', 'clientAccount', 'form',
  'formEmail', 'installationZone', 'status', 'subscriberReservation', 'technicianIds',
  'sourceTicketId', 'vehicleControl', 'followup', 'technicalStatus', 'awaitingConfirmation'
]
const customerFields = ['customerId', 'account', 'cctvService']

function projection(normalized) {
  const payload = normalized ? 'original_payload' : 'data'
  const fields = keys => keys.map(key => `'${key}', ${payload}->'${key}'`).join(', ')
  const history = normalized ? 'normalized_shadow.history_evidence' : 'pignus_work_history'
  const customers = normalized ? "normalized_shadow.source_record_evidence WHERE collection='customers'" : 'pignus_customers'
  return `SELECT
    (SELECT jsonb_agg(jsonb_build_object(${fields(serviceFields)}) ORDER BY ${normalized ? 'source_position' : 'created_at,id'}) FROM ${history}) AS history,
    (SELECT jsonb_agg(jsonb_build_object(${fields(customerFields)}) ORDER BY ${normalized ? 'source_position' : 'created_at,account'}) FROM ${customers}) AS customers`
}
const queries = [projection(false), projection(true)]

// Only unrestricted administrators can discard unrelated history. Retain all
// potential Google matches (including cancelled visits), native anchors, and
// both the original and current journey of a moved anchor.
function adminInboxProjection(normalized) {
  const payload = normalized ? 'original_payload' : 'data'
  const history = normalized ? 'normalized_shadow.history_evidence' : 'pignus_work_history'
  const customers = normalized ? "normalized_shadow.source_record_evidence WHERE collection='customers'" : 'pignus_customers'
  // Only expand qualifying visits, once per document, not once per field.
  const fields = serviceFields.map(key => `"${key}" jsonb`).join(', ')
  return `WITH visits AS NOT MATERIALIZED (
    SELECT ${payload} AS h, ${payload}->>'id' AS id, ${payload}#>>'{serviceJourney,id}' AS journey,
      ${normalized ? 'source_position' : 'created_at, id AS original_id'}
    FROM ${history}
  ), native AS MATERIALIZED (
    SELECT id,service_id FROM pignus_registration_forms
  ), anchors AS (
    SELECT journey FROM visits WHERE id IN (SELECT service_id FROM native)
  )
  SELECT (SELECT jsonb_agg(record ORDER BY ${normalized ? 'source_position' : 'created_at,original_id'})
    FROM (SELECT * FROM visits WHERE id IN (SELECT service_id FROM native)
      OR 'service:' || id IN (SELECT id FROM native)
      OR 'journey:' || journey IN (SELECT id FROM native)
      OR journey IN (SELECT journey FROM anchors)
      OR regexp_replace(normalize(concat_ws(' ',h->>'service',h->>'serviceType',h->>'serviceTypes'), NFD) COLLATE "C",
         '[\u0300-\u036f]', '', 'g') ~ '[Ii][Nn][Ss][Tt][Aa][Ll]|[Cc][Aa][Mm][Bb][Ii][Oo]'
    ) selected CROSS JOIN LATERAL jsonb_to_record(selected.h) AS record(${fields})) AS history,
    (SELECT jsonb_agg(jsonb_build_array(${payload}->'customerId', ${payload}->'account')
      ORDER BY ${normalized ? 'source_position' : 'created_at,account'}) FROM ${customers}) AS accounts`
}
const adminQueries = [adminInboxProjection(false), adminInboxProjection(true)]

// Keep one short-lived projection per pool, only for the last unrestricted
// administrator. The same transaction validates the model, revision,
// fingerprint and native anchors before skipping the expensive branch.
// Never reuse the ticket rows, answers, form statuses or authorization.
const recentInbox = new WeakMap()
const selectedInbox = `WITH selector AS MATERIALIZED (
  SELECT b.source_revision, c.active_revision, c.active_model,
    CASE WHEN c.active_model='normalized' AND c.active_revision=b.source_revision
         AND nullif(to_jsonb(c)->>'active_fingerprint','') IS NOT NULL THEN
      jsonb_build_array(c.active_revision, to_jsonb(c)->>'active_fingerprint',
        (SELECT jsonb_agg(jsonb_build_array(id,service_id) ORDER BY id) FROM pignus_registration_forms))::text
    END AS version
  FROM normalized_shadow.import_batch b LEFT JOIN normalized_shadow.storage_control c ON c.id=1 WHERE b.id=1
) SELECT active_model, active_revision, source_revision, version,
  CASE WHEN version=$1::text THEN NULL
       WHEN active_model='normalized' THEN (SELECT row_to_json(d) FROM (${adminQueries[1]}) d)
       WHEN active_model='legacy' THEN (SELECT row_to_json(d) FROM (${adminQueries[0]}) d)
  END AS inbox FROM selector`

async function readRegistrationState(tx, user, form, inbox = false, pool) {
  // Technician visibility also depends on the daily agenda and vehicle controls.
  if (roleCode(user) === 'technician' || storageMode() === 'shadow-read') return readApplicationState(tx)
  const adminInbox = !form && inbox && roleCode(user)==='administrator' && readScope(user)==='all' && readScope(user,'customers')==='all'
  let inboxState
  let normalized = false
  if (storageMode() === 'persistent') {
    const [catalog] = await tx.unsafe("SELECT to_regclass('normalized_shadow.import_batch') IS NOT NULL AND to_regclass('normalized_shadow.storage_control') IS NOT NULL AS ready")
    if (catalog.ready) {
      const canReuse = adminInbox && pool && user.id != null
      const cached = canReuse && recentInbox.get(pool)
      const previous = cached && cached.userId === user.id && cached.until > Date.now() ? cached : null
      const [control] = adminInbox
        ? await tx.unsafe(selectedInbox, [previous?.version ?? null])
        : await tx.unsafe(`SELECT b.source_revision, c.active_revision, c.active_model
           FROM normalized_shadow.import_batch b LEFT JOIN normalized_shadow.storage_control c ON c.id=1 WHERE b.id=1`)
      if (control && (!control.active_model || (control.active_model === 'normalized' && Number(control.active_revision) !== Number(control.source_revision)))) {
        throw new Error('La revisión de los formularios no coincide con la revisión activa.')
      }
      normalized = control?.active_model === 'normalized'
      inboxState = control?.inbox
      if (canReuse && normalized && control.version) {
        if (!inboxState && previous?.version === control.version) inboxState = structuredClone(previous.inbox)
        else if (inboxState) recentInbox.set(pool, {
          userId: user.id, until: Date.now() + 60000, version: control.version, inbox: structuredClone(inboxState)
        })
      }
    }
  }
  if (form) {
    // The token was checked in this same repeatable-read transaction. Include
    // every linked visit so cancellations and continuations retain their order.
    const table = normalized ? 'normalized_shadow.history_evidence' : 'pignus_work_history'
    const payload = normalized ? 'original_payload' : 'data'
    const order = normalized ? 'source_position' : 'created_at,id'
    const history = await tx.unsafe(`SELECT ${payload} AS record FROM ${table}
      WHERE ${payload}->>'id'=$1
        OR 'service:' || (${payload}->>'id')=$2
        OR 'journey:' || (${payload}#>>'{serviceJourney,id}')=$2
        OR ${payload}#>>'{serviceJourney,id}' = (SELECT ${payload}#>>'{serviceJourney,id}'
          FROM ${table} WHERE ${payload}->>'id'=$1 LIMIT 1)
      ORDER BY ${order}`, [form.service_id, form.id])
    return { history: history.map(row => row.record) }
  }
  if (adminInbox) {
    const state = inboxState || (await tx.unsafe(adminQueries[Number(normalized)]))[0]
    return { history: state.history || [], customers: (state.accounts || []).map(([customerId,account]) => ({ customerId, account })) }
  }
  const [state] = await tx.unsafe(queries[Number(normalized)])
  return { history: state.history || [], customers: state.customers || [] }
}
module.exports = { readRegistrationState }
