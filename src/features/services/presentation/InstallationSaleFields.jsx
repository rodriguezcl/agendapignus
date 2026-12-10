import React from 'react'
import sale from '../../../../shared/installation-sale.cjs'
import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import './installation-sale-fields.css'

export function InstallationSaleSummary({ record, services }) {
  if (!sale.canAssignSaleAgent(record)) return null
  const [agent, resource] = sale.saleReportColumns(record)
  return <><div><b>Agente</b><span>{agent}</span></div>
    {sale.isAlarmInstallationSale(record, services) && <div><b>Recurso</b><span>{resource}</span></div>}</>
}

export default function InstallationSaleFields({ record, services, agents = [], installationReservation = false, disabled = false, onChange }) {
  if (!installationReservation && !sale.canAssignSaleAgent(record)) return null
  const agentId = String(record.saleAgentId ?? '')
  const currentAvailable = agents.some(agent => String(agent.id) === agentId)
  return <div className="installation-sale-fields">
    <label>Agente
      <AlphabeticalSelect aria-label="Agente" value={agentId} disabled={disabled} onChange={event => {
        const agent = agents.find(item => String(item.id) === event.target.value)
        onChange({ saleAgentId: agent ? String(agent.id) : '', saleAgentName: agent?.name || '' })
      }}>
        <option value="">Seleccionar agente</option>
        {agentId && !currentAvailable && <option value={agentId} disabled>{record.saleAgentName || agentId} (asignado anteriormente)</option>}
        {agents.map(agent => <option key={agent.id} value={String(agent.id)}>
          {String(agent.id) === agentId && record.saleAgentName ? record.saleAgentName : agent.name}
        </option>)}
      </AlphabeticalSelect>
      {!agents.length && !disabled && <small>No hay colaboradores habilitados como agentes de ventas.</small>}
    </label>
    {(installationReservation || sale.isAlarmInstallationSale(record, services)) && <label>Recurso
      <AlphabeticalSelect aria-label="Recurso" value={record.saleResource || ''} disabled={disabled} onChange={event => onChange({ saleResource: event.target.value })}>
        <option value="">Seleccionar origen de la venta</option>
        {Object.entries(sale.SALE_RESOURCES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </AlphabeticalSelect>
    </label>}
  </div>
}
