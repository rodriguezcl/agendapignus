const { productReferences } = require('./product-references.cjs')
const dahuaModels = require('../src/features/cctv/domain/dahua-models.json')
const dahuaImages = productReferences(require('../src/features/cctv/domain/dahua-product-images.json'))
const alarmModels = require('../src/features/cctv/domain/alarm-models.json')
const alarmImages = productReferences(require('../src/features/cctv/domain/alarm-product-images.json'))
const perimeterModels = require('../src/features/cctv/domain/ir-perimeter-models.json')
const perimeterImages = productReferences(require('../src/features/cctv/domain/perimeter-product-images.json'))
const irCameras = require('../src/features/cctv/domain/ir-camera-models.json')
const irRecorders = require('../src/features/cctv/domain/ir-recorder-models.json')
const irSupplies = require('../src/features/cctv/domain/ir-installation-supplies.json')
const dahuaModelAliases = require('../src/features/cctv/domain/ir-dahua-model-aliases.json')
const characteristics = require('../src/features/cctv/domain/product-characteristics.json')
const MAX_BARCODE_LENGTH = 128

const normalized = value => String(value || '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase()
const normalizedBrand = value => normalized(value).replace(/^dahua technology$/, 'dahua')
const irEquipment = [...irCameras, ...irRecorders]
const equivalentsByBrand = new Map()
function cctvCode(brand, model) {
  const code = normalized(model)
  return brand === 'dahua' ? code.replace(/^dhi?-/, '') : code
}
function registerAlternative(brand, model, supplierCode) {
  if (!equivalentsByBrand.has(brand)) equivalentsByBrand.set(brand, new Map())
  const equivalents = equivalentsByBrand.get(brand)
  const canonical = cctvCode(brand, model), alternative = cctvCode(brand, supplierCode)
  const codes = equivalents.get(canonical) || [canonical]
  codes.push(alternative)
  equivalents.set(canonical, codes)
  equivalents.set(alternative, codes)
}
for (const [supplier, manufacturer] of Object.entries(dahuaModelAliases)) {
  registerAlternative('dahua', manufacturer, supplier)
}
for (const product of irEquipment) {
  for (const alias of product.aliases || []) registerAlternative(normalizedBrand(product.brand), product.model, alias)
}
function catalogModelKey({ category, brand, model }) {
  if (category !== 'cctv') return normalized(model)
  const brandKey = normalizedBrand(brand), code = cctvCode(brandKey, model)
  return equivalentsByBrand.get(brandKey)?.get(code)?.[0] || code
}
function searchableModel(product) {
  if (product.category !== 'cctv') return product.model
  const brand = normalizedBrand(product.brand), code = cctvCode(brand, product.model)
  const codes = equivalentsByBrand.get(brand)?.get(code)
  if (brand === 'dahua') return [product.model, ...(codes || [code]).flatMap(value => ['DH-' + value, 'DHI-' + value])].join(' ')
  return codes ? [product.model, ...codes].join(' ') : product.model
}
const productKey = product => JSON.stringify([normalized(product.category), normalizedBrand(product.brand), catalogModelKey(product)])
const createBaseProductId = (category, brand, model) => ['base', normalized(category), normalizedBrand(brand), catalogModelKey({ category, brand, model })].map(encodeURIComponent).join(':')

const baseProductsById = new Map()
function addBase(category, kind, brand, model, reference, description = '') {
  const id = createBaseProductId(category, brand, model)
  baseProductsById.set(id, {
    id, category, kind, brand, model, description, image: reference.image,
    source: reference.source, caption: reference.caption || '', active: true, version: 0
  })
}
for (const [kind, models] of Object.entries(dahuaModels)) {
  for (const model of models) addBase('cctv', kind, 'Dahua', model, dahuaImages[model], characteristics.Dahua?.[model])
}
for (const [brand, families] of Object.entries(alarmModels)) {
  for (const [kind, models] of Object.entries(families)) {
    for (const model of models) addBase('alarm', kind, brand, model, alarmImages[brand][model], characteristics[brand]?.[model])
  }
}
for (const [category, families] of Object.entries(perimeterModels)) {
  for (const [kind, items] of Object.entries(families)) {
    for (const item of items) addBase(category, kind, item.brand || '', item.model, perimeterImages[item.model], item.component)
  }
}
const irCctvIds = new Set(Object.values(dahuaModelAliases).map(model => createBaseProductId('cctv', 'Dahua', model)))
for (const equipment of irEquipment) {
  const id = createBaseProductId('cctv', equipment.brand, equipment.model)
  if (baseProductsById.has(id)) continue
  addBase('cctv', equipment.kind, equipment.brand, equipment.model, equipment, equipment.description)
  irCctvIds.add(id)
}
const supplyIdsBySource = new Map()
const supplyIdsByBrandSku = new Map()
const supplyBrandSku = ({ brand, model }) => JSON.stringify([normalizedBrand(brand), normalized(model)])
const irProductPath = source => /^https?:\/\/(?:www\.)?irseguridad\.com\.ar(\/producto\/[^/?#]+)\/?(?:[?#].*)?$/i.exec(source)?.[1]
for (const supply of irSupplies) {
  const { category, kind, brand, model, description } = supply
  const id = createBaseProductId(category, brand, model)
  if (!baseProductsById.has(id)) addBase(category, kind, brand, model, supply, description)
  const sourcePath = irProductPath(supply.source)
  if (sourcePath) supplyIdsBySource.set(sourcePath, id)
  supplyIdsByBrandSku.set(supplyBrandSku(supply), id)
}
const baseProducts = Array.from(baseProductsById.values())
function mergeCatalog(overrides = []) {
  if (!overrides.length) return baseProducts
  const combined = new Map(baseProductsById)
  const replacedSupplies = new Set()
  // An administrator may already have added (or retired) this supplier model
  // under a custom ID before it became part of the bundled catalog.
  for (const product of overrides) {
    const supplierId = createBaseProductId(product.category, product.brand, product.model)
    if (irCctvIds.has(supplierId) && supplierId !== product.id) combined.delete(supplierId)
    // Supplies could previously be filed under CCTV, alarms or other equipment.
    // Match the supplier's product page, or its exact SKU together with the brand.
    if (product.id.startsWith('custom:')) {
      const supplyId = supplyIdsBySource.get(irProductPath(product.source)) || supplyIdsByBrandSku.get(supplyBrandSku(product))
      if (supplyId) replacedSupplies.add(supplyId)
    }
  }
  for (const product of overrides) combined.set(product.id, product)
  for (const id of replacedSupplies) combined.delete(id)
  return Array.from(combined.values())
}

module.exports = { MAX_BARCODE_LENGTH, baseProducts, baseProductsById, productKey, catalogModelKey, searchableModel, normalizedBrand, createBaseProductId, mergeCatalog }
