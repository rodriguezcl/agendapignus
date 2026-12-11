const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { buildShadowCandidate, insertShadowCandidate } = require('../api/_lib/normalization-rehearsal.cjs')
const { prepareNormalizedStateWrite, readNormalizedState, synchronizeNormalizedState } = require('../api/_lib/normalized-state-repository.cjs')

function fixture() {
  return { revision: 1, roles: [{ id: 'r', name: 'Rol', permissions: { agenda: true } }], employees: [{ id: 'e', roleId: 'r', name: 'Técnico', passwordHash: 'SECRET' }],
    customers: [{ customerId: 'c', account: 'CLI-1', name: 'Cliente', excludeFromSubscriberCount: true, fields: { Campo: 'Valor' } }], services: [{ id: 's', code: 'service', name: 'Servicio', estimatedMinutes: 60 }], vehicles: [], reviews: [],
    history: [{ id: 'h', sourceTaskId: 't', date: '2026-09-09', time: '09:00', scheduledTime: '09:00', estimatedMinutes: 60, estimatedMinutesCustomized: false,
      followup: { id: 'followup:h', type: 'Cotizar adicional', description: 'Solicitar presupuesto', status: 'Pendiente', version: 1, events: [{ action: 'Creó la solicitud', byId: 'e', note: 'Solicitar presupuesto' }] }, status: 'Pendiente', customerId: 'c', serviceId: 's', teamId: 'team', technicianIds: ['e'], technicians: ['Técnico'], client: 'Cliente', service: 'Servicio', detail: 'Antes', address: '', phone: '', team: 'Equipo 1' }],
    agenda: { date: '2026-09-09', teams: [], weekly: { '': { legacy: true }, '2026-09-09': { teams: [] } } }, preferences: { theme: 'light' } }
}

const safeState = state => ({ ...state, employees: state.employees.map(({ password, passwordHash, ...employee }) => employee) })

test('service removal shifts history positions without resending surviving reports and preserves concurrent edits in the same save', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    const current = fixture()
    const { followup, ...base } = current.history[0]
    current.history = ['a', 'b', 'c', 'd', 'e'].map(id => ({ ...base, id, sourceTaskId: 'task-' + id, detail: 'Report ' + id }))
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    await insertShadowCandidate(pg, buildShadowCandidate(current))
    const next = { ...current, revision: 2, history: current.history.filter(job => job.id !== 'b')
      .map(job => job.id === 'd' ? { ...job, detail: 'Updated report' } : job) }
    const prepared = prepareNormalizedStateWrite(current, next)
    const evidence = prepared.changes.find(entry => entry.table === 'history_evidence')
    assert.deepEqual(evidence.changed.map(row => row.job_id), ['d'])
    assert.equal(evidence.shift, 1)
    await synchronizeNormalizedState(pg, current, next)
    assert.deepEqual((await readNormalizedState(pg)).history, next.history)
    const positions = await pg.query('select job_id,source_position from normalized_shadow.history_evidence order by source_position')
    assert.deepEqual(positions.rows.map(row => [row.job_id, row.source_position]), [['a', 0], ['c', 1], ['d', 2], ['e', 3]])

    const reordered = { ...next, revision: 3, history: [next.history[3], next.history[0], next.history[2]] }
    assert.equal(prepareNormalizedStateWrite(next, reordered).changes.find(entry => entry.table === 'history_evidence').shift, undefined)
    await synchronizeNormalizedState(pg, next, reordered)
    assert.deepEqual((await readNormalizedState(pg)).history, reordered.history)
  } finally { await pg.close() }
})

async function applyAndVerify(pg, previous, mutate) {
  const next = structuredClone(previous)
  next.revision = previous.revision + 1
  mutate(next)
  await synchronizeNormalizedState(pg, previous, next)
  assert.deepEqual(await readNormalizedState(pg), safeState(next))
  return next
}

