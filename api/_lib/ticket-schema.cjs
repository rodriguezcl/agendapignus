// The web app and the mail worker share these PostgreSQL tables. Check the
// catalog first so opening a session or polling mail never takes a DDL lock
// on a fully prepared database.
function postgresTicketSchema(statements) {
  const relations = statements.map(statement => {
    const [, kind, name] = statement.match(/^CREATE (TABLE|INDEX) IF NOT EXISTS (\w+)/)
    return { name, kind: kind === 'TABLE' ? 'r' : 'i' }
  })
  const expected = relations.map(({ name, kind }) => `('${name}','${kind}')`).join(',')
  const check = `SELECT NOT EXISTS (
    SELECT 1 FROM (VALUES ${expected}) expected(name,kind)
    LEFT JOIN pg_class c ON c.oid=to_regclass(expected.name)
    LEFT JOIN pg_index i ON i.indexrelid=c.oid
    WHERE c.oid IS NULL OR c.relkind::text<>expected.kind
      OR (expected.kind='i' AND NOT (i.indisvalid AND i.indisready))
      OR (expected.kind='r' AND (NOT c.relrowsecurity OR EXISTS (
        SELECT 1 FROM aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) acl
        WHERE acl.grantee=0 OR acl.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated'))
      )))
  ) AS ready`
  return async sql => {
    if ((await sql.unsafe(check))[0].ready) return
    async function prepare(tx) {
      await tx`set local lock_timeout = '5s'`
      await tx`select pg_advisory_xact_lock(hashtext('pignus-ticket-schema'))`
      if ((await tx.unsafe(check))[0].ready) return
      for (const statement of statements) await tx.unsafe(statement)
      for (const { name, kind } of relations) {
        if (kind !== 'r') continue
        await tx.unsafe(`ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY`)
        await tx.unsafe(`REVOKE ALL ON TABLE ${name} FROM PUBLIC`)
        await tx.unsafe(`DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON TABLE ${name} FROM anon; END IF; IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON TABLE ${name} FROM authenticated; END IF; END $$`)
      }
    }
    if (sql.begin) await sql.begin(prepare)
    else await prepare(sql) // Caller already owns the transaction.
  }
}

module.exports = { postgresTicketSchema }
