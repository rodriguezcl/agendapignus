import React, { useMemo, useRef, useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import { useInventory } from '../application/useInventory.mjs'
import ServiceInventory, { InventoryProduct } from './ServiceInventory.jsx'
import { pendingServiceIds, returnGroups, serviceFinished, serviceLabel } from './PersonalInventoryRows.mjs'
import '../../products/presentation/products.css'
import './personal-inventory.css'

function ReturnList({ groups, products, run, busy }) {
  const [selected, setSelected] = useState({})
  const items = groups.flatMap(group => group.lines).filter(row => Object.hasOwn(selected, row.id) && row.quantity > row.declaredQuantity)
  const valid = items.length > 0 && items.every(row => Number.isSafeInteger(+selected[row.id]) && +selected[row.id] > 0 && +selected[row.id] <= row.quantity - row.declaredQuantity)
  function choose(id, value) {
    setSelected(previous => {
      const next = { ...previous }
      if (value === undefined) delete next[id]
      else next[id] = value
      return next
    })
  }
  async function declare() {
    if (await run({ type: 'declareReturn', items: items.map(row => ({ returnId: row.id, quantity: +selected[row.id] })) }, 'Entrega declarada. Central debe confirmar la recepción.')) setSelected({})
  }
  if (!groups.length) return <p className="personal-inventory-empty">No tenés materiales pendientes de devolución.</p>
  return <div className="personal-inventory-panel">
    <div className="personal-inventory-heading"><h3>Materiales por devolver</h3>
      <button title="Informá qué materiales entregaste a Central." type="button" className="primary" disabled={busy || !valid} onClick={declare}><Icon name="check" size={16} />Declarar entrega{items.length > 0 ? ' (' + items.length + ')' : ''}</button></div>
    {groups.map(group => <details className="personal-return-group" key={group.productId}>
      <summary><InventoryProduct product={products.get(group.productId)} id={group.productId} /><span className="personal-return-counts">
        {group.pending > 0 && <strong>{group.pending} por devolver</strong>}{group.declared > 0 && <span>{group.declared} a confirmar por Depósito</span>}</span></summary>
      {group.lines.map(row => {
        const pending = row.quantity - row.declaredQuantity
        return <div key={row.id} className="personal-inventory-return-line">
          <div><strong>{row.serviceName || 'Stock en custodia'}</strong>
            {row.createdAt && <small>{new Date(row.createdAt).toLocaleDateString('es-AR')}</small>}
            {row.declaredQuantity > 0 && <small>{row.declaredQuantity} en espera de recepción</small>}</div>
          {pending > 0 && <div className="personal-inventory-actions"><label className="personal-inventory-check"><input type="checkbox" checked={Object.hasOwn(selected, row.id)}
            onChange={e => choose(row.id, e.target.checked ? pending : undefined)} />Entregar</label>
            {Object.hasOwn(selected, row.id) && <label>Unidades<input type="number" inputMode="numeric" min="1" step="1" max={pending} value={selected[row.id]} onChange={e => choose(row.id, e.target.value)} /></label>}
          </div>}
        </div>
      })}
    </details>)}
  </div>
}

function StockList({ balances, products, kits, run, busy, locationId }) {
  const [editing, setEditing] = useState('')
  const [quantity, setQuantity] = useState('1')
  const quantities = new Map(balances.map(row => [row.productId, row.available]))
  const completeKits = (kits || []).filter(kit => kit.items.length).map(kit => ({ ...kit, count: Math.min(...kit.items.map(item => Math.floor((quantities.get(item.productId) || 0) / item.quantity))) })).filter(kit => kit.count > 0)
  return <section className="personal-inventory-panel">
    <h3>Materiales a mi cargo</h3>
    {completeKits.length > 0 && <details className="personal-inventory-details"><summary>Kits que podés armar con tu stock</summary>
      {completeKits.map(kit => <p key={kit.id}>{kit.name} · {kit.count} completos</p>)}</details>}
    {balances.length === 0 && <p>No tenés materiales en custodia.</p>}
    {balances.map(row => <div className="personal-inventory-line" key={row.productId}>
      <InventoryProduct product={products.get(row.productId)} id={row.productId} />
      <div className="personal-inventory-actions personal-stock-counts"><strong>{row.quantity} en custodia</strong><span>{row.available} {row.available === 1 ? 'disponible' : 'disponibles'}</span>
        {row.available > 0 && editing !== row.productId && <button title="Seleccioná materiales para devolver al depósito central." type="button" className="secondary small" disabled={busy}
          onClick={() => { setEditing(row.productId); setQuantity('1') }}>Devolver a Central</button>}</div>
      {editing === row.productId && <div className="personal-inventory-form"><label>Unidades para devolver<input type="number" min="1" max={row.available} inputMode="numeric" value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
        <button title="Cancelá la selección de materiales a devolver." type="button" className="secondary" disabled={busy} onClick={() => setEditing('')}>Cancelar</button>
        <button title="Agregá estos materiales a tu lista de devoluciones pendientes." type="button" className="primary" disabled={busy || !Number.isSafeInteger(+quantity) || +quantity <= 0 || +quantity > row.available}
          onClick={async () => { if (await run({ type: 'requestReturn', locationId, productId: row.productId, quantity: +quantity }, 'Agregado a Mis devoluciones.')) setEditing('') }}>Agregar a Mis devoluciones</button>
      </div>}
    </div>)}
  </section>
}

function ConfirmedReturns({ movements, products, locationId }) {
  const [expanded, setExpanded] = useState(false)
  const receipts = useMemo(() => (movements || []).filter(move => move.type === 'confirmReturn' && move.fromId === locationId), [movements, locationId])
  if (!receipts.length) return null
  return <details className="personal-inventory-panel personal-inventory-details" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}><summary>Devoluciones recibidas por Central</summary>
    {expanded && receipts.map(move => <div key={move.id} className="personal-inventory-line">
      <InventoryProduct product={products.get(move.productId)} id={move.productId} />
      <div><strong>{move.quantity} recibidas</strong><small>{[move.at && new Date(move.at).toLocaleDateString('es-AR'), move.actorName, move.serviceName].filter(Boolean).join(' · ')}</small></div>
    </div>)}
  </details>
}