test('prepared projections preserve fingerprints and isolate mutable callers and credentials', () => {
  const previous = fixture(), next = structuredClone(previous)
  next.revision++
  next.history[0].servicePreparation = { materialsReady: true }
  const first = prepareNormalizedStateWrite(previous, next)
  assert.deepEqual(first.previous, buildShadowCandidate(previous))
  assert.deepEqual(first.next, buildShadowCandidate(next))
  first.next.tables.history_evidence[0].original_payload.detail = 'Must not enter another projection'
  first.next.analysis.summary.history = 9000
  next.employees[0].passwordHash = 'CHANGED_CREDENTIAL'
  const after = { ...next, revision: next.revision + 1 }
  const second = prepareNormalizedStateWrite(next, after)
  assert.deepEqual(second.previous, buildShadowCandidate(next))
  assert.ok(!JSON.stringify(second).includes('CHANGED_CREDENTIAL'))
  next.history[0].detail = 'In-place operational change'
  const third = prepareNormalizedStateWrite(next, { ...next, revision: next.revision + 1 })
  assert.deepEqual(third.previous, buildShadowCandidate(next), 'same object with changed contents must produce a fresh candidate')
  assert.notEqual(third.previous.analysis.sourceFingerprint, second.previous.analysis.sourceFingerprint)
})

test('a consecutive write reuses only the projection of the exact earlier snapshot', () => {
  const initial = fixture()
  const saved = { ...initial, revision: 2 }
  const previousCandidate = prepareNormalizedStateWrite(initial, saved).next
  const next = { ...saved, revision: 3 }
  assert.equal(prepareNormalizedStateWrite(saved, next, previousCandidate).previous, previousCandidate)
  const otherSession = structuredClone(saved)
  otherSession.history[0].detail = 'Otro servicio editado'
  assert.deepEqual(prepareNormalizedStateWrite(otherSession, next, previousCandidate).previous, buildShadowCandidate(otherSession))
})

test('planning writes avoid credential rereads only for an unchanged observed credential snapshot', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    await insertShadowCandidate(pg, buildShadowCandidate(fixture()))
    await pg.query("insert into normalized_shadow.employee_credentials (employee_id, password_hash) values ('e', 'INITIAL')")
    const current = await readNormalizedState(pg, { includeCredentials: true })
    const next = { ...current, revision: current.revision + 1, employees: current.employees.map(employee => ({ ...employee })), history: current.history.map(row => ({ ...row, servicePreparation: { materialsReady: true } })) }
    // A concurrent password change must survive a planning-only write.
    await pg.query("update normalized_shadow.employee_credentials set password_hash = 'CONCURRENT'")
    const statements = []
    const sql = {
      exec: statement => pg.exec(statement),
      query: (statement, parameters) => { statements.push(statement); return pg.query(statement, parameters) }
    }
    await synchronizeNormalizedState(sql, current, next)
    assert.ok(!statements.some(statement => /employee_credentials/.test(statement)), 'no credential SQL for untouched employees')
    assert.equal((await readNormalizedState(pg, { includeCredentials: true })).employees[0].passwordHash, 'CONCURRENT')
    assert.deepEqual((await readNormalizedState(pg)).history, next.history)

    const updated = await readNormalizedState(pg, { includeCredentials: true })
    updated.employees[0].passwordHash = 'INTENTIONAL_CHANGE'
    statements.length = 0
    await synchronizeNormalizedState(sql, updated, { ...updated, revision: updated.revision + 1 })
    assert.ok(statements.some(statement => /select employee_id, password_hash/.test(statement)), 'in-place changes cannot bypass credential synchronization')
    assert.equal((await readNormalizedState(pg, { includeCredentials: true })).employees[0].passwordHash, 'INTENTIONAL_CHANGE')
  } finally { await pg.close() }
})

test('normalized repository projects the application state and synchronizes only a changed record', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const previous = fixture()
    await insertShadowCandidate(pg, buildShadowCandidate(previous))
    const projected = await readNormalizedState(pg)
    assert.deepEqual(projected, { ...previous, employees: previous.employees.map(({ passwordHash, ...employee }) => employee) })
    const next = structuredClone(previous)
    next.revision = 2
    next.history[0].detail = 'Después'
    const result = await synchronizeNormalizedState(pg, previous, next)
    assert.equal(result.idempotent, false)
    assert.equal((await readNormalizedState(pg)).history[0].detail, 'Después')
    assert.equal((await pg.query("select version from normalized_shadow.jobs where id = 'h'")).rows[0].version, 2)
    assert.equal((await synchronizeNormalizedState(pg, previous, next)).idempotent, true)
  } finally { await pg.close() }
})

