import React, { useRef, useState } from 'react'
import { normalizeSearchText } from '../../../domain/shared/normalization.mjs'
import EditorModal from '../../../components/ui/EditorModal.jsx'
import Icon from '../../../components/ui/Icon.jsx'
import ProductBarcodeInput from '../../products/presentation/ProductBarcodeInput.jsx'
import { findProductByBarcode } from '../../products/domain/product-barcode.mjs'
import { byName, ProductCell, serviceLabel } from './InventoryAdminDetails.jsx'

const titles = { archiveLocation: 'Archivar ubicación', createKit: 'Nuevo kit', createLocation: 'Nueva ubicación', receive: 'Registrar ingreso a Central', reserve: 'Reservar para un servicio',
  release: 'Liberar reserva', transfer: 'Entregar materiales', requestReturn: 'Solicitar devolución', confirmReturn: 'Confirmar recepción en Central' }
const actions = { archiveLocation: 'Archivar ubicación', createKit: 'Crear kit', createLocation: 'Crear ubicación', receive: 'Registrar ingreso', reserve: 'Reservar unidades', release: 'Liberar unidades',
  transfer: 'Registrar entrega', requestReturn: 'Solicitar devolución', confirmReturn: 'Confirmar recepción' }

function Choice({ label, value, options, onChange, required = true }) {
  const [query, setQuery] = useState('')
  const choices = [...options].sort(byName)
  const search = choices.length > 30
  const words = normalizeSearchText(query).split(/\s+/).filter(Boolean)
  const visible = choices.filter(option => String(option.id) === value || !search || words.every(word => normalizeSearchText(option.name).includes(word)))
  return <div className="inventory-choice">
    {search && <label>Buscar {label.toLocaleLowerCase('es-AR')}<input type="search" value={query} placeholder="Escribí para filtrar"
      onChange={event => setQuery(event.target.value)} /></label>}
    <label>{label}<select aria-label={label} required={required} value={value} onChange={event => onChange(event.target.value)}>
      <option value="">{visible.length ? 'Seleccionar' : 'Sin opciones disponibles'}</option>
      {visible.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
    </select></label>
  </div>
}

function Units({ value, max, onChange, label = 'Cantidad', min = 1 }) {
  return <label>{label}<input aria-label={label} required type="number" inputMode="numeric" min={min} max={max} step="1" value={value}
    onChange={event => onChange(event.target.value)} /></label>
}
const validAmount = (value, max) => Number.isSafeInteger(Number(value)) && Number(value) >= 1 && Number(value) <= max
const closedStates = new Set(['Cancelado', 'Completado', 'Avance registrado', 'Reprogramado'])

export default function InventoryAdminForm({ dialog, inventory, products, command, onClose, onSuccess }) {
  const { type, allocation, lines } = dialog
  const [locationType, setLocationType] = useState('person'), [reference, setReference] = useState('')
  const [target, setTarget] = useState(''), [serviceId, setService] = useState(String(allocation?.serviceId || ''))
  const [kitName, setKitName] = useState(''), [kitId, setKitId] = useState(''), [kitCount, setKitCount] = useState(1)
  const [purpose, setPurpose] = useState(allocation ? 'service' : 'free')
  const [items, setItems] = useState([{ productId: allocation?.productId || dialog.productId || '', quantity: allocation?.quantity || 1 }])
  const [quantities, setQuantities] = useState({})
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [dirty, setDirty] = useState(false)
  const sending = useRef(false)
  const fromId = allocation?.locationId || dialog.locationId || inventory.centralId
  const origin = inventory.locations.find(row => row.id === fromId)
  const service = inventory.services.find(row => String(row.id) === serviceId)
  const bound = type === 'reserve' || (type === 'transfer' && purpose === 'service')
  const beneficiaries = [service?.salesAgentId, ...(service?.technicianIds || [])].filter(value => value != null).map(String)
  const destinations = inventory.locations.filter(row => row.id !== fromId && (!bound ||
    (row.type === 'person' && beneficiaries.includes(String(row.referenceId)))))
  const sourceBalances = new Map(inventory.balances.filter(row => row.locationId === fromId).map(row => [row.productId, row.available]))
  const materialIds = new Set(service?.materials?.map(line => line.productId))
  const covered = new Map()
  if (bound && serviceId) {
    for (const row of [...inventory.allocations, ...inventory.installed]) {
      if (row.serviceId === serviceId) covered.set(row.productId, (covered.get(row.productId) || 0) + row.quantity)
    }
  }
  const maxFor = id => {
    if (allocation) return allocation.quantity
    if (['receive', 'createKit'].includes(type)) return 1000000000
    const balance = sourceBalances.get(id) || 0
    if (!bound || !service) return balance
    const demand = service.materials?.find(row => row.productId === id)?.quantity
    if (demand == null) return balance
    return Math.max(0, Math.min(balance, demand - (covered.get(id) || 0)))
  }
  const productOptions = [...products.values()].filter(product => (type !== 'createKit' || product.active !== false) &&
    maxFor(product.id) > 0 && (!bound || service && (!materialIds.size || materialIds.has(product.id)))).map(product => ({ id: product.id,
    name: [product.model, product.name].filter(Boolean).join(' · ') }))
  const candidates = inventory.candidates?.[locationType === 'vehicle' ? 'vehicles' : 'people'] || []
  const newLocations = candidates.filter(row => !inventory.locations.some(existing => existing.type === locationType && String(existing.referenceId) === String(row.id)))
  function changeItem(index, patch) {
    setItems(previous => previous.map((row, i) => i === index ? { ...row, ...patch } : row))
  }
  function scanReceiptItem(code) {
    const product = findProductByBarcode(products.values(), code)
    if (!product) return { error: 'El código no está vinculado a un producto activo.' }
    if (items[0].productId !== product.id) changeItem(0, { productId: product.id, quantity: 1 })
    setDirty(true)
    setError('')
    return { message: `${product.model} seleccionado. Ingresá la cantidad contada en Central.` }
  }
  function scanDeliveryItem(code) {
    const product = findProductByBarcode(products.values(), code)
    if (!product) return { error: 'El código no está vinculado a un producto activo.' }
    const { id, model } = product
    if (materialIds.size && !materialIds.has(id)) return { error: `${model} no figura entre los materiales de este servicio.` }
    const index = items.findIndex(row => row.productId === id)
    const quantity = index < 0 ? 1 : Number(items[index].quantity) + 1
    if (!validAmount(quantity, maxFor(id))) {
      return { error: `Revisá la cantidad de ${model}. Podés entregar hasta ${maxFor(id)} unidades para este servicio.` }
    }
    const line = { productId: id, quantity }
    const position = index < 0 ? items.findIndex(row => !row.productId) : index
    if (position < 0) setItems(previous => [...previous, line])
    else changeItem(position, line)
    setDirty(true)
    setError('')
    return { message: `${model} · Cantidad: ${quantity}` }
  }
  function changeService(id) {
    setService(id); setTarget(''); setItems([{ productId: '', quantity: 1 }])
  }
  function addKit() {
    const kit = inventory.kits.find(row => row.id === kitId)
    if (!kit || !validAmount(kitCount, Number.MAX_SAFE_INTEGER)) return
    const next = new Map(items.filter(row => row.productId).map(row => [row.productId, Number(row.quantity)]))
    for (const part of kit.items) next.set(part.productId, (next.get(part.productId) || 0) + part.quantity * Number(kitCount))
    if ([...next].some(([id, quantity]) => !productOptions.some(option => option.id === id) || !validAmount(quantity, maxFor(id)))) {
      setError('Revisá los componentes del kit. Algún artículo supera las unidades disponibles para esta entrega.')
      return
    }
    setError(''); setDirty(true); setItems([...next].map(([productId, quantity]) => ({ productId, quantity })))
  }
  function payload() {
    if (type === 'archiveLocation') return { type, locationId: fromId }
    if (type === 'createLocation') return reference && { type, locationType, referenceId: reference }
    if (type === 'confirmReturn') {
      const selected = lines.filter(row => Number(quantities[row.id]) > 0)
      return selected.length > 0 && selected.every(row => validAmount(quantities[row.id], row.quantity)) &&
        { type, items: selected.map(row => ({ returnId: row.id, quantity: Number(quantities[row.id]) })) }
    }
    const firstCount = type === 'receive' && items[0].productId && String(items[0].quantity) === '0' && !sourceBalances.has(items[0].productId)
    if (!firstCount && !items.every(row => row.productId && validAmount(row.quantity, maxFor(row.productId)))) return null
    if (bound && !serviceId) return null
    const batch = items.map(row => ({ productId: row.productId, quantity: Number(row.quantity) }))
    if (type === 'createKit') return kitName.trim() && { type, name: kitName.trim(), items: batch }
    if (type === 'transfer') return target && { type, fromId, toId: target, ...(bound && { serviceId }),
      items: batch.map(row => allocation ? { ...row, allocationId: allocation.id } : row) }
    if (type === 'release') return { type, allocationId: allocation.id, quantity: batch[0].quantity }
    if (type === 'reserve') return { type, serviceId, ...batch[0] }
    if (type === 'requestReturn') return { type, locationId: fromId, ...batch[0] }
    return { type, ...batch[0] }
  }
  async function submit(event) {
    event.preventDefault()
    const input = payload()
    if (!input || sending.current) return
    sending.current = true; setBusy(true); setError('')
    try { await command(input); onSuccess(type) }
    catch (cause) { setError(cause.message || 'No se pudo registrar el movimiento.'); setBusy(false) }
    finally { sending.current = false }
  }
  return <EditorModal active eyebrow="INVENTARIO" title={titles[type]} onClose={onClose} busy={busy} dirty={dirty}>
    {({ requestClose }) => <form className="inventory-dialog inventory-form" onSubmit={submit} onChange={() => setDirty(true)}>
      {type === 'archiveLocation' ? <p>¿Archivar la ubicación de {origin?.name}? Sus movimientos quedarán en el historial.</p>
        : type === 'createLocation' ? <>
        <label>Tipo de ubicación<select value={locationType} onChange={event => { setLocationType(event.target.value); setReference('') }}>
          <option value="person">Colaborador</option><option value="vehicle">Vehículo</option></select></label>
        <Choice label={locationType === 'person' ? 'Colaborador' : 'Vehículo'} value={reference} onChange={setReference} options={newLocations} />
      </> : type === 'confirmReturn' ? <fieldset><legend>Unidades recibidas</legend>
        {lines.map(row => <div key={row.id} className="inventory-return-line">
          <div><ProductCell product={products.get(row.productId)} id={row.productId} /><small>{row.serviceName || 'Custodia libre'} · {row.quantity} por recibir</small></div>
          <Units label="Recibidas" min="0" max={row.quantity} value={quantities[row.id] ?? 0}
            onChange={quantity => setQuantities(previous => ({ ...previous, [row.id]: quantity }))} />
        </div>)}
      </fieldset> : <>
        {type === 'createKit' && <label>Nombre del kit<input required maxLength={100} value={kitName} onChange={event => setKitName(event.target.value)} /></label>}
        {type === 'receive' && <p className="inventory-context">Usá este ingreso para el recuento inicial o para una entrada sin pedido. Si tiene número de pedido, registrá la recepción desde Pedidos al proveedor.</p>}
        {!['receive', 'createKit'].includes(type) && <p className="inventory-context">{origin?.name}{allocation && ' · ' + allocation.serviceName}</p>}
        {type === 'transfer' && !allocation && <label>Destino de los materiales<select value={purpose} onChange={event => {
          setPurpose(event.target.value); changeService('')
        }}><option value="free">Custodia libre / venta inmediata</option><option value="service">Para un servicio</option></select></label>}
        {bound && !allocation && <Choice label="Servicio" value={serviceId} onChange={changeService}
          options={inventory.services.filter(row => !closedStates.has(row.status) &&
            !closedStates.has(row.technicalStatus)).map(row => ({ id: row.id, name: serviceLabel(row) || String(row.id) }))} />}
        {type === 'transfer' && <Choice label={bound ? 'Recibido por' : 'Ubicación de destino'} value={target} onChange={setTarget} options={destinations} />}
        {type === 'transfer' && !allocation && !dialog.productId && inventory.kits?.length > 0 &&
          <div className="inventory-kit-picker">
            <Choice label="Kit (opcional)" value={kitId} onChange={setKitId} options={inventory.kits} required={false} />
            <Units label="Kits" value={kitCount} onChange={setKitCount} />
            <button title="Incorporá los productos del kit seleccionado." type="button" className="secondary" disabled={!kitId} onClick={addKit}>Agregar kit</button>
          </div>}
        <fieldset><legend>{items.length > 1 ? 'Productos' : 'Producto'}</legend>
          {type === 'receive' && !dialog.productId &&
            <ProductBarcodeInput single onScan={scanReceiptItem} disabled={busy} />}
          {type === 'transfer' && bound && service && !allocation && !dialog.productId &&
            <ProductBarcodeInput key={serviceId} onScan={scanDeliveryItem} disabled={busy} />}
          {items.map((line, index) => <div key={index} className="inventory-material-line">
            {allocation || dialog.productId ? <ProductCell product={products.get(line.productId)} id={line.productId} /> :
              <Choice label="Producto" value={line.productId} onChange={productId => changeItem(index, { productId, quantity: 1 })}
                options={productOptions.filter(option => !items.some((other, otherIndex) => otherIndex !== index && other.productId === option.id))} />}
            <Units value={line.quantity} min={type === 'receive' && !sourceBalances.has(line.productId) ? 0 : 1} max={maxFor(line.productId)}
              onChange={quantity => changeItem(index, { quantity })} />
            {items.length > 1 && <button title="Quitá este producto de la lista antes de guardar." type="button" className="secondary" aria-label="Quitar producto" onClick={() => {
              setItems(previous => previous.filter((_, i) => i !== index)); setDirty(true)
            }}><Icon name="trash" size={16} /></button>}
          </div>)}
          {['transfer', 'createKit'].includes(type) && !allocation && !dialog.productId && items.length < productOptions.length &&
            <button title="Agregá otro producto a la operación en curso." type="button" className="secondary" onClick={() => setItems(previous => [...previous, { productId: '', quantity: 1 }])}>
              <Icon name="plus" size={16} />Agregar producto</button>}
        </fieldset>
      </>}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="inventory-actions"><button title="Cerrá sin registrar cambios en el inventario." type="button" className="secondary" disabled={busy} onClick={requestClose}>Cancelar</button>
        <button title={`Confirmá la operación de inventario «${actions[type]}».`} type="submit" className="primary" disabled={busy || !payload()}><Icon name="check" size={16} />{busy ? 'Guardando…' : actions[type]}</button>
      </div>
    </form>}
  </EditorModal>
}
