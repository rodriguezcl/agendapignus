const test = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { createCctvStore } = require('../api/_lib/cctv-store.cjs')
const { MAX_FILE_BYTES } = require('../api/_lib/cctv-attachments.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { sqlParameters } = require('../api/_lib/ticket-mail-store.cjs')

const admin = { id: 'admin', name: 'Administración', roleCode: 'administrator' }
const supervisor = { id: 'supervisor', name: 'Supervisión CCTV', roleCode: 'supervisor' }
const tech = { id: 'tech', name: 'Técnico asignado', roleCode: 'technician' }
const fixture = () => ({
  employees: [admin, supervisor, tech].map(user => ({ id: user.id, name: user.name, status: 'Activo' })),
  customers: ['a', 'b', 'off'].map(customerId => ({ customerId, account: `PIG-${customerId}`, name: `Cuenta ${customerId}`, cctvService: customerId !== 'off', address: 'Calle 123', phone: '123', email: 'cliente@example.test', locality: 'Córdoba', cctvRequirement: 'Requiere llave de ingreso', monthlyFee: 999, collection: { sensitive: true } })),
  history: [{ id: 'work', customerId: 'a', date: '2099-01-01', status: 'Pendiente', technicianIds: ['tech'] }], agenda: { weekly: {} }
})
const pdf = Buffer.from('%PDF-1.4\nExample\n%%EOF\n')
const fileFor = (bytes = pdf, mimeType = 'application/pdf') => ({ fileName: 'informe.pdf', mimeType, data: bytes.toString('base64') })
const command = (action, payload, expectedVersion = 0, extra = {}) => ({ commandId: randomUUID(), customerId: 'a', expectedVersion, action, payload, ...extra })
const rejects = (fn, statusCode, code) => assert.rejects(fn, error => error.statusCode === statusCode && (!code || error.code === code))
const equipment = { id: 'recorder', category: 'cctv', kind: 'nvr', label: 'Grabador', brand: 'Marca', model: 'Modelo', quantity: 2, location: 'Garita', details: { channels: 16, diskCount: 2, diskCapacityTb: 4 }, notes: '' }

async function environment(engine) {
  if (engine === 'sqlite') {
    const db = new DatabaseSync(':memory:'); db.exec('PRAGMA foreign_keys=ON')
    return { store: createCctvStore({ db }), connection: db, kind: 'db', query: (sql, values = []) => db.prepare(sql).all(...values), exec: sql => db.exec(sql), close: () => db.close() }
  }
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated;')
  const sql = pgliteAdapter(pg)
  // PGlite has one connection. Its transaction API queues competing commands
  // while production PostgreSQL serializes them with per-customer row locks.
  sql.begin = callback => pg.transaction(tx => callback(pgliteAdapter(tx)))
  return { store: createCctvStore({ sql }), connection: sql, kind: 'sql', query: async (sql, values = []) => (await pg.query(sqlParameters(sql), values)).rows, exec: sql => pg.exec(sql), close: () => pg.close() }
}

for (const engine of ['sqlite', 'postgres']) {
  test(`CCTV ${engine}: Mis servicios solo ofrece planos vigentes del objetivo asignado`, async () => {
    const env = await environment(engine), state = fixture()
    const service = state.history[0]
    state.history.push(
      { ...service, id: 'other', customerId: 'b', technicianIds: ['other'] },
      { ...service, id: 'unconfirmed', awaitingConfirmation: true },
      { ...service, id: 'off', customerId: 'off' },
      { ...service, id: 'legacy', customerId: undefined, clientAccount: 'PIG-a' }
    )
    try {
      const query = (ids, full = false, user = tech) => env.store.servicePlans(user, state, ids, full)
      const ids = ['work', 'other', 'unconfirmed', 'off', 'missing']
      assert.deepEqual((await query(ids)).services, [{ customerId: 'a', serviceId: 'work', cameraCount: null, planCount: 0 }])
      const initial = await env.store.run(admin, state, command('savePlans', { plans: [{ title: 'Norte', file: fileFor() }], cameraCount: 0, items: [] }))
      const original = initial.dossier.plans[0]
      assert.equal((await query(ids)).services[0].cameraCount, 0)
      await env.store.run(admin, state, command('savePlans', {
        items: [{ ...equipment, id: 'cam', kind: 'ip_camera', details: {}, quantity: 3 }], cameraCount: null,
        plans: [{ previousId: original.id, title: 'Norte actualizado', file: fileFor() }, { title: 'Sur', file: fileFor() }]
      }, 1))
      const pending = await query(['work', 'legacy'], true)
      assert.equal(pending.services.length, 2)
      for (const row of pending.services) {
        assert.equal(row.contactPendingStart, true)
        assert.equal(row.plans, undefined)
        assert.equal(row.cameraCount, 3)
      }
      await rejects(() => env.store.attachment(tech, state, 'a', original.file.id), 403)
      service.startedAt = '2099-01-01T12:00:00Z'
      assert.deepEqual((await query(ids)).services, [{ customerId: 'a', serviceId: 'work', cameraCount: 3, planCount: 2 }])
      assert.equal((await query(['legacy'])).services[0].customerId, 'a')
      const { services } = await query(['work'], true)
      assert.deepEqual(services[0].plans.map(p => [p.title, p.version]), [['Norte actualizado', 2], ['Sur', 1]])
      assert.ok(!JSON.stringify(services).includes(original.file.id))
      assert.deepEqual((await env.store.attachment(tech, state, 'a', services[0].plans[0].file.id)).data, pdf)
      await rejects(() => query(ids, false, { ...tech, status: 'Inactivo' }), 403)
      service.technicianIds = []
      assert.deepEqual((await query(['work'], true)).services, [])
    } finally { await env.close() }
  })
  test(`CCTV ${engine}: planos independientes y revisiones en un guardado atómico`, async () => {
    const env = await environment(engine), state = fixture()
    const plan = title => ({ title, file: fileFor() })
    try {
      const first = command('savePlans', { items: [equipment], cameraCount: 58, plans: [plan('Acceso'), plan('Patio')] })
      const { dossier } = await env.store.run(admin, state, first)
      assert.equal(dossier.version, 1)
      assert.equal(dossier.cameraCount, 58)
      assert.equal(dossier.equipment.length, 1)
      const [a, b] = dossier.plans
      assert.deepEqual(dossier.plans.map(p => p.version), [1, 1])
      assert.notEqual(a.seriesId, b.seriesId)
      assert.equal(dossier.activity.length, 1)
      for (const item of dossier.plans) assert.deepEqual((await env.store.attachment(admin, state, 'a', item.file.id)).data, pdf)
      for (const bad of [
        [], [plan('')], [plan('Sin guardar'), { ...plan('Error'), file: fileFor(Buffer.from('no PDF')) }],
        [{ ...plan('Revisión'), previousId: 'otra-cuenta' }],
        [1, 2].map(n => ({ ...plan('Revisión ' + n), previousId: a.id })),
        Array.from({ length: 11 }, () => plan('Demasiados'))
      ]) await rejects(() => env.store.run(admin, state, command('savePlans', { items: [], cameraCount: 0, plans: bad }, 1)), 400)
      assert.deepEqual((await env.store.detail(admin, state, 'a')).dossier, dossier)
      assert.equal((await env.query('SELECT id FROM pignus_cctv_attachments')).length, 2)
      const mix = command('savePlans', { plans: [{ ...plan('Entrada'), previousId: a.id }, plan('Garaje')] }, 1)
      const saved = (await env.store.run(admin, state, mix)).dossier
      assert.deepEqual(saved.plans.map(p => p.version), [1, 1, 2, 1])
      assert.equal(saved.plans[2].seriesId, a.id)
      assert.equal(saved.plans[2].previousId, a.id)
      assert.equal(saved.cameraCount, 58)
      assert.deepEqual(saved.equipment, dossier.equipment)
      assert.deepEqual((await env.store.run(admin, state, mix)).dossier, saved)
      await rejects(() => env.store.run(admin, state, command('savePlans', mix.payload, 2)), 400)
      await rejects(() => env.store.run(admin, state, command('savePlans', mix.payload, 1)), 409)
    } finally { await env.close() }
  })

  test(`CCTV ${engine}: los archivos temporales se confirman juntos, aislados por usuario, cuenta y operación`, async () => {
    const env = await environment(engine), state = fixture()
    try {
      const batch = command('savePlans', { plans: [] })
      const stage = index => env.store.run(admin, state, { ...batch, action: 'stagePlan', payload: { index, file: fileFor() } })
      const { uploadId } = await stage(0)
      assert.equal((await stage(0)).uploadId, uploadId)
      await rejects(() => env.store.attachment(admin, state, 'a', uploadId), 404)
      batch.payload.plans = [{ title: 'PB', uploadId }, { title: 'PA', uploadId: '0'.repeat(64) }]
      await rejects(() => env.store.run(admin, state, batch), 400)
      assert.equal((await env.store.detail(admin, state, 'a')).dossier.version, 0)
      batch.payload.plans[1].uploadId = (await stage(1)).uploadId
      await rejects(() => env.store.run(admin, state, { ...batch, customerId: 'b' }), 400)
      await rejects(() => env.store.run(admin, state, { ...batch, commandId: randomUUID() }), 400)
      await rejects(() => env.store.run({ ...admin, id: 'other' }, state, batch), 400)
      assert.equal((await env.query('SELECT id FROM pignus_cctv_plan_uploads')).length, 2)
      const { dossier } = await env.store.run(admin, state, batch)
      assert.equal(dossier.plans.length, 2)
      assert.deepEqual((await env.store.attachment(admin, state, 'a', uploadId)).data, pdf)
      await stage(0)
      assert.deepEqual((await env.store.run(admin, state, batch)).dossier, dossier)
      assert.equal((await env.query('SELECT id FROM pignus_cctv_plan_uploads')).length, 0)
    } finally { await env.close() }
  })
  test(`CCTV ${engine}: expediente independiente, cuentas canónicas y permisos de consulta/edición`, async () => {
    const env = await environment(engine), state = fixture(), original = structuredClone(state)
    try {
      const empty = await env.store.detail(admin, state, 'a')
      assert.equal(empty.dossier.version, 0)
      assert.deepEqual(empty.dossier.news, [])
      assert.deepEqual((await env.store.list(admin, state)).customers.map(item => item.customerId), ['a', 'b'])
      assert.deepEqual((await env.store.list(tech, state)).customers.map(item => item.customerId), ['a'])
      assert.equal((await env.store.detail(tech, state, 'a')).capabilities.edit, false)
      await rejects(() => env.store.detail(tech, state, 'b'), 404)
      await rejects(() => env.store.detail(admin, state, 'off'), 404)
      await rejects(() => env.store.run(tech, state, command('addNews', { title: 'No permitido', body: 'No debe guardarse' })), 403)
      const saved = await env.store.run(supervisor, state, command('addNews', { title: 'Nueva cámara', body: 'Cámara instalada.', author: { id: 'forged' }, at: '2000-01-01' }))
      assert.equal(saved.dossier.version, 1)
      assert.equal(saved.dossier.news[0].author.id, supervisor.id)
      assert.ok(saved.dossier.news[0].at > '2020')
      assert.equal(saved.customer.monthlyFee, undefined)
      assert.equal(saved.customer.collection, undefined)
      assert.deepEqual(state, original, 'El estado compartido no contiene el expediente ni se modifica')
      const disabled = structuredClone(state); disabled.customers[0].cctvService = false
      assert.equal((await env.store.list(admin, disabled)).customers.some(item => item.customerId === 'a'), false)
      await rejects(() => env.store.detail(admin, disabled, 'a'), 404)
      assert.equal((await env.store.detail(admin, state, 'a')).dossier.news.length, 1, 'Volver a habilitar conserva el historial')
      const inactive = structuredClone(state); inactive.employees.find(item => item.id === tech.id).status = 'Inactivo'
      await rejects(() => env.store.detail(tech, inactive, 'a'), 404)
    } finally { await env.close() }
  })

  test(`CCTV ${engine}: concurrencia por cuenta y reintentos idempotentes no duplican aportes`, async () => {
    const env = await environment(engine), state = fixture()
    try {
      await env.store.ensure()
      const first = command('addNews', { title: 'Primera', body: 'Una sola vez', file: fileFor() })
      const attempts = await Promise.all([env.store.run(admin, state, first), env.store.run(admin, state, first)])
      assert.equal(attempts[0].dossier.version, 1); assert.deepEqual(attempts[0], attempts[1])
      const competing = await Promise.allSettled([
        env.store.run(admin, state, command('addNews', { title: 'A', body: 'Sesión A' }, 1)),
        env.store.run(admin, state, command('addNews', { title: 'B', body: 'Sesión B' }, 1))
      ])
      assert.equal(competing.filter(item => item.status === 'fulfilled').length, 1)
      const rejected = competing.find(item => item.status === 'rejected').reason
      assert.equal(rejected.code, 'CCTV_VERSION_CONFLICT'); assert.equal(rejected.currentVersion, 2)
      assert.equal((await env.store.run(admin, state, first)).dossier.version, 2, 'Un reintento devuelve la versión vigente sin reaplicar')
      assert.equal((await env.query('SELECT id FROM pignus_cctv_attachments')).length, 1)
      assert.equal((await env.query('SELECT id FROM pignus_cctv_commands')).length, 2)
      await rejects(() => env.store.run(admin, state, { ...first, payload: { ...first.payload, body: 'Distinto' } }), 409, 'CCTV_COMMAND_CONFLICT')
      await rejects(() => env.store.run(supervisor, state, first), 409, 'CCTV_COMMAND_CONFLICT')
      await rejects(() => env.store.run(admin, state, { ...first, customerId: 'b' }), 409, 'CCTV_COMMAND_CONFLICT')
      const other = await env.store.run(admin, state, command('addNews', { title: 'Otra cuenta', body: 'Versión propia' }, 0, { customerId: 'b' }))
      assert.equal(other.dossier.version, 1)
    } finally { await env.close() }
  })

  test(`CCTV ${engine}: trazabilidad, planos versionados, mejoras y equipamiento conservan autoría`, async () => {
    const env = await environment(engine), state = fixture()
    try {
      let result = await env.store.run(admin, state, command('saveMaintenance', { observation: 'Limpieza de lentes', nextDate: '2027-01-20', file: fileFor() }))
      const report = result.dossier.maintenance.file
      assert.equal(report.fileName, 'informe.pdf')
      assert.equal(report.data, undefined)
      result = await env.store.run(supervisor, state, command('saveMaintenance', { observation: 'Limpieza y revisión', nextDate: '2027-02-20' }, 1))
      assert.equal(result.dossier.activity[1].details.before.observation, 'Limpieza de lentes')
      assert.equal(result.dossier.activity[1].details.after.observation, 'Limpieza y revisión')
      assert.equal(result.dossier.maintenance.author.id, supervisor.id)
      assert.equal(result.dossier.maintenance.file, undefined)
      assert.deepEqual(result.dossier.activity[0].details.after.file, report)
      await rejects(() => env.store.attachment(tech, state, 'a', report.id), 403)
      state.history[0].startedAt = '2099-01-01T12:00:00Z'
      assert.deepEqual((await env.store.attachment(tech, state, 'a', report.id)).data, pdf)
      result = await env.store.run(admin, state, command('addPlan', { title: 'Plano inicial', notes: 'Ingreso', file: fileFor() }, 2))
      const oldPlan = structuredClone(result.dossier.plans[0])
      assert.equal(oldPlan.file.mimeType, 'application/pdf')
      result = await env.store.run(admin, state, command('addPlan', { title: 'Plano actualizado', file: fileFor() }, 3))
      assert.deepEqual(result.dossier.plans[0], oldPlan)
      assert.equal(result.dossier.plans[1].version, 2)
      result = await env.store.run(admin, state, command('addImprovement', { title: 'Iluminación', description: 'Mejorar entrada', priority: 'Alta' }, 4))
      const improvement = result.dossier.improvements[0]
      assert.equal((await env.store.list(admin, state)).customers[0].pendingImprovements, 1)
      result = await env.store.run(supervisor, state, command('toggleImprovement', { id: improvement.id, completed: true }, 5))
      assert.equal(result.dossier.improvements[0].completedBy.id, supervisor.id)
      result = await env.store.run(admin, state, command('toggleImprovement', { id: improvement.id, completed: false }, 6))
      assert.equal(result.dossier.improvements[0].completedAt, null)
      assert.equal(result.dossier.activity[5].details.after, true)
      result = await env.store.run(admin, state, command('saveEquipment', { items: [equipment] }, 7))
      result = await env.store.run(admin, state, command('saveEquipment', { items: [{ ...equipment, quantity: 3 }] }, 8))
      assert.equal(result.dossier.activity[8].details.before[0].quantity, 2)
      assert.equal((await env.store.list(admin, state)).customers[0].equipmentCount, 3)
      assert.equal(result.dossier.activity.length, 9)
      assert.ok(result.dossier.activity.every(item => item.at && item.author.id))
      await rejects(() => env.store.run(admin, state, command('saveEquipment', {}, 9)), 400)
      await rejects(() => env.store.run(admin, state, command('addPlan', { title: 'HTML', drawing: { width: 1000, height: 650, elements: [], svg: '<svg onload="x" />' } }, 9)), 400)
      assert.equal((await env.store.detail(admin, state, 'a')).dossier.version, 9)
    } finally { await env.close() }
  })

  test(`CCTV ${engine}: cantidad editable y archivos nuevos conservan planos anteriores`, async () => {
    const env = await environment(engine), state = fixture()
    const items = [equipment, { ...equipment, id: 'cam', kind: 'ip_camera', details: {}, quantity: 3 }]
    const count = async () => (await env.store.list(admin, state)).customers[0].cameraCount
    try {
      assert.equal(await count(), null)
      const result = await env.store.run(admin, state, command('saveEquipment', { items }))
      assert.equal(await count(), 3)
      const drawing = { width: 1000, height: 650, elements: [{ id: 'cam', type: 'camera', x: 10, y: 20 }] }
      const oldPlan = { id: 'old', title: 'Plano anterior', version: 1, drawing }
      result.dossier.plans.push(oldPlan)
      await env.query('UPDATE pignus_cctv_dossiers SET data=? WHERE customer_id=?', [JSON.stringify(result.dossier), 'a'])
      await rejects(() => env.store.run(admin, state, command('addPlan', { title: 'Plano', drawing }, 1)), 400)
      const next = await env.store.run(admin, state, command('addPlan', { title: 'Nuevo plano', file: fileFor() }, 1))
      assert.deepEqual(next.dossier.plans[0], oldPlan)
      assert.equal(next.dossier.plans[1].version, 2)
      await env.store.run(admin, state, command('saveEquipment', { items, cameraCount: 7 }, 2))
      assert.equal(await count(), 7)
      for (const cameraCount of [-1, 1.5, '7']) await rejects(() => env.store.run(admin, state, command('saveEquipment', { items, cameraCount }, 3)), 400)
      await env.store.run(admin, state, command('saveEquipment', { items, cameraCount: 0 }, 3))
      assert.equal(await count(), 0)
      await env.store.run(admin, state, command('saveEquipment', { items }, 4))
      assert.equal(await count(), 0)
      await env.store.run(admin, state, command('saveEquipment', { items, cameraCount: null }, 5))
      assert.equal(await count(), 3)
      const payload = { items, cameraCount: 58, title: 'Acceso', notes: 'Planta baja', file: fileFor() }
      await rejects(() => env.store.run(admin, state, command('saveEquipment', { ...payload, title: '' }, 6)), 400)
      assert.equal(await count(), 3)
      const combined = command('saveEquipment', payload, 6)
      const saved = await env.store.run(admin, state, combined)
      assert.equal(saved.dossier.version, 7)
      assert.equal(await count(), 58)
      assert.deepEqual(saved.dossier.equipment, next.dossier.equipment)
      assert.deepEqual(saved.dossier.plans.slice(0, 2), next.dossier.plans)
      const plan = saved.dossier.plans[2]
      assert.equal(plan.version, 3)
      assert.equal(plan.notes, payload.notes)
      assert.equal(saved.dossier.activity.at(-1).details.planId, plan.id)
      assert.deepEqual((await env.store.attachment(admin, state, 'a', plan.file.id)).data, pdf)
      const replay = await env.store.run(admin, state, combined)
      assert.deepEqual(replay.dossier.plans, saved.dossier.plans)
      const updated = await env.store.run(admin, state, command('savePlans', { plans: [
        { title: 'Sector anterior', previousId: oldPlan.id, file: fileFor() },
        { title: 'Nuevo sector', file: fileFor() }
      ] }, 7))
      assert.deepEqual(updated.dossier.plans[0], oldPlan)
      assert.equal(updated.dossier.plans[3].seriesId, oldPlan.id)
      assert.equal(updated.dossier.plans[3].version, 2)
      assert.equal(updated.dossier.plans[4].version, 1)
    } finally { await env.close() }
  })

  test(`CCTV ${engine}: bytes separados, descargas autorizadas y adjuntos aislados por cuenta`, async () => {
    const env = await environment(engine), state = fixture()
    try {
      const saved = await env.store.run(admin, state, command('addNews', { title: 'Informe', body: 'Documento', file: { ...fileFor(), fileName: '../documento\n.pdf' } }))
      const attachment = saved.dossier.news[0].file
      assert.equal(attachment.data, undefined); assert.equal(attachment.byteSize, pdf.length)
      assert.ok(!attachment.fileName.includes('/') && !attachment.fileName.includes('\n'))
      await rejects(() => env.store.attachment(tech, state, 'a', attachment.id), 403)
      state.history[0].startedAt = '2099-01-01T12:00:00Z'
      assert.deepEqual((await env.store.attachment(tech, state, 'a', attachment.id)).data, pdf)
      const reader = { id: 'reader', roleCode: 'custom', permissions: { __catalogV2: true, 'cctv.view': true } }
      assert.equal((await env.store.detail(reader, state, 'a')).customer.phone, undefined)
      await rejects(() => env.store.attachment(reader, state, 'a', attachment.id), 403)
      await rejects(() => env.store.attachment(admin, state, 'b', attachment.id), 404, 'CCTV_ATTACHMENT_NOT_FOUND')
      await rejects(() => env.store.attachment(tech, state, 'b', attachment.id), 404)
      const raw = (await env.query('SELECT data FROM pignus_cctv_dossiers WHERE customer_id=?', ['a']))[0].data
      assert.ok(!raw.includes(pdf.toString('base64')))
      assert.equal((await env.query('SELECT byte_size FROM pignus_cctv_attachments'))[0].byte_size, pdf.length)
      const disabled = structuredClone(state); disabled.customers[0].cctvService = false
      await rejects(() => env.store.attachment(admin, disabled, 'a', attachment.id), 404)
      if (engine === 'postgres') {
        const tables = await env.query("SELECT relname,relrowsecurity FROM pg_class WHERE relname IN ('pignus_cctv_dossiers','pignus_cctv_attachments','pignus_cctv_commands','pignus_cctv_plan_uploads')")
        assert.equal(tables.length, 4); assert.ok(tables.every(row => row.relrowsecurity))
        for (const table of tables) assert.equal((await env.query("SELECT has_table_privilege('anon',?,'SELECT') AS allowed", [table.relname]))[0].allowed, false)
      }
    } finally { await env.close() }
  })

  test(`CCTV ${engine}: validaciones de archivos, límites y errores no dejan escrituras parciales`, async () => {
    const env = await environment(engine), state = fixture()
    try {
      await env.store.ensure()
      const invalidFiles = [fileFor(Buffer.from('texto'), 'application/pdf'), fileFor(pdf, 'image/png'), { ...fileFor(), data: '%%%=' }, { ...fileFor(), data: '' }, fileFor(Buffer.alloc(MAX_FILE_BYTES + 1, 65))]
      for (const file of invalidFiles) await rejects(() => env.store.run(admin, state, command('addNews', { title: 'Informe', body: 'Texto', file })), 400)
      await rejects(() => env.store.run(admin, state, command('addNews', { title: '', body: 'Texto', file: fileFor() })), 400)
      await rejects(() => env.store.run(admin, state, command('saveMaintenance', { observation: 'Prueba', nextDate: '2026-02-30' })), 400)
      assert.equal((await env.query('SELECT customer_id FROM pignus_cctv_dossiers')).length, 0)
      assert.equal((await env.query('SELECT id FROM pignus_cctv_commands')).length, 0)
      assert.equal((await env.query('SELECT id FROM pignus_cctv_attachments')).length, 0)
      const maximum = Buffer.alloc(MAX_FILE_BYTES); pdf.copy(maximum)
      const result = await env.store.run(admin, state, command('addNews', { title: 'Límite', body: '3 MB', file: fileFor(maximum) }))
      assert.equal(result.dossier.news[0].file.byteSize, MAX_FILE_BYTES)
      const images = [
        [Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]), 'image/png'],
        [Buffer.from([255, 216, 255, 0]), 'image/jpeg'],
        [Buffer.from('RIFF0000WEBPdata'), 'image/webp']
      ]
      let version = 1
      for (const [bytes, mime] of images) {
        await rejects(() => env.store.run(admin, state, command('addNews', { title: 'No PDF', body: 'Texto', file: fileFor(bytes, mime) }, version)), 400)
        await rejects(() => env.store.run(admin, state, command('saveMaintenance', { file: fileFor(bytes, mime) }, version)), 400, 'CCTV_ATTACHMENT_INVALID')
        const plan = await env.store.run(admin, state, command('addPlan', { title: 'Plano imagen', file: fileFor(bytes, mime) }, version++))
        assert.equal(plan.dossier.plans.at(-1).file.mimeType, mime)
      }
    } finally { await env.close() }
  })

  test(`CCTV ${engine}: fallo de persistencia revierte ficha, adjunto y comando en una sola transacción`, async () => {
    const env = await environment(engine), state = fixture()
    try {
      await env.store.ensure()
      if (engine === 'sqlite') await env.exec("CREATE TRIGGER cctv_failure BEFORE INSERT ON pignus_cctv_commands BEGIN SELECT RAISE(ABORT,'cctv simulated failure'); END;")
      else await env.exec("CREATE FUNCTION cctv_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'cctv simulated failure'; END $$; CREATE TRIGGER cctv_failure BEFORE INSERT ON pignus_cctv_commands FOR EACH ROW EXECUTE FUNCTION cctv_failure();")
      const input = command('addNews', { title: 'Reintentar', body: 'No debe quedar incompleto', file: fileFor() })
      await assert.rejects(() => env.store.run(admin, state, input), /cctv simulated failure/)
      for (const table of ['pignus_cctv_dossiers', 'pignus_cctv_attachments', 'pignus_cctv_commands']) assert.equal((await env.query(`SELECT * FROM ${table}`)).length, 0)
      await env.exec(engine === 'sqlite' ? 'DROP TRIGGER cctv_failure' : 'DROP TRIGGER cctv_failure ON pignus_cctv_commands; DROP FUNCTION cctv_failure();')
      const retry = await env.store.run(admin, state, input)
      assert.equal(retry.dossier.version, 1)
      assert.equal(retry.dossier.news.length, 1)
      assert.equal((await env.query('SELECT * FROM pignus_cctv_attachments')).length, 1)
    } finally { await env.close() }
  })
}