test('normalized repository preserves alarm zones, drafts and SoftGuard acknowledgement through unrelated writes', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  const { reportZones } = require('../api/_lib/alarm-zones.cjs')
  const technician = { id: 'e', name: 'Técnico' }
  const zone3 = { number: 3, name: 'Patio', attribute: 'Instantánea', sensor: 'PIR cableado', sensorOther: '' }
  const zone1 = { number: 1, name: 'Acceso', attribute: 'Demorada', sensor: 'Magnético cableado', sensorOther: '' }
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const previous = fixture()
    previous.services[0].name = 'Instalación de alarma'
    previous.history[0].service = previous.services[0].name
    await insertShadowCandidate(pg, buildShadowCandidate(previous))
    const advance = await applyAndVerify(pg, previous, state => {
      const record = state.history[0]
      Object.assign(record, reportZones(record, 'Avance registrado', [zone3], technician, '2026-10-25T16:00:00Z'))
    })
    const draft = (await readNormalizedState(pg)).history[0].alarmZones
    assert.deepEqual(draft.zones, [zone3])
    assert.equal(draft.complete, false)
    const finished = await applyAndVerify(pg, advance, state => {
      const record = state.history[0]
      Object.assign(record, reportZones(record, 'Completado', [zone1, ...draft.zones], technician, '2026-10-26T16:00:00Z'))
      record.status = 'Completado'
    })
    assert.equal(finished.history[0].alarmZones.complete, true)
    assert.deepEqual(finished.history[0].alarmZones.zones, [zone1, zone3])
    const acknowledged = await applyAndVerify(pg, finished, state => {
      state.history[0].alarmZones.softguard = { completedAt: '2026-10-26T17:00:00Z', completedById: 'admin', completedByName: 'Administración' }
    })
    await applyAndVerify(pg, acknowledged, state => { state.customers[0].name = 'Cliente actualizado' })
  } finally { await pg.close() }
})

test('crea y elimina las credenciales después de resolver la clave foránea del empleado', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const previous = fixture()
    await insertShadowCandidate(pg, buildShadowCandidate(previous))
    const withSupervisor = structuredClone(previous)
    withSupervisor.revision = 2
    withSupervisor.roles.push({ id: 'supervisor-role', code: 'supervisor', name: 'Supervisor', permissions: { history: true } })
    withSupervisor.employees.push({ id: 'supervisor-employee', roleId: 'supervisor-role', role: 'Supervisor', name: 'Yeiko Marcano', email: 'yeiko@example.com', status: 'Activo', passwordHash: 'SUPERVISOR_HASH' })

    await synchronizeNormalizedState(pg, previous, withSupervisor)

    assert.equal((await pg.query("select count(*)::int as count from normalized_shadow.employees where id = 'supervisor-employee'")).rows[0].count, 1)
    assert.equal((await pg.query("select password_hash from normalized_shadow.employee_credentials where employee_id = 'supervisor-employee'")).rows[0].password_hash, 'SUPERVISOR_HASH')

    const withoutSupervisor = structuredClone(withSupervisor)
    withoutSupervisor.revision = 3
    withoutSupervisor.employees = withoutSupervisor.employees.filter(employee => employee.id !== 'supervisor-employee')
    withoutSupervisor.roles = withoutSupervisor.roles.filter(role => role.id !== 'supervisor-role')
    await synchronizeNormalizedState(pg, withSupervisor, withoutSupervisor)

    assert.equal((await pg.query("select count(*)::int as count from normalized_shadow.employee_credentials where employee_id = 'supervisor-employee'")).rows[0].count, 0)
    assert.equal((await pg.query("select count(*)::int as count from normalized_shadow.employees where id = 'supervisor-employee'")).rows[0].count, 0)
  } finally { await pg.close() }
})

test('normalized writes fail closed when the imported fingerprint is not the expected base', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const previous = fixture(), next = structuredClone(previous)
    await insertShadowCandidate(pg, buildShadowCandidate(previous))
    await pg.query("update normalized_shadow.import_batch set source_fingerprint = 'different'")
    next.revision = 2
    await assert.rejects(synchronizeNormalizedState(pg, previous, next), { code: 'NORMALIZED_WRITE_CONFLICT' })
    assert.equal((await readNormalizedState(pg)).history[0].detail, 'Antes')
  } finally { await pg.close() }
})

