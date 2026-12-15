import React, { useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import { byName, locationType, ProductCell } from './InventoryAdminDetails.jsx'

export default function InventoryAdminLocations({ inventory, products, onOpen }) {
  const [selected, setSelected] = useState(inventory.centralId)
  const locations = [...inventory.locations].sort(byName)
  const location = locations.find(row => row.id === selected) || locations.find(row => row.id === inventory.centralId)
  if (!location) return null
  const central = location.id === inventory.centralId
  const balances = inventory.balances.filter(row => row.locationId === location.id && row.quantity > 0)
    .sort((a, b) => String(products.get(a.productId)?.name).localeCompare(String(products.get(b.productId)?.name), 'es-AR'))
  const allocations = inventory.allocations.filter(row => row.locationId === location.id && row.quantity > 0 && row.serviceId)
  const available = new Map(balances.map(row => [row.productId, row.available]))
  const returns = new Map()
  for (const line of inventory.returns) {
    if (line.locationId === location.id) returns.set(line.productId, (returns.get(line.productId) || 0) + line.quantity)
  }
  const open = (type, extra) => onOpen({ type, locationId: location.id, ...extra })
  return <section className="inventory-panel" aria-label="Depósitos y custodia">
    <div className="inventory-toolbar"><label>Ubicación<select value={location.id} onChange={event => setSelected(event.target.value)}>
      {locations.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></label><div className="inventory-actions"><button title="Definí un conjunto de productos y sus cantidades." type="button" className="secondary" onClick={() => open('createKit')}>Nuevo kit</button>
      <button title="Creá una ubicación para llevar el control del stock." type="button" className="secondary" onClick={() => open('createLocation')}><Icon name="plus" size={16} />Nueva ubicación</button></div></div>
    <section className="inventory-card">
      <header className="inventory-card-header"><div>{!central && <small>{locationType[location.type]}</small>}<h3>{location.name}</h3></div>
        <div className="inventory-actions">
          {!central && balances.length === 0 && <button title="Archivá esta ubicación cuando ya no la utilices." type="button" className="secondary" onClick={() => open('archiveLocation')}>Archivar ubicación</button>}
          {central && <button title="Registrá las unidades que ingresan al depósito central." type="button" className="secondary" onClick={() => open('receive')}><Icon name="download" size={16} />Registrar ingreso</button>}
          {central && <button title="Apartá materiales de Central para un servicio." type="button" className="secondary" disabled={!balances.some(row => row.available > 0)} onClick={() => open('reserve')}>Reservar para servicio</button>}
          <button title="Registrá la entrega de materiales a otra ubicación." type="button" className="primary" disabled={!balances.some(row => row.available > 0) || locations.length < 2}
            onClick={() => open('transfer')}><Icon name="package" size={16} />Entregar materiales</button>
        </div>
      </header>
      {balances.length ? <div className="inventory-table-wrap"><table className="inventory-table">
        <thead><tr><th>Producto</th><th>Existencias</th><th>Disponibles</th><th>Asignadas a servicios</th>{!central && <><th>Para devolver</th><th>Acciones</th></>}</tr></thead>
        <tbody>{balances.map(row => <tr key={row.productId}><td><ProductCell product={products.get(row.productId)} id={row.productId} /></td>
          <td>{row.quantity}</td><td>{row.available}</td><td>{row.reserved - (returns.get(row.productId) || 0)}</td>{!central && <><td>{returns.get(row.productId) || 0}</td><td>
            <button title="Pedí que se devuelvan materiales a Central." className="secondary" type="button" disabled={!row.available}
              onClick={() => open('requestReturn', { productId: row.productId })}>Solicitar devolución</button>
          </td></>}</tr>)}</tbody>
      </table></div> : <p className="inventory-empty">Todavía no hay unidades en esta ubicación.</p>}
    </section>
    {inventory.kits?.length > 0 && <details className="inventory-kits"><summary>Kits disponibles en esta ubicación</summary>
      <ul>{inventory.kits.map(kit => <li key={kit.id}><strong>{kit.name}</strong>
        <span>{Math.min(...kit.items.map(row => Math.floor((available.get(row.productId) || 0) / row.quantity)))} completos</span>
      </li>)}</ul></details>}
    {allocations.length > 0 && <section className="inventory-card"><header className="inventory-card-header"><h3>Materiales asignados a servicios</h3></header>
      <div className="inventory-table-wrap"><table className="inventory-table"><thead><tr>
        <th>Servicio</th><th>Producto</th><th>Cantidad</th><th>Situación</th><th>Acciones</th>
      </tr></thead><tbody>{allocations.map(row => <tr key={row.id}><td>{row.serviceName || row.serviceId}</td>
        <td><ProductCell product={products.get(row.productId)} id={row.productId} /></td><td>{row.quantity}</td>
        <td>{row.kind === 'reserved' ? 'Reservado' : 'Entregado'}</td><td>{row.kind === 'reserved' && <div className="inventory-actions">
          <button title="Liberá unidades de esta reserva para que vuelvan a estar disponibles." type="button" className="secondary" onClick={() => open('release', { allocation: row })}>Liberar</button>
          <button title="Registrá la entrega de los artículos de esta reserva." type="button" className="secondary" onClick={() => open('transfer', { allocation: row })}>Entregar</button>
        </div>}</td></tr>)}</tbody></table></div>
    </section>}
  </section>
}
