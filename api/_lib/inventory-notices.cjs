const { localHolidayFallback } = require('./holidays.cjs')
const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' })

function nextCentralDay(date, weekly, years) {
  const day = new Date(date + 'T12:00:00Z')
  while (Number.isFinite(day.getTime())) {
    day.setUTCDate(day.getUTCDate() + 1)
    const weekday = day.getUTCDay()
    if (!weekday || weekday === 6) continue
    const key = day.toISOString().slice(0, 10)
    const decision = weekly?._holidayOverrides?.[key]
    const year = day.getUTCFullYear()
    if (!years.has(year)) years.set(year, new Set(localHolidayFallback(year).map(holiday => holiday.date)))
    if (decision?.status === 'working' || (!years.get(year).has(key) && decision?.status !== 'closed' && !decision?.transferredFrom)) return key
  }
  return ''
}

function requiresReturnCalendar(returns, now) {
  const today = dateFormat.format(now)
  return returns.some(row => row.quantity > 0 && !(row.declaredQuantity > 0) && dateFormat.format(new Date(row.createdAt)) < today)
}

function inventoryNotices({ returns = [], canManage, state, user, now = new Date() }) {
  const today = dateFormat.format(new Date(now))
  const due = new Map()
  const years = new Map()
  const rows = returns.filter(row => {
    if (!(row.quantity > 0)) return false
    if (!canManage) return row.locationId === 'person:' + user.id && row.quantity > (row.declaredQuantity || 0)
    if (row.declaredQuantity > 0) return true
    const date = dateFormat.format(new Date(row.createdAt))
    if (date >= today) return false
    if (!due.has(date)) due.set(date, nextCentralDay(date, state?.agenda?.weekly, years))
    return due.get(date) <= today
  })
  if (!rows.length) return { items: [] }
  const quantity = rows.reduce((sum, row) => sum + row.quantity - (canManage ? 0 : row.declaredQuantity || 0), 0)
  const locations = new Set(rows.map(row => row.locationId)).size
  const detail = quantity.toLocaleString('es-AR') + (quantity === 1 ? ' unidad' : ' unidades')
  return { items: [{
    id: canManage ? 'inventory:returns' : 'inventory:my-returns', title: canManage ? 'Devoluciones pendientes' : 'Mis devoluciones pendientes',
    detail: canManage ? detail + ' en ' + locations + (locations === 1 ? ' custodia.' : ' custodias.') : detail + ' para devolver a Central.',
    soundKeys: rows.map(row => 'inventory:return:' + row.id), tone: 'warning', target: { type: canManage ? 'inventory-returns' : 'personal-returns' }
  }] }
}
// Both notice types can need the same Agenda snapshot. Keep the promise scoped
// to this request so different users and subsequent changes never share data.
async function combinedMaterialNotices(options) {
  const { inventoryRequest, inventorySnapshotReader } = require('./inventory.cjs')
  const { materialOrdersRequest } = require('./material-orders.cjs')
  let agenda
  const shared = { ...options, method: 'GET', notice: true,
    readInventory: inventorySnapshotReader(options.connection, options.kind),
    readState: () => agenda ||= Promise.resolve().then(() => options.readState()) }
  const [inventory, orders] = await Promise.allSettled([
    inventoryRequest(shared),
    materialOrdersRequest(shared)
  ])
  // A failing source must not discard the other source or clear a previous
  // valid notification. An explicitly denied source has no visible notices.
  const items = result => result.status === 'fulfilled' ? result.value.items :
    [401, 403].includes(result.reason?.statusCode) ? [] : null
  return { inventory: items(inventory), materialOrders: items(orders) }
}

module.exports = { inventoryNotices, combinedMaterialNotices, requiresReturnCalendar }
