const { randomUUID } = require('node:crypto')
const permissions = require('./permission-catalog.cjs')
const { isIntermediate } = require('./service-journeys.cjs')
const { productName } = require('../../shared/product-name.cjs')

const centralId = 'central'
const id = value => value == null ? '' : String(value)
const title = item => item.name || [item.firstName, item.lastName].filter(Boolean).join(' ')
const closed = record => !record || ['Cancelado', 'Reprogramado'].includes(record.status) || record.technicalStatus === 'Cancelado'
const completed = record => ['Completado', 'Avance registrado'].includes(record?.status) || ['Completado', 'Avance registrado'].includes(record?.technicalStatus)
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }) }
const integer = (number, zero = false) => {
  if (!Number.isSafeInteger(number) || number < (zero ? 0 : 1) || number > 1000000000) fail('Revisá las unidades indicadas.')
  return number
}
const emptyInventory = () => ({
  locations: [{ id: centralId, type: 'central', name: 'Depósito central', referenceId: null }],
  balances: [], allocations: [], returns: [], installed: [], receipts: [], kits: []
})
const admin = user => permissions.roleCode(user) === 'administrator'
function eligible(user) {
  const code = permissions.roleCode(user)
  return admin(user) || (code === 'technician' || user.technicalEnabled === true) && permissions.can(user, 'technical.view') ||
    /^(agente|agent|sales|seller|vendedor)$/i.test(code) || /^(agente|vendedor)$/i.test(user.role || '') || permissions.can(user, 'sales.reserve')
}
function hasServiceUser(record, userId) {
  return (record.technicianIds || []).some(member => id(member) === id(userId)) || id(record.salesBooking?.byId) === id(userId)
}
const sameService = (record, other) => Boolean(record && other && (id(record.id) === id(other.id) ||
  (record.serviceJourney?.id && record.serviceJourney.id === other.serviceJourney?.id)))
