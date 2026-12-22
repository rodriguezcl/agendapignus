const { createHash } = require('node:crypto')
const permissions = require('./permission-catalog.cjs')
const { serviceReadable, serviceWritable } = require('./granular-read-policy.cjs')
const { ensureCommittedSchema } = require('./schema-readiness.cjs')
const { sqlParameters } = require('./ticket-mail-store.cjs')
const { pendingOrderQuantity } = require('../../shared/service-material-stock.cjs')
const { inventoryOrderCoverage } = require('./inventory-order-coverage.cjs')
const { inventoryServiceCoverage } = require('./inventory.cjs')

const schema = `CREATE TABLE IF NOT EXISTS pignus_material_orders (
  actor_id TEXT NOT NULL, command_id TEXT NOT NULL, created_at TEXT NOT NULL,
  data TEXT NOT NULL, PRIMARY KEY (actor_id, command_id)
)`
const list = 'SELECT actor_id, command_id, data FROM pignus_material_orders ORDER BY created_at, command_id'
const insert = 'INSERT INTO pignus_material_orders (actor_id, command_id, created_at, data) VALUES (?, ?, ?, ?)'
const fail = (message, statusCode) => { throw Object.assign(new Error(message), { statusCode }) }
const schemaReady = new WeakSet()

async function savedOrders(connection, pg) {
  try {
    return pg ? await connection.unsafe(list) : connection.prepare(list).all()
  } catch (error) {
    if (pg ? error.code === '42P01' : error.message === 'no such table: pignus_material_orders') return []
    throw error
  }
}

async function ensure(connection, pg) {
  if (pg) return ensureCommittedSchema(connection, 'material-orders-v1', async tx => {
    await tx.unsafe("SELECT pg_advisory_xact_lock(hashtext('pignus-material-orders-schema'))")
    await tx.unsafe(schema)
    await tx.unsafe('ALTER TABLE pignus_material_orders ENABLE ROW LEVEL SECURITY')
    await tx.unsafe('REVOKE ALL ON TABLE pignus_material_orders FROM PUBLIC')
    await tx.unsafe(`DO $$ BEGIN
      IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON TABLE pignus_material_orders FROM anon; END IF;
      IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON TABLE pignus_material_orders FROM authenticated; END IF;
    END $$`)
  })
  if (!schemaReady.has(connection)) {
    connection.exec(schema)
    schemaReady.add(connection)
  }
}

function purchaseInput(input) {
  const number = typeof input?.number === 'string' ? input.number.trim() : ''
  if (!number || number.length > 100 || /[\u0000-\u001f\u007f]/.test(number)) fail('Ingresá un número de pedido de hasta 100 caracteres.', 400)
  if (typeof input.commandId !== 'string' || !/^[\w-]{1,100}$/.test(input.commandId)) fail('El identificador del registro no es válido.', 400)
  if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 200) fail('Seleccioná entre 1 y 200 materiales.', 400)
  const seen = new Set()
  const items = input.items.map(item => {
    if (typeof item?.key !== 'string' || !item.key || item.key.length > 1000 || seen.has(item.key) ||
      !Number.isSafeInteger(item.quantity) || item.quantity <= 0) fail('Volvé a seleccionar los materiales que querés registrar.', 400)
    seen.add(item.key)
    return { key: item.key, quantity: item.quantity }
  }).sort((a, b) => a.key.localeCompare(b.key))
  return { number, items, commandId: input.commandId }
}

