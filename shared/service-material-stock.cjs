function materialStockQuantity(material) {
  if (material.stockQuantity !== undefined) return material.stockQuantity
  if (material.orderFromSupplier === true) return 0
  return material.delivered === false ? null : material.quantity
}

function materialOrderQuantity(material) {
  const stock = materialStockQuantity(material)
  return stock == null ? null : material.quantity - stock
}

function pendingOrderQuantity(shortage, stock, order) {
  if (shortage == null) return null
  if (!order) return shortage
  const received = Math.max(0, stock - order.stock)
  return Math.max(0, shortage - Math.max(0, order.quantity - received))
}

module.exports = { materialStockQuantity, materialOrderQuantity, pendingOrderQuantity }
