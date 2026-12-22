import React, { useRef, useState } from 'react'
import schema from '../../../../shared/cctv-schema.cjs'
import { validateCctvFile } from '../../../infrastructure/repositories/cctv-repository.mjs'
import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import Icon from '../../../components/ui/Icon.jsx'

const defaultName = file => file.name.replace(/\.[^.]+$/, '').trim().slice(0, 160) || 'Plano'

export default function PlanUploads({ drafts, latest, onChange, disabled }) {
  const picker = useRef(null)
  const [error, setError] = useState('')
  const choose = event => {
    const files = Array.from(event.target.files)
    event.target.value = ''
    if (!files.length) return
    setError('')
    if (drafts.length + files.length > schema.MAX_PLAN_UPLOADS) {
      setError(`Podés guardar hasta ${schema.MAX_PLAN_UPLOADS} planos juntos. Seleccioná menos archivos.`)
      return
    }
    for (const file of files) {
      try { validateCctvFile(file, { allowImages: true }) }
      catch (cause) { setError(`${file.name} · ${cause.message} Volvé a seleccionar los archivos.`); return }
    }
    onChange([...drafts, ...files.map(file => ({
      id: crypto.randomUUID(), file, title: defaultName(file), notes: '', previousId: ''
    }))])
  }
  const patch = (id, fields) => onChange(drafts.map(draft => draft.id === id ? { ...draft, ...fields } : draft))
  const selectVersion = (draft, previousId) => {
    const oldTitle = latest.find(plan => plan.id === draft.previousId)?.title || defaultName(draft.file)
    const newTitle = latest.find(plan => plan.id === previousId)?.title || defaultName(draft.file)
    patch(draft.id, { previousId, title: draft.title === oldTitle ? newTitle : draft.title })
  }
  return <div className="cctv-plan-uploads">
    <input hidden type="file" aria-label="Adjuntar planos" ref={picker} multiple accept=".pdf,.jpg,.jpeg,.png,.webp" disabled={disabled} onChange={choose} />
    <div className="cctv-inline-actions">
      <button title="Seleccioná uno o varios archivos de planos para esta ficha." className="secondary" type="button" disabled={disabled || drafts.length >= schema.MAX_PLAN_UPLOADS} onClick={() => picker.current.click()}>
        <Icon name="plus" />{drafts.length ? 'Agregar más planos' : 'Adjuntar planos'}
      </button>
      <small>Hasta {schema.MAX_PLAN_UPLOADS} archivos por guardado · PDF, JPG, PNG o WEBP · 3 MB por archivo</small>
    </div>
    {error && <p className="field-error" role="alert">{error}</p>}
    {drafts.map((draft, index) => {
      const stale = draft.previousId && !latest.some(plan => plan.id === draft.previousId)
      return <div key={draft.id} className="cctv-plan-draft" role="group" aria-label={`Plano ${index + 1}`}>
        <div className="cctv-plan-source">
          <strong>{draft.file.name}</strong>
          <button title="Quitá este archivo de la lista antes de guardar la ficha." type="button" className="secondary" disabled={disabled} aria-label={`Quitar ${draft.file.name}`} onClick={() => {
            setError('')
            onChange(drafts.filter(item => item.id !== draft.id))
          }}><Icon name="close" size={16} />Quitar</button>
        </div>
        <label>Nombre del plano
          <input required disabled={disabled} maxLength={160} value={draft.title} onChange={event => patch(draft.id, { title: event.target.value })} />
        </label>
        <label>Guardar como
          <AlphabeticalSelect aria-label={`Guardar como · plano ${index + 1}`} disabled={disabled} value={draft.previousId} onChange={event => selectVersion(draft, event.target.value)}>
            <option value="">Plano independiente</option>
            {stale && <option disabled value={draft.previousId}>Revisá la versión elegida</option>}
            {latest.map(plan => <option key={plan.id} value={plan.id} disabled={drafts.some(other => other.id !== draft.id && other.previousId === plan.id)}>
              {`Nueva versión de ${plan.title} · v${plan.version || 1}${plan.file ? ' · ' + plan.file.fileName : ''}`}
            </option>)}
          </AlphabeticalSelect>
        </label>
        {stale && <p className="field-error" role="alert">Este plano cambió. Elegí de nuevo qué versión actualizar.</p>}
        <label>Notas (opcional)
          <textarea aria-label={`Notas del plano ${index + 1}`} disabled={disabled} rows={2} maxLength={10000} value={draft.notes} onChange={event => patch(draft.id, { notes: event.target.value })} />
        </label>
      </div>
    })}
  </div>
}
