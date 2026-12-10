export function findProductByBarcode(products, value) {
  const code = value.trim()
  if (!code) return
  for (const product of products) {
    if (product.active !== false && product.barcode === code) return product
  }
}
