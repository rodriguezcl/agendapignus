const { storageMode, readApplicationState } = require('./storage-router.cjs')
const { roleCode } = require('./permission-catalog.cjs')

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

async function readRegistrationState(tx, user, form) {
  // Technician visibility also depends on the daily agenda and vehicle controls.
  if (roleCode(user) === 'technician' || storageMode() === 'shadow-read') return readApplicationState(tx)
  let normalized = false
  if (storageMode() === 'persistent') {
    const [catalog] = await tx.unsafe("SELECT to_regclass('normalized_shadow.import_batch') IS NOT NULL AND to_regclass('normalized_shadow.storage_control') IS NOT NULL AS ready")
    if (catalog.ready) {
      const [control] = await tx.unsafe(`SELECT b.source_revision, c.active_revision, c.active_model
        FROM normalized_shadow.import_batch b LEFT JOIN normalized_shadow.storage_control c ON c.id=1 WHERE b.id=1`)
      if (control && (!control.active_model || (control.active_model === 'normalized' && Number(control.active_revision) !== Number(control.source_revision)))) {
        throw new Error('La revisión de los formularios no coincide con la revisión activa.')
      }
      normalized = control?.active_model === 'normalized'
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
  const [state] = await tx.unsafe(queries[Number(normalized)])
  return { history: state.history || [], customers: state.customers || [] }
}
module.exports = { readRegistrationState }
