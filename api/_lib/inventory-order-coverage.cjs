// Allocate a preview of the free Central balance in service-date order. This never
// reserves stock. Only a confirmed inventory movement can commit those units.
function inventoryOrderCoverage(rows, orders, inventory) {
  if (!inventory.trackedProductIds.length) return new Map()
  const tracked = new Set(inventory.trackedProductIds)
  const free = new Map((inventory.availableCentral || []).map(row => [row.productId, row.quantity]))
  const coverage = new Map(inventory.coverage.map(row => [JSON.stringify(['history:' + row.serviceId, row.productId]), row.quantity]))
  const receipts = new Map()
  for (const item of inventory.receipts) {
    const key = JSON.stringify([item.orderId, item.itemKey])
    receipts.set(key, (receipts.get(key) || 0) + item.quantity)
  }
  const byKey = new Map()
  const result = new Map()
  for (const row of rows) {
    const productId = JSON.parse(row.key)[1]
    if (!tracked.has(productId)) continue
    const info = { productId, managed: true, covered: coverage.get(row.key) || 0, outstanding: 0, toReserve: 0, pending: 0, numbers: new Set() }
    result.set(row.key, info)
    for (const key of [row.key, ...row.aliases]) byKey.set(key, info)
  }
  for (const order of orders) for (const item of order.items) {
    const info = byKey.get(item.key)
    if (!info) continue
    info.numbers.add(order.number)
    info.outstanding += Math.max(0, item.quantity - (receipts.get(JSON.stringify([order.id, item.key])) || 0))
  }
  for (const row of rows) {
    const info = result.get(row.key)
    if (!info) continue
    info.numbers = [...info.numbers]
    if (row.finished) continue
    const unmet = Math.max(0, row.required - info.covered - info.outstanding)
    info.toReserve = Math.min(unmet, free.get(info.productId) || 0)
    free.set(info.productId, (free.get(info.productId) || 0) - info.toReserve)
    info.pending = unmet - info.toReserve
  }
  return result
}
module.exports = { inventoryOrderCoverage }
