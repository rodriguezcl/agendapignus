import React from 'react'
import { collectionMoney } from '../../../domain/collections/collections.mjs'
import Icon from '../../../components/ui/Icon.jsx'
import './installations-by-agent.css'

function Breakdown({ title, entries }) {
  return <div>
    <h4>{title}</h4>
    <dl>{entries.map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count}</dd></div>)}</dl>
  </div>
}

export default function InstallationsByAgent({ model, periodLabel, showBilling = false, onExport, canEdit, onEdit }) {
  return <article className="data-card agent-installations" aria-labelledby="agent-installations-title">
    <header className="agent-installations-heading">
      <div>
        <h2 id="agent-installations-title">Instalaciones por agente</h2>
        <p className="dashboard-chart-period">{periodLabel} · {model.total} {model.total === 1 ? 'instalación completada' : 'instalaciones completadas'}</p>
      </div>
      {onExport && <div className="agent-installations-exports">
        <button title="Descargá el informe de instalaciones por agente en Excel." type="button" className="secondary" aria-label="Descargar instalaciones por agente en Excel" onClick={() => onExport('excel')}><Icon name="upload" size={15} />Excel</button>
        <button title="Descargá el informe de instalaciones por agente en PDF." type="button" className="secondary" aria-label="Descargar instalaciones por agente en PDF" onClick={() => onExport('pdf')}><Icon name="upload" size={15} />PDF</button>
      </div>}
    </header>
    {model.agents.length ? model.agents.map(agent => {
      const showActions = onEdit && agent.rows.some(row => canEdit?.(row.id))
      return <details key={agent.id}>
        <summary>
          <span>{agent.name}</span>
          <span className="agent-installations-totals">
            <strong>{agent.rows.length} {agent.rows.length === 1 ? 'instalación' : 'instalaciones'}</strong>
            {showBilling && <span>{agent.missingAmountCount === agent.rows.length ? 'Sin importe asignado' : <>{collectionMoney(agent.billedCents / 100)} facturados</>}</span>}
          </span>
        </summary>
        <div className="agent-installations-detail">
          <div className="agent-installations-breakdown">
            <Breakdown title="Por tipo de servicio" entries={agent.types} />
            <Breakdown title="Por recurso" entries={agent.resources} />
          </div>
          {agent.rows.some(row => row.types.length > 1) && <p>Una instalación combinada cuenta una vez en el total y figura en cada tipo que incluye.</p>}
          {showBilling && agent.missingAmountCount > 0 && <p>{agent.missingAmountCount} {agent.missingAmountCount === 1 ? 'instalación sin importe asignado' : 'instalaciones sin importe asignado'}.</p>}
          <div className="agent-installations-clients" role="region" tabIndex={0} aria-label={`Clientes · ${agent.name}`}>
            <table>
              <thead><tr><th scope="col">Fecha de cierre</th><th scope="col">Cliente</th><th scope="col">Tipo de instalación</th><th scope="col">Ubicación</th><th scope="col">Recurso</th>{showBilling && <th scope="col" className="agent-installations-money">Facturación</th>}{showActions && <th scope="col" className="agent-installations-action">Acciones</th>}</tr></thead>
              <tbody>{agent.rows.map(row => <tr key={row.id}>
                <td>{row.date.split('-').reverse().join('/')}</td>
                <td>{row.client}</td><td>{row.types.join(' + ')}</td><td>{row.location}</td><td>{row.resource}</td>
                {showBilling && <td className="agent-installations-money">{row.billedCents === null ? 'Sin asignar' : collectionMoney(row.billedCents / 100)}</td>}
                {showActions && <td className="agent-installations-action">{canEdit(row.id) &&
                  <button title="Corregí el agente y el origen de la venta de esta instalación." type="button" className="secondary" aria-label={`Editar datos comerciales de ${row.client}`} onClick={() => onEdit(row.id)}>
                    <Icon name="edit" size={15} />Editar datos comerciales
                  </button>}</td>}
              </tr>)}</tbody>
            </table>
          </div>
        </div>
      </details>
    }) : <p className="empty-state">No hay instalaciones completadas en el mes seleccionado.</p>}
  </article>
}
