const { can } = require('./permission-catalog.cjs')
const stores = new WeakMap()
function storeFor(connection, kind) {
  if (!stores.has(connection)) stores.set(connection, require('./tickets-store.cjs').createTicketStore({ [kind]: connection }))
  return stores.get(connection)
}
async function ticketRequest({ connection, kind, user, state, method, route, query = {}, input = {}, formState }) {
  if ((route === '/tickets/mail' || route === '/tickets/config') && !can(user, 'tickets.configure')) throw Object.assign(new Error('No tenés permiso para configurar tickets.'), { statusCode: 403 })
  if (!can(user, 'tickets.view') && !can(user, 'tickets.configure')) throw Object.assign(new Error('No tenés permiso para consultar tickets.'), { statusCode: 403 })
  const store = storeFor(connection, kind)
  if (route === '/tickets/attachments' && method === 'GET') {
    // A stored attachment already belongs to an existing ticket. Importing
    // unrelated historical follow-ups cannot create this file.
    const file = await store.attachment(user, state, { id: query.id, attachmentId: query.attachmentId })
    if (query.preview === '1' && ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimeType)) file.inlinePreview = true
    return { file }
  }
  const mode = query.view || (query.id ? 'detail' : 'list')
  if (route === '/tickets' && method === 'GET' && (mode === 'list' || mode === 'notifications') && kind === 'sql' && typeof state === 'function' && can(user, 'tickets.view')) {
    await store.ensure()
    const projection = await require('./ticket-list-state.cjs').readTicketListState(connection, user, mode === 'notifications')
    if (projection) {
      const calendar = require('./ticket-business-clock.cjs').calendarForWeekly(projection.agenda.weekly)
      return { body: await store.query(user, projection, { ...query, mode, search: query.search || query.q || '' }, calendar) }
    }
  }
  // Metadata doesn't need the full history when the projection confirms
  // that there are no legacy tickets waiting for migration.
  if (route === '/tickets/config' && method === 'GET' && query.includeMailStatus === 'false' &&
      kind === 'sql' && typeof state === 'function' && require('./permission-catalog.cjs').roleCode(user) === 'administrator') {
    await store.ensure()
    const directory = await require('./ticket-list-state.cjs').readTicketListState(connection, user)
    if (directory) {
      const calendar = require('./ticket-business-clock.cjs').calendarForWeekly(directory.agenda.weekly)
      return { body: await store.query(user, directory, { mode: 'metadata', includeMailStatus: 'false' }, calendar) }
    }
  }
  if (typeof state === 'function' && !(route === '/tickets/mail' && method === 'GET')) state = await state()
  if (route === '/tickets/mail') {
    const service = require('./ticket-mail-service.cjs').createMailService({ [kind]: connection, ticketStore: store })
    return { body: await service.request({ method, input, user, state }) }
  }
  await store.syncLegacy(state)
  if (route === '/tickets/config') {
    if(!['GET','POST'].includes(method))throw Object.assign(new Error('Método no permitido.'),{statusCode:405})
    return { body: method === 'GET' ? await store.query(user, state, { mode: 'metadata', includeMailStatus: query.includeMailStatus }) : await store.run(user, state, { ...input, action: 'configure' }) }
  }
  if (route !== '/tickets' || !['GET', 'POST'].includes(method)) throw Object.assign(new Error('Ruta de tickets no disponible.'), { statusCode: 405 })
  if (method === 'POST') return { body: await store.run(user, state, input, formState) }
  // A direct ticket open already has the full weekly calendar in this request.
  const calendar = kind === 'sql' && mode === 'detail' && state.agenda?.weekly
    ? require('./ticket-business-clock.cjs').calendarForWeekly(state.agenda.weekly)
    : undefined
  return { body: await store.query(user, state, { ...query, mode, search: query.search || query.q || '' }, calendar) }
}
function ticketError(error) {
  const status = error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500
  return { status, body: { error: status < 500 ? error.message : 'No se pudo completar la operación de tickets.', ...(error.code ? { code: error.code } : {}), ...(error.candidates ? { candidates: error.candidates } : {}), ...(error.duplicateToken ? { duplicateToken: error.duplicateToken } : {}) } }
}
function attachmentHeaders(file) {
  const name = file.fileName || file.name || 'adjunto'
  return { 'Content-Type': file.mimeType || file.mime || 'application/octet-stream', 'Content-Disposition': `${file.inlinePreview ? 'inline' : 'attachment'}; filename="adjunto"; filename*=UTF-8''${encodeURIComponent(name).replace(/'/g, '%27')}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'; sandbox" }
}
module.exports = { ticketRequest, ticketError, attachmentHeaders, storeFor }
