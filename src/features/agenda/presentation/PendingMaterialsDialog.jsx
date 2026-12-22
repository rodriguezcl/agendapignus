import React, { useEffect, useMemo, useRef, useState } from 'react'
import catalog from '../../../../shared/product-catalog.cjs'
import Icon from '../../../components/ui/Icon.jsx'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import { materialOrdersChanged } from '../../services/application/service-material-orders.mjs'
import { useProductCatalog } from '../../products/application/useProductCatalog.mjs'
import { ReferencePhoto } from '../../products/presentation/ReferencePhoto.jsx'
import '../../products/presentation/products.css'
import './pending-materials.css'

const endpoint = '/api/material-orders'
const dateFormat = new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires' })

function productForRow(row, productsById) {
  // Previously registered orders identify their product in the saved row key.
  try {
    const identity = JSON.parse(row.key)
    if (!Array.isArray(identity)) return undefined
    const productId = identity[1]
    return productsById.get(productId) || catalog.baseProductsById.get(productId)
  } catch {
    return undefined
  }
}

function MaterialsTable({ rows, productsById, selected, toggle, busy, receiptCell }) {
  const quantityLabel = toggle ? 'Por pedir' : 'Pedidas'
  return <div className="pending-materials-list">
    <table role="table" aria-label={toggle ? 'Materiales pendientes de pedir al proveedor' : 'Materiales pedidos al proveedor'}>
      <thead role="rowgroup"><tr role="row">
        <th role="columnheader" scope="col" className="pending-material-photo">Foto</th>
        <th role="columnheader" scope="col">Producto</th>
        <th role="columnheader" scope="col" className="pending-material-quantity">{quantityLabel}</th>
        <th role="columnheader" scope="col" className="pending-material-client">Cliente</th>
        <th role="columnheader" scope="col" className="pending-material-service">Servicio</th>
        <th role="columnheader" scope="col" className="pending-material-date">Fecha y hora</th>
        {receiptCell && <th scope="col">Recepción</th>}
      </tr></thead>
      <tbody role="rowgroup">{rows.map((row, index) => {
        const product = productForRow(row, productsById)
        return <tr key={row.key || index} role="row">
          <td role="cell" className="pending-material-photo">
            <ReferencePhoto image={product?.image} model={row.model || row.name} caption={product?.caption} />
          </td>
          <td role="cell" className="pending-material-product">
            <div className="pending-material-product-info">
              {toggle && row.canOrder && <input type="checkbox" aria-label={`Seleccionar ${row.model || row.name} de ${row.client || 'servicio sin cliente'}`}
                checked={selected.includes(row.key)} disabled={busy || (selected.length >= 200 && !selected.includes(row.key))} onChange={() => toggle(row.key)} />}
              <div><strong>{row.name}</strong>{row.model && row.model !== row.name && <small>{row.model}</small>}</div>
            </div>
          </td>
          <td role="cell" className="pending-material-quantity"><span aria-hidden="true">{quantityLabel}</span> {row.quantity.toLocaleString('es-AR')}</td>
          <td role="cell">{row.client || 'Sin cliente'}</td>
          <td role="cell">{row.service || 'Sin tipo de servicio'}</td>
          <td role="cell" className="pending-material-date">{row.date ? <>
            <time dateTime={row.date}>{row.date.split('-').reverse().join('/')}</time>
            {row.time && <small>{row.time}</small>}
          </> : 'Sin fecha'}</td>
          {receiptCell && <td>{receiptCell(row, product)}</td>}
        </tr>
      })}</tbody>
    </table>
  </div>
}

