const test = require('node:test')
const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')
const { accountAlarmZonesRequest } = require('../api/_lib/account-alarm-zones.cjs')

const admin = { id: 'admin', roleCode: 'administrator', name: 'Administración' }
const tech = { id: 'tech', roleCode: 'technician', name: 'Técnico' }
const other = { ...tech, id: 'other' }
const zone = (number, name) => ({ number, name, attribute: '', sensor: '', sensorOther: '' })

for (const kind of ['db', 'sql']) test(`Ficha de zonas por abonado (${kind})`, async t => {
  let connection
  if (kind === 'db') {
    connection = new DatabaseSync(':memory:')
    t.after(() => connection.close())
  } else {
    const { PGlite } = await import('@electric-sql/pglite')
    const pg = await PGlite.create()
    t.after(() => pg.close())
    await pg.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE TABLE pignus_preferences(key text PRIMARY KEY, value text); INSERT INTO pignus_preferences VALUES ('state_revision', '1');")
    connection = pgliteAdapter(pg)
    connection.begin = callback => pg.transaction(tx => callback(pgliteAdapter(tx)))
  }
  const first = { customerId: 'one', account: 'PIG-0001', name: 'Abonado uno', kind: 'subscriber' }
  const second = { customerId: 'two', account: 'PIG-0002', name: 'Abonado dos', kind: 'subscriber' }
  const oldZone = { ...zone(2, 'Ingreso'), attribute: 'Instantánea', sensor: 'PIR cableado' }
  const report = { version: 1, complete: true, reportedAt: '2026-01-02T18:00:00Z', reportedByName: 'Instalador', zones: [oldZone] }
  const visit = { id: 'visit', service: 'Service de alarma', customerId: 'one', status: 'Pendiente', date: '2026-01-03', technicianIds: [tech.id] }
  const initial = { id: 'initial', service: 'Instalación de alarma', customerId: 'one', status: 'Completado', alarmZones: report }
  const state = { customers: [first, second], history: [initial, visit], agenda: { weekly: {} } }
  const call = (user, input, method = 'GET') => accountAlarmZonesRequest({ connection, kind, user, input, method, state: () => state })
  const notices = () => call(admin, { view: 'notifications' })
  const save = (user, input) => call(user, { action: 'save', ...input }, 'POST')
  const viaVisit = { recordId: visit.id }
  const preview = { customerId: first.customerId, view: 'current-zones' }
  const count = { ...preview, view: 'zone-count' }
  assert.deepEqual(await call(admin, count), { count: 1 })
  assert.deepEqual(await call(admin, preview), { count: 1, zones: [oldZone] })
  assert.deepEqual(await call(admin, { ...preview, customerId: second.customerId }), { count: 0, zones: [] })
  await assert.rejects(call(tech, preview), { statusCode: 403 })
  await assert.rejects(call(admin, { ...count, ...viaVisit }), { statusCode: 400 })
  await assert.rejects(save(admin, { ...preview, expectedVersion: '', zones: [] }), { statusCode: 400 })

  const { profile, canEdit } = await call(tech, viaVisit)
  assert.equal(canEdit, true)
  assert.equal(profile.source, 'installation')
  assert.equal(profile.sourceRecordId, initial.id)
  assert.deepEqual(profile.zones, [oldZone])
  assert.deepEqual((await notices()).notifications, [])
  await assert.rejects(call(other, viaVisit), { statusCode: 403 })
  await assert.rejects(call(tech, { customerId: second.customerId }), { statusCode: 403 })
  await assert.rejects(call(tech, { view: 'notifications' }), { statusCode: 403 })

  const zoneUpdate = zone(5, 'Sala')
  const saved = await save(tech, { ...viaVisit, customerId: second.customerId, expectedVersion: profile.version, zones: [zoneUpdate] })
  const flags = (await notices()).notifications
  assert.deepEqual(await call(admin, preview), { count: 1, zones: [zoneUpdate] })
  assert.equal(flags.length, 1)
  assert.equal(flags[0].target.id, saved.profile.version)
  const change = (await call(admin, { view: 'change', id: flags[0].target.id })).change
  assert.equal(change.recordId, visit.id)
  assert.equal(change.updatedBy, tech.name)
  assert.deepEqual(change.differences, [{ number: 2, before: oldZone, after: null }, { number: 5, before: null, after: zoneUpdate }])
  assert.deepEqual(initial.alarmZones, report)
  assert.deepEqual((await call(admin, { customerId: first.customerId })).profile.zones, [zoneUpdate])
  assert.deepEqual((await call(admin, { customerId: second.customerId })).profile.zones, [])
  assert.equal((await save(tech, { ...viaVisit, expectedVersion: profile.version, zones: [zoneUpdate] })).profile.version, saved.profile.version)
  await assert.rejects(save(tech, { ...viaVisit, expectedVersion: profile.version, zones: [] }), { statusCode: 409 })
  await assert.rejects(call(tech, { action: 'confirm', id: change.id }, 'POST'), { statusCode: 403 })
  await call(admin, { action: 'confirm', id: change.id }, 'POST')
  assert.deepEqual((await notices()).notifications, [])
  assert.equal((await call(admin, { customerId: first.customerId })).changes[0].confirmedBy, admin.name)

  const { saveAccountZones, sameAccountZones } = await import('../src/features/customers/application/account-zone-save.mjs')
  let writes = 0, reads = 0
  const recovered = await saveAccountZones(viaVisit, saved.profile, [zone(5, 'Patio')], {
    write: async input => {
      writes++
      await save(tech, input)
      throw new Error('Respuesta perdida')
    },
    read: async input => { reads++; return call(tech, input) }
  })
  assert.equal(writes, 1)
  assert.equal(reads, 1)
  const retyped = [zone(5, ' Patio '), zone(6, '')]
  assert.equal(sameAccountZones(recovered.profile.zones, retyped), true)
  assert.equal(sameAccountZones(recovered.profile.zones, [zone(5, 'Sala')]), false)
  const replay = await save(tech, { ...viaVisit, expectedVersion: saved.profile.version, zones: retyped })
  assert.equal(replay.profile.version, recovered.profile.version)
  assert.deepEqual(await call(admin, preview), { count: 1, zones: [zone(5, 'Patio')] })
  assert.deepEqual((await notices()).notifications.map(n => n.target.id), [recovered.profile.version])

  const versions = await Promise.allSettled(['Pasillo', 'Depósito'].map(name => save(admin, { customerId: second.customerId, expectedVersion: '', zones: [zone(3, name)] })))
  assert.equal(versions.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(versions.find(result => result.status === 'rejected').reason.statusCode, 409)
  visit.status = 'Completado'
  assert.equal((await call(tech, viaVisit)).canEdit, false)
  await assert.rejects(save(tech, { ...viaVisit, expectedVersion: saved.profile.version, zones: [] }), { statusCode: 403 })

  const pendingInstallation = { id: 'pending-installation', service: 'Instalación de alarma', status: 'Pendiente',
    customerId: first.customerId, technicianIds: [tech.id] }
  state.history.push(pendingInstallation)
  const installationProfile = await call(admin, { recordId: pendingInstallation.id })
  assert.equal(installationProfile.canEdit, true)
  const edited = await save(admin, { recordId: pendingInstallation.id, expectedVersion: installationProfile.profile.version,
    zones: [zone(1, 'Entrada principal')] })
  assert.deepEqual((await call(admin, preview)).zones, [zone(1, 'Entrada principal')])
  assert.equal(pendingInstallation.status, 'Pendiente')
  assert.deepEqual(initial.alarmZones, report)
  const savedChange = (await call(admin, { view: 'change', id: edited.profile.version })).change
  assert.equal(savedChange.recordId, pendingInstallation.id)
  assert.equal(savedChange.updatedById, admin.id)
  const completedInstallation = await call(admin, { recordId: initial.id })
  assert.equal(completedInstallation.canEdit, true)
  assert.equal(completedInstallation.profile.version, edited.profile.version)
  const corrected = await save(admin, { recordId: initial.id, expectedVersion: edited.profile.version,
    zones: [zone(1, 'Entrada principal'), zone(2, 'Pasillo')] })
  assert.equal(corrected.profile.zones.length, 2)
  assert.deepEqual(initial.alarmZones, report)
  pendingInstallation.status = 'Cancelado'
  assert.equal((await call(admin, { recordId: pendingInstallation.id })).canEdit, false)
  await assert.rejects(save(admin, { recordId: pendingInstallation.id, expectedVersion: corrected.profile.version, zones: [] }), { statusCode: 403 })
})

test('Agenda consulta solo la cuenta solicitada y respeta el último informe sin cargar el estado global', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  await pg.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE SCHEMA normalized_shadow;
    CREATE TABLE normalized_shadow.storage_control(id int, active_revision int, active_model text);
    CREATE TABLE normalized_shadow.import_batch(id int, source_revision int);
    CREATE TABLE normalized_shadow.source_record_evidence(collection text, record_id text, original_payload jsonb);
    CREATE TABLE normalized_shadow.history_evidence(job_id text, source_position int, original_payload jsonb);
    INSERT INTO normalized_shadow.storage_control VALUES (1, 7, 'normalized');
    INSERT INTO normalized_shadow.import_batch VALUES (1, 7);
    INSERT INTO normalized_shadow.source_record_evidence VALUES
      ('customers','one','{"customerId":"one","account":"PIG-0001"}'),
      ('customers','two','{"customerId":"two","account":"PIG-0002"}');
  `)
  const connection = pgliteAdapter(pg)
  const call = (view, customerId = 'one') => accountAlarmZonesRequest({
    kind: 'sql', connection, user: admin, method: 'GET', input: { customerId, view },
    state: () => assert.fail('No debe cargar toda la agenda')
  })
  const zones = [zone(1, 'Entrada'), zone(3, 'Comedor')]
  const report = { clientAccount: 'PIG-0001', status: 'Completado',
    alarmZones: { version: 1, complete: true, reportedAt: '2026-09-10', zones } }
  await pg.query("INSERT INTO normalized_shadow.history_evidence VALUES ('a',1,$1),('b',2,$2)", [
    JSON.stringify(report), JSON.stringify({ ...report, customerId: 'two',
      alarmZones: { ...report.alarmZones, reportedAt: '2026-09-12', zones: [zone(4, 'Otra cuenta')] } })
  ])
  assert.deepEqual(await call('zone-count'), { count: 2 })
  assert.deepEqual(await call('current-zones'), { count: 2, zones })
  await assert.rejects(call('zone-count', 'missing'), { statusCode: 404 })
  const updated = [zone(3, 'Cocina')]
  await pg.query("INSERT INTO pignus_account_alarm_zone_changes(id,customer_id,position,previous_version,data) VALUES ('v1','one',1,'',$1)",
    [JSON.stringify({ id: 'v1', updatedAt: '2026-09-14', zones: updated })])
  assert.deepEqual(await call('current-zones'), { count: 1, zones: updated })
  await pg.query("UPDATE normalized_shadow.history_evidence SET original_payload=$1 WHERE job_id='a'",
    [JSON.stringify({ ...report, customerId: 'one', alarmZones: { ...report.alarmZones, reportedAt: '2026-09-16' } })])
  assert.deepEqual(await call('current-zones'), { count: 2, zones })
})

test('Guardar zonas conserva el borrador si no se puede verificar y respeta los conflictos', async () => {
  const { saveAccountZones } = await import('../src/features/customers/application/account-zone-save.mjs')
  const target = { recordId: 'visit' }
  const profile = { version: 'original', zones: [zone(1, 'Sala')] }
  const draft = [zone(1, 'Patio')]
  const write = async () => { throw new Error('Sin conexión') }
  await assert.rejects(saveAccountZones(target, profile, draft, { write, read: async () => ({ profile }) }), /No se pudo confirmar/)
  await assert.rejects(saveAccountZones(target, profile, draft, { write, read: write }), /No se pudo confirmar/)
  await assert.rejects(saveAccountZones(target, profile, draft, {
    write, read: async () => ({ profile: { version: 'otra', zones: [zone(1, 'Entrada')] } })
  }), { status: 409 })
  for (const status of [403, 409]) {
    await assert.rejects(saveAccountZones(target, profile, draft, {
      write: async () => { throw Object.assign(new Error(), { status }) },
      read: () => assert.fail('No debe consultar después de un rechazo explícito')
    }), { status })
  }
  assert.deepEqual(draft, [zone(1, 'Patio')])
})
