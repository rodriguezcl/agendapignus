import React, { useEffect, useState } from 'react'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import { normalizeSearchText } from '../../../domain/shared/normalization.mjs'
import { ReferencePhoto } from '../../products/presentation/ReferencePhoto.jsx'
import EditorModal from '../../../components/ui/EditorModal.jsx'

export const byName = (left, right) => left.name.localeCompare(right.name, 'es-AR', { sensitivity: 'base', numeric: true })
export const locationType = { central: 'Depósito central', person: 'Colaborador', vehicle: 'Vehículo' }
export const operationName = {
  archiveLocation: 'Baja de ubicación', createKit: 'Alta de kit', handover: 'Traspaso de custodia', createLocation: 'Alta de ubicación',
  receive: 'Ingreso a Central', adjustStock: 'Ajuste por recuento en Central', reserve: 'Reserva de servicio', release: 'Liberación de reserva',
  transfer: 'Traslado', assign: 'Asignación a servicio', report: 'Rendición de instalación', install: 'Instalación',
  requestReturn: 'Solicitud de devolución', declareReturn: 'Entrega declarada', confirmReturn: 'Devolución recibida'
}
const dates = new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Argentina/Buenos_Aires' })
export const momentLabel = value => value && Number.isFinite(Date.parse(value)) ? dates.format(new Date(value)) : '—'
export const serviceLabel = row => [row?.client, row?.service, row?.date?.split('-').reverse().join('/')].filter(Boolean).join(' · ')

export function ProductCell({ product, id }) {
  return <div className="inventory-item"><ReferencePhoto image={product?.image} model={product?.model || id} caption={product?.name} />
    <span><strong>{product?.name || product?.model || id}</strong>{product?.model && <small>{product.model}</small>}</span></div>
}

