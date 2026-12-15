import React, { useMemo, useState } from 'react'
import work from '../../shared/work-continuation.cjs'
import { prettyDate } from '../presentation/formatting.mjs'
import { ServiceEstimatedDurationField } from '../features/agenda/presentation/AgendaFields.jsx'
import useDiscardGuard from './ui/useDiscardGuard.jsx'

const label = group => `${group.root.client} · ${group.root.service} · ${prettyDate(group.root.date)}`
const fold = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

export function ContinuationFields({ history, day, draft, change }) {
  const [query, setQuery] = useState('')
  const groups = useMemo(() => work.workGroups(history).filter(group => group.lastDate < day && group.visits.length < 20), [history, day])
  const selected = groups.find(group => String(group.root.id) === draft.original?.id)
  const search = fold(query.trim())
  const results = groups.filter(group => fold([group.root.client, group.root.clientAccount, group.root.service].join(' ')).includes(search))
  const visible = results.slice(0, 50)
  if (selected && !visible.includes(selected)) visible.unshift(selected)
  return <div className="continuation-fields">
    <label>Buscar cuenta o cliente<input type="search" placeholder="Código o nombre del cliente" value={query} onChange={event => setQuery(event.target.value)} /></label>
    <label>Trabajo original<select value={selected?.root.id || ''} onChange={event => {
      const group = groups.find(item => String(item.root.id) === event.target.value)
      change({ original: group ? work.selection(group) : null })
    }}><option value="">Seleccionar trabajo</option>{visible.map(group =>
      <option key={group.root.id} value={group.root.id}>{label(group)} · {group.visits.length} {group.visits.length === 1 ? 'jornada' : 'jornadas'}</option>)}</select></label>
    {results.length > 50 && <p>Se muestran los 50 trabajos más recientes. Buscá por cuenta o cliente para ver los anteriores.</p>}
    {results.length === 0 && <p role="status">Sin trabajos anteriores para esta búsqueda.</p>}
    {selected && <p>{selected.root.saleAgentName && `Agente: ${selected.root.saleAgentName} · `}Última jornada: {prettyDate(selected.lastDate)} · {selected.visits.at(-1).status}</p>}
    <label>Hora<input type="time" value={draft.time} onChange={event => change({ time: event.target.value })} /></label>
    <ServiceEstimatedDurationField value={draft.estimatedMinutes} onChange={estimatedMinutes => change({ estimatedMinutes })} />
    <label>Trabajo a realizar<textarea required value={draft.detail} onChange={event => change({ detail: event.target.value })} /></label>
  </div>
}

export function LinkHistoryVisits({ record, history, services, onSave, close, onSaved }) {
  const groups = useMemo(() => work.workGroups(history), [history])
  const original = groups.find(group => String(group.root.id) === work.rootId(record))
  const options = groups.filter(group => work.canLinkGroup(original, group, services))
  const [selected, setSelected] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { requestClose, discardDialog } = useDiscardGuard({ dirty: selected.length > 0, busy, onDiscard: close })
  const submit = async () => {
    if (!selected.length || busy) return
    setBusy(true); setError('')
    try {
      await onSave({ action: 'link', original: work.selection(original), additions: selected })
      onSaved()
    } catch (failure) { setError(failure.message); setBusy(false) }
  }
  return <div className="modal-layer"><section className="modal detail-modal" role="dialog" aria-modal="true" aria-labelledby="link-visit-title">
    <p className="eyebrow">Historial</p><h2 id="link-visit-title">Vincular jornadas</h2>
    {original && <p><strong>Trabajo original</strong> · {label(original)}</p>}
    <p>Elegí las visitas posteriores de esta instalación. Cada informe quedará en su fecha. La última jornada completada contará como cierre del trabajo.</p>
    <fieldset disabled={busy}><legend>Jornadas de la misma cuenta y tipo</legend>
      {options.map(group => <label key={group.root.id} className="continuation-choice"><input type="checkbox"
        checked={selected.some(item => item.id === String(group.root.id))}
        onChange={event => setSelected(previous => event.target.checked ? [...previous, work.selection(group)] : previous.filter(item => item.id !== String(group.root.id)))} />
        <span><strong>{group.visits.map(row => prettyDate(row.date)).join(' · ')}</strong><br />{group.root.team} · {group.root.detail || group.root.service}</span></label>)}
      {!options.length && <p>No hay jornadas completadas posteriores para vincular. Abrí el trabajo original desde su primera fecha.</p>}
    </fieldset>
    {error && <p className="field-error" role="alert">{error}</p>}
    {discardDialog}
    <div className="modal-actions"><button title="Volvé al paso anterior sin vincular la jornada." type="button" className="secondary" disabled={busy} onClick={() => requestClose()}>Volver</button>
      <button title="Vinculá esta jornada con el trabajo seleccionado." type="button" className="primary" disabled={!selected.length || busy} onClick={submit}>{busy ? 'Vinculando…' : 'Confirmar vinculación'}</button></div>
  </section></div>
}
