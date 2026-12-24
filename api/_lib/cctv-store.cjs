const { createHash } = require('node:crypto')
const { sqlParameters } = require('./ticket-mail-store.cjs')
const { ensureCommittedSchema } = require('./schema-readiness.cjs')
const model = require('./cctv-model.cjs')
const { pendingContactFilter } = require('./granular-read-policy.cjs')
const { inventoryCameraCount, planSeries } = require('../../shared/cctv-schema.cjs')
const { validateCctvAttachment, attachmentMetadata } = require('./cctv-attachments.cjs')

const TABLES = ['pignus_cctv_dossiers', 'pignus_cctv_attachments', 'pignus_cctv_commands', 'pignus_cctv_plan_uploads']
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS pignus_cctv_plan_uploads (id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, uploaded_by TEXT NOT NULL, command_id TEXT NOT NULL, file_name TEXT NOT NULL, mime_type TEXT NOT NULL, byte_size INTEGER NOT NULL CHECK(byte_size>0 AND byte_size<=3145728), digest TEXT NOT NULL, content BLOB NOT NULL, expires_at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS pignus_cctv_upload_expiry ON pignus_cctv_plan_uploads (expires_at)',
  'CREATE TABLE IF NOT EXISTS pignus_cctv_dossiers (customer_id TEXT PRIMARY KEY, version INTEGER NOT NULL CHECK(version>=0), updated_at TEXT, pending_improvements INTEGER NOT NULL DEFAULT 0, equipment_count INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS pignus_cctv_attachments (customer_id TEXT NOT NULL REFERENCES pignus_cctv_dossiers(customer_id), id TEXT NOT NULL, file_name TEXT NOT NULL, mime_type TEXT NOT NULL, byte_size INTEGER NOT NULL CHECK(byte_size>0 AND byte_size<=3145728), digest TEXT NOT NULL, content BLOB NOT NULL, created_at TEXT NOT NULL, uploaded_by TEXT NOT NULL, PRIMARY KEY(customer_id,id))',
  'CREATE TABLE IF NOT EXISTS pignus_cctv_commands (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, customer_id TEXT NOT NULL REFERENCES pignus_cctv_dossiers(customer_id), fingerprint TEXT NOT NULL, result_version INTEGER NOT NULL, created_at TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS pignus_cctv_commands_customer ON pignus_cctv_commands (customer_id,created_at)'
]
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
const fingerprint = command => createHash('sha256').update(JSON.stringify(canonical(command))).digest('hex')
const parse = row => row ? JSON.parse(row.data) : null

