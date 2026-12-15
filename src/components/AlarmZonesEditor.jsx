import AlphabeticalSelect from '../presentation/components/forms/AlphabeticalSelect.jsx'
import React, { useId, useState } from 'react'
import zones from '../../api/_lib/alarm-zones.cjs'
import Icon from './ui/Icon.jsx'
import './alarm-zones.css'

export default function AlarmZonesEditor({ value, onChange, disabled, complete, account = false }) {
  const [removed, setRemoved] = useState(null)
  const [requestedNumber, setRequestedNumber] = useState('')
  const headingId = useId()
  // Un avance puede contener únicamente zonas opcionales. Conservá sus números al retomar el cierre.
  const rows = complete && !value.some(row => row.number === 1) ? [zones.emptyZone(1), ...value] : value
  const completed = rows.filter(zones.zoneComplete).length
  const pending = rows.filter(row => (row.number === 1 || zones.zoneHasData(row)) && !zones.zoneComplete(row)).length
  const update = (number, key, text) => onChange(rows.map(row => row.number === number ? { ...row, [key]: text, ...(key === 'sensor' && text !== 'Otro' ? { sensorOther: '' } : {}) } : row))
  const nextNumber = requestedNumber === '' ? Math.max(0, ...rows.map(row => row.number), removed?.number || 0) + 1 : Number(requestedNumber)
  const canAdd = !disabled && rows.length < zones.MAX_ZONES && Number.isInteger(nextNumber) &&
    nextNumber >= 1 && nextNumber <= 999 && !rows.some(row => row.number === nextNumber)
  return <section className="alarm-zones-editor" aria-labelledby={headingId}>
    <header><h3 id={headingId}>Zonas de la alarma{complete && ' *'}</h3><span>{completed} zona(s) completas</span></header>
    <p>{account ? 'Cargá las zonas que pudiste verificar. Podés completar los datos faltantes en otra visita.' : complete ? 'La zona 1 es obligatoria. Las demás son opcionales: dejalas vacías o quitalas si no se instalaron. Si empezás a cargar una zona, completá todos sus datos.' : 'Podés guardar las zonas incompletas en este avance y continuarlas en la próxima jornada.'}</p>
    {rows.length > zones.MAX_ZONES && <p role="alert">El informe admite hasta {zones.MAX_ZONES} zonas, incluida la zona 1. Revisá las zonas opcionales antes de confirmar.</p>}
    {rows.map(row => { const required = complete && (row.number === 1 || zones.zoneHasData(row)); return <fieldset className="alarm-zone-card" key={row.number} disabled={disabled}>
      <legend>Zona {String(row.number).padStart(2, '0')}</legend>
      {(account || row.number !== 1) && <button type="button" className="secondary alarm-zone-remove" title={`Quitar zona ${row.number}`} onClick={() => { setRemoved(row); onChange(rows.filter(zone => zone.number !== row.number)) }}><Icon name="trash" size={15} />Quitar</button>}
      <label>Nombre de la zona{required && ' *'}<input value={row.name} maxLength={120} autoComplete="off" placeholder="Ej.: Puerta principal" required={required} onChange={event => update(row.number, 'name', event.target.value)} /></label>
      <div className="alarm-zone-selects">
        <label>Atributo{required && ' *'}<AlphabeticalSelect aria-label={`Atributo de zona ${row.number}`} value={row.attribute} required={required} onChange={event => update(row.number, 'attribute', event.target.value)}><option value="">Seleccionar</option>{zones.ATTRIBUTES.map(item => <option key={item}>{item}</option>)}</AlphabeticalSelect></label>
        <label>Tipo de sensor{required && ' *'}<AlphabeticalSelect aria-label={`Sensor de zona ${row.number}`} value={row.sensor} required={required} onChange={event => update(row.number, 'sensor', event.target.value)}><option value="">Seleccionar</option>{zones.SENSORS.map(item => <option key={item}>{item}</option>)}</AlphabeticalSelect></label>
      </div>
      {row.attribute && <small className="alarm-zone-help">{zones.HELP[row.attribute]}</small>}
      {row.sensor === 'Otro' && <label>Especificá el sensor{required && ' *'}<input aria-label={`Otro sensor de zona ${row.number}`} maxLength={120} value={row.sensorOther} required={required} onChange={event => update(row.number, 'sensorOther', event.target.value)} /></label>}
    </fieldset>})}
    
    {removed && <div className="alarm-zone-undo" role="status">Zona {removed.number} quitada. <button title="Recuperá la zona que quitaste de la ficha." type="button" className="secondary" disabled={disabled || rows.length >= zones.MAX_ZONES || rows.some(row => row.number === removed.number)} onClick={() => { onChange([...rows, removed].sort((a,b) => a.number-b.number)); setRemoved(null) }}>Deshacer</button></div>}
    {account && <label>Número de la nueva zona<input type="number" min="1" max="999" step="1" disabled={disabled}
      value={requestedNumber} placeholder={String(nextNumber)} onChange={event => setRequestedNumber(event.target.value)} /></label>}
    <button title="Agregá otra zona con el número indicado." type="button" className="secondary alarm-zone-add" disabled={!canAdd} onClick={() => {
      onChange([...rows, zones.emptyZone(nextNumber)].sort((a, b) => a.number - b.number))
      setRequestedNumber('')
    }}><Icon name="plus" size={16} />Agregar zona</button>
    {complete && pending > 0 && <small>Faltan datos en {pending} zona(s). Completá nombre, atributo y sensor.</small>}
  </section>
}
