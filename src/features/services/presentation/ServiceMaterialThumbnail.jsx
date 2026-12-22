import React from 'react'
import catalog from '../../../../shared/product-catalog.cjs'
import { useProductCatalog } from '../../products/application/useProductCatalog.mjs'
import { ReferencePhoto } from '../../products/presentation/ReferencePhoto.jsx'
import '../../products/presentation/products.css'

export default function ServiceMaterialThumbnail({ material }) {
  const { products } = useProductCatalog()
  const product = products.find(item => item.id === material.productId) || catalog.baseProductsById.get(material.productId)
  return <ReferencePhoto image={product?.image} model={material.model || material.name} caption={product?.caption} />
}
