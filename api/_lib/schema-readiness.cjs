const readiness = new WeakMap()

// Call with the pool, before the operation transaction. Remember success only
// after the schema transaction commits, and share concurrent initialization.
async function ensureCommittedSchema(sql, key, initialize) {
  let schemas = readiness.get(sql)
  if (!schemas) { schemas = new Map(); readiness.set(sql, schemas) }
  if (!schemas.has(key)) {
    const pending = Promise.resolve().then(() => sql.begin(initialize))
    schemas.set(key, pending)
    pending.catch(() => { if (schemas.get(key) === pending) schemas.delete(key) })
  }
  return schemas.get(key)
}

// Static DDL only. The caller holds the schema lock until commit. Keep grants
// and table creation in one server round trip, including on a cold worker.
async function initializeProtectedTables(tx, statements, tables) {
  const names = tables.join(', ')
  const ddl = [
    ...statements,
    ...tables.map(table => 'ALTER TABLE ' + table + ' ENABLE ROW LEVEL SECURITY'),
    'REVOKE ALL ON TABLE ' + names + ' FROM PUBLIC',
    ...['anon', 'authenticated'].map(role =>
      "IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='" + role + "') THEN REVOKE ALL ON TABLE " + names + ' FROM ' + role + '; END IF')
  ]
  await tx.unsafe('DO $pignus$ BEGIN\n' + ddl.join(';\n') + ';\nEND $pignus$')
}

module.exports = { ensureCommittedSchema, initializeProtectedTables }
