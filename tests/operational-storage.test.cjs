const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { buildShadowCandidate, insertShadowCandidate } = require('../api/_lib/normalization-rehearsal.cjs')
const { appendOperationalAudit, setAuxiliaryPreference, upsertServicePhoto, upsertVehicleControlPhoto, upsertVehicleInsuranceDocument } = require('../api/_lib/operational-storage.cjs')

function fixture() {
  return { revision: 1, roles: [{ id: 'r', name: 'Rol', permissions: {} }], employees: [{ id: 'e', roleId: 'r', name: 'Técnico' }],
    customers: [], services: [{ id: 's', code: 'vehicle-control', name: 'Control', estimatedMinutes: 15 }], vehicles: [{ id: 'v', plate: 'AA000AA' }], reviews: [],
    history: [{ id: 'h', sourceTaskId: 't', date: '2026-09-11', time: '16:00', estimatedMinutes: 15, status: 'Completado', serviceId: 's', teamId: 'team', technicianIds: ['e'], vehicleControl: true, vehicleId: 'v', vehicleControlScheduledFriday: '2026-09-11' }],
    agenda: { date: '2026-09-11', teams: [], weekly: {} }, preferences: { theme: 'light' } }
}

async function database() {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
  await pg.exec(`create table pignus_audit_log (id uuid primary key, occurred_at timestamptz not null, data jsonb not null);
    create table pignus_preferences (key text primary key, value text not null, updated_at timestamptz not null default now());
    create table pignus_vehicle_insurance_documents (vehicle_id text primary key, file_name text not null, pdf_data bytea not null, uploaded_at timestamptz not null);
    create table pignus_vehicle_control_photos (record_id text primary key, vehicle_id text not null, mime_type text not null, photo_data bytea not null, created_at timestamptz not null);
    create table pignus_service_photos (record_id text primary key, mime_type text not null, photo_data bytea not null, created_at timestamptz not null, uploaded_by_id text, uploaded_by_name text);`)
  await insertShadowCandidate(pg, buildShadowCandidate(fixture()))
  return pg
}

test('specialized audit, preference and binary writes are mirrored byte-for-byte', async () => {
  const pg = await database()
  try {
    const event = { id: '11111111-1111-4111-8111-111111111111', at: '2026-09-09T18:00:00.000Z', user: { id: 'e', name: 'Admin' }, action: 'Probó', entity: 'Servicio', entityId: 'h', before: null, after: { ok: true } }
    const pdf = Buffer.from('%PDF-operational'), photo = Buffer.from([7, 8, 9])
    await pg.exec('begin')
    await appendOperationalAudit(pg, [event])
    await setAuxiliaryPreference(pg, 'last_customer_import_backup', '{"ok":true}')
    await upsertVehicleInsuranceDocument(pg, { vehicleId: 'v', fileName: 'seguro.pdf', data: pdf, uploadedAt: event.at })
    await upsertVehicleControlPhoto(pg, { recordId: 'h', vehicleId: 'v', mimeType: 'image/jpeg', data: photo, createdAt: event.at })
    await upsertServicePhoto(pg, { recordId: 'h', mimeType: 'image/jpeg', data: photo, createdAt: event.at, uploadedById: 'e', uploadedByName: 'Admin' })
    await pg.exec('commit')
    assert.deepEqual((await pg.query('select data from pignus_audit_log')).rows[0].data, event)
    assert.deepEqual((await pg.query('select original_payload from normalized_shadow.audit_events')).rows[0].original_payload, event)
    assert.equal((await pg.query("select preference_value from normalized_shadow.legacy_preference_evidence where preference_key='last_customer_import_backup'")).rows[0].preference_value, '{"ok":true}')
    assert.deepEqual(Buffer.from((await pg.query('select pdf_data from normalized_shadow.vehicle_insurance_documents')).rows[0].pdf_data), pdf)
    assert.deepEqual(Buffer.from((await pg.query('select photo_data from normalized_shadow.vehicle_control_photos')).rows[0].photo_data), photo)
    assert.deepEqual(Buffer.from((await pg.query('select photo_data from normalized_shadow.service_photos')).rows[0].photo_data), photo)
  } finally { await pg.close() }
})

test('audit login events bind serialized batches as text with postgres.js parameter inference', async () => {
  const pg = await database()
  try {
    const sql = { unsafe: async (statement, parameters = []) => {
      // postgres.js serializes parameters inferred as json/jsonb, including strings.
      const bound = parameters.map((value, index) => new RegExp(`\\$${index + 1}::jsonb\\b`).test(statement) ? JSON.stringify(value) : value)
      return (await pg.query(statement, bound)).rows
    } }
    const event = { id: '11111111-1111-4111-8111-111111111112', at: '2026-09-22T18:00:00.000Z', user: { id: 'e', name: 'Admin' }, action: 'Inició sesión', entity: 'Sesión', entityId: 'e', before: null, after: { replacedSessions: 0 } }
    await appendOperationalAudit(sql, [event])
    assert.deepEqual((await pg.query('select data from pignus_audit_log')).rows[0].data, event)
    assert.deepEqual((await pg.query('select original_payload from normalized_shadow.audit_events')).rows[0].original_payload, event)
  } finally { await pg.close() }
})