function overview(rows, saved, administrator, focused, includeOrders, inventory, allRows) {
  const coverage = inventoryOrderCoverage(allRows, saved, inventory)
  const byKey = new Map(rows.map(row => [row.key, row]))
  for (const row of rows) for (const alias of row.aliases) if (!byKey.has(alias)) byKey.set(alias, row)
  const outstanding = new Map()
  const orders = []
  for (const order of saved) {
    const items = []
    for (const item of order.items) {
      const row = byKey.get(item.key)
      if (!row && !administrator) continue
      if (row) {
        const previous = outstanding.get(row.key) || { quantity: 0, stock: item.stock, numbers: new Set() }
        const received = Math.max(0, item.stock - previous.stock)
        previous.numbers.add(order.number)
        outstanding.set(row.key, { quantity: Math.max(0, previous.quantity - received) + item.quantity, stock: item.stock, numbers: previous.numbers })
      }
      if (focused || !includeOrders) continue
      const { stock, ...visible } = item
      items.push(visible)
    }
    if (items.length) orders.push({ id: order.id, number: order.number, createdAt: order.createdAt, by: order.by, items })
  }
  if (focused) return { materials: [...outstanding].filter(([key]) => !coverage.has(key)).map(([key, order]) => ({
    productId: JSON.parse(key)[1], quantity: order.quantity, stock: order.stock, numbers: [...order.numbers]
  })).concat(rows.filter(row => coverage.has(row.key)).map(row => coverage.get(row.key))) }
  const pending = rows.flatMap(({ aliases, required, finished, ...row }) => {
    const info = coverage.get(row.key)
    const quantity = info ? info.pending : pendingOrderQuantity(row.quantity, row.stock, outstanding.get(row.key))
    return quantity > 0 ? [{ ...row, quantity, ...(info && { stock: info.covered }) }] : []
  })
  return { pending, orders: orders.reverse() }
}

function pendingNotices(rows) {
  const actionable = rows.filter(row => row.canOrder)
  if (!actionable.length) return []
  const units = actionable.reduce((sum, row) => sum + row.quantity, 0)
  const quantity = units.toLocaleString('es-AR')
  return [{
    id: 'material-orders:pending',
    soundKeys: actionable.map(row => `material-orders:${createHash('sha256').update(row.key).digest('hex')}`),
    title: 'Materiales pendientes de pedir',
    detail: units === 1 ? 'Queda 1 unidad por pedir al proveedor.' : `Quedan ${quantity} unidades por pedir al proveedor.`,
    tone: 'warning', target: { type: 'material-orders' }
  }]
}

function centralAvailability({ trackedProductIds, availableCentral }) {
  return { trackedProductIds, availableCentral }
}