// The command is a generator so the SQLite transaction executes synchronously:
// no asynchronous callback can read or modify its partially written state.
function* writeCommand(command, user, files, hash, pg) {
  if (pg) {
    yield ['SELECT pg_advisory_xact_lock(hashtext(?))', [`cctv-command:${command.commandId}`]]
    yield ['SELECT pg_advisory_xact_lock(hashtext(?))', [`cctv-customer:${command.customerId}`]]
  }
  const previousCommand = (yield ['SELECT actor_id,customer_id,fingerprint FROM pignus_cctv_commands WHERE id=?', [command.commandId]])[0]
  const rows = yield [`SELECT version,data FROM pignus_cctv_dossiers WHERE customer_id=?${pg ? ' FOR UPDATE' : ''}`, [command.customerId]]
  const current = parse(rows[0]) || model.emptyDossier(command.customerId)
  if (previousCommand) {
    if (previousCommand.actor_id !== String(user.id) || previousCommand.customer_id !== command.customerId || previousCommand.fingerprint !== hash) model.fail('Este identificador ya se utilizó para otra operación.', 409, 'CCTV_COMMAND_CONFLICT')
    return current
  }
  if (current.version !== command.expectedVersion) throw Object.assign(new Error('Esta ficha cambió desde otra sesión. Actualizala antes de volver a guardar.'), { statusCode: 409, code: 'CCTV_VERSION_CONFLICT', currentVersion: current.version })
  const at = new Date().toISOString()
  // Resolve temporary uploads only after checking for replay. A successful
  // command consumes its uploads, even when the browser missed its response.
  const metadata = files.map(attachmentMetadata)
  const staged = command.payload.plans?.filter(plan => plan.uploadId).map(plan => plan.uploadId) || []
  const scope = [command.customerId, String(user.id), command.commandId, at, ...staged]
  const where = `customer_id=? AND uploaded_by=? AND command_id=? AND expires_at>? AND id IN (${staged.map(() => '?').join(',')})`
  if (staged.length) {
    const uploads = yield [`SELECT id,file_name,mime_type,byte_size FROM pignus_cctv_plan_uploads
      WHERE ${where}${pg ? ' FOR UPDATE' : ''}`, scope]
    if (uploads.length !== staged.length) model.fail('Faltan archivos de la carga. Volvé a guardar la ficha.')
    for (const row of uploads) {
      const index = command.payload.plans.findIndex(plan => plan.uploadId === row.id)
      metadata[index] = { id: row.id, fileName: row.file_name, mimeType: row.mime_type, byteSize: Number(row.byte_size) }
    }
  }
  const dossier = model.applyCctvCommand(current, command, user, command.action === 'savePlans' ? metadata : metadata[0], at)
  const counts = [dossier.improvements.filter(item => !item.completed).length, dossier.equipment.reduce((sum, item) => sum + item.quantity, 0)]
  if (rows.length) {
    const saved = yield ['UPDATE pignus_cctv_dossiers SET version=?,updated_at=?,pending_improvements=?,equipment_count=?,data=? WHERE customer_id=? AND version=? RETURNING customer_id', [dossier.version, at, ...counts, JSON.stringify(dossier), command.customerId, command.expectedVersion]]
    if (!saved.length) model.fail('La ficha cambió durante el guardado. Actualizala para continuar.', 409, 'CCTV_VERSION_CONFLICT')
  } else yield ['INSERT INTO pignus_cctv_dossiers (customer_id,version,updated_at,pending_improvements,equipment_count,data) VALUES (?,?,?,?,?,?)', [command.customerId, dossier.version, at, ...counts, JSON.stringify(dossier)]]
  for (const file of files) {
    if (file) yield ['INSERT INTO pignus_cctv_attachments (customer_id,id,file_name,mime_type,byte_size,digest,content,created_at,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?)', [command.customerId, file.id, file.fileName, file.mimeType, file.byteSize, file.digest, file.data, at, String(user.id)]]
  }
  if (staged.length) {
    yield [`INSERT INTO pignus_cctv_attachments (customer_id,id,file_name,mime_type,byte_size,digest,content,created_at,uploaded_by)
      SELECT customer_id,id,file_name,mime_type,byte_size,digest,content,?,uploaded_by FROM pignus_cctv_plan_uploads WHERE ${where}`, [at, ...scope]]
    yield [`DELETE FROM pignus_cctv_plan_uploads WHERE ${where}`, scope]
  }
  yield ['INSERT INTO pignus_cctv_commands (id,actor_id,customer_id,fingerprint,result_version,created_at) VALUES (?,?,?,?,?,?)', [command.commandId, String(user.id), command.customerId, hash, dossier.version, at]]
  return dossier
}