test('CCTV HTTP: rutas, respuesta de conflictos y descarga conservan contrato seguro', async () => {
  const { cctvRequest, cctvError, attachmentHeaders } = require('../api/_lib/cctv-http.cjs')
  const env = await environment('sqlite'), state = fixture()
  const request = (method, route, input = {}, query = {}) => cctvRequest({ connection: env.connection, kind: env.kind, user: admin, state, method, route, input, query })
  try {
    assert.equal((await request('GET', '/cctv')).body.customers.length, 2)
    assert.equal((await request('GET', '/cctv', {}, { customerId: 'a' })).body.dossier.version, 0)
    const created = (await request('POST', '/cctv', command('addNews', { title: 'Documento', body: 'Consulta', file: fileFor() }))).body
    const downloaded = (await request('GET', '/cctv/attachments', {}, { customerId: 'a', attachmentId: created.dossier.news[0].file.id })).file
    assert.deepEqual(downloaded.data, pdf)
    const headers = attachmentHeaders(downloaded)
    assert.equal(headers['Content-Type'], 'application/pdf')
    assert.equal(headers['X-Content-Type-Options'], 'nosniff')
    assert.ok(headers['Content-Security-Policy'].includes('sandbox'))
    await rejects(() => request('DELETE', '/cctv'), 405)
    try { await request('POST', '/cctv', command('addNews', { title: 'Stale', body: 'Conflict' })) } catch (error) {
      assert.deepEqual(cctvError(error), { status: 409, body: { error: error.message, code: 'CCTV_VERSION_CONFLICT', currentVersion: 1 } })
    }
    assert.equal(cctvError(new Error('database secret')).body.error.includes('secret'), false)
  } finally { await env.close() }
})
