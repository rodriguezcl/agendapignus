const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash, randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')
const { budgetRequest } = require('../api/_lib/budgets-http.cjs')
const { assigneeOptions, customerOptions } = require('../api/_lib/budget-access.cjs')
const { profiles, profileRole } = require('../api/_lib/business-role-profiles.cjs')
const { pgliteAdapter } = require('./helpers/pglite-adapter.cjs')

function employee(id, firstName, lastName, roleCode = 'agent', status = 'Activo') {
  return { id, firstName, lastName, name: `${firstName} ${lastName}`, roleCode, status }
}
const martin = employee('m-1', 'Martín', 'French', 'administrator')
const benjamin = employee('b-1', 'Benjamín', 'French', 'administrator')
const creator = { ...employee('u-1', 'Solicitante', 'Prueba'), permissions: { accounts: true } }
const colleague = employee('u-2', 'Agente', 'Prueba')
const otherAdmin = employee('a-1', 'Administración', 'Prueba', 'administrator')
const former = employee('m-2', 'Martin', 'French', 'agent', 'Inactivo')
const customer = { customerId: 'c-1', name: 'Cliente de prueba', account: 'CLI-0100', kind: 'client', status: 'Activo' }
const cameraInstallation = { id: 7, name: 'Instalación de cámaras', status: 'Activo' }
const state = {
  employees: [martin, benjamin, creator, colleague, otherAdmin, former], customers: [customer],
  services: [cameraInstallation, { id: 'obsolete', name: 'Servicio retirado', status: 'Inactivo' }, { id: 'alarm-extra', name: 'Adicional de alarma', status: 'Activo' }],
  history: [], agenda: { weekly: {} }
}
const pdf = Buffer.from('%PDF-1.4\nPresupuesto de prueba\n%%EOF\n')
const file = { name: 'presupuesto.pdf', mimeType: 'application/pdf', data: pdf.toString('base64') }
const ids = items => items.map(item => item.id).sort()
const expectStatus = (operation, ...statuses) => assert.rejects(operation, error => statuses.includes(error.statusCode))
const creation = (fields = {}) => ({
  commandId: randomUUID(), action: 'create', serviceId: '7', observations: 'Instalar dos cámaras en el ingreso.', assigneeIds: [martin.id, benjamin.id], ...fields
})

async function openStore(engine) {
  if (engine === 'sqlite') {
    const connection = new DatabaseSync(':memory:')
    connection.exec('PRAGMA foreign_keys=ON')
    return { connection, kind: 'db', close: () => connection.close() }
  }
  const { PGlite } = await import('@electric-sql/pglite')
  const pg = await PGlite.create()
  await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated;')
  const connection = pgliteAdapter(pg)
  connection.begin = callback => pg.transaction(tx => callback(pgliteAdapter(tx)))
  return { connection, kind: 'sql', close: () => pg.close() }
}

test('el buscador muestra al vendedor la misma identidad de cuenta permitida en Tickets y respeta una supervisión limitada a CCTV', () => {
  const sellerRole = profileRole(profiles.find(profile => profile.code === 'seller'))
  const seller = { id: 'v-1', roleCode: sellerRole.code, permissions: sellerRole.permissions }
  const supervisor = { id: 's-1', roleCode: 'supervisor', permissions: {
    __catalogV2: true, 'budgets.view': true, 'accounts.view': true, 'scope.customers.read.cctv': true
  } }
  const cctvCustomer = { ...customer, customerId: 'c-2', account: 'CLI-0101', cctvService: true }
  const inactive = { ...customer, customerId: 'c-3', softguardPresence: { status: 'inactive' } }
  const directory = { ...state, customers: [customer, cctvCustomer, inactive].map(row => ({
    ...row, email: 'contacto@example.test', monthlyFee: 90000, phone: '123'
  })) }
  const options = customerOptions(seller, directory)
  assert.deepEqual(options.map(row => row.customerId), ['c-1', 'c-2'])
  assert.deepEqual(options[0], { customerId: customer.customerId, name: customer.name, account: customer.account })
  assert.deepEqual(customerOptions(supervisor, directory).map(row => row.customerId), ['c-2'])
})

