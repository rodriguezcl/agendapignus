const { argentinaDateTime } = require('./service-advance.cjs')
const { canPerformTechnicalServices } = require('./technical-capability.cjs')

const table = 'pignus_technician_agenda_notices'
const prefix = 'technician-agenda:'
const createTable = `CREATE TABLE IF NOT EXISTS ${table} (
  user_id TEXT NOT NULL, event_id TEXT NOT NULL, day TEXT NOT NULL, occurred_at TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('added','removed','changed')),
  time TEXT, previous_time TEXT, is_read BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (user_id, event_id)
)`
const createIndex = `CREATE INDEX IF NOT EXISTS technician_agenda_notice_day ON ${table}(day,user_id)`

async function pgRows(connection, statement, params = []) {
  if (typeof connection.unsafe === 'function') return connection.unsafe(statement, params)
  return (await connection.query(statement, params)).rows
}

async function hasTable(connection, engine) {
  if (engine === 'sql') {
    const [row] = await pgRows(connection, "SELECT to_regclass('public.pignus_technician_agenda_notices') AS relation")
    return Boolean(row.relation)
  }
  return Boolean(connection.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
}

// Called inside the service write transaction. A rollback removes its notices too.
async function persistAgendaChanges(connection, changes) {
  if (!changes.length) return
  if (!await hasTable(connection, 'sql')) {
    await pgRows(connection, "SELECT pg_advisory_xact_lock(hashtext('pignus-technician-agenda-notice-schema'))")
    await pgRows(connection, createTable)
    await pgRows(connection, createIndex)
    await pgRows(connection, `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`)
    await pgRows(connection, `REVOKE ALL ON TABLE ${table} FROM PUBLIC`)
    await pgRows(connection, `DO $$ BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON ${table} FROM anon; END IF;
      IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON ${table} FROM authenticated; END IF;
    END $$`)
  }
  await pgRows(connection, `WITH expired AS (DELETE FROM ${table} WHERE day < $2)
    INSERT INTO ${table}(user_id,event_id,day,occurred_at,kind,time,previous_time)
    SELECT n->>'userId',n->>'id',n->>'day',n->>'at',n->>'kind',n->>'time',n->>'previousTime'
    FROM jsonb_array_elements($1::text::jsonb) AS items(n)
    ON CONFLICT(user_id,event_id) DO NOTHING`, [JSON.stringify(changes), changes[0].day])
}

function persistLocalAgendaChanges(db, changes) {
  if (!changes.length) return
  db.exec(`${createTable}; ${createIndex}`)
  db.prepare(`DELETE FROM ${table} WHERE day < ?`).run(changes[0].day)
  const insert = db.prepare(`INSERT INTO ${table}(user_id,event_id,day,occurred_at,kind,time,previous_time)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(user_id,event_id) DO NOTHING`)
  for (const change of changes) {
    insert.run(change.userId, change.id, change.day, change.at, change.kind, change.time || '', change.previousTime || '')
  }
}

function notification(row) {
  const title = { added: 'Se agregó un servicio a tu agenda de hoy', removed: 'Se retiró un servicio de tu agenda de hoy', changed: 'Cambió un servicio de tu agenda de hoy' }[row.kind]
  const hour = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : ''
  const time = hour(row.time), previous = hour(row.previous_time)
  let detail = 'Consultá tu agenda actualizada en Mis servicios.'
  if (row.kind === 'changed' && time && previous && time !== previous) detail = `El turno pasó de las ${previous} a las ${time}.`
  else if (time || previous) detail = `Turno de las ${(row.kind === 'removed' && previous) || time || previous}.`
  return { id: prefix + row.event_id, title, detail, tone: 'info', target: { type: 'technician-agenda', day: row.day } }
}

async function readAgendaNotices(connection, engine, userId, now = new Date(), readId = null) {
  const day = argentinaDateTime(now).date
  if (!await hasTable(connection, engine)) return { day, notifications: [] }
  const params = [String(userId), day]
  const condition = engine === 'sql' ? 'user_id=$1 AND day=$2' : 'user_id=? AND day=?'
  if (readId) {
    const update = `UPDATE ${table} SET is_read=TRUE WHERE ${condition} AND event_id=${engine === 'sql' ? '$3' : '?'}`
    const keys = [...params, readId.slice(prefix.length)]
    if (engine === 'sql') await pgRows(connection, update, keys)
    else connection.prepare(update).run(...keys)
  }
  const select = `SELECT event_id,day,kind,time,previous_time FROM ${table}
    WHERE ${condition} AND is_read=FALSE ORDER BY occurred_at DESC,event_id DESC`
  const rows = engine === 'sql' ? await pgRows(connection, select, params) : connection.prepare(select).all(...params)
  return { day, notifications: rows.map(notification) }
}

async function handleAgendaNotices(connection, engine, user, method, input, now) {
  if (user?.id == null || user.status === 'Inactivo' || !canPerformTechnicalServices(user)) {
    throw Object.assign(new Error('La cuenta no está habilitada para consultar su agenda técnica.'), { statusCode: 403 })
  }
  if (!['GET', 'POST'].includes(method)) throw Object.assign(new Error('Método no permitido.'), { statusCode: 405 })
  if (method === 'POST' && (typeof input?.id !== 'string' || !input.id.startsWith(prefix) || input.id.length <= prefix.length || input.id.length > 250)) {
    throw Object.assign(new Error('Seleccioná un aviso de tu agenda.'), { statusCode: 400 })
  }
  return readAgendaNotices(connection, engine, user.id, now, method === 'POST' ? input.id : null)
}

module.exports = { handleAgendaNotices, readAgendaNotices, persistAgendaChanges, persistLocalAgendaChanges }