const serviceName = record => [record.client || record.clientAccount, record.service].filter(Boolean).join(' · ')
function context(state, user) {
  const history = state.history || []
  const records = new Map(history.map(record => [id(record.id), record]))
  const people = new Map()
  for (const person of state.employees || []) {
    if (person.status === 'Inactivo') continue
    const role = state.roles?.find(r => id(r.id) === id(person.roleId))
    const subject = { ...person, role: role?.name || person.role, roleCode: role?.code || person.roleCode, permissions: role?.permissions || person.permissions }
    if (eligible(subject)) people.set(id(person.id), { id: id(person.id), name: title(person) })
  }
  const vehicles = new Map((state.vehicles || []).filter(v => v.status !== 'Inactivo').map(v => [id(v.id), { id: id(v.id), name: [v.plate, [v.brand, v.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ') }]))
  return { user, records, history, people, vehicles, own: 'person:' + user.id, canManage: admin(user) }
}
function held(store, locationId, productId) {
  const match = row => row.locationId === locationId && row.productId === productId
  const quantity = store.balances.find(match)?.quantity || 0
  const reserved = store.allocations.filter(match).reduce((n, row) => n + row.quantity, 0) + store.returns.filter(match).reduce((n, row) => n + row.quantity, 0)
  return { locationId, productId, quantity, reserved, available: quantity - reserved }
}
function summarizedBalances(store) {
  const enc = row => JSON.stringify([row.locationId, row.productId])
  const committed = new Map()
  for (const row of [...store.allocations, ...store.returns]) {
    const key = enc(row)
    committed.set(key, (committed.get(key) || 0) + row.quantity)
  }
  return store.balances.map(row => {
    const reserved = committed.get(enc(row)) || 0
    return { ...row, reserved, available: row.quantity - reserved }
  })
}
function serviceCoverage(store) {
  const coverage = new Map()
  for (const row of [...store.allocations, ...store.installed]) {
    const key = JSON.stringify([row.serviceId, row.productId])
    const prior = coverage.get(key)
    if (prior) prior.quantity += row.quantity
    else coverage.set(key, { serviceId: row.serviceId, productId: row.productId, quantity: row.quantity })
  }
  const availableCentral = summarizedBalances(store).filter(b => b.locationId === centralId && b.available > 0)
    .map(b => ({ productId: b.productId, quantity: b.available }))
  return { coverage: [...coverage.values()], receipts: store.receipts, availableCentral, trackedProductIds: [...new Set(store.balances.map(b => b.productId))] }
}
function trimRows(store) {
  for (const key of ['allocations', 'returns']) store[key] = store[key].filter(row => row.quantity > 0)
}
function returnRow(store, row, reason, at) {
  store.returns.push({ id: row.id ? 'return:' + row.id : randomUUID(), locationId: row.locationId, productId: row.productId,
    serviceId: row.serviceId || '', serviceName: row.serviceName || '', quantity: row.quantity, declaredQuantity: 0, reason, createdAt: at })
}
// Reservations follow changes to the planned quantity. Physical handovers stay
// with their custodian even after a cancellation, change of crew or deletion.
function reconcile(store, ctx, at) {
  const consumed = new Map()
  for (const row of [...store.installed, ...store.allocations.filter(a => a.kind !== 'reserved')]) {
    const key = JSON.stringify([row.serviceId, row.productId])
    consumed.set(key, (consumed.get(key) || 0) + row.quantity)
  }
  for (const row of store.allocations) {
    const record = ctx.records.get(row.serviceId)
    if (closed(record)) {
      if (row.kind === 'issued') returnRow(store, row, 'cancelled', record?.technicalReportedAt || record?.updatedAt || row.createdAt || at)
      row.quantity = 0
    } else if (row.kind === 'reserved' && completed(record)) {
      row.quantity = 0
    } else if (row.kind === 'reserved' && row.planned) {
      const key = JSON.stringify([row.serviceId, row.productId])
      const required = record.materials?.find(m => m.productId === row.productId)?.quantity || 0
      row.quantity = Math.min(row.quantity, Math.max(0, required - (consumed.get(key) || 0)))
      consumed.set(key, (consumed.get(key) || 0) + row.quantity)
    }
  }
  trimRows(store)
}
function commandLines(input) {
  const lines = input.items === undefined ? [input] : input.items
  if (!Array.isArray(lines) || !lines.length || lines.length > 200 || lines.some(row => !row || typeof row !== 'object')) fail('Seleccioná entre 1 y 200 artículos.')
  const keys = lines.map(row => row.allocationId || row.returnId || row.productId)
  if (new Set(keys).size !== keys.length || keys.some(key => typeof key !== 'string' || !key)) fail('Cada artículo debe figurar una sola vez.')
  return lines
}
function applyCommand(store, ctx, input, { catalog, orders, at }) {
  const { canManage, user, own, records } = ctx
  const movements = []
  function log(type, productId, quantity, fromId, toId, record, extra = {}) {
    movements.push({ id: randomUUID(), type, productId, quantity, fromId, toId,
      fromName: store.locations.find(l => l.id === fromId)?.name || '', toName: store.locations.find(l => l.id === toId)?.name || '',
      serviceId: id(record?.id), serviceName: record ? serviceName(record) : '', customerId: id(record?.customerId),
      ...(type === 'install' ? { model: catalog.get(productId)?.model || '', productName: productName(catalog.get(productId) || {}) || productId, serviceDate: record.date || '' } : {}),
      actorId: id(user.id), actorName: title(user), at, ...extra })
  }
  function location(key, active = false) {
    const loc = store.locations.find(row => row.id === key)
    if (!loc) fail('El depósito seleccionado no existe.')
    if (active && (loc.type === 'person' && !ctx.people.has(loc.referenceId) || loc.type === 'vehicle' && !ctx.vehicles.has(loc.referenceId))) fail('El destino ya no está habilitado.', 409)
    return loc
  }
  function mutable(locationId) {
    if (!canManage && own !== locationId) fail('Solo podés gestionar los materiales a tu cargo.', 403)
  }
  function activeService(serviceId) {
    const record = records.get(id(serviceId))
    if (closed(record) || completed(record)) fail('Elegí un servicio vigente.', 409)
    return record
  }
  function change(locationId, productId, delta) {
    let row = store.balances.find(b => b.locationId === locationId && b.productId === productId)
    if (!row) { row = { locationId, productId, quantity: 0 }; store.balances.push(row) }
    if (!Number.isSafeInteger(row.quantity + delta) || row.quantity + delta < 0) fail('Saldo insuficiente. Actualizá las cantidades.', 409)
    row.quantity += delta
  }
  function available(loc, productId, quantity) {
    if (held(store, loc, productId).available < quantity) fail('No hay suficientes unidades disponibles en el depósito de origen.', 409)
  }
  function plannedQuantity(record, productId) { return record.materials?.find(line => line.productId === productId)?.quantity }
  function remaining(record, productId) {
    const demand = plannedQuantity(record, productId)
    if (demand === undefined) return Infinity
    const used = [...store.allocations, ...store.installed].filter(row => row.serviceId === id(record.id) && row.productId === productId)
    return Math.max(0, demand - used.reduce((sum, row) => sum + row.quantity, 0))
  }
  function allocate(kind, loc, productId, quantity, record) {
    if (remaining(record, productId) < quantity) fail('La cantidad supera lo que queda por cubrir para el servicio.', 409)
    const row = { id: randomUUID(), locationId: loc, productId, quantity, kind, serviceId: id(record.id),
      serviceName: serviceName(record), createdAt: at, planned: plannedQuantity(record, productId) !== undefined }
    store.allocations.push(row)
    return row
  }
  function allocation(key) {
    const row = store.allocations.find(a => a.id === key && a.quantity > 0)
    if (!row) fail('Los materiales cambiaron. Actualizá el listado.', 409)
    return row
  }
  const adminCommands = ['createLocation', 'createKit', 'receive', 'adjustStock', 'reserve', 'release', 'transfer', 'confirmReturn', 'archiveLocation']
  if (adminCommands.includes(input.type) && !canManage) fail('Solo Administración puede registrar esta operación.', 403)
  if (input.type === 'createKit') {
    const name = typeof input.name === 'string' && input.name.trim()
    if (!name || name.length > 120 || store.kits.some(kit => kit.name.localeCompare(name, 'es', { sensitivity: 'base' }) === 0)) fail('Indicá un nombre de kit único de hasta 120 caracteres.')
    const items = commandLines(input).map(row => {
      if (!catalog.get(row.productId)?.active) fail('Elegí componentes activos del catálogo.')
      return { productId: row.productId, quantity: integer(row.quantity) }
    })
    store.kits.push({ id: randomUUID(), name, items })
    log('createKit', null, 0, '', '', null, { name })
  } else if (input.type === 'createLocation') {
    const { locationType, referenceId } = input
    const item = (locationType === 'person' ? ctx.people : locationType === 'vehicle' ? ctx.vehicles : new Map()).get(id(referenceId))
    if (!item) fail('Seleccioná un vehículo o colaborador habilitado.')
    const key = locationType + ':' + item.id
    if (store.locations.some(loc => loc.id === key)) fail('El depósito ya existe.', 409)
    store.locations.push({ id: key, type: locationType, name: item.name, referenceId: item.id })
    log(input.type, null, 0, '', key)
  } else if (input.type === 'archiveLocation') {
    const loc = location(input.locationId)
    if (loc.type === 'central' || store.balances.some(b => b.locationId === loc.id && b.quantity > 0)) fail('Para retirar la ubicación primero devolvé todo su stock.', 409)
    log(input.type, null, 0, loc.id, '')
    store.locations = store.locations.filter(l => l.id !== loc.id)
  } else if (input.type === 'adjustStock') {
    const { productId, expectedAvailable, expectedReserved } = input
    if (!catalog.has(productId)) fail('Seleccioná un producto del catálogo.')
    const quantity = integer(input.quantity, true)
    const counted = store.balances.some(row => row.locationId === centralId && row.productId === productId)
    const { available, reserved } = held(store, centralId, productId)
    if (expectedAvailable !== (counted ? available : null) || expectedReserved !== reserved) {
      fail('El stock de Central cambió. Revisá las cantidades antes de volver a guardar.', 409)
    }
    const delta = quantity - available
    if (counted && !delta) fail('La cantidad disponible ya coincide con el recuento.')
    change(centralId, productId, delta)
    log(counted ? 'adjustStock' : 'receive', productId, Math.abs(delta), delta < 0 ? centralId : '', delta < 0 ? '' : centralId,
      null, { previousAvailable: expectedAvailable, newAvailable: quantity, reserved })
  } else if (input.type === 'receive') {
    const { productId, orderId, itemKey } = input
    const quantity = integer(input.quantity, !orderId)
    if (!catalog.has(productId)) fail('Seleccioná un producto del catálogo.')
    if (!quantity && store.balances.some(row => row.productId === productId)) fail('El producto ya tiene un conteo inicial.', 409)
    let record
    if (orderId || itemKey) {
      const order = orders.find(o => o.id === orderId)
      const item = order?.items.find(row => row.key === itemKey)
      if (!item || typeof itemKey !== 'string') fail('El artículo no corresponde al pedido.')
      const [source, expectedProduct] = JSON.parse(itemKey)
      if (productId !== expectedProduct) fail('El producto no coincide con el pedido.')
      const prior = store.receipts.filter(r => r.orderId === orderId && r.itemKey === itemKey).reduce((n, r) => n + r.quantity, 0)
      if (quantity > item.quantity - prior) fail('La cantidad supera las unidades pendientes de recibir.', 409)
      store.receipts.push({ orderId, itemKey, productId, quantity })
      if (typeof source === 'string') {
        record = source.startsWith('history:') ? records.get(source.slice(8)) : ctx.history.find(r =>
          [r.sourceTaskId, r.taskId].some(taskId => taskId && 'task:' + taskId === source))
      }
    }
    change(centralId, productId, quantity)
    log(input.type, productId, quantity, '', centralId, record, input.orderId ? { orderId, itemKey } : {})
    if (!closed(record) && !completed(record)) {
      const needed = Math.min(quantity, remaining(record, productId))
      if (needed > 0 && plannedQuantity(record, productId) !== undefined) {
        allocate('reserved', centralId, productId, needed, record)
        log('reserve', productId, needed, centralId, centralId, record)
      }
    }
  } else if (input.type === 'reserve') {
    const record = activeService(input.serviceId)
    const quantity = integer(input.quantity)
    available(centralId, input.productId, quantity)
    allocate('reserved', centralId, input.productId, quantity, record)
    log(input.type, input.productId, quantity, centralId, centralId, record)
  } else if (input.type === 'release') {
    const row = allocation(input.allocationId)
    const quantity = integer(input.quantity)
    if (row.kind !== 'reserved' || quantity > row.quantity) fail('La reserva cambió.', 409)
    row.quantity -= quantity
    log(input.type, row.productId, quantity, row.locationId, row.locationId, records.get(row.serviceId))
  } else if (input.type === 'transfer' || input.type === 'assign' || input.type === 'handover') {
    const assigning = input.type === 'assign', passing = input.type === 'handover'
    for (const line of commandLines(input)) {
      const row = line.allocationId ? allocation(line.allocationId) : null
      const from = location(assigning ? input.locationId : passing && row ? row.locationId : input.fromId)
      const to = location(assigning ? from.id : input.toId, true)
      const record = row || input.serviceId ? activeService(passing ? input.serviceId || row?.serviceId : row?.serviceId || input.serviceId) : null
      const quantity = integer(line.quantity)
      const productId = row?.productId || line.productId
      if (row && (row.locationId !== from.id || line.productId && row.productId !== line.productId ||
        !sameService(record, records.get(row.serviceId)) || !passing && input.serviceId && row.serviceId !== id(input.serviceId))) fail('El origen no coincide con la asignación.')
      if (passing && (!row || row.kind === 'reserved') || assigning && (row || !record)) fail('Seleccioná una entrega válida.')
      if (assigning || passing) mutable(from.id)
      if (record && (to.type !== 'person' || !hasServiceUser(record, to.referenceId))) fail('Elegí a un integrante asignado al servicio.', 403)
      if (!assigning && from.id === to.id) fail('El origen y el destino deben ser diferentes.')
      if (row) {
        if (row.quantity < quantity) fail('La cantidad supera la asignación vigente.', 409)
        row.quantity -= quantity
      } else {
        available(from.id, productId, quantity)
      }
      if (!assigning) {
        change(from.id, productId, -quantity)
        change(to.id, productId, quantity)
      }
      if (record) allocate(assigning || row?.kind === 'opportunity' ? 'opportunity' : 'issued', to.id, productId, quantity, record)
      log(input.type, productId, quantity, from.id, to.id, record)
    }
  } else if (input.type === 'settle') {
    const record = records.get(id(input.serviceId))
    if (closed(record)) fail('El servicio no está disponible.', 409)
    const lines = commandLines(input)
    const rows = lines.map(line => allocation(line.allocationId))
    const loc = rows[0].locationId
    mutable(loc)
    const matches = row => row.locationId === loc && row.kind !== 'reserved' &&
      sameService(record, records.get(row.serviceId)) && (!record.serviceJourney || record.serviceJourney.index >= records.get(row.serviceId).serviceJourney.index)
    if (rows.some(row => !matches(row)) || store.allocations.filter(matches).length !== rows.length) fail('La entrega cambió. Revisá todos los artículos de este servicio.', 409)
    const intermediate = record.serviceJourney && isIntermediate(record, ctx.history)
    for (const [index, row] of rows.entries()) {
      const line = lines[index]
      const installed = integer(line.installed, true)
      if (installed > row.quantity || (line.expectedQuantity !== undefined && line.expectedQuantity !== row.quantity)) fail('La entrega cambió. Revisá las cantidades.', 409)
      if (installed) {
        change(loc, row.productId, -installed)
        const existing = store.installed.find(r => r.serviceId === row.serviceId && r.productId === row.productId && r.locationId === loc)
        if (existing) existing.quantity += installed
        else store.installed.push({ serviceId: row.serviceId, productId: row.productId, locationId: loc, quantity: installed })
        log('install', row.productId, installed, loc, '', record)
        row.quantity -= installed
      }
      if (!intermediate) {
        if (row.quantity > 0 && row.kind === 'issued') {
          returnRow(store, row, 'service', at)
          log('requestReturn', row.productId, row.quantity, loc, centralId, record)
        } else if (row.quantity > 0) log('release', row.productId, row.quantity, loc, loc, record)
        row.quantity = 0
      }
    }
  } else if (input.type === 'requestReturn') {
    const loc = location(input.locationId)
    mutable(loc.id)
    if (loc.type === 'central') fail('Seleccioná un subdepósito.')
    for (const line of commandLines(input)) {
      const quantity = integer(line.quantity)
      available(loc.id, line.productId, quantity)
      returnRow(store, { locationId: loc.id, productId: line.productId, quantity }, canManage ? 'recall' : 'voluntary', at)
      log(input.type, line.productId, quantity, loc.id, centralId)
    }
  } else if (['declareReturn', 'confirmReturn'].includes(input.type)) {
    for (const line of commandLines(input)) {
      const row = store.returns.find(r => r.id === line.returnId)
      if (!row) fail('La devolución ya no está pendiente.', 409)
      const quantity = integer(line.quantity)
      if (input.type === 'declareReturn') {
        mutable(row.locationId)
        if (quantity > row.quantity - row.declaredQuantity) fail('La cantidad supera las unidades por entregar.', 409)
        row.declaredQuantity += quantity
      } else {
        if (quantity > row.quantity) fail('La cantidad supera las unidades por recibir.', 409)
        row.quantity -= quantity
        row.declaredQuantity = Math.max(0, row.declaredQuantity - quantity)
        change(row.locationId, row.productId, -quantity)
        change(centralId, row.productId, quantity)
      }
      log(input.type, row.productId, quantity, row.locationId, centralId, records.get(row.serviceId))
    }
  } else fail('Movimiento de inventario desconocido.')
  trimRows(store)
  return movements
}
module.exports = { emptyInventory, centralId, context, summarizedBalances, serviceCoverage, reconcile, applyCommand, eligible, admin, closed, completed, hasServiceUser, sameService, serviceName, fail }
