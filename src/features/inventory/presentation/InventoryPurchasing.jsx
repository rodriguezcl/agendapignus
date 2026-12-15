import React, { useState } from 'react'
import PendingMaterialsDialog from '../../agenda/presentation/PendingMaterialsDialog.jsx'
import EditorModal from '../../../components/ui/EditorModal.jsx'
import './inventory-purchasing.css'

export default function InventoryPurchasing({ inventory, onCommand, initialView = 'pending' }) {
  const [line, setLine] = useState(null)
  const [quantity, setQuantity] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  function remainingFor(order, row) {
    const received = (inventory?.receipts || []).filter(item => item.orderId === order.id && item.itemKey === row.key)
      .reduce((sum, item) => sum + item.quantity, 0)
    return row.quantity - received
  }
  function receiptCell(order, row, product) {
    const remaining = remainingFor(order, row)
    const received = row.quantity - remaining
    return <div className="inventory-order-receipt"><small>{received} de {row.quantity} recibidas</small>
      {remaining > 0 && <button title="Indicá qué materiales llegaron en este pedido." type="button" className="secondary small" disabled={!inventory || !product}
        onClick={() => { setLine({ order, row, product, remaining }); setQuantity(String(remaining)); setError(''); setMessage('') }}>Recibir</button>}</div>
  }
  async function receive(event) {
    event.preventDefault()
    if (busy || !line) return
    setBusy(true)
    try {
      await onCommand({ type: 'receive', orderId: line.order.id, itemKey: line.row.key, productId: line.product.id, quantity: Number(quantity) })
      setMessage('Recepción registrada en Depósito central.')
      setLine(null)
    } catch (failure) { setError(failure.message) } finally { setBusy(false) }
  }
  return <>
    {message && <p role="status">{message}</p>}
    <PendingMaterialsDialog embedded initialView={initialView} receiptCell={receiptCell} remainingFor={remainingFor} />
    {line && <EditorModal active title="Recibir pedido" eyebrow="INVENTARIO" onClose={() => setLine(null)} busy={busy}>
      <form className="inventory-order-form" onSubmit={receive}>
        <p><strong>{line.row.name}</strong><br/>Pedido {line.order.number} · {line.row.client}</p>
        <label>Unidades recibidas en Central<input type="number" required min="1" max={line.remaining} step="1" value={quantity} onChange={event => setQuantity(event.target.value)} /></label>
        {error && <p role="alert" className="field-error">{error}</p>}
        <div className="products-form-actions"><button title="Cerrá sin registrar la recepción del pedido." type="button" className="secondary" disabled={busy} onClick={() => setLine(null)}>Cancelar</button>
          <button title="Confirmá las cantidades recibidas del proveedor." type="submit" className="primary" disabled={busy}>{busy ? 'Guardando…' : 'Registrar recepción'}</button></div>
      </form>
    </EditorModal>}
  </>
}