test('una revocación expresa en el rol quita al responsable de las nuevas solicitudes', () => {
  const enabled = { id: 'available', name: 'Habilitado', code: 'custom-enabled', permissions: { __catalogV2: true, 'budgets.view': true } }
  const denied = { id: 'unavailable', name: 'Sin presupuestos', code: 'custom-denied', permissions: { __catalogV2: true, 'accounts.view': true, 'budgets.view': false } }
  const directory = { ...state, roles: [enabled, denied], employees: [
    { ...martin, roleId: denied.id, canManageBudgets: true }, { ...benjamin, roleId: enabled.id, canManageBudgets: true }
  ] }
  assert.deepEqual(ids(assigneeOptions(directory)), [benjamin.id])
})

test('Administración habilita nuevos responsables y puede desmarcar a un responsable inicial', () => {
  const { assertBudgetEmployeeChange } = require('../api/_lib/budget-eligibility.cjs')
  const enabled = { ...colleague, canManageBudgets: true }
  const disabled = { ...martin, canManageBudgets: false }
  assert.doesNotThrow(() => assertBudgetEmployeeChange(colleague, enabled, otherAdmin))
  assert.doesNotThrow(() => assertBudgetEmployeeChange(martin, disabled, otherAdmin))
  assert.throws(() => assertBudgetEmployeeChange(colleague, enabled, creator), { statusCode: 403 })
  assert.throws(() => assertBudgetEmployeeChange(undefined, enabled, creator), { statusCode: 403 })
  assert.throws(() => assertBudgetEmployeeChange(enabled, { ...enabled, canManageBudgets: false }, creator), { statusCode: 403 })
  assert.deepEqual(new Set(ids(assigneeOptions({ employees: [disabled, benjamin, enabled, { ...former, canManageBudgets: true }] }))), new Set([enabled.id, benjamin.id]))
})

