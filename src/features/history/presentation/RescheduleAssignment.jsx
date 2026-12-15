import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import React, { useEffect, useRef, useState } from 'react'
import assignmentModel from '../../../../api/_lib/reschedule-assignment-model.cjs'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import './reschedule-assignment.css'

export default function RescheduleAssignment({ record, assign, disabled, onBusyChange, onSaved }) {
  const assignment = assignmentModel.currentRescheduleAssignment(record)
  const requestKey = assignmentModel.rescheduleRequestKey(record)
  const [editing, setEditing] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [options, setOptions] = useState(null)
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const saving = useRef(false)

  useEffect(() => {
    if (!editing) return
    const controller = new AbortController()
    setLoading(true)
    setOptions(null)
    requestJson(`/api/history/reschedule-assignment?recordId=${encodeURIComponent(record.id)}`, {
      signal: controller.signal, cache: 'no-store'
    }, 'No se pudo consultar la lista de responsables.').then(data => {
      if (controller.signal.aborted) return
      if (data.requestKey !== requestKey) {
        throw new Error('Cambió la solicitud de reprogramación. Actualizá Historial y volvé a abrir el servicio.')
      }
      setOptions(data)
      setSelected(data.assigneeId || '')
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message)
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [record.id, requestKey, editing, attempt])

  const save = async event => {
    event.preventDefault()
    if (!assign || !options || disabled || saving.current || selected === options.assigneeId) return
    saving.current = true
    onBusyChange(true)
    setError('')
    try {
      await assign({ recordId: record.id, requestKey: options.requestKey, expectedAssigneeId: options.assigneeId, assigneeId: selected })
      onSaved()
    } catch (failure) {
      setError(failure.message || 'No se pudo guardar el responsable.')
      if (failure.status === 409) {
        setOptions(null)
        setAttempt(value => value + 1)
      }
    } finally {
      saving.current = false
      onBusyChange(false)
    }
  }

  if (!assign && !assignment) return null
  const candidates = options?.candidates || []
  return <section className="reschedule-assignment" aria-label="Responsable de la reprogramación">
    {!editing ? <div className="reschedule-assignment-overview">
      <div><b>Responsable de la reprogramación</b><p>{assignment?.name || 'Sin asignar'}</p></div>
      {assign && <button title="Elegí quién se hará cargo de la reprogramación." type="button" className="secondary" disabled={disabled} onClick={() => { setError(''); setEditing(true) }}>
        {assignment ? 'Cambiar responsable' : 'Asignar responsable'}
      </button>}
    </div> : <form onSubmit={save}>
      <label>Responsable de la reprogramación
        <AlphabeticalSelect value={selected} disabled={disabled || !options} onChange={event => { setSelected(event.target.value); setError('') }}>
          <option value="">Sin asignar</option>
          {options?.assigneeId && !candidates.some(person => String(person.id) === options.assigneeId) &&
            <option value={options.assigneeId} disabled>{assignment?.name || 'Responsable actual'} (fuera de la lista)</option>}
          {candidates.map(person => <option key={person.id} value={person.id}>{person.name}</option>)}
        </AlphabeticalSelect>
      </label>
      <small>{loading ? 'Cargando responsables…' : options && !candidates.length ? 'No hay responsables disponibles para este servicio.' :
        'Al asignar un responsable, solo esa persona verá el aviso en la campana.'}</small>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="reschedule-assignment-buttons">
        {!loading && !options ? <button title="Volvé a cargar las opciones de responsables." type="button" className="secondary" disabled={disabled} onClick={() => { setError(''); setAttempt(value => value + 1) }}>Reintentar</button> :
          <button title="Guardá el responsable de la reprogramación." className="primary" type="submit" disabled={disabled || !options || selected === options.assigneeId}>
            {saving.current ? 'Guardando…' : 'Guardar responsable'}
          </button>}
        <button title="Cerrá el selector sin cambiar el responsable." type="button" className="secondary" disabled={saving.current} onClick={() => { setEditing(false); setOptions(null); setError('') }}>Cancelar</button>
      </div>
    </form>}
  </section>
}