test('reordena equipos planificados y mensuales sin colisionar posiciones transitorias', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const previous = fixture()
    previous.agenda.weekly['2026-09-14'] = { teams: [
      { teamId: 'team-a', memberIds: ['e'], tasks: [] },
      { teamId: 'team-b', memberIds: [], tasks: [] }
    ] }
    previous.agenda.weekly._monthlyTeams = { '2026-09': { teams: [
      { teamId: 'team-a', memberIds: ['e'] },
      { teamId: 'team-b', memberIds: [] }
    ] } }
    await insertShadowCandidate(pg, buildShadowCandidate(previous))
    const next = structuredClone(previous)
    next.revision = 2
    next.agenda.weekly['2026-09-14'].teams.reverse()
    next.agenda.weekly._monthlyTeams['2026-09'].teams.reverse()

    await synchronizeNormalizedState(pg, previous, next)

    assert.deepEqual((await pg.query("select team_key from normalized_shadow.planned_teams where scope = 'weekly' and work_date = '2026-09-14' order by position")).rows.map(row => row.team_key), ['team-b', 'team-a'])
    assert.deepEqual((await pg.query("select team_key from normalized_shadow.monthly_teams where period = '2026-09' order by position")).rows.map(row => row.team_key), ['team-b', 'team-a'])
  } finally { await pg.close() }
})

test('elimina un equipo intermedio con espacios disponibles sin colisionar los espacios del equipo siguiente', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const previous = fixture(), day = '2026-09-25'
    previous.agenda.weekly[day] = { teams: Array.from({ length: 5 }, (_, index) => ({
      teamId: `team-${index + 1}`,
      label: `Equipo ${index + 1}`,
      memberIds: [],
      tasks: [{ taskId: `available-${index + 1}`, time: '' }]
    })) }
    await insertShadowCandidate(pg, buildShadowCandidate(previous))
    const next = structuredClone(previous)
    next.revision = 2
    next.agenda.weekly[day].teams.splice(3, 1)
    next.agenda.weekly[day].teams[3].label = 'Equipo 4'

    await synchronizeNormalizedState(pg, previous, next)

    assert.deepEqual((await pg.query("select team_key from normalized_shadow.planned_teams where scope = 'weekly' and work_date = $1 order by position", [day])).rows.map(row => row.team_key), ['team-1', 'team-2', 'team-3', 'team-5'])
    assert.deepEqual((await pg.query("select team_key from normalized_shadow.planned_slots where scope = 'weekly' and work_date = $1 order by position, team_key", [day])).rows.map(row => row.team_key), ['team-1', 'team-2', 'team-3', 'team-5'])
    assert.deepEqual(await readNormalizedState(pg), safeState(next))
  } finally { await pg.close() }
})

test('transfiere la identidad de tarea cuando cambia el id histórico sin colisión transitoria', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const previous = fixture()
    await insertShadowCandidate(pg, buildShadowCandidate(previous))
    const next = structuredClone(previous)
    next.revision = 2
    next.history[0].id = 'h-corregido'
    next.history[0].client = 'CLI-1 Cliente corregido'

    await synchronizeNormalizedState(pg, previous, next)

    const jobs = (await pg.query('select id, source_task_id from normalized_shadow.jobs order by id')).rows
    assert.deepEqual(jobs, [{ id: 'h-corregido', source_task_id: 't' }])
    assert.deepEqual((await readNormalizedState(pg)).history, next.history)
  } finally { await pg.close() }
})

