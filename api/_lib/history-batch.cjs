// The caller holds the global revision lock. Lock records in deterministic order
// and reject the entire change if one disappeared before the lock was acquired.
async function lockHistoryBatch(transaction, identifiers) {
  const locked = await transaction`select id, data from pignus_work_history
    where id in (select jsonb_array_elements_text(${JSON.stringify(identifiers)}::text::jsonb))
    order by id for update`
  const currentById = new Map(locked.map(row => [String(row.id), row.data]))
  if (identifiers.some(id => !currentById.get(id))) {
    throw Object.assign(new Error('Uno de los servicios ya no existe.'), { statusCode: 404 })
  }
  return currentById
}

module.exports = { lockHistoryBatch }