export default function PersonalInventory({ mode = 'stock', user, focusedServiceId = '' }) {
  const { inventory, loading, error, refresh, command } = useInventory(true, focusedServiceId, mode === 'returns' && !focusedServiceId ? 'receipts' : 'balances')
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const [serviceId, setServiceId] = useState('')
  const inFlight = useRef(false)
  const locationId = 'person:' + user.id
  const products = useMemo(() => new Map((inventory?.products || []).map(product => [product.id, product])), [inventory?.products])
  const balances = (inventory?.balances || []).filter(row => row.locationId === locationId && row.quantity > 0)
  const allocations = (inventory?.allocations || []).filter(row => row.locationId === locationId)
  const pendingServices = pendingServiceIds(inventory?.services || [], allocations, locationId)
  const services = (inventory?.services || []).filter(service => pendingServices.has(String(service.id)) ||
    !serviceFinished(service) && (String(service.salesAgentId) === String(user.id) || service.technicianIds?.some(id => String(id) === String(user.id))))
  const selectedService = services.find(service => String(service.id) === serviceId)
  const focusedService = focusedServiceId && inventory?.services.find(item => String(item.id) === String(focusedServiceId))
  const groups = returnGroups(inventory?.returns, locationId)
  const byName = (a, b) => (products.get(a.productId)?.name || a.productId).localeCompare(products.get(b.productId)?.name || b.productId, 'es')
  async function run(payload, message) {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setFeedback(null)
    try { await command(payload); setFeedback({ message }); return true }
    catch (cause) { setFeedback({ error: true, message: cause.message || 'No se pudo registrar el movimiento.' }); return false }
    finally { setBusy(false); inFlight.current = false }
  }
  return <div className="personal-inventory">
    {!focusedServiceId && <div className="personal-inventory-heading"><p>{mode === 'returns' ? 'Consultá tus pendientes y marcá lo que entregás a Depósito.' : 'Consultá tu stock y registrá los materiales que usás en cada servicio.'}</p>
      <button title="Actualizá tus existencias y devoluciones pendientes." type="button" className="secondary" disabled={busy || loading} onClick={refresh}><Icon name="refresh" size={16} />Actualizar</button></div>}
    {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'field-error' : 'personal-inventory-notice'}>{feedback.message}</p>}
    {error && <p className="field-error" role="alert">{error.message || String(error)} <button title="Volvé a consultar los datos de tu inventario." type="button" className="secondary" onClick={refresh}>Reintentar</button></p>}
    {loading && !inventory && <p role="status">Consultando inventario…</p>}
    {inventory && focusedServiceId && (focusedService ?
      <ServiceInventory service={focusedService} {...{ inventory, locationId, products, run, busy }} /> :
      <p>No hay materiales de este servicio disponibles para tu usuario.</p>)}
    {inventory && !focusedServiceId && (mode === 'returns' ? <><ReturnList groups={groups.sort(byName)} {...{ products, run, busy }} /><ConfirmedReturns movements={inventory.movements} {...{ products, locationId }} /></> : <>
      <StockList balances={balances.sort(byName)} kits={inventory.kits} {...{ locationId, products, run, busy }} />
      {(services.length > 0 || allocations.length > 0) && <section className="personal-inventory-panel"><h3>Materiales por servicio</h3>
        <label>Servicio<AlphabeticalSelect aria-label="Servicio" value={selectedService ? serviceId : ''} onChange={e => setServiceId(e.target.value)}>
          <option value="">Seleccionar servicio</option>{services.map(service => <option key={service.id} value={String(service.id)}>{serviceLabel(service)}{pendingServices.has(String(service.id)) ? ' · Materiales a rendir' : ''}</option>)}
        </AlphabeticalSelect></label>
        {selectedService && <ServiceInventory key={serviceId} service={selectedService} {...{ inventory, locationId, products, run, busy }} />}
      </section>}
    </>)}
  </div>
}
