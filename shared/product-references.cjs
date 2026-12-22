// Vite packs the repeated URL prefixes in the browser build. Node and the
// development server continue to read the original catalog directly.
function productReferences(data) {
  if (!Array.isArray(data)) return data
  const [prefixes, groups, nested] = data
  const url = ([prefix, suffix]) => prefixes[prefix] + suffix
  const table = ([models, images, sources, extras]) => Object.fromEntries(
    models.map((model, index) => [model, { image: url(images[index]), source: url(sources[index]), ...extras[index] }])
  )
  return nested ? Object.fromEntries(groups.map(([brand, rows]) => [brand, table(rows)])) : table(groups)
}

module.exports = { productReferences }