async function materialOrdersRequest({ connection, kind, method, user, readState, readNoticeState = readState, readInventory, input, service, notice = false, availability = false }) {
  if (!user?.id) fail('No tenés permiso para consultar Materiales por pedir.', 403)
  user = permissions.permissionSnapshot(user)
  if (!['GET', 'POST'].includes(method)) fail('Acción de materiales no disponible.', 405)
  const noticeOnly = method === 'GET' && notice && service == null
  if (noticeOnly && !permissions.can(user, 'notifications.materialOrders')) return { items: [] }
  const focused = method === 'GET' && service != null
  if (!permissions.can(user, 'records.read') || (!focused && !permissions.can(user, 'weekly.view'))) fail('No tenés permiso para consultar Materiales por pedir.', 403)
  if (focused && (typeof service !== 'string' || service.length > 500 || !/^(history|task):.+$/.test(service))) fail('El servicio no es válido.', 400)
  const canManage = permissions.can(user, 'planning.edit')
  if (availability && method === 'GET') {
    if (!permissions.can(user, 'weekly.view')) fail('No tenés permiso para consultar la disponibilidad de Central.', 403)
    if (!focused) return centralAvailability(await inventoryServiceCoverage({ connection, kind, readState }))
  }
  if (noticeOnly && !canManage) return { items: [] }
  if (method === 'POST' && !canManage) fail('No tenés permiso para registrar pedidos de materiales.', 403)
  const command = method === 'POST' ? purchaseInput(input) : null
  const pg = kind === 'sql'
  const [{ pendingMaterialRows }, { createTaskHistoryIndex }, state] = await Promise.all([
    import('../../src/features/agenda/application/pending-materials.mjs'),
    import('../../src/features/agenda/application/agenda-model.mjs'),
    noticeOnly || (pg && method === 'GET' && !focused && permissions.roleCode(user) === 'administrator' &&
      permissions.readScope(user, 'services') === 'all' && permissions.readScope(user, 'customers') === 'all' &&
      require('./storage-router.cjs').storageMode() !== 'shadow-read') ? readNoticeState() : readState()
  ])
  const history = state.history || []
  const index = createTaskHistoryIndex(history)
  const rows = pendingMaterialRows(history, state.agenda?.weekly || {}, index,
    record => serviceReadable(record, user, state),
    { includeSettled: true, service: focused ? service : undefined, canWrite: record => canManage && serviceWritable(record, user, state) })
  if (focused && !rows.length) {
    return availability ? { materials: [], ...centralAvailability(await inventoryServiceCoverage({ connection, kind, state })) } : { materials: [] }
  }
  if (noticeOnly && !rows.some(row => row.canOrder)) return { items: [] }
  const admin = permissions.roleCode(user) === 'administrator' && permissions.readScope(user, 'services') === 'all'
  if (command) await ensure(connection, pg)

  function apply(records, inventory) {
    const saved = records.map(record => JSON.parse(record.data))
    let allRows = []
    if (inventory.trackedProductIds.length) {
      allRows = admin && !focused ? rows : pendingMaterialRows(history, state.agenda?.weekly || {}, index, () => true, { includeSettled: true })
    }
    const response = overview(rows, saved, admin && !focused, focused, !noticeOnly, inventory, allRows)
    if (noticeOnly) return { body: { items: pendingNotices(response.pending) } }
    if (focused) return { body: availability ? { ...response, ...centralAvailability(inventory) } : response }
    if (!command) return { body: { ...response, canManage } }
    const existing = records.findIndex(record => record.actor_id === String(user.id) && record.command_id === command.commandId)
    const request = JSON.stringify([command.number, command.items])
    if (existing >= 0) {
      if (saved[existing].request !== request) fail('Este registro corresponde a otro pedido.', 409)
      return { body: { ...response, canManage } }
    }
    const available = new Map(response.pending.map(row => [row.key, row]))
    const items = command.items.map(selection => {
      const row = available.get(selection.key)
      if (!row || row.quantity !== selection.quantity) fail('Los materiales seleccionados cambiaron. Volvé a revisar las cantidades pendientes.', 409)
      if (!row.canOrder) fail('No tenés permiso para registrar el pedido de uno de los materiales.', 403)
      const { canOrder, ...item } = row
      return item
    })
    const createdAt = new Date().toISOString()
    const order = { id: JSON.stringify([String(user.id), command.commandId]), number: command.number,
      request, createdAt, by: user.name || [user.firstName, user.lastName].filter(Boolean).join(' '), items }
    return { params: [String(user.id), command.commandId, createdAt, JSON.stringify(order)], body: { ...overview(rows, [...saved, order], admin, false, true, inventory, allRows), canManage } }
  }

  if (pg) {
    if (!command) {
      const [orders, inventory] = await Promise.all([
        savedOrders(connection, pg), inventoryServiceCoverage({ connection, kind, state, readInventory })
      ])
      return apply(orders, inventory).body
    }
    return connection.begin(async tx => {
      await tx.unsafe("SELECT pg_advisory_xact_lock(hashtext('pignus-material-orders'))")
      await tx.unsafe("SELECT pg_advisory_xact_lock(hashtext('pignus-inventory-v1'))")
      const result = apply(await tx.unsafe(list), await inventoryServiceCoverage({ connection: tx, kind, state }))
      if (result.params) await tx.unsafe(sqlParameters(insert), result.params)
      return result.body
    })
  }
  const inventory = await inventoryServiceCoverage({ connection, kind, state, readInventory })
  if (!command) return apply(await savedOrders(connection, pg), inventory).body
  connection.exec('BEGIN IMMEDIATE')
  try {
    const result = apply(connection.prepare(list).all(), inventory)
    if (result.params) connection.prepare(insert).run(...result.params)
    connection.exec('COMMIT')
    return result.body
  } catch (error) {
    connection.exec('ROLLBACK')
    throw error
  }
}

module.exports = { materialOrdersRequest }
