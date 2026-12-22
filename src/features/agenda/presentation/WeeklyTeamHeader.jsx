import React, { createContext, useContext, useId, useState } from 'react'
import { isSaturday } from '../application/agenda-model.mjs'
import Icon from '../../../components/ui/Icon.jsx'
import { guardAssignmentRestriction } from '../../../domain/agenda/annual-guards.mjs'
import { weeklyTeamInteractionKey } from '../../../presentation/pending-interaction.mjs'

// Pending selections belong to the headers. Updating a checkbox or opening the
// picker should not recalculate the day's services, conflicts or available slots.
export const WeeklyTeamSelectionContext = createContext(null)

function TechnicianPicker({ team, day, label, memberSelection, technicians, onToggle }) {
  const [filter, setFilter] = useState('')
  const saturday = isSaturday(day)
  const group = useId()
  const selected = new Set((team.memberIds || []).map(String))
  const query = filter.toLowerCase()
  return <div className="tech-popover weekly-tech-popover" aria-busy={Boolean(memberSelection)}>
    <div className="weekly-tech-popover-title"><div><strong>Asignar técnicos</strong><small>{label}</small></div><span>{selected.size} seleccionados</span></div>
    {saturday && <small id={group}>La guardia del sábado requiere un solo técnico. Para cambiarlo, elegí otro nombre.</small>}
    <input autoFocus placeholder="Buscar técnico..." value={filter} onChange={event => setFilter(event.target.value)} />
    <div className="tech-list">
      {technicians.filter(tech => tech.name.toLowerCase().includes(query)).map(tech => {
        const restriction = guardAssignmentRestriction(tech, day, team)
        const checked = selected.has(String(tech.id))
        return <label key={tech.id} title={restriction || tech.name}>
          <input type={saturday ? 'radio' : 'checkbox'} name={saturday ? group : undefined}
            aria-describedby={saturday ? group : undefined} checked={checked} disabled={!checked && Boolean(restriction)} onChange={() => onToggle(tech)} />
          <span>{tech.name}{restriction && <small>{restriction}</small>}</span>
        </label>
      })}
      {!technicians.length && <p>No hay técnicos activos.</p>}
    </div>
    {memberSelection && <p role="status" aria-live="polite">Guardando selección…</p>}
  </div>
}

export default function WeeklyTeamHeader({ day, team, teamIndex, canRemove, canAssign, onRemove, boardActions, technicians }) {
  const { picker, setPicker, memberSelections } = useContext(WeeklyTeamSelectionContext)
  const key = weeklyTeamInteractionKey(day, team.teamId, teamIndex)
  const memberSelection = memberSelections[key]
  const visibleTeam = memberSelection || team
  const label = team.label || `Equipo ${teamIndex + 1}`
  const names = (visibleTeam.members || []).map(name => String(name || '').trim()).join(' · ') || 'Sin técnicos'
  return <div className="week-team-header">
    <div className="week-team-identity"><strong>{label}</strong><span title={names}>{names}</span></div>
    {(canRemove || canAssign) && <div className="weekly-team-actions">
      {canRemove && <button className="weekly-remove-team" disabled={Boolean(memberSelection)}
        title="Solicitá quitar este equipo y su asignación del día; revisá los servicios asociados antes de confirmar."
        aria-label={`Quitar ${label}`} onClick={() => onRemove({ day, teamId: team.teamId, teamIndex, label })}><Icon name="trash" size={15} /></button>}
      {canAssign && <div className="weekly-technicians-picker">
        <button className="secondary small weekly-add-tech-button" aria-label="Agregar técnicos" aria-expanded={picker === key}
          title="Elegí los técnicos que integrarán este equipo en la fecha seleccionada."
          onClick={() => setPicker(previous => previous === key ? null : key)}><Icon name="users" size={16} /><span aria-hidden="true">+</span></button>
        {picker === key && <TechnicianPicker team={memberSelection ? { ...team, memberIds: memberSelection.memberIds } : team} day={day} label={label}
          memberSelection={memberSelection} technicians={technicians} onToggle={tech => boardActions.current.toggleWeeklyTech(day, teamIndex, tech)} />}
      </div>}
    </div>}
  </div>
}
