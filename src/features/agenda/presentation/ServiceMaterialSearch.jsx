import React, { useMemo, useRef, useState } from 'react'
import { useProductCatalog } from '../../products/application/useProductCatalog.mjs'
import ProductBarcodeInput from '../../products/presentation/ProductBarcodeInput.jsx'
import { findProductByBarcode } from '../../products/domain/product-barcode.mjs'
import { productName } from '../../products/domain/product-name.mjs'
import { indexProducts, productSearchWords } from '../../products/domain/product-search.mjs'

const pageSize = 12

export default function ServiceMaterialSearch({ mode, onSelect }) {
  const { products, loading, error, refresh } = useProductCatalog()
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const searchInput = useRef(null)
  const index = useMemo(() => mode === 'scan' ? [] : indexProducts(products.filter(product => product.active)), [products, mode])
  const matches = useMemo(() => {
    const words = productSearchWords(query)
    return words.length ? index.filter(({ searchable }) => words.every(word => searchable.includes(word))) : []
  }, [index, query])

  if (error) return <div className="service-materials-search" role="alert">
    <span>{error}</span>
    <button title="Volvé a cargar el catálogo de materiales." type="button" className="secondary" onClick={refresh}>Reintentar</button>
  </div>
  if (mode === 'scan') return <div className="service-materials-search" aria-busy={loading}>
    {loading ? <small role="status">Cargando catálogo…</small> :
      <ProductBarcodeInput autoFocus onScan={code => {
        const product = findProductByBarcode(products, code)
        if (!product) return { error: 'Código sin vincular a un producto activo. Revisá el código en Inventario.' }
        return onSelect(product, productName(product))
      }} />}
  </div>
  return <div className="service-materials-search" aria-busy={loading}>
    <label>Buscar en Productos
      <input ref={searchInput} type="search" autoFocus autoComplete="off" placeholder="Código, marca, equipo o características"
        value={query} onChange={event => { setQuery(event.target.value); setLimit(pageSize) }} />
    </label>
    {loading ? <small role="status">Cargando catálogo…</small> : query.trim() && <>
      <small role="status">{matches.length ? `${matches.length} resultado${matches.length === 1 ? '' : 's'}` : 'No se encontraron productos activos.'}</small>
      {matches.length > 0 && <ul className="service-materials-results">
        {matches.slice(0, limit).map(({ product, name }) => <li key={product.id}>
          <button title="Agregá una unidad de este producto al servicio." type="button" aria-label={`Agregar ${product.model} · ${name}`} onClick={() => {
            onSelect(product, name)
            setQuery('')
            setLimit(pageSize)
            searchInput.current?.focus()
          }}>
            <strong>{product.model}</strong><span>{name}</span>
          </button>
        </li>)}
      </ul>}
      {matches.length > limit && <button title="Cargá más productos que coincidan con la búsqueda." type="button" className="secondary small" onClick={() => setLimit(limit + pageSize)}>Ver más resultados</button>}
    </>}
  </div>
}