test('a specialized shadow failure rolls back its legacy counterpart', async () => {
  const pg = await database()
  try {
    await pg.exec('begin')
    await assert.rejects(upsertVehicleControlPhoto(pg, { recordId: 'missing', vehicleId: 'v', mimeType: 'image/jpeg', data: Buffer.from([1]), createdAt: new Date().toISOString() }))
    await pg.exec('rollback')
    assert.equal((await pg.query('select count(*)::int as count from pignus_vehicle_control_photos')).rows[0].count, 0)
  } finally { await pg.close() }
})

test('la auditoría del servicio guarda los avisos de hoy y respeta la pausa de Flota', async () => {
  const pg = await database()
  try {
    await pg.exec(`create role anon; create role authenticated;
      create table pignus_agendas (id text primary key, data jsonb);
      insert into pignus_agendas values ('current', '{"weekly":{"_vehicleControls":{"paused":true}}}')`)
    const at = '2026-09-11T18:00:00Z'
    const job = { ...fixture().history[0], status: 'Pendiente', vehicleControl: false }
    const create = (id, after) => ({ id, at, action: 'Creó', entity: 'Servicio / historial', entityId: after.id, before: null, after })
    const service = create('33333333-3333-4333-8333-333333333331', job)
    const control = create('33333333-3333-4333-8333-333333333332', { ...job, id: 'control', vehicleControl: true })
    const future = create('33333333-3333-4333-8333-333333333333', { ...job, id: 'future', date: '2026-09-12' })
    const inbox = () => require('../api/_lib/technician-agenda-notices.cjs').readAgendaNotices(pg, 'sql', 'e', new Date(at))
    await pg.exec('begin')
    await appendOperationalAudit(pg, [service, control, future])
    assert.equal((await inbox()).notifications.length, 1)
    await pg.exec('rollback')
    assert.deepEqual((await inbox()).notifications, [])
    await pg.exec("update pignus_agendas set data = '{}'::jsonb")
    await pg.exec('begin')
    await appendOperationalAudit(pg, [service, control, future])
    await pg.exec('commit')
    assert.equal((await inbox()).notifications.length, 2)
  } finally { await pg.close() }
})

for (const shadowPrepared of [false, true]) test(`audit batches keep exact payloads, retention and replay safety (prepared=${shadowPrepared})`, async () => {
  const pg = await database()
  try {
    const statements = []
    const sql = { query: (statement, params) => { statements.push(statement); return pg.query(statement, params) } }
    const events = Array.from({ length: 120 }, (_, i) => ({
      id: `11111111-1111-4111-8111-${String(i).padStart(12, '0')}`,
      at: new Date(Date.UTC(2026, 8, 22, 0, 0, i)).toISOString(),
      user: { id: 'e', name: 'Admin' }, action: 'Modificó', entity: 'Servicio', entityId: String(i),
      before: null, after: { detail: 'Texto con comillas: \"prueba\"' }
    }))
    await appendOperationalAudit(sql, events, { shadowPrepared })
    assert.equal(statements.length, shadowPrepared ? 2 : 6, 'known schema batches both inserts and both trims')
    const legacy = (await pg.query('select data from pignus_audit_log order by occurred_at')).rows.map(row => row.data)
    const shadow = (await pg.query('select original_payload from normalized_shadow.audit_events order by occurred_at')).rows.map(row => row.original_payload)
    assert.deepEqual(legacy, events.slice(-100))
    assert.deepEqual(shadow, legacy)
    statements.length = 0
    await appendOperationalAudit(sql, events, { shadowPrepared })
    assert.equal(statements.length, shadowPrepared ? 2 : 6)
    assert.equal((await pg.query('select count(*)::int as n from pignus_audit_log')).rows[0].n, 100)
    statements.length = 0
    await appendOperationalAudit(sql, [], { shadowPrepared })
    assert.equal(statements.length, 0)
    const duplicate = { ...events.at(-1), after: { updated: true } }
    await appendOperationalAudit(sql, [events.at(-1), duplicate], { shadowPrepared })
    assert.deepEqual((await pg.query('select original_payload from normalized_shadow.audit_events order by occurred_at desc limit 1')).rows[0].original_payload, duplicate)
    assert.deepEqual((await pg.query('select data from pignus_audit_log order by occurred_at desc limit 1')).rows[0].data, events.at(-1))
  } finally { await pg.close() }
})

for (const shadowPrepared of [false, true]) test(`audit batch failure rolls back all events (prepared=${shadowPrepared})`, async () => {
  const pg = await database()
  try {
    await pg.exec("alter table normalized_shadow.audit_events add constraint reject_test_action check (action <> 'reject')")
    const event = { id: '22222222-2222-4222-8222-222222222222', at: '2026-09-22T12:00:00Z', action: 'reject', entity: 'Servicio' }
    await pg.exec('begin')
    await assert.rejects(appendOperationalAudit(pg, [event], { shadowPrepared }))
    await pg.exec('rollback')
    assert.equal((await pg.query('select count(*)::int as n from pignus_audit_log')).rows[0].n, 0)
    assert.equal((await pg.query('select count(*)::int as n from normalized_shadow.audit_events')).rows[0].n, 0)
  } finally { await pg.close() }
})
