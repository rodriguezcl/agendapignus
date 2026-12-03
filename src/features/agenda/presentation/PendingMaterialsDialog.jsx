import React, { useMemo } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import { createRecordReadFilter } from '../../../domain/access/record-scope.mjs'
import { pendingMaterialRows } from '../application/pending-materials.mjs'
import './pending-materials.css'

export default function PendingMaterialsDialog({ history, weekly, historyIndex, user, customers, close }) {
  const rows = useMemo(() => pendingMaterialRows(history, weekly, historyIndex, createRecordReadFilter(user, customers)),
    [history, weekly, historyIndex, user, customers])

  return <div className="modal-layer">
    <section className="modal pending-materials-dialog" role="dialog" aria-modal="true" aria-labelledby="pending-materials-title">
      <button className="close-modal" type="button" aria-label="Cerrar" onClick={close}><Icon name="close" /></button>
      <h2 id="pending-materials-title">Materiales por pedir</h2>
      {rows.length === 0 ? <p className="empty-state">No hay materiales pendientes de pedir al proveedor.</p> :
        <div className="pending-materials-list">
          <table role="table" aria-label="Materiales pendientes de pedir al proveedor">
            <thead role="rowgroup"><tr role="row">
              <th role="columnheader" scope="col">Producto</th>
              <th role="columnheader" scope="col">Por pedir</th>
              <th role="columnheader" scope="col">Cliente</th>
              <th role="columnheader" scope="col">Servicio</th>
              <th role="columnheader" scope="col">Fecha y hora</th>
            </tr></thead>
            <tbody role="rowgroup">{rows.map(row => <tr key={row.key} role="row">
              <td role="cell" className="pending-material-product"><strong>{row.name}</strong>
                {row.model && row.model !== row.name && <small>{row.model}</small>}
              </td>
              <td role="cell" className="pending-material-quantity"><span aria-hidden="true">Por pedir</span> {row.quantity.toLocaleString('es-AR')}</td>
              <td role="cell">{row.client || 'Sin cliente'}</td>
              <td role="cell">{row.service || 'Sin tipo de servicio'}</td>
              <td role="cell" className="pending-material-date">{row.date ? <>
                <time dateTime={row.date}>{row.date.split('-').reverse().join('/')}</time>
                {row.time && <small>{row.time}</small>}
              </> : 'Sin fecha'}</td>
            </tr>)}</tbody>
          </table>
        </div>}
    </section>
  </div>
}