export default function PendingMaterialsDialog({ close, embedded = false, initialView = 'pending', receiptCell, remainingFor }) {
  const { products } = useProductCatalog()
  const productsById = useMemo(() => new Map(products.map(product => [product.id, product])), [products])
  const [data, setData] = useState(null)
  const [view, setView] = useState(initialView)
  const [onlyOutstanding, setOnlyOutstanding] = useState(embedded && initialView === 'ordered')
  useEffect(() => setView(initialView), [initialView])
  const [selected, setSelected] = useState([])
  const [number, setNumber] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  const attempt = useRef(null)
  const submitting = useRef(false)
  useEffect(() => {
    const reloadOrders = () => setRefresh(value => value + 1)
    window.addEventListener('pignus-inventory-changed', reloadOrders)
    return () => window.removeEventListener('pignus-inventory-changed', reloadOrders)
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    requestJson(endpoint, { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (!controller.signal.aborted) setData(result)
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [refresh])
  const toggle = key => setSelected(keys => keys.includes(key) ? keys.filter(value => value !== key) : [...keys, key])
  const reload = () => {
    setError('')
    setSelected([])
    setRefresh(value => value + 1)
  }
  async function register(event) {
    event.preventDefault()
    if (submitting.current || loading || !number.trim() || !selected.length) return
    const items = data.pending.filter(row => selected.includes(row.key)).map(({ key, quantity }) => ({ key, quantity }))
    if (items.length !== selected.length) return
    const draft = { number: number.trim(), items }
    const key = JSON.stringify(draft)
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() }
    submitting.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await requestJson(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...draft, commandId: attempt.current.id })
      })
      setData(result)
      setSelected([])
      setNumber('')
      setNotice(`Pedido ${draft.number} registrado.`)
      window.dispatchEvent(new Event(materialOrdersChanged))
      attempt.current = null
    } catch (failure) {
      if (failure.status === 409) reload()
      setError(failure.message)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  const ordersShown = (data?.orders || []).map(order => onlyOutstanding && remainingFor
    ? { ...order, items: order.items.filter(row => remainingFor(order, row) > 0) } : order).filter(order => order.items.length)
  const Wrapper = embedded ? React.Fragment : 'div'
  return <Wrapper {...(embedded ? {} : { className: 'modal-layer' })}>
    <section className={embedded ? 'inventory-purchasing' : 'modal pending-materials-dialog'} role={embedded ? undefined : 'dialog'} aria-modal={embedded ? undefined : true} aria-label={embedded ? 'Pedidos al proveedor' : 'Materiales por pedir'}>
      {!embedded && <><button title="Cerrá el listado de materiales por pedir." className="close-modal" type="button" aria-label="Cerrar" disabled={busy} onClick={close}><Icon name="close" /></button>
      <h2 id="pending-materials-title">Materiales por pedir</h2></>}
      <div className="pending-materials-toolbar">
        <div role="group" aria-label="Estado de los materiales">
          <button title="Mostrá los artículos pendientes de pedir al proveedor." type="button" className={view === 'pending' ? 'primary' : 'secondary'} aria-pressed={view === 'pending'} onClick={() => setView('pending')}>Pendientes de pedir</button>
          <button title="Mostrá los artículos con número de pedido asignado." type="button" className={view === 'ordered' ? 'primary' : 'secondary'} aria-pressed={view === 'ordered'} onClick={() => setView('ordered')}>Pedidos al proveedor</button>
        </div>
        <button title="Volvé a cargar el listado de materiales del proveedor." type="button" className="secondary" disabled={busy || loading} onClick={reload}><Icon name="refresh" size={16} />Actualizar</button>
      </div>
      {loading && <p role="status">Cargando materiales…</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {data && view === 'pending' && <>
        {data.canManage && data.pending.some(row => row.canOrder) && <form className="pending-materials-order" onSubmit={register}>
          <label>Número de pedido del proveedor
            <input required maxLength={100} disabled={busy || loading} value={number} onChange={event => setNumber(event.target.value)} />
          </label>
          <button title="Registrá el número de pedido para los artículos seleccionados." className="primary" disabled={busy || loading || !selected.length || !number.trim()}>
            {busy ? 'Registrando…' : selected.length ? `Registrar pedido (${selected.length})` : 'Registrar pedido'}
          </button>
        </form>}
        {data.pending.length ? <MaterialsTable rows={data.pending} productsById={productsById} selected={selected} toggle={toggle} busy={busy || loading} /> :
          <p className="empty-state">No hay materiales pendientes de pedir al proveedor.</p>}
      </>}
      {data && view === 'ordered' && remainingFor && <label className="inventory-receipt-filter"><input type="checkbox"
        checked={onlyOutstanding} onChange={event => setOnlyOutstanding(event.target.checked)} />Solo artículos pendientes de recibir</label>}
      {data && view === 'ordered' && (ordersShown.length ? <div className="pending-materials-orders">
        {ordersShown.map(order => <details key={order.id}>
          <summary><strong>Pedido {order.number}</strong><span>{dateFormat.format(new Date(order.createdAt))}{order.by && ` · ${order.by}`}</span></summary>
          <MaterialsTable rows={order.items} productsById={productsById} receiptCell={receiptCell && ((row, product) => receiptCell(order, row, product))} />
        </details>)}
      </div> : <p className="empty-state">{onlyOutstanding ? 'No hay artículos pendientes de recibir.' : 'Todavía no hay pedidos registrados.'}</p>)}
    </section>
  </Wrapper>
}
