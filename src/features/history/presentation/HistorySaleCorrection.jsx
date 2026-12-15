import React, { useState } from 'react'
import EditorModal from '../../../components/ui/EditorModal.jsx'
import InstallationSaleFields from '../../services/presentation/InstallationSaleFields.jsx'
import sale from '../../../../shared/installation-sale.cjs'
import '../../../components/service-category-correction.css'

export default function HistorySaleCorrection({ record, history, services, agents, onSave, onClose, onSaved }) {
  const [base] = useState(record)
  const [initial] = useState(() => sale.installationSaleContext(record, history).fields)
  const [draft, setDraft] = useState(initial)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const changed = String(draft.saleAgentId ?? '') !== String(initial.saleAgentId ?? '') ||
    (draft.saleResource || '') !== (initial.saleResource || '')

  const save = async event => {
    event.preventDefault()
    if (saving || !changed) return
    setSaving(true)
    setError('')
    try {
      await onSave(base, null, { operation: 'sale-correction', saleAgentId: String(draft.saleAgentId ?? ''), saleResource: draft.saleResource || '' })
      onSaved()
    } catch (failure) {
      setError(failure.message || 'No se pudieron guardar los datos comerciales.')
    } finally { setSaving(false) }
  }

  return <EditorModal active title="Editar datos comerciales" eyebrow="INSTALACIÓN COMPLETADA" onClose={onClose} busy={saving} dirty={changed}>
    {({ requestClose }) => <form className="category-correction-form" onSubmit={save}>
      <p><b>{base.client}</b></p>
      <fieldset disabled={saving}>
        <InstallationSaleFields record={{ ...base, ...draft }} services={services} agents={agents} disabled={saving}
          onChange={patch => setDraft(previous => ({ ...previous, ...patch }))} />
      </fieldset>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="modal-actions">
        <button title="Cerrá sin modificar los datos comerciales." type="button" className="secondary" disabled={saving} onClick={requestClose}>Cancelar</button>
        <button title="Guardá el agente y el origen de la venta de esta instalación." type="submit" className="primary" disabled={saving || !changed}>{saving ? 'Guardando…' : 'Guardar cambios'}</button>
      </div>
    </form>}
  </EditorModal>
}
