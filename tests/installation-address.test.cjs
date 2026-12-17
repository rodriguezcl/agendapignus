const test = require('node:test')
const assert = require('node:assert/strict')
const { createContactResolver } = require('../shared/installation-address.cjs')
const { normalizeHistoryCompletionTimes } = require('../api/_lib/service-completion.cjs')
const { readApplicationExportState } = require('../api/_lib/export-state.cjs')
const { installationReportTable } = require('../api/_lib/subscription-report.cjs')
const customer = { customerId: 'a', account: 'PIG-7105', address: 'Calle Final 123' }
const service = { id: 'abc', service: 'Instalación de alarma', date: '2024-01-01', status: 'Completado',
  clientAccount: customer.account, customerId: 'a', address: '-', reservationOriginal: { address: 'Provisoria 12' } }

test('una reserva vinculada recupera la dirección real sin modificar el servicio ni el original', () => {
  const resolve = createContactResolver([customer])
  for (const address of ['-', '—', '', '-, Córdoba - B° Centro', ' PROVISORIA  12 ']) {
    const original = Object.freeze({ ...service, address })
    const row = resolve(original)
    assert.equal(row.address, customer.address)
    assert.equal(row.reservationOriginal.address, 'Provisoria 12')
    assert.equal(installationReportTable([row], { includeSubscription: false }).rows[0][2], customer.address)
  }
  const historical = { ...service, address: 'Lugar del trabajo 54' }
  assert.equal(resolve(historical), historical)
  assert.equal(resolve({ ...service, customerId: '', clientAccount: '', client: 'PIG-7105 CLIENTE' }).address, customer.address)
})

test('evita cruces de cuentas, reservas sin vincular y coincidencias ambiguas', () => {
  const resolve = createContactResolver([customer])
  assert.equal(resolve({ ...service, customerId: 'another' }).address, '')
  assert.equal(resolve({ ...service, clientAccount: 'PIG-7106' }).address, '')
  assert.equal(resolve({ ...service, subscriberReservation: true }).address, '-')
  assert.equal(createContactResolver([customer, { ...customer, customerId: 'b' }])({ ...service, customerId: '' }).address, '')
  assert.equal(createContactResolver([])({ ...service, address: 'Provisoria 12' }).address, '')
})

test('el domicilio recuperado al cierre sobrevive una mudanza y cambios comerciales, y se renueva si se reabre', () => {
  const close = (record, previous, account) => normalizeHistoryCompletionTimes([record], [previous], '2025-01-01T15:00:00Z', { customers: [account] })[0]
  const pending = { ...service, status: 'Pendiente' }
  const completed = close({ ...service, installationAddressAtCompletion: 'Alterada' }, pending, customer)
  const moved = { ...customer, address: 'Otra calle 33' }
  const edited = close({ ...completed, saleAgentId: '5', installationAddressAtCompletion: 'Alterada' }, completed, moved)
  assert.equal(createContactResolver([moved])(edited).address, customer.address)
  assert.equal(edited.address, '-')
  assert.equal(close(service, { ...service, subscriberReservation: true }, customer).installationAddressAtCompletion, customer.address)
  const reopened = close({ ...edited, status: 'Pendiente' }, edited, moved)
  assert.equal(reopened.installationAddressAtCompletion, undefined)
  assert.equal(close(service, reopened, moved).installationAddressAtCompletion, moved.address)
})

test('Contacto recupera faltantes de la cuenta PIG sin cambiar el teléfono original ni la dirección de cierre', () => {
  const account = { ...customer, phone: '+54 9 351 111 1111' }
  const resolve = createContactResolver([account])
  const base = { ...service, phone: '', installationAddressAtCompletion: 'Domicilio confirmado', reservationOriginal: { phone: '3515555555' } }
  for (const phone of [undefined, null, '-', ' — ', '', 'Sin teléfono', 'S/D', '000000']) {
    const original = Object.freeze({ ...base, phone })
    const row = resolve(original)
    assert.equal(row.phone, account.phone)
    assert.equal(row.reservationOriginal.phone, '3515555555')
    assert.equal(row.address, base.installationAddressAtCompletion)
    assert.equal(installationReportTable([row], { includeSubscription: false }).rows[0][3], account.phone)
  }
  assert.equal(resolve({ ...base, phone: '3515555555' }).phone, '3515555555')
  assert.equal(resolve({ ...base, phone: '3514567890' }).phone, '3514567890')
  assert.equal(resolve({ ...base, subscriberReservation: true, phone: '-' }).phone, '-')
  assert.equal(resolve({ ...base, customerId: 'otra' }).phone, '')
  assert.equal(resolve({ ...base, clientAccount: 'PIG-7106' }).phone, '')
  assert.equal(createContactResolver([account, { ...account, customerId: 'b' }])({ ...base, customerId: '' }).phone, '')
  const saved = resolve({ ...service, installationPhoneAtCompletion: '3517777777' })
  assert.equal(saved.phone, '3517777777')
  assert.equal(saved.address, customer.address)
})