test('normalized writes create and remove one job without changing its siblings', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const previous = fixture(), original = previous.history[0]
    const slot = record => ({ taskId: record.sourceTaskId, historyId: record.id, time: record.time, serviceId: record.serviceId })
    previous.agenda.weekly[original.date].teams = [{ teamId: original.teamId, memberIds: ['e'], tasks: [slot(original)] }]
    await insertShadowCandidate(pg, buildShadowCandidate(previous))
    const withSecondJob = structuredClone(previous)
    withSecondJob.revision = 2
    withSecondJob.history.push({ ...structuredClone(original), id: 'h2', sourceTaskId: 't2', time: '08:00', scheduledTime: '08:00', detail: 'Segundo' })
    const record = withSecondJob.history[1]
    withSecondJob.agenda.weekly[record.date].teams[0].tasks.unshift(slot(record))
    const statements = []
    const traced = { exec: command => pg.exec(command), query: (command, params) => {
      statements.push(command)
      return pg.query(command, params)
    } }
    await pg.exec("alter table normalized_shadow.history_evidence add constraint reject_new_history check (job_id <> 'h2')")
    await assert.rejects(synchronizeNormalizedState(traced, previous, withSecondJob), { code: '23514' })
    const rolledBack = await readNormalizedState(pg)
    assert.equal(rolledBack.revision, previous.revision)
    assert.deepEqual(rolledBack.agenda, previous.agenda)
    assert.equal((await pg.query("select count(*)::int as n from normalized_shadow.jobs where id='h2'")).rows[0].n, 0)
    await pg.exec('alter table normalized_shadow.history_evidence drop constraint reject_new_history')
    statements.length = 0
    await synchronizeNormalizedState(traced, previous, withSecondJob)
    const serviceWrites = statements.filter(command => /insert into normalized_shadow\.(jobs|service_assignments|planned_slots|history_evidence)\b/.test(command))
    assert.equal(serviceWrites.length, 1)
    for (const table of ['jobs', 'service_assignments', 'planned_slots', 'history_evidence']) {
      assert.ok(serviceWrites[0].includes(`insert into normalized_shadow.${table} `), table)
    }
    assert.deepEqual((await readNormalizedState(pg)).agenda, withSecondJob.agenda)
    assert.deepEqual((await readNormalizedState(pg)).history.map(item => item.id), ['h', 'h2'])
    assert.equal((await pg.query("select count(*)::int as count from normalized_shadow.service_assignments where job_id = 'h2'")).rows[0].count, 1)

    const removedAgain = structuredClone(withSecondJob)
    removedAgain.revision = 3
    removedAgain.history = removedAgain.history.filter(item => item.id !== 'h2')
    removedAgain.agenda.weekly[record.date].teams[0].tasks.shift()
    await synchronizeNormalizedState(pg, withSecondJob, removedAgain)
    assert.deepEqual((await readNormalizedState(pg)).history.map(item => item.id), ['h'])
    assert.equal((await pg.query("select count(*)::int as count from normalized_shadow.jobs where id = 'h2'")).rows[0].count, 0)
  } finally { await pg.close() }
})

test('normalized synchronization rolls back every prior statement when a constraint fails', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const previous = fixture(), invalid = structuredClone(previous)
    await insertShadowCandidate(pg, buildShadowCandidate(previous))
    invalid.revision = 2
    invalid.roles[0].name = 'Nombre que debe revertirse'
    invalid.employees[0].email = 'duplicado@example.com'
    invalid.employees.push({ id: 'e2', roleId: 'r', name: 'Otro técnico', email: 'duplicado@example.com' })
    await assert.rejects(synchronizeNormalizedState(pg, previous, invalid))
    assert.equal((await pg.query("select name from normalized_shadow.roles where id = 'r'")).rows[0].name, 'Rol')
    assert.equal((await pg.query('select count(*)::int as count from normalized_shadow.employees')).rows[0].count, 1)
    assert.equal((await readNormalizedState(pg)).revision, 1)
  } finally { await pg.close() }
})

test('a stale concurrent normalized write cannot overwrite the first committed change', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    const base = fixture(), first = structuredClone(base), stale = structuredClone(base)
    await insertShadowCandidate(pg, buildShadowCandidate(base))
    first.revision = 2
    first.history[0].detail = 'Primera sesión'
    stale.revision = 2
    stale.history[0].detail = 'Segunda sesión desactualizada'
    await synchronizeNormalizedState(pg, base, first)
    await assert.rejects(synchronizeNormalizedState(pg, base, stale), { code: 'NORMALIZED_WRITE_CONFLICT' })
    const persisted = await readNormalizedState(pg)
    assert.equal(persisted.revision, 2)
    assert.equal(persisted.history[0].detail, 'Primera sesión')
  } finally { await pg.close() }
})

