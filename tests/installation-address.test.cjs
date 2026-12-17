const test = require('node:test')
const assert = require('node:assert/strict')
const { createAddressResolver } = require('../shared/installation-address.cjs')
const { normalizeHistoryCompletionTimes } = require('../api/_lib/service-completion.cjs')
const { readApplicationExportState } = require('../api/_lib/export-state.cjs')
const { installationReportTable } = require('../api/_lib/subscription-report.cjs')
const customer = { customerId: 'a', account: 'PIG-7105', address: 'Calle Final 123' }
const service = { id: 'abc', service: 'Instalación de alarma', date: '2024-01-01', status: 'Completado',
  clientAccount: customer.account, customerId: 'a', address: '-', reservationOriginal: { address: 'Provisoria 12' } }

test('una reserva vinculada recupera la dirección real sin modificar el servicio ni el original', () => {
  const resolve = createAddressResolver([customer])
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
  const resolve = createAddressResolver([customer])
  assert.equal(resolve({ ...service, customerId: 'another' }).address, '')
  assert.equal(resolve({ ...service, clientAccount: 'PIG-7106' }).address, '')
  assert.equal(resolve({ ...service, subscriberReservation: true }).address, '-')
  assert.equal(createAddressResolver([customer, { ...customer, customerId: 'b' }])({ ...service, customerId: '' }).address, '')
  assert.equal(createAddressResolver([])({ ...service, address: 'Provisoria 12' }).address, '')
})

test('el domicilio recuperado al cierre sobrevive una mudanza y cambios comerciales, y se renueva si se reabre', () => {
  const close = (record, previous, account) => normalizeHistoryCompletionTimes([record], [previous], '2025-01-01T15:00:00Z', { customers: [account] })[0]
  const pending = { ...service, status: 'Pendiente' }
  const completed = close({ ...service, installationAddressAtCompletion: 'Alterada' }, pending, customer)
  const moved = { ...customer, address: 'Otra calle 33' }
  const edited = close({ ...completed, saleAgentId: '5', installationAddressAtCompletion: 'Alterada' }, completed, moved)
  assert.equal(createAddressResolver([moved])(edited).address, customer.address)
  assert.equal(edited.address, '-')
  assert.equal(close(service, { ...service, subscriberReservation: true }, customer).installationAddressAtCompletion, customer.address)
  const reopened = close({ ...edited, status: 'Pendiente' }, edited, moved)
  assert.equal(reopened.installationAddressAtCompletion, undefined)
  assert.equal(close(service, reopened, moved).installationAddressAtCompletion, moved.address)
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
    await pg.query('insert into pignus_customers values ($1),($2)', [JSON.stringify({ ...customer, phone: 'privado' }), JSON.stringify({ customerId: 'b', account: 'PIG-9999' })])
    await pg.query('insert into normalized_shadow.history_evidence values (1,$1)', [JSON.stringify({ ...service, customerId: null })])
    const other = { ...customer, address: 'Calle Normalizada 30' }
    await pg.query("insert into normalized_shadow.source_record_evidence values ('customers',1,$1)", [JSON.stringify(other)])
    const read = mode => readApplicationExportState(pg, { month: '2024-01', environment: { PIGNUS_STORAGE_MODE: mode }, recoverAddresses: true })
    assert.deepEqual((await read('legacy')).customers, [customer])
    assert.deepEqual((await read('persistent')).customers, [other])
    await pg.exec("update normalized_shadow.storage_control set active_model='legacy'")
    assert.deepEqual((await read('persistent')).customers, [customer])
  } finally {
    await pg.close()
  }
})