export function StockDetails({ product, inventory, employees = [], vehicles = [], command, onClose, onSuccess }) {
  const [draft, setDraft] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const people = new Map(employees.filter(row => row.status !== 'Inactivo').map(person => [String(person.id),
    person.name || [person.firstName, person.lastName].filter(Boolean).join(' ')]))
  const fleet = new Map(vehicles.filter(row => row.status !== 'Inactivo').map(vehicle => [String(vehicle.id),
    [vehicle.plate, [vehicle.brand, vehicle.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ')]))
  const locations = new Map(inventory.locations.map(location => {
    const names = location.type === 'vehicle' ? fleet : location.type === 'person' ? people : null
    return [location.id, names?.get(String(location.referenceId)) || location.name]
  }))
  const rows = inventory.balances.filter(row => row.productId === product.id && row.quantity > 0)
  const returnsAt = row => row.returnQuantity ?? inventory.returns?.reduce((sum, item) =>
    sum + (item.locationId === row.locationId && item.productId === product.id ? item.quantity : 0), 0) ?? 0
  const counted = inventory.balances.some(row => row.productId === product.id)
  const total = rows.reduce((sum, row) => sum + row.quantity, 0)
  const central = inventory.balances.find(row => row.locationId === inventory.centralId && row.productId === product.id)
  const available = central?.available ?? null
  const reserved = central?.reserved ?? 0
  const stale = draft && (draft.expectedAvailable !== available || draft.expectedReserved !== reserved)
  const value = draft?.value ?? String(available ?? '')
  const quantity = Number(value)
  const valid = value !== '' && Number.isInteger(quantity) && quantity >= 0 && quantity <= 1000000000
  const dirty = !!draft && value !== String(draft.expectedAvailable ?? '')
  const canSave = dirty && valid && quantity !== available && !stale && !busy
  async function submit(event) {
    event.preventDefault()
    if (!canSave) return
    setBusy(true)
    setError('')
    try {
      await command({ type: 'adjustStock', productId: product.id, quantity, expectedAvailable: available, expectedReserved: reserved })
      onSuccess()
    } catch (failure) {
      setError(failure.message || 'No se pudo guardar el recuento.')
      setBusy(false)
    }
  }
  return <EditorModal active title="Stock por ubicación" eyebrow="INVENTARIO" onClose={onClose} busy={busy} dirty={dirty}>
    {({ requestClose }) => <form className="inventory-dialog inventory-form" onSubmit={submit}>
      <ProductCell product={product} id={product.id} />
      {counted && <p className="inventory-context"><strong>{available ?? 0} {available === 1 ? 'disponible' : 'disponibles'} en Central</strong> · {total} en total</p>}
      {rows.length ? <div className="inventory-table-wrap"><table className="inventory-table"><thead><tr>
        <th>Ubicación</th><th>Existencias</th><th>Disponibles</th><th>Asignadas a servicios</th><th>Para devolver</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.locationId}><td>{locations.get(row.locationId)}</td>
          <td>{row.quantity}</td><td>{row.available}</td><td>{row.reserved - returnsAt(row)}</td>
          <td>{returnsAt(row)}</td></tr>)}</tbody>
      </table></div> : <p className="inventory-empty">{counted ? 'Sin existencias en las ubicaciones de Inventario.' : 'Este producto todavía no tiene un recuento inicial.'}</p>}
      <fieldset disabled={busy}>
        <legend>{central ? 'Editar stock de Central' : 'Recuento inicial en Central'}</legend>
        <label>Unidades disponibles en Central
          <input type="number" inputMode="numeric" min="0" max="1000000000" step="1" required value={value}
            onChange={event => {
              setError('')
              setDraft({ expectedAvailable: available, expectedReserved: reserved, value: event.target.value })
            }} />
        </label>
        <small>Ingresá la cantidad final libre, sin contar las reservas ni las unidades en otras ubicaciones. Podés indicar 0.</small>
        {stale ? <p role="alert" className="field-error">El stock cambió. Revisá el detalle y volvé a ingresar la cantidad.</p>
          : dirty && valid && <p className="inventory-context" role="status">Central quedará con <strong>{quantity + reserved} en total</strong> · {quantity} libres · {reserved} reservadas.</p>}
      </fieldset>
      {error && !stale && <p className="field-error" role="alert">{error}</p>}
      <div className="inventory-actions">
        <button title="Cerrá el detalle del stock por ubicación." type="button" className="secondary" disabled={busy} onClick={requestClose}>Cerrar</button>
        <button className="primary" type="submit" disabled={!canSave} title="Guardá el recuento de Central sin modificar las reservas ni la custodia.">
          {busy ? 'Guardando…' : central ? 'Guardar ajuste' : 'Guardar recuento'}
        </button>
      </div>
    </form>}
  </EditorModal>
}

export function Movements({ inventory, products, locations, readKey = inventory }) {
  const [filter, setFilter] = useState(''), [pageSize, setPageSize] = useState(50)
  const query = normalizeSearchText(filter)
  const [ledger, setLedger] = useState(null)
  const [retry, setRetry] = useState(0)
  // Start the first page alongside balances. Keep results scoped to the same user and refresh.
  const current = ledger?.readKey === readKey ? ledger : null
  const entries = current?.items || []
  // Load more on demand. A text search must also cover older pages.
  const needed = !current || (current.more && (query || pageSize > entries.length))
  useEffect(() => {
    if (!needed || current?.error) return
    const controller = new AbortController()
    const last = current?.items.at(-1)
    const cursor = last ? '&' + new URLSearchParams({ beforeAt: last.at, beforeId: last.id }) : ''
    requestJson('/api/inventory?view=ledger' + cursor, { signal: controller.signal, cache: 'no-store' })
      .then(result => {
        if (controller.signal.aborted) return
        if (!Array.isArray(result.movements) || (result.more && !result.movements.length)) throw new Error('No se pudo leer el historial de movimientos.')
        setLedger({ readKey, items: [...(current?.items || []), ...result.movements], more: result.more })
      })
      .catch(error => {
        if (!controller.signal.aborted) setLedger({ readKey, items: current?.items || [], error: error.message })
      })
    return () => controller.abort()
  }, [needed, current, readKey, retry])
  if (!inventory) return null
  const services = new Map(inventory.services.map(row => [String(row.id), serviceLabel(row)]))
  const rows = entries.map(row => {
    const product = products.get(row.productId)
    const from = row.fromName || locations.get(row.fromId)?.name || row.fromId || ''
    const to = row.toName || locations.get(row.toId)?.name || row.toId || ''
    const service = row.serviceName || services.get(String(row.serviceId)) || row.serviceId || ''
    const label = (operationName[row.type] || row.type) + (row.name ? ' · ' + row.name : '') +
      (row.type === 'adjustStock' ? ` · Disponibles: ${row.previousAvailable} → ${row.newAvailable}` : '')
    return { row, product, from, to, service, label }
  }).filter(({ row, product, from, to, service, label }) => !query || normalizeSearchText(
    [row.actorName, label, product?.name, product?.model, from, to, service].join(' ')
  ).includes(query)).sort((a, b) => String(b.row.at).localeCompare(String(a.row.at)))
  return <section className="inventory-panel" aria-label="Historial de movimientos">
    <div className="inventory-toolbar"><label>Buscar movimiento<input type="search" value={filter}
      placeholder="Producto, persona, ubicación o servicio" onChange={event => { setFilter(event.target.value); setPageSize(50) }} /></label></div>
    {current?.error && <p role="alert">{current.error} <button type="button" title="Reintentar la carga de movimientos" className="secondary" onClick={() => { setLedger(null); setRetry(v => v + 1) }}>Reintentar</button></p>}
    {needed && <p role="status">Cargando movimientos…</p>}
    {rows.length ? <div className="inventory-table-wrap"><table className="inventory-table"><thead><tr>
      <th>Fecha y hora</th><th>Movimiento</th><th>Producto</th><th>Cantidad</th><th>Desde / hacia</th><th>Registrado por</th>
    </tr></thead><tbody>{rows.slice(0, pageSize).map(({ row, product, from, to, service, label }) => <tr key={row.id}>
      <td>{momentLabel(row.at)}</td><td><strong>{label}</strong>{service && <small>{service}</small>}</td>
      <td>{product ? <ProductCell product={product} id={row.productId} /> : '—'}</td><td>{row.productId ? row.quantity : '—'}</td>
      <td>{[from, to].filter(Boolean).join(' → ') || '—'}</td><td>{row.actorName}</td>
    </tr>)}</tbody></table></div> : !needed && !current?.error && <p className="inventory-empty">{filter ? 'No se encontraron movimientos con esa búsqueda.' : 'Todavía no hay movimientos registrados.'}</p>}
    {(rows.length > pageSize || (!query && current?.more && !needed)) && <button title="Cargá más movimientos del historial de inventario." className="secondary" type="button" onClick={() => setPageSize(pageSize + 50)}>Ver más movimientos</button>}
  </section>
}

export function Returns({ inventory, products, locations, onReceive }) {
  const [state, setState] = useState('all')
  const groups = new Map()
  for (const line of inventory.returns) {
    if (!line.quantity || (state === 'declared' && !line.declaredQuantity) ||
      (state === 'due' && line.quantity <= line.declaredQuantity)) continue
    if (!groups.has(line.locationId)) groups.set(line.locationId, [])
    groups.get(line.locationId).push(line)
  }
  const sorted = [...groups].sort(([a], [b]) => String(locations.get(a)?.name).localeCompare(String(locations.get(b)?.name), 'es-AR'))
  return <section className="inventory-panel" aria-label="Devoluciones a Central">
    <div className="inventory-toolbar"><label>Estado<select value={state} onChange={event => setState(event.target.value)}>
      <option value="all">Todos</option><option value="declared">Recepción por confirmar</option><option value="due">Por devolver</option>
    </select></label></div>
    {!sorted.length && <p className="inventory-empty">No hay devoluciones pendientes para este estado.</p>}
    {sorted.map(([id, lines]) => <section key={id} className="inventory-card">
      <header className="inventory-card-header"><div><small>{locationType[locations.get(id)?.type]}</small><h3>{locations.get(id)?.name || id}</h3></div>
        <button title="Registrá la recepción de los materiales devueltos a Central." type="button" className="secondary" onClick={() => onReceive(lines)}>Confirmar recepción</button></header>
      <div className="inventory-table-wrap"><table className="inventory-table"><thead><tr><th>Producto</th><th>Servicio</th>
        <th>Desde</th><th>Por devolver</th><th>Por confirmar</th></tr></thead>
        <tbody>{lines.map(line => <tr key={line.id}><td><ProductCell product={products.get(line.productId)} id={line.productId} /></td>
          <td>{line.serviceName || 'Custodia libre'}</td><td>{momentLabel(line.createdAt)}</td>
          <td>{line.quantity - line.declaredQuantity}</td><td>{line.declaredQuantity}</td></tr>)}</tbody></table></div>
    </section>)}
  </section>
}
