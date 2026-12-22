import React, { useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import { ReferencePhoto } from '../../products/presentation/ReferencePhoto.jsx'
import { personalAllocations, serviceFinished, settlementItems } from './PersonalInventoryRows.mjs'
import './personal-inventory.css'

export function InventoryProduct({ product, id }) {
  return <div className="personal-inventory-product">
    <ReferencePhoto image={product?.image} model={product?.model || id} />
    <div><strong>{product?.name || product?.model || id}</strong>{product?.model && <small>{product.model}</small>}</div>
  </div>
}

export function SettlementChecks({ rows, products, selected, onChange, intermediate, disabled }) {
  const totals = settlementItems(rows, selected)
  const installed = totals.reduce((sum, item) => sum + item.installed, 0)
  const left = kind => rows.reduce((sum, row, index) => sum + (row.kind === kind ? row.quantity - totals[index].installed : 0), 0)
  return <fieldset className="personal-inventory-panel personal-settlement" disabled={disabled}>
    <legend>Materiales instalados</legend>
    <p>Marcá lo que instalaste de los materiales a tu cargo. Podés ajustar la cantidad de cada artículo.</p>
    {rows.map(row => {
      const product = products.get(row.productId)
      const quantity = selected[row.id]
      const name = product?.name || row.productId
      return <div className="personal-inventory-line" key={row.id}>
        <InventoryProduct product={product} id={row.productId} />
        <small>Recibiste {row.quantity}{row.kind === 'opportunity' ? ' de tu stock para venta inmediata' : ' para este servicio'}</small>
        <div className="personal-inventory-actions">
          <label className="personal-inventory-check"><input type="checkbox" aria-label={'Marcar como instalado ' + name}
            checked={quantity !== undefined} onChange={e => onChange(row.id, e.target.checked ? row.quantity : undefined)} /> Instalado</label>
          {quantity !== undefined && row.quantity > 1 && <label>Unidades instaladas
            <input type="number" inputMode="numeric" min="1" max={row.quantity} step="1" value={quantity}
              onChange={e => onChange(row.id, e.target.value)} /></label>}
        </div>
      </div>
    })}
    <div className="personal-inventory-summary" aria-live="polite">
      <strong>{installed || 0} instaladas</strong>
      {intermediate ? <span>{left('issued') + left('opportunity')} para la próxima jornada</span> :
        <><span>{left('issued')} por devolver</span>{left('opportunity') > 0 && <span>{left('opportunity')} vuelven a tu stock libre</span>}</>}
    </div>
  </fieldset>
}

export function validSettlement(rows, selected) {
  return rows.every(row => !Object.hasOwn(selected, row.id) ||
    Number.isSafeInteger(Number(selected[row.id])) && Number(selected[row.id]) >= 1 && Number(selected[row.id]) <= row.quantity)
}

export function changeChecked(setSelected, id, value) {
  setSelected(previous => {
    const next = { ...previous }
    if (value === undefined) delete next[id]
    else next[id] = value
    return next
  })
}

function AssignStock({ inventory, service, locationId, products, run, busy }) {
  const [productId, setProductId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const available = inventory.balances.filter(row => row.locationId === locationId && row.available > 0)
  const balance = available.find(row => row.productId === productId)
  const kit = (inventory.kits || []).find(item => 'kit:' + item.id === productId)
  const maximum = kit?.items?.length ? Math.min(...kit.items.map(item =>
    Math.floor((available.find(row => row.productId === item.productId)?.available || 0) / item.quantity))) : balance?.available
  const valid = Number.isSafeInteger(+quantity) && +quantity > 0 && +quantity <= maximum
  function assign() {
    const line = kit ? { items: kit.items.map(item => ({ productId: item.productId, quantity: item.quantity * Number(quantity) })) } : { productId, quantity: Number(quantity) }
    return run({ type: 'assign', serviceId: service.id, locationId, ...line }, 'Material asignado al servicio.')
  }
  if (!available.length) return null
  return <details className="personal-inventory-details">
    <summary>Usar materiales de mi stock</summary>
    <div className="personal-inventory-form">
      <label>Producto<AlphabeticalSelect value={productId} onChange={e => { setProductId(e.target.value); setQuantity('1') }}>
        <option value="">Seleccionar producto</option>
        {available.map(row => <option key={row.productId} value={row.productId}>{[products.get(row.productId)?.name || row.productId, products.get(row.productId)?.model].filter(Boolean).join(' · ')} ({row.available} disponibles)</option>)}
        {(inventory.kits || []).filter(item => item.items.length && item.items.every(component => available.some(row => row.productId === component.productId && row.available >= component.quantity))).map(item => <option key={'kit:' + item.id} value={'kit:' + item.id}>Kit · {item.name}</option>)}
      </AlphabeticalSelect></label>
      <label>Unidades<input type="number" min="1" max={maximum} inputMode="numeric" value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
      <button title="Vinculá materiales de tu stock con este servicio." type="button" className="secondary" disabled={busy || !valid} onClick={assign}>
        <Icon name="plus" size={16} />Asignar al servicio</button>
    </div>
  </details>
}

function Handover({ locations, rows, service, products, run, busy }) {
  const [allocationId, setAllocationId] = useState('')
  const [toId, setToId] = useState('')
  const [quantity, setQuantity] = useState('1')
  const row = rows.find(item => item.id === allocationId)
  const members = new Set([...(service.technicianIds || []), service.salesAgentId].filter(Boolean).map(id => 'person:' + id))
  const colleagues = locations.filter(location => location.type === 'person' && location.id !== rows[0]?.locationId && members.has(location.id))
  if (!rows.length || !colleagues.length) return null
  return <details className="personal-inventory-details">
    <summary>Transferir a un compañero del servicio</summary>
    <div className="personal-inventory-form">
      <label>Material<AlphabeticalSelect value={allocationId} onChange={e => { setAllocationId(e.target.value); setQuantity('1') }}>
        <option value="">Seleccionar material</option>{rows.map(line => <option key={line.id} value={line.id}>{products.get(line.productId)?.name || line.productId} · {line.quantity}</option>)}
      </AlphabeticalSelect></label>
      <label>Recibido por<AlphabeticalSelect value={toId} onChange={e => setToId(e.target.value)}>
        <option value="">Seleccionar colaborador</option>{colleagues.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
      </AlphabeticalSelect></label>
      <label>Unidades<input type="number" min="1" max={row?.quantity} inputMode="numeric" value={quantity} onChange={e => setQuantity(e.target.value)} /></label>
      <button title="Confirmá el cambio de custodia de los materiales." type="button" className="secondary" disabled={busy || !row || !toId || !Number.isSafeInteger(+quantity) || +quantity < 1 || +quantity > row.quantity}
        onClick={() => run({ type: 'handover', serviceId: service.id, allocationId, toId, quantity: +quantity }, 'Traspaso registrado.')}>Registrar traspaso</button>
    </div>
  </details>
}

export default function ServiceInventory({ service, inventory, locationId, products, run, busy }) {
  const rows = personalAllocations(inventory, locationId, service.id)
  const [selected, setSelected] = useState({})
  const isClosed = serviceFinished(service)
  return <section className="personal-inventory-service">
    <h3>{service.client || service.service || 'Materiales del servicio'}</h3>
    {!isClosed && <AssignStock {...{ service, locationId, products, inventory, run, busy }} />}
    {rows.length ? <>
      {!isClosed && <Handover {...{ service, rows, products, run, busy }} locations={inventory.locations} />}
      <SettlementChecks {...{ rows, products, selected }} onChange={(id, value) => changeChecked(setSelected, id, value)} disabled={busy} intermediate={service.intermediate} />
      <button title="Confirmá qué cantidades se instalaron y cuáles quedaron sin usar." type="button" className="primary" disabled={busy || !validSettlement(rows, selected)}
        onClick={() => run({ type: 'settle', serviceId: service.id, items: settlementItems(rows, selected) }, 'Rendición de materiales registrada.')}>
        <Icon name="check" size={16} />Confirmar cantidades</button>
    </> : <p>No tenés materiales pendientes de rendir en este servicio.</p>}
  </section>
}
