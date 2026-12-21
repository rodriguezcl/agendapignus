import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import React, { useImperativeHandle, useMemo, useState } from 'react'
import schema from '../../../../shared/cctv-schema.cjs'
import ModuleIntroduction from '../../../components/ModuleIntroduction.jsx'
import EditorModal from '../../../components/ui/EditorModal.jsx'
import Icon from '../../../components/ui/Icon.jsx'
import { useProductCatalog } from '../application/useProductCatalog.mjs'
import { productName, productType } from '../domain/product-name.mjs'
import { indexProducts, productBrands, productFilterOptions, productSearchWords } from '../domain/product-search.mjs'
import ProductForm, { ReferencePhoto } from './ProductForm.jsx'
import InitialBarcodeEntry from './InitialBarcodeEntry.jsx'
import './products.css'

const { EQUIPMENT_CATEGORIES, EQUIPMENT_KINDS } = schema
const defaultFilters = { search: '', category: '', brand: '', state: 'active' }
const emptyProducts = []

function ProductState({ active }) {
  return <span className={active ? 'products-state products-state-active' : 'products-state'}>{active ? 'Activo' : 'De baja'}</span>
}

function ProductDetails({ product, onClose }) {
  return <EditorModal active title="Ficha de producto" eyebrow="PRODUCTOS" onClose={onClose}>
    <div className="products-details">
      <div>
        <ReferencePhoto large image={product.image} model={product.model} caption={product.caption} />
        {product.caption && <small>{product.caption}</small>}
      </div>
      <dl>
        <dt>Código</dt><dd>{product.model}</dd>
        {product.barcode && <><dt>Código de barras</dt><dd>{product.barcode}</dd></>}
        <dt>Nombre</dt><dd>{productName(product)}</dd>
        <dt>Categoría</dt><dd>{EQUIPMENT_CATEGORIES[product.category]}</dd>
        <dt>Familia del catálogo</dt><dd>{productType(product)}</dd>
        <dt>Estado</dt><dd><ProductState active={product.active} /></dd>
      </dl>
      {/^https?:\/\//i.test(product.source || '') && <a href={product.source} target="_blank" rel="noreferrer">Abrir ficha del fabricante o proveedor</a>}
    </div>
  </EditorModal>
}

function StatusDialog({ products, active, onSave, onClose }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const action = active ? 'Reactivar' : 'Dar de baja'
  const quantity = products.length === 1 ? 'producto' : `${products.length} productos`
  async function changeStatus() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await onSave(products, active)
    } catch (cause) {
      setError(cause.message || 'No se pudo actualizar el estado de los productos.')
    } finally {
      setBusy(false)
    }
  }
  return <EditorModal active title={`${action} ${quantity}`} eyebrow="PRODUCTOS" onClose={onClose} busy={busy}>
    <div className="products-status-dialog">
      <ul className="products-status-list" aria-label="Productos que cambiarán de estado">
        {products.map(product => <li key={product.id}><strong>{product.model}</strong> · {productName(product)}</li>)}
      </ul>
      <p>{active
        ? 'Los productos volverán a estar disponibles para nuevas cargas.'
        : 'Los productos dejarán de ofrecerse para nuevas cargas. Los equipos y materiales ya registrados se conservan.'}</p>
      {error && <p className="products-error" role="alert">{error}</p>}
      <div className="products-form-actions">
        <button title="Cerrá la confirmación sin cambiar los productos." type="button" className="secondary" disabled={busy} onClick={onClose}>Cancelar</button>
        <button title="Confirmá el nuevo estado de los productos seleccionados." type="button" className={active ? 'primary' : 'danger-button'} disabled={busy} onClick={changeStatus}>
          {busy ? 'Guardando…' : action}
        </button>
      </div>
    </div>
  </EditorModal>
}

