// Keep the authoritative JSON readable and package each common URL prefix
// only once. Group images and sources separately for transport compression.
export function packReferences(data, nested) {
  const prefixes = new Map()
  function url(value) {
    const prefix = value.match(/^https?:\/\/[^/]+\/[^/]+\//)?.[0] || ''
    if (!prefixes.has(prefix)) prefixes.set(prefix, prefixes.size)
    return [prefixes.get(prefix), value.slice(prefix.length)]
  }
  function table(rows) {
    const models = [], images = [], sources = [], extras = {}
    for (const [model, { image, source, ...other }] of Object.entries(rows)) {
      if (Object.keys(other).length) extras[models.length] = other
      models.push(model)
      images.push(url(image))
      sources.push(url(source))
    }
    return [models, images, sources, extras]
  }
  const groups = nested ? Object.entries(data).map(([brand, rows]) => [brand, table(rows)]) : table(data)
  return [[...prefixes.keys()], groups, nested]
}

export const compactProductReferences = {
  name: 'compact-product-references',
  apply: 'build',
  enforce: 'pre',
  transform(code, id) {
    const match = id.match(/\/features\/cctv\/domain\/(dahua|alarm|perimeter)-product-images\.json$/)
    if (!match) return null
    return { code: JSON.stringify(packReferences(JSON.parse(code), match[1] === 'alarm')), map: null }
  }
}
