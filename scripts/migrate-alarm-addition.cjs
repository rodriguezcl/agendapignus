const { splitAlarmServices } = require('../api/_lib/alarm-addition.cjs')
const { auditChanges } = require('../api/_lib/core.cjs')

// Run once so later catalog edits, deactivations and deletions are respected.
const migrationKey = 'catalog_alarm_addition_v1'
const actor = { id: 'system', name: 'Sistema', role: 'Sistema' }

function migrateSqliteAlarmCatalog(db) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const applied = db.prepare('SELECT 1 FROM preferences WHERE key = ?').get(migrationKey)
    if (!applied) {
      const before = db.prepare('SELECT data FROM services ORDER BY rowid').all().map(row => JSON.parse(row.data))
      const after = splitAlarmServices(before)
      const entries = auditChanges(before, after, 'id', 'Tipo de servicio', actor)
      if (entries.length) {
        require('../api/_lib/sqlite-collections.cjs').replaceSqliteRows(db, 'services', after, 'id', before)
        const audit = db.prepare('INSERT INTO audit_log (id, data) VALUES (?, ?)')
        for (const entry of entries) audit.run(entry.id, JSON.stringify(entry))
        db.prepare("INSERT INTO preferences(key,value) VALUES ('state_revision','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1").run()
      }
      db.prepare('INSERT INTO preferences (key,value) VALUES (?,?)').run(migrationKey, '1')
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

async function migratePostgresAlarmCatalog(sql, { apply = false } = {}) {
  const { readApplicationState } = require('../api/_lib/storage-router.cjs')
  const { replaceCollections } = require('../api/_lib/database.cjs')
  const { coordinateStateWrite } = require('../api/_lib/state-write-coordinator.cjs')
  const { appendOperationalAudit, setAuxiliaryPreference } = require('../api/_lib/operational-storage.cjs')
  return sql.begin(async tx => {
    if (apply) {
      await tx`insert into pignus_preferences(key,value) values ('state_revision','0') on conflict (key) do nothing`
      await tx`select value from pignus_preferences where key='state_revision' for update`
    }
    const [applied] = await tx`select value from pignus_preferences where key=${migrationKey}`
    if (applied) return { alreadyApplied: true, changes: [] }
    const current = await readApplicationState(tx)
    const services = splitAlarmServices(current.services)
    const entries = auditChanges(current.services, services, 'id', 'Tipo de servicio', actor)
    const changes = entries.map(({ action, after }) => ({ action, name: after.name, estimatedMinutes: after.estimatedMinutes }))
    if (!apply) return { applied: false, changes }
    const revision = Number(current.revision) + (entries.length ? 1 : 0)
    if (entries.length) {
      const persisted = await coordinateStateWrite(tx, current, { ...current, services, revision }, {
        writeLegacy: async (transaction, next, previous) => {
          await replaceCollections(transaction, next, previous)
          await transaction`update pignus_preferences set value=${String(revision)}, updated_at=now() where key='state_revision'`
        }
      })
      await appendOperationalAudit(tx, entries, { shadowPrepared: persisted.shadowWritten })
    }
    await setAuxiliaryPreference(tx, migrationKey, '1')
    return { applied: true, revision, changes }
  })
}

async function main() {
  const sql = require('../api/_lib/database.cjs').database()
  try {
    console.log(JSON.stringify(await migratePostgresAlarmCatalog(sql, { apply: process.argv.includes('--apply') }), null, 2))
  } finally { await sql.end({ timeout: 5 }) }
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1 })
module.exports = { migrateSqliteAlarmCatalog, migratePostgresAlarmCatalog }
