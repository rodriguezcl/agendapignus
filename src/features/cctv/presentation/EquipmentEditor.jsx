import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import React, { useEffect, useId, useRef, useState } from 'react'
import schema from '../../../../shared/cctv-schema.cjs'
import { changeEquipmentKind, newEquipmentItem, removeEquipment, reorderEquipment } from '../domain/equipment.mjs'
import EquipmentModelInput from './EquipmentModelInput.jsx'
import ProductPhotos from './ProductPhotos.jsx'
import { equipmentCatalogFor, isIrSource, isPerimeter } from '../domain/equipment-catalog.mjs'
import { useProductCatalog } from '../../products/application/useProductCatalog.mjs'
import './cctv-editors.css'

export function EquipmentEditor({ value = [], onChange, readOnly = false, disabled = false }) {
  const items = Array.isArray(value) ? value : []
  const [category, setCategory] = useState('cctv'), [removed, setRemoved] = useState(null)
  const lastRemoval = useRef(null)
  const lastOutput = useRef(value)
  const brandListId = useId()
  const { products, loading, error } = useProductCatalog()
  const catalog = equipmentCatalogFor(products)
  useEffect(() => { if (value !== lastOutput.current) { lastRemoval.current = null; setRemoved(null) } lastOutput.current = value }, [value])
  const locked = readOnly || disabled
  const change = next => { if (!locked) { lastOutput.current = next; onChange?.(next) } }
  const update = (id, patch) => change(items.map(item => item.id === id ? { ...item, ...patch } : item))
  function remove(item) {
    const remaining = removeEquipment(items, item.id)
    lastRemoval.current = { item, index: items.indexOf(item), remaining }
    setRemoved(item.label || schema.EQUIPMENT_KINDS[item.category]?.[item.kind] || 'Equipo'); change(remaining)
  }
  function restore() {
    const entry = lastRemoval.current
    if (!entry || items.some(item => item.id === entry.item.id)) return
    const next = [...items]; next.splice(Math.min(entry.index, next.length), 0, entry.item); change(next); setRemoved(null); lastRemoval.current = null
  }
  return <section className="cctv-equipment-editor" aria-label="Equipos de la instalación">
    {!readOnly && <p className="cctv-editor-help">Registrá los equipos y sus características. No cargues contraseñas ni claves de acceso.</p>}
    {!items.length && <p className="cctv-editor-empty">Todavía no hay equipos registrados.</p>}
    {!readOnly && error && <p role="status">No se pudo actualizar el catálogo de productos. Podés ingresar el modelo manualmente.</p>}
    {!readOnly && !loading && !error && [...new Set(items.map(item => item.category))].map(key => <datalist key={key} id={`${brandListId}-${key}`}>{catalog.brands(key).map(brand => <option key={brand} value={brand} />)}</datalist>)}
    <div className="cctv-equipment-list">{items.map((item, index) => {
      const kindLabel = schema.EQUIPMENT_KINDS[item.category]?.[item.kind] || item.kind
      const fields = schema.equipmentFields(item.category, item.kind)
      const perimeter = isPerimeter(item.category)
      const kinds = item.category === 'alarm' && item.kind === 'other' ? null : [item.kind]
      const options = readOnly ? [] : catalog.choices(item.category, kinds, perimeter ? '' : item.brand)
      const product = item.model && catalog.find(item)
      const selectModel = (model, brand) => update(item.id, brand !== undefined ? { model, brand } : { model })
      const irCatalog = perimeter && options.length > 0 && options.every(entry => isIrSource(entry.source))
      const modelLabel = irCatalog ? 'Modelo / SKU de IR Seguridad' : perimeter ? 'Modelo / SKU' : `Modelo ${item.brand || ''}`.trim()
      return <details className="cctv-equipment-card" key={item.id} open={readOnly || items.length < 4}>
        <summary><strong>{item.label || kindLabel}</strong><span>{schema.EQUIPMENT_CATEGORIES[item.category]} · {item.quantity || 1} unidad(es){item.location ? ` · ${item.location}` : ''}</span></summary>
        {readOnly ? <dl className="cctv-equipment-facts">
          {[['Tipo', kindLabel], ['Marca', item.brand], ['Modelo', item.model], ['Cantidad', item.quantity], ['Ubicación', item.location], ...fields.map(key => [schema.FIELD_DEFINITIONS[key].label, item.details?.[key]]), ['Observaciones', item.notes]].filter(([, value]) => value != null && value !== '').map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{String(value)}</dd></div>)}
          {item.model && <div><dt>Imagen de referencia</dt><dd><ProductPhotos catalog={catalog} selected={item} sourceProvided /></dd></div>}
          {product?.source && <div><dt>Ficha del producto</dt><dd><a href={product.source} target="_blank" rel="noreferrer">{isIrSource(product.source) ? 'Ver ficha en IR Seguridad' : 'Ver ficha del producto'}</a></dd></div>}
        </dl> : <div className="cctv-equipment-fields">
          <div className="cctv-editor-grid">
            <label>Categoría<AlphabeticalSelect aria-label="Categoría" disabled={disabled} value={item.category} onChange={event => update(item.id, changeEquipmentKind(item, event.target.value))}>{Object.entries(schema.EQUIPMENT_CATEGORIES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</AlphabeticalSelect></label>
            <label>Tipo de equipo<AlphabeticalSelect aria-label="Tipo de equipo" disabled={disabled} value={item.kind} onChange={event => update(item.id, changeEquipmentKind(item, item.category, event.target.value))}>{Object.entries(schema.EQUIPMENT_KINDS[item.category] || {}).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</AlphabeticalSelect></label>
            <label>Nombre / referencia<input disabled={disabled} maxLength="160" value={item.label || ''} onChange={event => update(item.id, { label: event.target.value })} placeholder="Ej.: cámara de ingreso" /></label>
            <label>Cantidad<input disabled={disabled} type="number" min="1" max="10000" step="1" value={item.quantity ?? ''} onChange={event => update(item.id, { quantity: event.target.value === '' ? '' : Number(event.target.value) })} /></label>
            <label>Marca<input disabled={disabled} maxLength="100" value={item.brand || ''} onChange={event => update(item.id, { brand: event.target.value })} list={`${brandListId}-${item.category}`} placeholder="Elegí o escribí una marca" /></label>
            {options.length || product
              ? <EquipmentModelInput key={`${item.category}:${item.kind}:${perimeter ? '' : item.brand}`} disabled={disabled} catalogUnavailable={Boolean(loading || error)} value={item.model} category={item.category} kind={item.kind} brand={item.brand} label={modelLabel} catalog={catalog} options={options} kindLabels={schema.EQUIPMENT_KINDS[item.category]} onChange={selectModel} />
              : <label>Modelo<input disabled={disabled} maxLength="100" value={item.model || ''} onChange={event => update(item.id, { model: event.target.value })} /></label>}
            <label className="cctv-editor-full">Ubicación<input disabled={disabled} maxLength="250" value={item.location || ''} onChange={event => update(item.id, { location: event.target.value })} /></label>
            {fields.map(key => {
              const field = schema.FIELD_DEFINITIONS[key], value = item.details?.[key] ?? ''
              const set = value => update(item.id, { details: { ...(item.details || {}), [key]: value } })
              return <label key={key}>{field.label}{field.type === 'select' ? <AlphabeticalSelect aria-label={field.label} disabled={disabled} value={value} onChange={event => set(event.target.value)}><option value="">Sin especificar</option>{field.options.map(option => <option key={option}>{option}</option>)}</AlphabeticalSelect> : <input disabled={disabled} type={field.type} min={field.min} max={field.max} maxLength={field.maxLength} step={field.type === 'number' ? field.integer ? '1' : 'any' : undefined} value={value} onChange={event => set(field.type === 'number' && event.target.value !== '' ? Number(event.target.value) : event.target.value)} />}</label>
            })}
          </div>
          <label>Observaciones<textarea aria-label="Observaciones" disabled={disabled} maxLength="3000" rows="3" value={item.notes || ''} onChange={event => update(item.id, { notes: event.target.value })} /></label>
          <div className="cctv-editor-toolbar" role="group" aria-label={`Acciones del equipo ${index + 1}`}>
            <button title="Mové este equipo un lugar hacia arriba." type="button" disabled={disabled || index === 0} onClick={() => change(reorderEquipment(items, item.id, -1))} aria-label={`Subir ${item.label || kindLabel}`}>Subir</button>
            <button title="Mové este equipo un lugar hacia abajo." type="button" disabled={disabled || index === items.length - 1} onClick={() => change(reorderEquipment(items, item.id, 1))} aria-label={`Bajar ${item.label || kindLabel}`}>Bajar</button>
            <button title="Quitá este equipo de la lista de la ficha." type="button" disabled={disabled} onClick={() => remove(item)}>Quitar equipo</button>
          </div>
        </div>}
      </details>
    })}</div>
    {!readOnly && <>
      {removed && <div className="cctv-editor-undo" role="status"><span>Se quitó: {removed}.</span><button title="Recuperá el equipo que acabás de quitar." type="button" disabled={disabled || items.length >= schema.MAX_EQUIPMENT_ITEMS} onClick={restore}>Deshacer eliminación</button></div>}
      <div className="cctv-equipment-add"><label>Agregar equipo de<AlphabeticalSelect aria-label="Agregar equipo de" disabled={disabled} value={category} onChange={event => setCategory(event.target.value)}>{Object.entries(schema.EQUIPMENT_CATEGORIES).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</AlphabeticalSelect></label><button title="Agregá un equipo a la categoría seleccionada." type="button" disabled={disabled || items.length >= schema.MAX_EQUIPMENT_ITEMS} onClick={() => change([...items, newEquipmentItem(category)])}>+ Agregar equipo</button><span>{items.length} / {schema.MAX_EQUIPMENT_ITEMS} equipos</span></div>
    </>}
  </section>
}
export default EquipmentEditor