function ProductsPagination({ total, page, size, onPage, onSize }) {
  const last = Math.ceil(total / size)
  return <nav className="accounts-pagination products-pagination" aria-label="Páginas de productos">
    <label className="pagination-size">Mostrar <select value={size} aria-label="Productos por página" onChange={event => onSize(Number(event.target.value))}>
      {[20, 50, 100].map(number => <option key={number} value={number}>{number}</option>)}
    </select> productos</label>
    <span className="pagination-summary" aria-live="polite">{(page - 1) * size + 1}–{Math.min(page * size, total)} de {total}</span>
    <div className="pagination-controls">
      <button title="Mostrá la página anterior del catálogo." type="button" className="secondary" disabled={page === 1} onClick={() => onPage(page - 1)}>Anterior</button>
      <span>Página {page} de {last}</span>
      <button title="Mostrá la página siguiente del catálogo." type="button" className="secondary" disabled={page >= last} onClick={() => onPage(page + 1)}>Siguiente</button>
    </div>
  </nav>
}

export default function Products({ inventoryStock, stockError, catalogRef, onStockDetails, onCatalogChange }) {
  const { products: catalog, loading, error, refresh, canManage, saveProduct, setProductsActive, linkBarcode } = useProductCatalog()
  const products = loading || error ? emptyProducts : catalog
  useImperativeHandle(catalogRef, () => ({ refresh }), [refresh])
  const [filters, setFilters] = useState(defaultFilters)
  const [page, setPage] = useState(1), [size, setSize] = useState(20)
  const [dialog, setDialog] = useState(null), [notice, setNotice] = useState(null)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const { state, category, brand } = filters
  const options = useMemo(() => productFilterOptions(products, { state, category, brand }), [products, state, category, brand])
  const index = useMemo(() => indexProducts(products), [products])
  const matches = useMemo(() => {
    const words = productSearchWords(filters.search)
    return index.filter(({ product, searchable }) =>
      (!filters.category || product.category === filters.category) && (!filters.brand || product.brand === filters.brand) &&
      (filters.state === 'all' || product.active === (filters.state === 'active')) && words.every(word => searchable.includes(word)))
  }, [filters, index])
  const current = Math.min(page, Math.max(1, Math.ceil(matches.length / size)))
  const visible = matches.slice((current - 1) * size, current * size)
  const authorized = canManage && !error
  const selected = useMemo(() => products.filter(product => selectedIds.has(product.id)), [products, selectedIds])
  const toDeactivate = selected.filter(product => product.active)
  const toReactivate = selected.filter(product => !product.active)
  const pageSelected = visible.filter(({ product }) => selectedIds.has(product.id)).length

  if (!loading && !error && (state !== options.state || category !== options.category || brand !== options.brand)) {
    setFilters({ ...filters, state: options.state, category: options.category, brand: options.brand })
    setPage(1)
  }

  function filter(key, value) {
    setFilters(previous => ({ ...previous, [key]: value }))
    setPage(1)
  }
  function openDialog(action, product) {
    setNotice(null)
    setDialog({ action, product })
  }
  function select(ids, checked) {
    setSelectedIds(previous => {
      const next = new Set(previous)
      for (const id of ids) {
        if (checked) next.add(id)
        else next.delete(id)
      }
      return next
    })
  }
  function openStatus(targets, active) {
    setNotice(null)
    setDialog({ action: 'status', targets, active })
  }
  async function saveStatus(targets, active) {
    const items = targets.map(product => ({ id: product.id, expectedVersion: product.version }))
    try {
      await setProductsActive(items, active)
    } catch (cause) {
      if (cause.status !== 404 && cause.status !== 409) throw cause
      await refresh()
      setDialog(null)
      setNotice({ error: true, text: 'El catálogo cambió desde que abriste la confirmación. Revisá los productos seleccionados y volvé a confirmar.' })
      return
    }
    select(targets.map(product => product.id), false)
    onCatalogChange?.()
    const count = targets.length
    setNotice({ text: active
      ? (count === 1 ? 'Producto reactivado.' : `${count} productos reactivados.`)
      : (count === 1 ? 'Producto dado de baja.' : `${count} productos dados de baja.`) })
    setDialog(null)
  }
  function newProduct() {
    const category = filters.category || 'cctv'
    openDialog('create', { id: 'custom:' + crypto.randomUUID(), category, kind: Object.keys(EQUIPMENT_KINDS[category])[0],
      brand: filters.brand, model: '', active: true, version: 0 })
  }
  async function save(command) {
    await saveProduct(command)
    onCatalogChange?.()
    if (dialog.action === 'create') {
      setFilters({ ...defaultFilters, search: command.product.model })
      setPage(1)
    }
    setNotice({ text: 'Producto guardado.' })
    setDialog(null)
  }
  const close = () => setDialog(null)
  return <section className="products-module" aria-label="Catálogo de productos">
    {!onStockDetails && <ModuleIntroduction><p>Catálogo de equipos para la ficha técnica y la planimetría de las cuentas.</p></ModuleIntroduction>}
    <div className="products-toolbar">
      <label>Buscar producto<input type="search" placeholder="Código, nombre o características" value={filters.search}
        onChange={event => filter('search', event.target.value)} /></label>
      <label>Categoría<AlphabeticalSelect aria-label="Categoría" disabled={loading} value={filters.category} onChange={event => filter('category', event.target.value)}>
        <option value="">Todas</option>{Object.entries(EQUIPMENT_CATEGORIES).filter(([id]) => options.categories.has(id)).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
      </AlphabeticalSelect></label>
      <label>Marca<select aria-label="Marca" disabled={loading} value={filters.brand} onChange={event => filter('brand', event.target.value)}>
        <option value="">Todas</option>{options.brands.map(brand => <option value={brand} key={brand}>{brand}</option>)}
      </select></label>
      <label>Estado<AlphabeticalSelect aria-label="Estado" disabled={loading} value={filters.state} onChange={event => filter('state', event.target.value)}>
        {options.states.has('active') && <option value="active">Activos</option>}
        {options.states.has('inactive') && <option value="inactive">De baja</option>}
        <option value="all">Todos</option>
      </AlphabeticalSelect></label>
      {authorized && <div className="products-catalog-actions">
        {onStockDetails && <button title="Vinculá códigos de barras con productos del catálogo." type="button" className="secondary" disabled={loading} onClick={() => openDialog('initial-barcodes')}>
          <Icon name="camera" size={16} />Carga inicial de códigos
        </button>}
        <button title="Abrí el formulario para cargar un producto." type="button" className="primary" disabled={loading} onClick={newProduct}><Icon name="plus" size={16} />Nuevo producto</button>
      </div>}
    </div>
    {error ? <div className="products-feedback"><p role="alert" className="products-error">{error.message || String(error)}</p>
      <button title="Volvé a cargar los productos del catálogo." type="button" className="secondary" onClick={() => refresh()} disabled={loading}>Volver a intentar</button>
    </div> : loading ? <p role="status">Cargando productos…</p> : <>
      {notice && <p className={notice.error ? 'products-error' : 'products-notice'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      {authorized && selected.length > 0 && <div className="products-selection" role="group" aria-label="Acciones para los productos seleccionados">
        <strong aria-live="polite">{selected.length === 1 ? '1 producto seleccionado' : `${selected.length} productos seleccionados`}</strong>
        {toDeactivate.length > 0 && <button title="Dá de baja los productos seleccionados." type="button" className="secondary" onClick={() => openStatus(toDeactivate, false)}>
          <Icon name="pause" size={16} />Dar de baja ({toDeactivate.length})
        </button>}
        {toReactivate.length > 0 && <button title="Reactivá los productos que seleccionaste." type="button" className="secondary" onClick={() => openStatus(toReactivate, true)}>
          <Icon name="play" size={16} />Reactivar ({toReactivate.length})
        </button>}
        <button title="Quitá la selección sin cambiar los productos." type="button" className="secondary" onClick={() => setSelectedIds(new Set())}>Limpiar selección</button>
      </div>}
      <div className="products-table-wrap" tabIndex={0} role="region" aria-label="Listado de productos">
        <table className="products-table">
          <thead><tr>{authorized && <th scope="col" className="products-select-cell">
            <input type="checkbox" aria-label="Seleccionar esta página" title="Seleccionar esta página" disabled={!visible.length}
              checked={visible.length > 0 && pageSelected === visible.length}
              ref={input => { if (input) input.indeterminate = pageSelected > 0 && pageSelected < visible.length }}
              onChange={event => select(visible.map(({ product }) => product.id), event.target.checked)} />
          </th>}<th scope="col">Código</th><th scope="col">Nombre</th><th scope="col">Categoría</th>
            {onStockDetails && <th scope="col">Stock</th>}<th scope="col">Estado</th>
            {authorized && <th scope="col">Acciones</th>}</tr></thead>
          <tbody>{visible.map(({ product, name }) => <tr key={product.id}>
            {authorized && <td className="products-select-cell"><input type="checkbox" aria-label={`Seleccionar ${product.brand} ${product.model}`}
              checked={selectedIds.has(product.id)} onChange={event => select([product.id], event.target.checked)} /></td>}
            <td className="products-code">{product.model}</td>
            <td className="products-name"><button title="Consultá la ficha completa de este producto." type="button" className="products-row-detail" onClick={() => openDialog('view', product)} aria-label={`Ver ficha de ${name} (${product.model})`}>
              <ReferencePhoto image={product.image} model={product.model} caption={product.caption} />
              <strong>{name}</strong>
            </button></td>
            <td>{EQUIPMENT_CATEGORIES[product.category]}</td>
            {onStockDetails && <td className="inventory-product-stock">{inventoryStock ? <button title="Consultá el stock por ubicación y ajustá el disponible de Central." type="button"
              aria-label={`Editar stock de ${name} en Central y ver existencias por ubicación`} onClick={() => onStockDetails(product)}>
              {inventoryStock.has(product.id) ? <><strong>{inventoryStock.get(product.id).central} {inventoryStock.get(product.id).central === 1 ? 'disponible' : 'disponibles'} en Central</strong>
                <small>{inventoryStock.get(product.id).total} en total</small></> : <small>Sin recuento inicial</small>}
              <span>Editar stock</span>
            </button> : <small>{stockError ? 'Stock no disponible' : 'Consultando stock…'}</small>}</td>}
            <td><ProductState active={product.active} /></td>
            {authorized && <td><div className="row-actions products-row-actions">
              <button type="button" title="Abrí el editor de datos y foto de este producto." aria-label={`Editar ${product.model}`} onClick={() => openDialog('edit', product)}><Icon name="edit" size={16} /></button>
              <button type="button" title={product.active ? 'Dar de baja' : 'Reactivar'} aria-label={`${product.active ? 'Dar de baja' : 'Reactivar'} ${product.model}`}
                onClick={() => openStatus([product], !product.active)}><Icon name={product.active ? 'pause' : 'play'} size={16} /></button>
            </div></td>}
          </tr>)}</tbody>
        </table>
        {!visible.length && <p className="products-no-results" role="status">No se encontraron productos con estos filtros.</p>}
      </div>
      {matches.length > 0 && <ProductsPagination total={matches.length} page={current} size={size} onPage={setPage}
        onSize={number => { setSize(number); setPage(1) }} />}
    </>}
    {dialog?.action === 'view' && <ProductDetails product={dialog.product} onClose={close} />}
    {canManage && dialog?.action === 'initial-barcodes' &&
      <InitialBarcodeEntry index={index} catalogError={error} refresh={refresh} linkBarcode={linkBarcode} onClose={close} />}
    {canManage && (dialog?.action === 'edit' || dialog?.action === 'create') &&
      <ProductForm key={dialog.product.id} initial={dialog.product} isNew={dialog.action === 'create'} brands={productBrands(products)} onClose={close} onSave={save} />}
    {canManage && dialog?.action === 'status' && <StatusDialog products={dialog.targets} active={dialog.active} onSave={saveStatus} onClose={close} />}
  </section>
}
