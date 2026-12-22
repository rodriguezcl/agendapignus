const { createHash } = require('node:crypto')
const { productName } = require('../../shared/product-name.cjs')
const { sqlParameters } = require('./ticket-mail-store.cjs')
const { ensureCommittedSchema } = require('./schema-readiness.cjs')
const domain = require('./inventory-domain.cjs')

const snapshotTable = 'pignus_inventory_state'
const commandTable = 'pignus_inventory_commands'
const movementTable = 'pignus_inventory_movements'
const schemas = [
  'CREATE TABLE IF NOT EXISTS ' + snapshotTable + ' (id INTEGER PRIMARY KEY, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS ' + commandTable + ' (actor_id TEXT NOT NULL, command_id TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(actor_id, command_id))',
  'CREATE TABLE IF NOT EXISTS ' + movementTable + ' (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, source TEXT NOT NULL, destination TEXT NOT NULL, data TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS pignus_inventory_moved_at ON ' + movementTable + ' (created_at)',
  'CREATE INDEX IF NOT EXISTS pignus_inventory_source ON ' + movementTable + ' (source,created_at)',
  'CREATE INDEX IF NOT EXISTS pignus_inventory_destination ON ' + movementTable + ' (destination,created_at)'
]
const lock = "SELECT pg_advisory_xact_lock(hashtext('pignus-inventory-v1'))"
const selectState = 'SELECT data FROM ' + snapshotTable + ' WHERE id=1'
const saveState = 'INSERT INTO ' + snapshotTable + ' (id,data) VALUES (1,?) ON CONFLICT (id) DO UPDATE SET data=excluded.data'
const checkCommand = 'SELECT digest FROM ' + commandTable + ' WHERE actor_id=? AND command_id=?'
const saveCommand = 'INSERT INTO ' + commandTable + ' (actor_id,command_id,digest) VALUES (?,?,?)'
const saveMovement = 'INSERT INTO ' + movementTable + ' (id,created_at,source,destination,data) VALUES (?,?,?,?,?)'
const orderById = pg => 'SELECT data FROM pignus_material_orders WHERE ' + valueOf(pg, 'id') + (pg ? '=$1' : '=?')
const sqlitePresent = (db, table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
async function pgPresent(db, table) { return (await db.unsafe('SELECT to_regclass($1) IS NOT NULL AS present', [table]))[0].present }
const decode = rows => rows.map(row => JSON.parse(row.data))
const readStore = rows => rows.length ? JSON.parse(rows[0].data) : domain.emptyInventory()
const schemaReady = new WeakSet()
const valueOf = (pg, key) => pg ? "(data::jsonb ->> '" + key + "')" : "json_extract(data,'$." + key + "')"
const installationIndexes = pg => ['serviceId', 'customerId'].map(key =>
  'CREATE INDEX IF NOT EXISTS pignus_inventory_install_' + key + ' ON ' + movementTable + ' (' + valueOf(pg, key) + ') WHERE ' + valueOf(pg, 'type') + "='install'")
async function ensure(connection, pg) {
  if (pg) return ensureCommittedSchema(connection, 'inventory-v1', async tx => {
    await tx.unsafe(lock)
    await require('./schema-readiness.cjs').initializeProtectedTables(tx,
      [...schemas, ...installationIndexes(true)], [snapshotTable, commandTable, movementTable])
  })
  if (!schemaReady.has(connection)) {
    connection.exec([...schemas, ...installationIndexes(false)].join(';'))
    schemaReady.add(connection)
  }
}
async function existingStore(connection, pg) {
  if (pg) return (await pgPresent(connection, snapshotTable)) ? readStore(await connection.unsafe(selectState)) : null
  return sqlitePresent(connection, snapshotTable) ? readStore(connection.prepare(selectState).all()) : null
}
// Reconciliation mutates the working copy. Share only the database read.
function inventorySnapshotReader(connection, kind) {
  let pending
  async function snapshot() {
    if (kind !== 'sql') return existingStore(connection, false)
    // This is the combined bell endpoint on the pool, outside a write
    // transaction. Don't probe pg_class on every successful poll.
    try { return readStore(await connection.unsafe(selectState)) }
    catch (error) {
      if (error.code === '42P01') return null
      throw error
    }
  }
  return async () => structuredClone(await (pending ||= snapshot()))
}
async function inventoryServiceCoverage({ connection, kind, state, readState, readInventory }) {
  const store = readInventory ? await readInventory() : await existingStore(connection, kind === 'sql')
  if (!store) return { coverage: [], receipts: [], availableCentral: [], trackedProductIds: [] }
  if (store.allocations.length) {
    const history = (state || await readState()).history || []
    domain.reconcile(store, { records: new Map(history.map(r => [String(r.id), r])) }, new Date().toISOString())
  }
  return domain.serviceCoverage(store)
}
async function inventoryProductPhotoAllowed({ connection, kind, user, productId }) {
  if (!user?.id || user.status === 'Inactivo' || !domain.eligible(user) || typeof productId !== 'string') return false
  const store = await existingStore(connection, kind === 'sql')
  if (!store) return false
  const own = 'person:' + user.id
  const products = new Set(store.balances.filter(row => row.locationId === own).map(row => row.productId))
  if (products.has(productId)) return true
  return store.kits.some(kit => kit.items.some(line => products.has(line.productId)) && kit.items.some(line => line.productId === productId))
}
function digest(input) {
  const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value
  return createHash('sha256').update(JSON.stringify(sorted(input))).digest('hex')
}
function productMap(overrides) {
  const { mergeCatalog } = require('../../shared/product-catalog.cjs')
  return new Map(mergeCatalog(overrides).map(p => [p.id, p]))
}

async function installationHistory({ connection, pg, readState, installedFor, installedId, user }) {
  if (!domain.admin(user)) domain.fail('Solo Administración puede consultar los materiales instalados por cuenta.', 403)
  if (!['customer', 'service'].includes(installedFor) || typeof installedId !== 'string' || !installedId || installedId.length > 500) domain.fail('Elegí un servicio o una cuenta válida.')
  const exists = pg ? await pgPresent(connection, movementTable) : sqlitePresent(connection, movementTable)
  if (!exists) return { items: [] }
  const run = (query, args = []) => pg ? connection.unsafe(sqlParameters(query), args) : connection.prepare(query).all(...args)
  const installed = ' FROM ' + movementTable + ' WHERE ' + valueOf(pg, 'type') + "='install'"
  if (!(await run('SELECT 1' + installed + ' LIMIT 1')).length) return { items: [] }
  const state = await readState()
  if (state.employees?.some(p => String(p.id) === String(user.id) && p.status === 'Inactivo')) domain.fail('El colaborador está inactivo.', 403)
  const records = new Map((state.history || []).map(r => [String(r.id), r]))
  const ids = new Set()
  if (installedFor === 'service') {
    ids.add(installedId)
    const requested = records.get(installedId)
    if (requested?.serviceJourney) for (const r of records.values()) if (domain.sameService(requested, r)) ids.add(String(r.id))
  } else {
    for (const r of records.values()) if (String(r.customerId || '') === installedId) ids.add(String(r.id))
  }
  // Bind the pre-encoded array as text so postgres.js does not JSON-encode it again.
  const member = pg ? 'SELECT jsonb_array_elements_text(?::text::jsonb)' : 'SELECT value FROM json_each(?)'
  let where = valueOf(pg, 'serviceId') + ' IN (' + member + ')'
  const args = [JSON.stringify([...ids])]
  if (installedFor === 'customer') { where += ' OR ' + valueOf(pg, 'customerId') + '=?'; args.push(installedId) }
  const rows = decode(await run('SELECT data' + installed + ' AND (' + where + ') ORDER BY created_at DESC,id', args))
  const items = rows.filter(r => installedFor !== 'customer' || String(records.get(r.serviceId)?.customerId || r.customerId) === installedId)
    .map(r => ({ id: r.id, productId: r.productId, name: r.productName || r.productId, model: r.model || '', quantity: r.quantity,
      actorName: r.actorName, custodianName: r.fromName, at: r.at, serviceId: r.serviceId, serviceName: r.serviceName, serviceDate: r.serviceDate || '' }))
  return { items }
}
function output(store, ctx, catalog, movements, serviceId) {
  const { own, canManage, people, vehicles, records, history } = ctx
  const ownRow = row => canManage || row.locationId === own
  const requested = serviceId ? records.get(serviceId) : null
  const serviceMatches = row => !serviceId || row.serviceId === serviceId || domain.sameService(requested, records.get(row.serviceId))
  const allocations = store.allocations.filter(row => ownRow(row) && serviceMatches(row))
  const returns = store.returns.filter(row => ownRow(row) && serviceMatches(row))
  const installed = store.installed.filter(row => ownRow(row) && serviceMatches(row))
  const balances = domain.summarizedBalances(store).filter(ownRow)
  const knownServices = new Set([...allocations, ...returns, ...(requested ? installed : [])].map(row => row.serviceId))
  const relatedJourneys = new Set([...knownServices].map(key => records.get(key)?.serviceJourney?.id).filter(Boolean))
  const visibleServices = history.filter(r => {
    const needed = knownServices.has(String(r.id)) || relatedJourneys.has(r.serviceJourney?.id)
    if (serviceId && !domain.sameService(r, requested) || !canManage && !needed && !domain.hasServiceUser(r, ctx.user.id)) return false
    return needed || serviceId || !domain.closed(r) && !domain.completed(r)
  })
  const lastJourney = new Map()
  for (const record of history) {
    if (!record.serviceJourney || domain.closed(record)) continue
    const { id, index } = record.serviceJourney
    lastJourney.set(id, Math.max(lastJourney.get(id) || 0, index))
  }
  const services = visibleServices.map(r => ({
    id: String(r.id), client: r.client || r.clientNameAtService || '', service: r.service || '', name: domain.serviceName(r),
    date: r.date || r.scheduledDate || '', technicianIds: (r.technicianIds || []).map(String), salesAgentId: String(r.salesBooking?.byId || ''),
    status: r.status || '', technicalStatus: r.technicalStatus || '', customerId: String(r.customerId || ''),
    materials: (r.materials || []).map(({ productId, quantity }) => ({ productId, quantity })),
    journeyId: r.serviceJourney?.id || '', journeyIndex: r.serviceJourney?.index || 0,
    intermediate: Boolean(r.serviceJourney && lastJourney.get(r.serviceJourney.id) > r.serviceJourney.index)
  }))
  const teammates = new Set(services.filter(r => knownServices.has(r.id) || relatedJourneys.has(r.journeyId)).flatMap(r => [...r.technicianIds, r.salesAgentId]))
  const locations = store.locations.filter(loc => canManage || loc.id === own || loc.type === 'person' && teammates.has(loc.referenceId))
    .map(loc => ({ ...loc, name: people.get(loc.referenceId)?.name && loc.type === 'person' ? people.get(loc.referenceId).name :
      vehicles.get(loc.referenceId)?.name && loc.type === 'vehicle' ? vehicles.get(loc.referenceId).name : loc.name }))
  const visibleMoves = movements.filter(row => (canManage || row.fromId === own || row.toId === own) && serviceMatches(row))
  const productIds = new Set([...balances, ...visibleMoves, ...returns].map(b => b.productId))
  const kits = store.kits.filter(kit => canManage || kit.items.some(line => productIds.has(line.productId)))
  for (const kit of kits) for (const line of kit.items) productIds.add(line.productId)
  const products = [...catalog.values()].filter(p => canManage || productIds.has(p.id)).map(p => ({
    id: p.id, name: productName(p), model: p.model, image: p.image, active: p.active,
    ...(canManage && p.barcode && { barcode: p.barcode })
  }))
  return { centralId: domain.centralId, canManage, locations, balances, allocations, returns, installed, movements: visibleMoves,
    kits, receipts: canManage ? store.receipts : [], candidates: { people: canManage ? [...people.values()] : [], vehicles: canManage ? [...vehicles.values()] : [] }, services, products }
}

async function inventoryRequest({ connection, kind, method, user, readState, readNoticeState = readState, readInventory, readBalances, input, serviceId, installedFor, installedId, view, beforeAt, beforeId, notice = false, now = new Date() }) {
  const pg = kind === 'sql'
  const canManage = user && domain.admin(user)
  if (!user?.id || !domain.eligible(user) || user.roleCode === 'inactive' || user.status === 'Inactivo') {
    if (notice && method === 'GET') return { items: [] }
    domain.fail('No tenés permiso para consultar Inventario.', 403)
  }
  if (!['GET', 'POST'].includes(method)) domain.fail('Método no admitido.', 405)
  if (method === 'POST' && input?.expectedActorId != null && String(input.expectedActorId) !== String(user.id)) {
    domain.fail('La sesión cambió. Volvé a abrir Inventario.', 403)
  }
  if (view === 'stock') {
    if (!canManage) domain.fail('Solo Administración puede consultar el stock de todos los depósitos.', 403)
    if (method !== 'GET') domain.fail('Método no admitido.', 405)
    return require('./inventory-stock.cjs').inventoryStockView(connection, pg, now.toISOString())
  }
  if (installedFor) {
    if (method !== 'GET') domain.fail('Método no admitido.', 405)
    return installationHistory({ connection, pg, readState, installedFor, installedId, user })
  }
  if (notice && method === 'GET') {
    const store = readInventory ? await readInventory() : await existingStore(connection, pg)
    const own = 'person:' + user.id
    if (!store) return { items: [] }
    const visible = row => canManage || row.locationId === own
    const returns = store.returns.filter(visible)
    const hasIssues = store.allocations.some(row => row.kind === 'issued' && visible(row))
    if (!hasIssues && !returns.length) return { items: [] }
    const { inventoryNotices, requiresReturnCalendar } = require('./inventory-notices.cjs')
    if (!hasIssues && (!canManage || !requiresReturnCalendar(returns, now))) {
      return inventoryNotices({ returns, canManage, user, now })
    }
    if (!canManage) store.allocations = store.allocations.filter(row => row.kind === 'issued' && visible(row))
    const ids = canManage ? undefined : [...new Set(store.allocations.map(row => row.serviceId))]
    const state = await readNoticeState(ids)
    domain.reconcile(store, { records: new Map((state.history || []).map(r => [String(r.id), r])) }, now.toISOString())
    return inventoryNotices({ returns: store.returns.filter(visible), canManage, state, user, now })
  }
  if (method === 'POST' && (!input || typeof input !== 'object' || !/^[\w-]{1,100}$/.test(input.commandId || '') || typeof input.commandId !== 'string')) domain.fail('Identificador de movimiento inválido.')
  await ensure(connection, pg)
  function currentContext(state) {
    if (state.employees?.some(person => String(person.id) === String(user.id) && person.status === 'Inactivo')) domain.fail('El colaborador está inactivo.', 403)
    return domain.context(state, user)
  }
  const at = now.toISOString()
  const actor = String(user.id)
  const own = 'person:' + actor
  if (view === 'ledger') {
    if (!canManage || method !== 'GET') domain.fail('Solo Administración puede consultar movimientos.', 403)
    const cursor = beforeAt && beforeId ? [beforeAt, beforeAt, beforeId] : []
    const statement = 'SELECT data FROM ' + movementTable +
      (cursor.length ? ' WHERE (created_at < ? OR (created_at = ? AND id > ?))' : '') +
      ' ORDER BY created_at DESC,id LIMIT 101'
    const rows = pg ? await connection.unsafe(sqlParameters(statement), cursor) : connection.prepare(statement).all(...cursor)
    return { movements: decode(rows.slice(0, 100)), more: rows.length > 100 }
  }
  const skipLedger = view === 'balances'
  const queryMovements = 'SELECT data FROM ' + movementTable +
    (view === 'receipts' ? " WHERE source=? AND " + (pg ? "data::jsonb->>'type'" : "json_extract(data,'$.type')") + "='confirmReturn'" :
      canManage ? '' : ' WHERE source=? OR destination=?') + ' ORDER BY created_at DESC,id'
  const moveArgs = view === 'receipts' ? [own] : canManage ? [] : [own, own]
  const needsOrder = method === 'POST' && input.type === 'receive' && Boolean(input.orderId)
  // Actor is already part of the key. Preserve the digest of pre-upgrade commands.
  const { expectedActorId, ...movement } = input || {}
  const hash = method === 'POST' ? digest(movement) : ''
  const apply = (ctx, stateRows, commandRows, catalog, orders) => {
    const store = readStore(stateRows)
    domain.reconcile(store, ctx, at)
    let movements = []
    if (commandRows.length && commandRows[0].digest !== hash) domain.fail('El identificador ya pertenece a otra operación.', 409)
    if (method === 'POST' && !commandRows.length) movements = domain.applyCommand(store, ctx, input, { catalog, orders, at })
    return { store, movements }
  }
  const args = row => [row.id, row.at, row.fromId || '', row.toId || '', JSON.stringify(row)]
  // SQLite must not yield with an open transaction on its shared synchronous connection.
  if (!pg) {
    const state = readState()
    const ctx = currentContext(state?.then ? await state : state)
    connection.exec(method === 'POST' ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      const commands = method === 'POST' ? connection.prepare(checkCommand).all(actor, input.commandId) : []
      const catalog = productMap(require('./product-store.cjs').sqliteProductOverrides(connection))
      const orders = needsOrder && sqlitePresent(connection, 'pignus_material_orders') ? decode(connection.prepare(orderById(false)).all(String(input.orderId))) : []
      const { store, movements } = apply(ctx, connection.prepare(selectState).all(), commands, catalog, orders)
      if (method === 'POST' && !commands.length) {
        connection.prepare(saveCommand).run(actor, input.commandId, hash)
        connection.prepare(saveState).run(JSON.stringify(store))
        const statement = connection.prepare(saveMovement)
        for (const row of movements) statement.run(...args(row))
      }
      const ledger = skipLedger ? [] : decode(connection.prepare(queryMovements).all(...moveArgs))
      connection.exec('COMMIT')
      return output(store, ctx, catalog, ledger, serviceId)
    } catch (error) {
      if (connection.isTransaction) connection.exec('ROLLBACK')
      throw error
    }
  }
  const balances = ({ state, overrides, rows }) => {
    const ctx = currentContext(state)
    const catalog = productMap(overrides)
    const { store } = apply(ctx, rows, [], catalog, [])
    return output(store, ctx, catalog, [], serviceId)
  }
  if (method === 'GET' && skipLedger && readBalances) {
    const snapshot = await readBalances()
    if (snapshot) return balances(snapshot)
  }
  return connection.begin(async tx => {
    if (method === 'POST') await tx.unsafe(lock)
    else await tx.unsafe('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')
    if (method === 'GET' && skipLedger) {
      // Pipeline independent reads on the same repeatable-read snapshot.
      const [state, overrides, rows] = await Promise.all([
        readState(tx), require('./product-store.cjs').postgresProductOverrides(tx), tx.unsafe(selectState)
      ])
      return balances({ state, overrides, rows })
    }
    const ctx = currentContext(await readState(tx))
    const commands = method === 'POST' ? await tx.unsafe(sqlParameters(checkCommand), [actor, input.commandId]) : []
    const catalog = productMap(await require('./product-store.cjs').postgresProductOverrides(tx))
    const orders = needsOrder && await pgPresent(tx, 'pignus_material_orders') ? decode(await tx.unsafe(orderById(true), [String(input.orderId)])) : []
    const { store, movements } = apply(ctx, await tx.unsafe(selectState), commands, catalog, orders)
    if (method === 'POST' && !commands.length) {
      await tx.unsafe(sqlParameters(saveCommand), [actor, input.commandId, hash])
      await tx.unsafe(sqlParameters(saveState), [JSON.stringify(store)])
      for (let i = 0; i < movements.length; i += 250) {
        const batch = movements.slice(i, i + 250)
        const insert = saveMovement + ',(?,?,?,?,?)'.repeat(batch.length - 1)
        await tx.unsafe(sqlParameters(insert), batch.flatMap(args))
      }
    }
    return output(store, ctx, catalog, skipLedger ? [] : decode(await tx.unsafe(sqlParameters(queryMovements), moveArgs)), serviceId)
  })
}
module.exports = { inventorySnapshotReader, inventoryRequest, inventoryServiceCoverage, inventoryProductPhotoAllowed }
