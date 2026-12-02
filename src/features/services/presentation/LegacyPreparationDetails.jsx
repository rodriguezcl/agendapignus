import React from 'react'
import policy from '../../../../api/_lib/permission-catalog.cjs'
import { usePermissions } from '../../../presentation/contexts/permissions-context.jsx'
import { normalizeInternalChecklist } from '../application/service-fields.mjs'
import './legacy-preparation-details.css'

export function useLegacyPreparationDetails() {
  const { can, user } = usePermissions()
  const role = policy.roleCode(user)
  const canRead = user && role !== 'technician' && (policy.isGranular(user) || role !== 'supervisor') &&
    (can('weekly.view') || can('agenda.view') || can('history.view'))
  return record => {
    if (!canRead) return null
    const note = String(record?.internalNote || '').trim()
    const checklist = normalizeInternalChecklist(record?.internalChecklist).filter(item => item.text.trim())
    if (!note && !checklist.length) return null
    return <details className="legacy-preparation-details">
      <summary>Anotaciones anteriores de preparación</summary>
      {note && <p>{note}</p>}
      {checklist.length > 0 && <ul>{checklist.map(item => <li key={item.id}>
        {item.text} <small>({item.completed ? 'Completado' : 'Pendiente'})</small>
      </li>)}</ul>}
    </details>
  }
}
