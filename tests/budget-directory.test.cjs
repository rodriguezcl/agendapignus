const test = require('node:test')
const assert = require('node:assert/strict')
const { readBudgetDirectory } = require('../api/_lib/budget-directory.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')

test('Presupuestos lee el padrón vigente con los campos necesarios y consulta una sola cuenta en el alta', async t => {
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  t.after(() => pg.close())
  const sql = pgliteAdapter(pg)
  const admin = { id: 'm', roleCode: 'administrator' }
  const load = options => readBudgetDirectory(sql, 'sql', admin, options, () => assert.fail('No debe reconstruir la agenda'))
  for (const table of ['roles', 'employees', 'customers', 'services']) await pg.exec(`CREATE TABLE pignus_${table}(data jsonb)`)
  const role = { id: 'r', code: 'administrator', name: 'Administración', permissions: {} }
  const employee = { id: 'm', roleId: 'r', firstName: 'Martin', lastName: 'French', status: 'Activo', passwordHash: 'private' }
  const customer = { customerId: 'c', name: 'Nombre anterior', account: 'CLI-0001', cctvService: true, phone: 'private' }
  const service = { id: 7, name: 'Instalación', status: 'Activo', description: 'private' }
  for (const [table, value] of [['roles', role], ['employees', employee], ['customers', customer], ['customers', { ...customer, customerId: 'd' }], ['services', service]]) {
    await pg.query(`INSERT INTO pignus_${table} VALUES($1)`, [value])
  }
  const legacy = await load({ customerId: 'c' })
  assert.equal(legacy.customers.length, 1)
  assert.equal(legacy.customers[0].name, 'Nombre anterior')
  assert.equal(legacy.customers[0].cctvService, true)
  assert.deepEqual(legacy.services, [{ id: 7, name: 'Instalación', status: 'Activo' }])
  assert.doesNotMatch(JSON.stringify(legacy), /private/)
  assert.equal((await load({ includeCustomers: false })).customers, undefined)

  await pg.exec(`CREATE SCHEMA normalized_shadow;
    CREATE TABLE normalized_shadow.import_batch(id integer,source_revision bigint);
    CREATE TABLE normalized_shadow.storage_control(id integer,active_model text,active_revision bigint);
    CREATE TABLE normalized_shadow.source_record_evidence(collection text,original_payload jsonb);
    INSERT INTO normalized_shadow.import_batch VALUES (1, 5);
    INSERT INTO normalized_shadow.storage_control VALUES (1,'normalized',5);`)
  for (const [collection, value] of [['roles', role], ['employees_without_credentials', employee], ['customers', { ...customer, name: 'Nombre vigente' }], ['service_types', { ...service, name: 'Instalación de cámaras' }]]) {
    await pg.query('INSERT INTO normalized_shadow.source_record_evidence VALUES($1,$2)', [collection, value])
  }
  const current = await load({ customerId: 'c' })
  assert.equal(current.customers[0].name, 'Nombre vigente')
  assert.equal(current.employees[0].firstName, 'Martin')
  assert.deepEqual(current.services, [{ id: 7, name: 'Instalación de cámaras', status: 'Activo' }])
  assert.doesNotMatch(JSON.stringify(current), /private/)
  await pg.exec('UPDATE normalized_shadow.storage_control SET active_revision=6')
  await assert.rejects(() => load({}), /revisión/i)
})