function createCctvStore({ sql, db }) {
  if (!sql && !db) throw new TypeError('Se necesita una conexión a la base de datos.')
  const pg = Boolean(sql)
  let sqliteReady = false
  const sqliteQuery = (query, values = []) => {
    const statement = db.prepare(query)
    if (/^\s*SELECT|\bRETURNING\b/i.test(query)) return statement.all(...values)
    statement.run(...values); return []
  }
  const query = pg ? (statement, values = []) => sql.unsafe(sqlParameters(statement), values) : sqliteQuery
  async function ensure() {
    if (pg) return ensureCommittedSchema(sql, 'cctv-services-v2', async tx => {
      await tx.unsafe("SELECT pg_advisory_xact_lock(hashtext('cctv-services-schema-v1'))")
      await require('./schema-readiness.cjs').initializeProtectedTables(tx,
        SCHEMA.map(statement => statement.replace('content BLOB', 'content BYTEA')), TABLES)
    })
    if (!sqliteReady) {
      db.exec('BEGIN IMMEDIATE')
      try { for (const statement of SCHEMA) db.exec(statement); db.exec('COMMIT'); sqliteReady = true }
      catch (error) { db.exec('ROLLBACK'); throw error }
    }
  }
  async function runGenerator(generator) {
    if (pg) return sql.begin(async tx => {
      await tx.unsafe("SET LOCAL lock_timeout = '5s'")
      let step = generator.next()
      while (!step.done) step = generator.next(await tx.unsafe(sqlParameters(step.value[0]), step.value[1]))
      return step.value
    })
    db.exec('BEGIN IMMEDIATE')
    try {
      let step = generator.next()
      while (!step.done) step = generator.next(sqliteQuery(...step.value))
      db.exec('COMMIT'); return step.value
    } catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const access = () => require('./cctv-access.cjs')
  async function list(user, state) {
    const customers = access().listCctvCustomers(user, state)
    const hideContact = pendingContactFilter(user, state)
    await ensure()
    const summaries = new Map()
    const json = pg ? 'data::jsonb' : 'data'
    for (let offset = 0; offset < customers.length; offset += 250) {
      const ids = customers.slice(offset, offset + 250).map(customer => String(customer.customerId))
      for (const row of await query(`SELECT customer_id,updated_at,pending_improvements,equipment_count,
        ${json} ->> 'cameraCount' AS camera_count,
        CASE WHEN equipment_count > 0 AND (${json} ->> 'cameraCount') IS NULL THEN ${json} ->> 'equipment' END AS inventory
        FROM pignus_cctv_dossiers WHERE customer_id IN (${ids.map(() => '?').join(',')})`, ids)) summaries.set(row.customer_id, row)
    }
    return { capabilities: access().cctvCapabilities(user), customers: customers.map(customer => {
      const row = summaries.get(String(customer.customerId))
      const cameraCount = row?.camera_count != null ? Number(row.camera_count) : inventoryCameraCount(row?.inventory ? JSON.parse(row.inventory) : [])
      return { ...access().presentCctvCustomer(customer, user, hideContact(customer)), updatedAt: row?.updated_at || null, pendingImprovements: Number(row?.pending_improvements || 0), equipmentCount: Number(row?.equipment_count || 0), cameraCount }
    }) }
  }
  async function servicePlans(user, state, ids, includePlans) {
    const matches = access().assignedCctvCustomers(user, state, ids)
    const blocked = pendingContactFilter(user, state)
    const customers = [...new Set(matches.values())]
    if (!customers.length) return { services: [] }
    const { download } = access().cctvCapabilities(user)
    await ensure()
    const json = pg ? 'data::jsonb' : 'data'
    const rows = await query(`SELECT customer_id, ${json} ->> 'cameraCount' AS camera_count,
      CASE WHEN equipment_count > 0 AND (${json} ->> 'cameraCount') IS NULL THEN ${json} ->> 'equipment' END AS inventory,
      ${json} ->> 'plans' AS plans FROM pignus_cctv_dossiers WHERE customer_id IN (${customers.map(() => '?').join(',')})`, customers)
    const summaries = new Map(rows.map(row => {
      const cameraCount = row.camera_count != null ? Number(row.camera_count) : inventoryCameraCount(row.inventory ? JSON.parse(row.inventory) : [])
      const current = planSeries(JSON.parse(row.plans || '[]')).map(series => series.at(-1))
        .filter(plan => (download && plan.file?.id) || plan.drawing?.elements?.length)
      const summary = { cameraCount, planCount: current.length }
      if (blocked({ customerId: row.customer_id })) return [row.customer_id, { ...summary, contactPendingStart: true }]
      if (includePlans) summary.plans = current.map(({ id, title, notes, version, file, drawing }) => ({
        id, title, notes, version, ...(download && file && { file }), ...(drawing?.elements?.length && { drawing })
      }))
      return [row.customer_id, summary]
    }))
    return { services: Array.from(matches, ([serviceId, customerId]) => ({
      serviceId, customerId, ...(summaries.get(customerId) || { cameraCount: null, planCount: 0 })
    })) }
  }
  async function detail(user, state, customerId) {
    const customer = access().assertCctvAccess(user, state, customerId)
    await ensure()
    const dossier = parse((await query('SELECT data FROM pignus_cctv_dossiers WHERE customer_id=?', [String(customer.customerId)]))[0]) || model.emptyDossier(customer.customerId)
    const blocked = pendingContactFilter(user, state)(customer)
    if (blocked) {
      return {
        customer: access().presentCctvCustomer(customer, user, true),
        dossier: { customerId: customer.customerId, cameraCount: dossier.cameraCount ?? inventoryCameraCount(dossier.equipment || []) },
        capabilities: { ...access().cctvCapabilities(user), download: false }
      }
    }
    return { customer: access().presentCctvCustomer(customer, user), dossier, capabilities: access().cctvCapabilities(user) }
  }
  async function run(user, state, input) {
    const customer = access().assertCctvAccess(user, state, input?.customerId, { write: true })
    const command = model.validateCommand(input)
    if (command.customerId !== String(customer.customerId)) model.fail('La cuenta no es válida.')
    if (command.action === 'stagePlan') {
      const file = validateCctvAttachment(command.payload.file, 'addPlan')
      const { customerId, commandId } = command
      const actor = String(user.id)
      const uploadId = fingerprint([customerId, actor, commandId, command.payload.index, file.digest, file.fileName])
      await ensure()
      const now = Date.now()
      await query('DELETE FROM pignus_cctv_plan_uploads WHERE expires_at<=?', [new Date(now).toISOString()])
      await query(`INSERT INTO pignus_cctv_plan_uploads (id,customer_id,uploaded_by,command_id,file_name,mime_type,byte_size,digest,content,expires_at)
        SELECT ?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM pignus_cctv_commands WHERE id=?)
        ON CONFLICT (id) DO NOTHING`, [uploadId, customerId, actor, commandId, file.fileName, file.mimeType, file.byteSize, file.digest, file.data, new Date(now + 3600000).toISOString(), commandId])
      return { uploadId }
    }
    const files = command.action === 'savePlans'
      ? command.payload.plans.map(plan => {
          try { return validateCctvAttachment(plan.file, 'addPlan') }
          catch (error) { error.message = `${plan.title}: ${error.message}`; throw error }
        })
      : [validateCctvAttachment(command.payload.file, command.action)]
    const hash = fingerprint(command)
    await ensure()
    const dossier = await runGenerator(writeCommand(command, user, files, hash, pg))
    return { customer: access().presentCctvCustomer(customer, user), dossier, capabilities: access().cctvCapabilities(user) }
  }
  async function attachment(user, state, customerId, attachmentId) {
    const customer = access().assertCctvAccess(user, state, customerId, { download: true })
    if (pendingContactFilter(user, state)(customer)) model.fail('Iniciá el servicio para consultar este archivo.', 403)
    if (typeof attachmentId !== 'string' || !attachmentId || attachmentId.length > 200) model.fail('El adjunto no es válido.')
    await ensure()
    const row = (await query('SELECT file_name,mime_type,byte_size,content FROM pignus_cctv_attachments WHERE customer_id=? AND id=?', [String(customer.customerId), attachmentId]))[0]
    if (!row) model.fail('No se encontró el adjunto de esta cuenta.', 404, 'CCTV_ATTACHMENT_NOT_FOUND')
    return { fileName: row.file_name, mimeType: row.mime_type, byteSize: Number(row.byte_size), data: Buffer.from(row.content) }
  }
  return { ensure, list, detail, servicePlans, run, attachment }
}

module.exports = { createCctvStore, SCHEMA, TABLES }
