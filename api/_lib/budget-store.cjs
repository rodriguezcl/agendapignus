const { createHash, randomUUID } = require('node:crypto')
const { sqlParameters } = require('./ticket-mail-store.cjs')
const { ensureCommittedSchema } = require('./schema-readiness.cjs')
const { validateCctvAttachment } = require('./cctv-attachments.cjs')
const { roleCode } = require('./permission-catalog.cjs')
const { assigneeOptions, customerOptions, budgetServiceTypes, creationFields, person, fail } = require('./budget-access.cjs')

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS pignus_budget_requests (
    id TEXT PRIMARY KEY, creator_id TEXT NOT NULL, command_id TEXT NOT NULL, creation_hash TEXT NOT NULL,
    created_at TEXT NOT NULL, creation TEXT NOT NULL, resolution TEXT, pdf_digest TEXT, pdf_content BLOB,
    UNIQUE(creator_id, command_id),
    CHECK ((resolution IS NULL) = (pdf_content IS NULL) AND (resolution IS NULL) = (pdf_digest IS NULL))
  )`,
  `CREATE TABLE IF NOT EXISTS pignus_budget_assignees (
    request_id TEXT NOT NULL REFERENCES pignus_budget_requests(id), employee_id TEXT NOT NULL,
    PRIMARY KEY(request_id, employee_id)
  )`,
  `CREATE TABLE IF NOT EXISTS pignus_budget_seen (
    request_id TEXT PRIMARY KEY REFERENCES pignus_budget_requests(id)
  )`,
  'CREATE INDEX IF NOT EXISTS pignus_budget_assigned_employee ON pignus_budget_assignees(employee_id, request_id)',
  'CREATE INDEX IF NOT EXISTS pignus_budget_ready_creator ON pignus_budget_requests(creator_id) WHERE resolution IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS pignus_budget_created ON pignus_budget_requests(created_at, id)'
]
const membership = 'EXISTS (SELECT 1 FROM pignus_budget_assignees a WHERE a.request_id=b.id AND a.employee_id=?)'
const fields = 'b.id,b.creation,b.resolution'
const newest = ' ORDER BY b.created_at DESC,b.id DESC'

function present(row, user) {
  const creation = JSON.parse(row.creation)
  const resolution = row.resolution ? JSON.parse(row.resolution) : { processedBy: null, processedAt: null, file: null }
  return { id: row.id, ...creation, ...resolution, status: row.resolution ? 'processed' : 'pending',
    canProcess: !row.resolution && creation.assignees.some(assignee => assignee.id === String(user.id)) }
}

function createBudgetStore(connection, kind) {
  const pg = kind === 'sql'
  const read = (statement, values = []) => pg ? connection.unsafe(sqlParameters(statement), values) : connection.prepare(statement).all(...values)
  let ready = false
  async function ensure() {
    if (pg) return ensureCommittedSchema(connection, 'budgets-v2', async tx => {
      await tx.unsafe("SELECT pg_advisory_xact_lock(hashtext('pignus-budgets-schema-v1'))")
      for (const statement of SCHEMA) await tx.unsafe(statement.replace('pdf_content BLOB', 'pdf_content BYTEA'))
      for (const table of ['pignus_budget_requests', 'pignus_budget_assignees', 'pignus_budget_seen']) {
        await tx.unsafe(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`)
        await tx.unsafe(`REVOKE ALL ON TABLE ${table} FROM PUBLIC`)
        await tx.unsafe(`DO $$ BEGIN IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON TABLE ${table} FROM anon; END IF; IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON TABLE ${table} FROM authenticated; END IF; END $$`)
      }
    })
    if (!ready) {
      connection.exec('BEGIN IMMEDIATE')
      try { for (const statement of SCHEMA) connection.exec(statement); connection.exec('COMMIT'); ready = true }
      catch (error) { connection.exec('ROLLBACK'); throw error }
    }
  }

  function accessFilter(user) {
    const actor = String(user.id)
    return roleCode(user) === 'administrator'
      ? { clause: '1=1', values: [] }
      : { clause: `(b.creator_id=? OR ${membership})`, values: [actor, actor] }
  }
  async function list(user, page) {
    const { clause, values } = accessFilter(user)
    const filters = [clause]
    if (page?.status === 'pending') filters.push('b.resolution IS NULL')
    if (page?.status === 'processed') filters.push('b.resolution IS NOT NULL')
    if (page?.beforeAt && page.beforeId) {
      filters.push('(b.created_at, b.id) < (?, ?)')
      values.push(page.beforeAt, page.beforeId)
    }
    const rows = await read(`SELECT ${fields} FROM pignus_budget_requests b WHERE ${filters.join(' AND ')}${newest}${page ? ' LIMIT 51' : ''}`, values)
    return rows.map(row => present(row, user))
  }
  // Keep full documents for the inbox and downloads. The bell only needs
  // the customer and the actors relevant to each kind of notification.
  async function pending(user) {
    const columns = pg
      ? 'c.observations, c.customer, c."createdBy", c."createdAt"'
      : "json_extract(b.creation,'$.observations') AS observations, json_extract(b.creation,'$.customer') AS customer, json_extract(b.creation,'$.createdBy') AS createdBy, json_extract(b.creation,'$.createdAt') AS createdAt"
    const project = pg ? 'CROSS JOIN LATERAL json_to_record(b.creation::json) AS c(observations text, customer json, "createdBy" json, "createdAt" text)' : ''
    const rows = await read(`SELECT b.id, ${columns} FROM pignus_budget_assignees a JOIN pignus_budget_requests b ON b.id=a.request_id ${project}
      WHERE a.employee_id=? AND b.resolution IS NULL${newest}`, [String(user.id)])
    return pg ? rows : rows.map(row => ({ ...row, customer: JSON.parse(row.customer), createdBy: JSON.parse(row.createdBy) }))
  }
  async function completedNotices(user) {
    const columns = pg
      ? 'b.creation::json -> \'customer\' AS customer, r."processedBy", r."processedAt"'
      : "json_extract(b.creation,'$.customer') AS customer, json_extract(b.resolution,'$.processedBy') AS processedBy, json_extract(b.resolution,'$.processedAt') AS processedAt"
    const project = pg ? 'CROSS JOIN LATERAL json_to_record(b.resolution::json) AS r("processedBy" json, "processedAt" text)' : ''
    const rows = await read(`SELECT b.id, ${columns} FROM pignus_budget_requests b ${project}
      WHERE b.creator_id=? AND b.resolution IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM pignus_budget_seen s WHERE s.request_id=b.id)${newest}`, [String(user.id)])
    return pg ? rows : rows.map(row => ({ ...row, customer: JSON.parse(row.customer), processedBy: JSON.parse(row.processedBy) }))
  }
  async function markSeen(user, id) {
    if (typeof id !== 'string' || !id || id.length > 150) fail('Solicitud de presupuesto no disponible.', 404)
    await read(`INSERT INTO pignus_budget_seen(request_id)
      SELECT id FROM pignus_budget_requests WHERE id=? AND creator_id=? AND resolution IS NOT NULL
      ON CONFLICT(request_id) DO NOTHING RETURNING request_id`, [id, String(user.id)])
  }
  async function lookup(user, id, columns = fields) {
    if (typeof id !== 'string' || !id || id.length > 150) fail('Solicitud de presupuesto no disponible.', 404)
    const { clause, values } = accessFilter(user)
    const [row] = await read(`SELECT ${columns} FROM pignus_budget_requests b WHERE b.id=? AND ${clause}`, [id, ...values])
    if (!row) fail('Solicitud de presupuesto no disponible.', 404)
    return row
  }
  async function detail(user, id) {
    return present(await lookup(user, id), user)
  }
  async function attachment(user, id) {
    const row = await lookup(user, id, 'b.resolution,b.pdf_content')
    if (!row.resolution) fail('Esta solicitud todavía no tiene un PDF.', 404)
    return { ...JSON.parse(row.resolution).file, data: Buffer.from(row.pdf_content) }
  }

  async function create(user, state, input, loadTicket) {
    const values = creationFields(input)
    const hash = createHash('sha256').update(JSON.stringify(values)).digest('hex')
    const actor = person(user)
    const existing = async () => {
      const [row] = await read(`SELECT ${fields}, b.creation_hash FROM pignus_budget_requests b WHERE b.creator_id=? AND b.command_id=?`, [actor.id, input.commandId])
      if (row && row.creation_hash !== hash) fail('El identificador ya corresponde a otra solicitud de presupuesto.', 409)
      return row && present(row, user)
    }
    const previous = await existing()
    if (previous) return previous
    const serviceType = budgetServiceTypes(state).find(service => service.id === values.serviceId)
    if (!serviceType) fail('Seleccioná un tipo de servicio activo.')
    const ticket = values.ticketId ? await loadTicket(values.ticketId) : null
    const assignees = assigneeOptions(state).filter(assignee => values.assigneeIds.includes(assignee.id))
    if (assignees.length !== values.assigneeIds.length) fail('Seleccioná responsables habilitados para recibir presupuestos.')
    const customer = values.customerId ? customerOptions(user, state).find(customer => customer.customerId === values.customerId) : null
    if (values.customerId && !customer) fail('La cuenta seleccionada no está disponible.', 404)
    const creation = { observations: values.observations, serviceType, createdBy: actor, createdAt: new Date().toISOString(), assignees, customer, ...(ticket ? { ticket } : {}) }
    const id = randomUUID()
    const insert = 'INSERT INTO pignus_budget_requests(id,creator_id,command_id,creation_hash,created_at,creation) VALUES (?,?,?,?,?,?) ON CONFLICT(creator_id,command_id) DO NOTHING RETURNING id'
    const params = [id, actor.id, input.commandId, hash, creation.createdAt, JSON.stringify(creation)]
    const assign = 'INSERT INTO pignus_budget_assignees(request_id,employee_id) VALUES (?,?)'
    if (pg) {
      await connection.begin(async tx => {
        const inserted = await tx.unsafe(sqlParameters(insert), params)
        if (inserted.length) for (const assignee of assignees) await tx.unsafe(sqlParameters(assign), [id, assignee.id])
      })
    } else {
      connection.exec('BEGIN IMMEDIATE')
      try {
        const inserted = connection.prepare(insert).get(...params)
        if (inserted) for (const assignee of assignees) connection.prepare(assign).run(id, assignee.id)
        connection.exec('COMMIT')
      } catch (error) { connection.exec('ROLLBACK'); throw error }
    }
    return existing()
  }

  async function processRequest(user, input) {
    const row = await lookup(user, input.id)
    if (!JSON.parse(row.creation).assignees.some(person => person.id === String(user.id))) fail('Solo las personas asignadas pueden procesar este presupuesto.', 403)
    let pdf
    try { pdf = validateCctvAttachment(input.file, 'addNews') }
    catch { fail('Adjuntá un archivo PDF válido de hasta 3 MB.') }
    if (!pdf) fail('Adjuntá el presupuesto en PDF para procesar la solicitud.')
    const resolution = { processedBy: person(user), processedAt: new Date().toISOString(), file: { fileName: pdf.fileName, mimeType: pdf.mimeType, byteSize: pdf.byteSize } }
    // Updating only an unresolved row makes simultaneous submissions and their reminders atomic.
    const updated = await read('UPDATE pignus_budget_requests SET resolution=?,pdf_digest=?,pdf_content=? WHERE id=? AND resolution IS NULL RETURNING id,creation,resolution', [JSON.stringify(resolution), pdf.digest, pdf.data, input.id])
    if (updated.length) return present(updated[0], user)
    const saved = await lookup(user, input.id, fields + ',b.pdf_digest')
    const request = present(saved, user)
    if (request.processedBy?.id === String(user.id) && pdf.digest === saved.pdf_digest && pdf.fileName === request.file.fileName) return request
    fail('Este presupuesto ya fue procesado. Actualizá la solicitud para consultar el PDF.', 409)
  }
  return { ensure, list, pending, completedNotices, markSeen, detail, attachment, create, processRequest }
}
module.exports = { createBudgetStore }