test('el cierre registra el teléfono definitivo y sólo se renueva al reabrir y volver a completar', () => {
  const account = { ...customer, phone: '3511111111' }
  const later = { ...customer, phone: '3512222222' }
  const close = (record, previous, current) => normalizeHistoryCompletionTimes([record], [previous], '2025-01-01T15:00:00Z', { customers: [current] })[0]
  const base = { ...service, phone: '-', address: 'Calle final', reservationOriginal: { phone: '351-333-3333' } }
  const pending = { ...base, status: 'Pendiente' }
  const completed = close({ ...base, installationPhoneAtCompletion: '3510000000' }, pending, account)
  assert.equal(completed.installationPhoneAtCompletion, account.phone)
  assert.equal(completed.phone, '-')
  assert.equal(close({ ...base, phone: '3513333333' }, pending, account).installationPhoneAtCompletion, account.phone)
  assert.equal(close({ ...base, phone: '3514444444' }, pending, account).installationPhoneAtCompletion, '3514444444')
  assert.equal(close(base, { ...base, subscriberReservation: true }, account).installationPhoneAtCompletion, account.phone)
  assert.equal(close({ ...base, service: 'Service de alarma' }, pending, account).installationPhoneAtCompletion, undefined)
  const edited = close({ ...completed, saleAgentId: '5', installationPhoneAtCompletion: '3510000000' }, completed, later)
  assert.equal(createContactResolver([later])(edited).phone, account.phone)
  const reopened = close({ ...edited, status: 'Pendiente' }, edited, later)
  assert.equal(reopened.installationPhoneAtCompletion, undefined)
  assert.equal(close(base, reopened, later).installationPhoneAtCompletion, later.phone)
})

test('PostgreSQL obtiene sólo las direcciones del período y modelo seleccionados', async () => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  try {
    await pg.exec(`create table pignus_customers(data jsonb);
      create table pignus_services(id text, created_at int, data jsonb);
      create table pignus_work_history(id text, created_at int, data jsonb);
      create schema normalized_shadow;
      create table normalized_shadow.storage_control(id int, active_model text, active_revision int);
      create table normalized_shadow.import_batch(id int, source_revision int);
      create table normalized_shadow.source_record_evidence(collection text, source_position int, original_payload jsonb);
      create table normalized_shadow.history_evidence(source_position int, original_payload jsonb);
      insert into normalized_shadow.storage_control values (1,'normalized',1);
      insert into normalized_shadow.import_batch values (1,1);`)
    await pg.query('insert into pignus_work_history values ($1,1,$2)', [service.id, JSON.stringify(service)])
    await pg.query('insert into pignus_customers values ($1),($2)', [JSON.stringify({ ...customer, phone: '3511111111' }), JSON.stringify({ customerId: 'b', account: 'PIG-9999' })])
    await pg.query('insert into normalized_shadow.history_evidence values (1,$1)', [JSON.stringify({ ...service, customerId: null })])
    const other = { ...customer, address: 'Calle Normalizada 30' }
    await pg.query("insert into normalized_shadow.source_record_evidence values ('customers',1,$1)", [JSON.stringify({ ...other, phone: '3512222222' })])
    const read = mode => readApplicationExportState(pg, { month: '2024-01', environment: { PIGNUS_STORAGE_MODE: mode }, recoverAddresses: true })
    assert.deepEqual((await read('legacy')).customers, [customer])
    assert.deepEqual((await read('persistent')).customers, [other])
    const contacts = mode => readApplicationExportState(pg, { month: '2024-01', environment: { PIGNUS_STORAGE_MODE: mode }, recoverAddresses: true, includePhone: true })
    await pg.exec(`update normalized_shadow.history_evidence set original_payload = original_payload || '{"installationAddressAtCompletion":"Confirmada","phone":"-"}'::jsonb`)
    const normalized = await contacts('persistent')
    assert.deepEqual(normalized.customers, [{ ...other, phone: '3512222222' }])
    assert.equal(createContactResolver(normalized.customers)(normalized.history[0]).phone, '3512222222')
    assert.deepEqual((await contacts('legacy')).customers, [{ ...customer, phone: '3511111111' }])
    await pg.exec("update normalized_shadow.storage_control set active_model='legacy'")
    assert.deepEqual((await contacts('persistent')).customers, [{ ...customer, phone: '3511111111' }])
    assert.deepEqual((await read('persistent')).customers, [customer])
  } finally {
    await pg.close()
  }
})