for (const engine of ['sqlite', 'postgres']) {
  test(`Presupuestos (${engine})`, async t => {
    const { connection, kind, close } = await openStore(engine)
    t.after(close)
    const call = (user, params = {}) => budgetRequest({ connection, kind, state, user, method: 'GET', route: '/budgets', ...params })
    const list = async user => (await call(user)).body
    const notices = async user => (await call(user, { route: '/budgets/pending' })).body
    const pending = async user => (await notices(user)).requests
    const seen = (user, id) => call(user, { method: 'POST', input: { action: 'markSeen', id } })
    const post = async (user, input) => (await call(user, { method: 'POST', input })).body.request
    const detail = async (user, id) => (await call(user, { query: { id } })).body.request
    const download = async (user, id) => (await call(user, { route: '/budgets/attachment', query: { id } })).file

    await t.test('ofrece los responsables activos y permite crear para un cliente sin cuenta', async () => {
      assert.deepEqual(ids((await list(creator)).assignees), [benjamin.id, martin.id])
      assert.deepEqual((await list(creator)).serviceTypes, [
        { id: 'alarm-extra', name: 'Adicional de alarma' }, { id: '7', name: 'Instalación de cámaras' }
      ])
      const input = creation({ assigneeIds: [martin.id] })
      const request = await post(creator, input)
      assert.equal(request.customer, null)
      assert.equal(request.status, 'pending')
      assert.equal(request.observations, input.observations)
      assert.deepEqual(request.serviceType, { id: '7', name: cameraInstallation.name })
      assert.equal(request.createdBy.id, creator.id)
      assert.ok(Number.isFinite(Date.parse(request.createdAt)))
      assert.deepEqual(ids(request.assignees), [martin.id])
      assert.equal((await post(creator, input)).id, request.id)
      await expectStatus(() => post(creator, { ...input, observations: 'Una solicitud diferente' }), 409)
      await expectStatus(() => post(creator, { ...input, serviceId: 'alarm-extra' }), 409)
      const changedCatalog = { ...state, services: [{ ...cameraInstallation, status: 'Inactivo', name: 'Nombre actualizado' }] }
      const { body: { requests } } = await call(creator, { state: changedCatalog })
      assert.deepEqual(requests[0].serviceType, request.serviceType)
      const { body: { request: retried } } = await call(creator, { method: 'POST', state: changedCatalog, input })
      assert.equal(retried.id, request.id)
      for (const unavailable of [
        { ...martin, status: 'Inactivo' },
        { ...creator, permissions: { __catalogV2: true, 'accounts.view': true, 'budgets.view': false } }
      ]) {
        await expectStatus(() => pending(unavailable), 403)
        await expectStatus(() => detail(unavailable, request.id), 403)
      }
      assert.deepEqual(ids(await pending(martin)), [request.id])
      for (const user of [creator, benjamin, otherAdmin]) assert.deepEqual(await pending(user), [])
      assert.deepEqual(ids(await pending(martin)), [request.id], 'Consultar un pendiente mantiene su recordatorio')
      await post(martin, { action: 'process', id: request.id, file })
      assert.deepEqual(await pending(martin), [])
    })

    await t.test('exige observaciones y responsables válidos, y valida la cuenta si se selecciona', async () => {
      assert.equal((await list(creator)).customers.some(item => item.customerId === customer.customerId), true)
      assert.equal((await list(colleague)).customers.some(item => item.customerId === customer.customerId), false)
      await expectStatus(() => post(colleague, creation({ customerId: customer.customerId })), 400, 403, 404)
      for (const fields of [
        { observations: ' ' }, { assigneeIds: [] }, { assigneeIds: [colleague.id] },
        { assigneeIds: [former.id] }, { customerId: 'cuenta-inexistente' },
        { serviceId: undefined }, { serviceId: 'obsolete' }, { serviceId: 'inexistente' }
      ]) await expectStatus(() => post(creator, creation(fields)), 400, 403, 404, 422)
      assert.deepEqual(await pending(martin), [])
      assert.deepEqual(await pending(benjamin), [])
    })

    await t.test('ambos responsables reciben el pendiente y cualquiera puede completar una única solicitud con PDF', async () => {
      const request = await post(creator, creation({ customerId: customer.customerId }))
      const process = (user, document = file) => post(user, { action: 'process', id: request.id, file: document })
      assert.deepEqual(request.customer, { customerId: customer.customerId, name: customer.name, account: customer.account })
      for (const user of [martin, benjamin]) {
        assert.deepEqual(ids(await pending(user)), [request.id])
        assert.equal((await detail(user, request.id)).canProcess, true)
      }
      assert.equal((await detail(creator, request.id)).canProcess, false)
      assert.equal((await detail(otherAdmin, request.id)).canProcess, false)
      assert.equal((await list(colleague)).requests.some(row => row.id === request.id), false)
      await expectStatus(() => detail(colleague, request.id), 403, 404)
      for (const user of [creator, otherAdmin]) await expectStatus(() => process(user), 403)
      for (const invalidFile of [null, { ...file, data: Buffer.from('Informe de texto').toString('base64') }]) {
        await expectStatus(() => process(martin, invalidFile), 400, 422)
      }
      await expectStatus(() => download(martin, request.id), 404)
      assert.equal((await detail(creator, request.id)).status, 'pending')
      assert.deepEqual(ids(await pending(benjamin)), [request.id])
      assert.equal((await notices(creator)).completed.some(item => item.id === request.id), false)
      await seen(creator, request.id)

      const completed = await process(benjamin)
      assert.equal(completed.status, 'processed')
      assert.equal(completed.processedBy.id, benjamin.id)
      assert.ok(Number.isFinite(Date.parse(completed.processedAt)))
      assert.equal(completed.file.fileName, file.name)
      assert.equal(completed.file.byteSize, pdf.length)
      assert.equal((await process(benjamin)).processedAt, completed.processedAt)
      await expectStatus(() => process(martin), 409)
      const readyNotice = (await notices(creator)).completed.find(item => item.id === request.id)
      assert.equal(readyNotice?.processedBy.id, benjamin.id)
      for (const user of [martin, benjamin, colleague, otherAdmin]) {
        assert.deepEqual((await notices(user)).completed, [])
        await seen(user, request.id)
      }
      assert.ok((await notices(creator)).completed.some(item => item.id === request.id))
      await seen(creator, request.id)
      await seen(creator, request.id)
      assert.equal((await notices(creator)).completed.some(item => item.id === request.id), false)
      for (const user of [creator, martin, benjamin, otherAdmin]) {
        assert.deepEqual(await pending(user), [])
        assert.equal(JSON.stringify((await list(user)).requests).includes(file.data), false)
        assert.equal((await detail(user, request.id)).canProcess, false)
        assert.deepEqual(Buffer.from((await download(user, request.id)).data), pdf)
      }
      await expectStatus(() => download(colleague, request.id), 403, 404)
    })

    await t.test('dos procesamientos simultáneos conservan un solo PDF, una autoría y ningún recordatorio', async () => {
      const request = await post(creator, creation())
      const attempts = await Promise.allSettled([martin, benjamin].map(user => post(user, { action: 'process', id: request.id, file })))
      const successes = attempts.filter(attempt => attempt.status === 'fulfilled')
      assert.equal(successes.length, 1)
      assert.equal(attempts.find(attempt => attempt.status === 'rejected').reason.statusCode, 409)
      assert.equal((await detail(creator, request.id)).processedBy.id, successes[0].value.processedBy.id)
      assert.deepEqual(Buffer.from((await download(creator, request.id)).data), pdf)
      assert.deepEqual(await pending(martin), [])
      assert.deepEqual(await pending(benjamin), [])
    })

    await t.test('una solicitud se puede asignar a tres colaboradores habilitados', async () => {
      const assigneeIds = [martin.id, benjamin.id, colleague.id]
      const directory = { ...state, employees: state.employees.map(employee => employee.id === colleague.id
        ? { ...employee, canManageBudgets: true } : employee) }
      const { body: { request } } = await call(creator, { state: directory, method: 'POST', input: creation({ assigneeIds }) })
      assert.deepEqual(new Set(ids(request.assignees)), new Set(assigneeIds))
      assert.deepEqual(ids(await pending(colleague)), [request.id])
      await post(colleague, { action: 'process', id: request.id, file })
      assert.equal((await detail(creator, request.id)).processedBy.id, colleague.id)
    })

    await t.test('Administración puede crear una solicitud vinculada a un ticket existente', async () => {
      const { storeFor } = require('../api/_lib/tickets-http.cjs')
      const store = storeFor(connection, kind)
      await store.ensure()
      const ticket = { id: 'ticket-budget', number: '1000501', title: 'Cotizar ampliación', status: 'Nuevo', customerId: customer.customerId }
      const statement = 'INSERT INTO pignus_tickets(id,number,status,updated_at,search_text,data) VALUES (?,?,?,?,?,?)'
      const params = [ticket.id, ticket.number, ticket.status, new Date().toISOString(), ticket.title, JSON.stringify(ticket)]
      if (kind === 'db') connection.prepare(statement).run(...params)
      else await connection.unsafe(require('../api/_lib/ticket-mail-store.cjs').sqlParameters(statement), params)
      const input = creation({ ticketId: ticket.id, customerId: customer.customerId, ticket: { number: 'inventado' } })
      await expectStatus(() => post(creator, input), 403)
      await expectStatus(() => post(otherAdmin, { ...input, ticketId: 'no-existe' }), 404)
      const request = await post(otherAdmin, input)
      const reference = { id: ticket.id, number: ticket.number, title: ticket.title }
      assert.deepEqual(request.ticket, reference)
      assert.deepEqual(request.serviceType, { id: '7', name: cameraInstallation.name })
      assert.deepEqual((await detail(martin, request.id)).ticket, reference)
      assert.equal((await post(otherAdmin, input)).id, request.id)
    })

    await t.test('las solicitudes anteriores siguen visibles y sus reintentos conservan el mismo registro', async () => {
      const input = creation({ serviceId: undefined, assigneeIds: [martin.id], customerId: '' })
      const oldValues = { observations: input.observations, assigneeIds: input.assigneeIds, customerId: '' }
      const oldHash = createHash('sha256').update(JSON.stringify(oldValues)).digest('hex')
      const id = randomUUID(), createdAt = new Date().toISOString()
      const oldRequest = { observations: input.observations, assignees: [{ id: martin.id, name: martin.name }], customer: null, createdAt, createdBy: { id: creator.id, name: creator.name } }
      const statement = 'INSERT INTO pignus_budget_requests(id,creator_id,command_id,creation_hash,created_at,creation) VALUES (?,?,?,?,?,?)'
      const params = [id, creator.id, input.commandId, oldHash, createdAt, JSON.stringify(oldRequest)]
      if (kind === 'db') connection.prepare(statement).run(...params)
      else await connection.unsafe(require('../api/_lib/ticket-mail-store.cjs').sqlParameters(statement), params)
      assert.equal((await detail(creator, id)).serviceType, undefined)
      assert.equal((await post(creator, input)).id, id)
    })
  })
}