test('the isolated repository preserves the complete operational mutation sequence', async () => {
  const { PGlite } = await import('@electric-sql/pglite'), pg = await PGlite.create()
  try {
    await pg.exec(fs.readFileSync(path.join(__dirname, '../supabase/proposals/normalized-shadow-v1.sql'), 'utf8'))
    let current = fixture()
    await insertShadowCandidate(pg, buildShadowCandidate(current))

    current = await applyAndVerify(pg, current, state => state.history.push({ ...structuredClone(state.history[0]), id: 'h2', sourceTaskId: 't2', time: '11:00', scheduledTime: '11:00', detail: 'Alta' }))
    current = await applyAndVerify(pg, current, state => { state.history[0].detail = 'Edición puntual' })
    current = await applyAndVerify(pg, current, state => Object.assign(state.history[0], { date: '2026-09-10', scheduledTime: '13:00', time: '13:00', teamId: 'team-2', team: 'Equipo 2' }))
    current = await applyAndVerify(pg, current, state => Object.assign(state.history[0], { status: 'Completado', completedAt: '2026-09-10T14:00:00.000Z' }))
    current = await applyAndVerify(pg, current, state => { state.history = state.history.filter(record => record.id !== 'h2') })
    current = await applyAndVerify(pg, current, state => state.customers.push({ customerId: 'c2', account: 'CLI-2', name: 'Importado', fields: { Localidad: 'Córdoba' } }))
    current = await applyAndVerify(pg, current, state => { state.agenda.weekly._monthlyTeams = { '2026-10': { defaultTimes: ['08:30', '13:00'], teams: [{ teamId: 'monthly-1', memberIds: ['e'], label: 'Equipo 1' }] } } })
    current = await applyAndVerify(pg, current, state => {
      state.services.push({ id: 's2', code: 'temporary', name: 'Servicio temporal', estimatedMinutes: 30 })
      state.vehicles.push({ id: 'v', plate: 'AA000AA', brand: 'Renault', model: 'Kangoo', mileage: 1000 })
    })
    current = await applyAndVerify(pg, current, state => state.history.push({ id: 'vc', sourceTaskId: 't-vc', date: '2026-09-11', time: '16:00', estimatedMinutes: 15,
      status: 'Pendiente', serviceId: 's', teamId: 'vehicle-team', technicianIds: ['e'], vehicleControl: true, vehicleId: 'v', vehicleControlScheduledFriday: '2026-09-11', detail: 'Control' }))
    current = await applyAndVerify(pg, current, state => {
      state.vehicles[0].mileage = 1100
      Object.assign(state.history.find(record => record.id === 'vc'), { status: 'Completado', completedAt: '2026-09-11T16:15:00.000Z', vehicleMileage: 1100, technicalStatus: 'Completado' })
    })
    current = await applyAndVerify(pg, current, state => {
      state.history = state.history.filter(record => record.id !== 'vc')
      state.vehicles = []
      state.services = state.services.filter(service => service.id !== 's2')
      state.customers = state.customers.filter(customer => customer.customerId !== 'c2')
    })
    current = await applyAndVerify(pg, current, state => {
      state.reviews.push({ id: 'review-1', score: 5, comment: 'Conforme' })
      state.agenda.weekly['2026-09-14'] = { teams: [{ teamId: 'plan-team', memberIds: ['e'], label: 'Equipo 1', tasks: [{ id: 'slot-1', time: '08:30', status: 'Disponible' }] }] }
    })

    assert.equal((await pg.query("select version from normalized_shadow.jobs where id = 'h'")).rows[0].version, 4)
    assert.equal((await pg.query("select count(*)::int as count from normalized_shadow.customers where id = 'c2'")).rows[0].count, 0)
    assert.equal((await pg.query("select count(*)::int as count from normalized_shadow.jobs where id = 'vc'")).rows[0].count, 0)
    assert.equal((await pg.query("select count(*)::int as count from normalized_shadow.monthly_teams where period = '2026-10'")).rows[0].count, 1)
    assert.equal((await pg.query("select count(*)::int as count from normalized_shadow.planned_slots where id is not null")).rows[0].count, 1)
    assert.equal(current.revision, 13)
  } finally { await pg.close() }
})
