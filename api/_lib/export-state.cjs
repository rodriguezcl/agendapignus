const { storageMode } = require('./storage-router.cjs')

async function queryRows(sql, statement, parameters = []) {
  const result = typeof sql.query === 'function' ? await sql.query(statement, parameters) : await sql.unsafe(statement, parameters)
  return result.rows || result
}

function historyFilter(column) {
  return `${column}->>'status' = 'Completado'
    and left(coalesce(${column}->>'date', ''), length($1::text)) = $1::text
    and ($2::text is null or exists (
      select 1 from jsonb_array_elements_text(case when jsonb_typeof(${column}->'technicianIds') = 'array'
        then ${column}->'technicianIds' else '[]'::jsonb end) as assigned(id)
      where assigned.id = $2::text
    ))`
}

// Keep the history and fallback contacts in the same snapshot. Only project
// contact data for accounts referenced by the selected month and technician.
function withAddresses(statement, hasShadow, recoverAddresses, includePhone) {
  if (!recoverAddresses) return statement
  const addresses = (source, data, where) => `(select coalesce(jsonb_agg(jsonb_build_object(
    'customerId', ${data}->'customerId', 'account', ${data}->'account', 'address', ${data}->'address'
    ${includePhone ? `, 'phone', ${data}->'phone'` : ''}
  )), '[]'::jsonb) from ${source} where ${where} (
    trim(${data}->>'customerId') in (select customer_id from linked where customer_id <> '')
    or upper(trim(${data}->>'account')) in (select account from linked where customer_id = '')
  ))`
  const legacy = addresses('pignus_customers', 'data', '')
  const normalized = addresses('normalized_shadow.source_record_evidence', 'original_payload', "collection='customers' and")
  return `with report as (${statement}), linked as (
    select trim(coalesce(item->>'customerId', '')) as customer_id,
      upper(trim(coalesce(nullif(item->>'clientAccount', ''), nullif(item->>'account', ''), split_part(trim(item->>'client'), ' ', 1)))) as account
    from report, jsonb_array_elements(report.history) as item
    where item->>'installationAddressAtCompletion' is null
      ${includePhone ? "or (item->>'installationPhoneAtCompletion' is null and coalesce(item->>'phone', '') !~ '[1-9]')" : ''}
  ) select report.*, ${hasShadow ? `case when source_revision is not null and model='normalized' then ${normalized} else ${legacy} end` : legacy} as customers from report`
}

async function readApplicationExportState(sql, { month, technicianId = null, environment, recoverAddresses = false, includePhone = false } = {}) {
  const parameters = [String(month || ''), technicianId == null ? null : String(technicianId)]
  let hasShadow = false
  if (storageMode(environment) === 'persistent') {
    const [catalog] = await queryRows(sql, "select to_regclass('normalized_shadow.import_batch') as batch_table, to_regclass('normalized_shadow.storage_control') as control_table")
    hasShadow = Boolean(catalog?.batch_table && catalog.control_table)
  }
  const legacyServices = "coalesce((select jsonb_agg(data order by created_at, id) from pignus_services), '[]'::jsonb)"
  const legacyHistory = `coalesce((select jsonb_agg(data order by created_at, id) from pignus_work_history where ${historyFilter('data')}), '[]'::jsonb)`
  if (!hasShadow) {
    const [state] = await queryRows(sql, withAddresses(`select ${legacyServices} as services, ${legacyHistory} as history`, false, recoverAddresses, includePhone), parameters)
    return { services: state?.services || [], history: state?.history || [], ...(recoverAddresses && { customers: state?.customers || [] }) }
  }
  // Selector, revision and selected rows belong to one PostgreSQL snapshot.
  // CASE avoids evaluating the inactive model's payload subqueries.
  const [state] = await queryRows(sql, withAddresses(`with selection as (
    select (select source_revision from normalized_shadow.import_batch where id=1) as source_revision,
      (select active_model from normalized_shadow.storage_control where id=1) as model,
      (select active_revision from normalized_shadow.storage_control where id=1) as revision
  )
  select model, revision, source_revision,
    case when source_revision is not null and model='normalized' then
      coalesce((select jsonb_agg(original_payload order by source_position) from normalized_shadow.source_record_evidence where collection='service_types'), '[]'::jsonb)
      else ${legacyServices} end as services,
    case when source_revision is not null and model='normalized' then
      coalesce((select jsonb_agg(original_payload order by source_position) from normalized_shadow.history_evidence where ${historyFilter('original_payload')}), '[]'::jsonb)
      else ${legacyHistory} end as history
  from selection`, true, recoverAddresses, includePhone), parameters)
  if (state.source_revision != null && !state.model) throw Object.assign(new Error('Falta el control de almacenamiento normalizado.'), { code: 'STORAGE_CONTROL_MISSING' })
  if (state.model === 'normalized' && state.source_revision != null && Number(state.revision) !== Number(state.source_revision)) {
    throw Object.assign(new Error('La revisión normalizada no coincide con el selector persistente.'), { code: 'STORAGE_CONTROL_READ_CONFLICT' })
  }
  return { services: state.services || [], history: state.history || [], ...(recoverAddresses && { customers: state.customers || [] }) }
}

module.exports = { readApplicationExportState }
