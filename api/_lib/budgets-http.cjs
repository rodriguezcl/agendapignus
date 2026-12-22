const { createBudgetStore } = require('./budget-store.cjs')
const { assertBudgetAccess, assigneeOptions, customerOptions, budgetServiceTypes, fail } = require('./budget-access.cjs')
const { attachmentHeaders, storeFor } = require('./tickets-http.cjs')

const stores = new WeakMap()
async function budgetRequest({ connection, kind, user, state, method, route, input = {}, query = {} }) {
  assertBudgetAccess(user, typeof state === 'function' ? undefined : state)
  if (!stores.has(connection)) stores.set(connection, createBudgetStore(connection, kind))
  const store = stores.get(connection)
  const listing = method === 'GET' && route === '/budgets' && query.id == null
  if (!listing) await store.ensure()
  if (method === 'GET' && route === '/budgets/pending') {
    const [requests, completed] = await Promise.all([store.pending(user), store.completedNotices(user)])
    return { body: { requests, completed } }
  }
  if (method === 'GET' && route === '/budgets/attachment') return { file: await store.attachment(user, query.id) }
  if (route !== '/budgets') fail('Ruta de Presupuestos no disponible.', 404)
  if (method === 'GET' && query.id != null) return { body: { request: await store.detail(user, query.id) } }
  if (method === 'POST' && input?.action === 'markSeen') {
    await store.markSeen(user, input.id)
    return { body: { ok: true } }
  }
  if (method === 'POST' && input?.action === 'process') return { body: { request: await store.processRequest(user, input) } }
  if (method !== 'GET' && !(method === 'POST' && input?.action === 'create')) fail('Acción de Presupuestos no disponible.', 405)
  const loadDirectory = () => typeof state === 'function' ? state({ includeCustomers: method === 'GET' || Boolean(input.customerId), customerId: method === 'POST' ? input.customerId : '' }) : state
  if (method === 'POST') {
    const directory = await loadDirectory()
    assertBudgetAccess(user, directory)
    return { body: { request: await store.create(user, directory, input, id => storeFor(connection, kind).budgetSource(user, id)) } }
  }
  const page = query.paged === '1' ? query : null
  const [directory, rows] = await Promise.all([loadDirectory(), store.ensure().then(() => store.list(user, page))])
  assertBudgetAccess(user, directory)
  const result = page ? { requests: rows.slice(0, 50), more: rows.length > 50 } : { requests: rows }
  return { body: {
    ...result, assignees: assigneeOptions(directory),
    customers: customerOptions(user, directory), serviceTypes: budgetServiceTypes(directory)
  } }
}
function budgetError(error) {
  const status = error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500
  return { status, body: { error: status < 500 ? error.message : 'No se pudo completar la operación de Presupuestos.' } }
}
module.exports = { budgetRequest, budgetError, attachmentHeaders }
