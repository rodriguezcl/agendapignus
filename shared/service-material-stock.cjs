function materialStockQuantity(material) {
  if (material.stockQuantity !== undefined) return material.stockQuantity
  if (material.orderFromSupplier === true) return 0
  return material.delivered === false ? null : material.quantity
}

function materialOrderQuantity(material) {
  const stock = materialStockQuantity(material)
  return stock == null ? null : material.quantity - stock
}

module.exports = { materialStockQuantity, materialOrderQuantity }
