import React, { useEffect, useId, useRef, useState } from 'react'
import Icon from './ui/Icon.jsx'
import { prepareCollectionReceipt } from '../infrastructure/media/collection-receipt-upload.mjs'
import './collection-receipt.css'

export const collectionReceiptUrl = (recordId, receiptId) => `/api/collections/${encodeURIComponent(String(recordId))}/receipts/${encodeURIComponent(String(receiptId))}`
const sizeLabel = bytes => bytes >= 1_000_000 ? `${new Intl.NumberFormat('es-AR', { maximumFractionDigits: 1 }).format(bytes / 1_000_000)} MB` : `${Math.max(1, Math.ceil(bytes / 1000))} KB`
const createdLabel = receipt => {
  const date = new Date(receipt.createdAt)
  return [receipt.uploadedBy?.name, Number.isFinite(date.getTime()) ? date.toLocaleString('es-AR') : ''].filter(Boolean).join(' · ')
}

function ReceiptDraft({ value, disabled, remove }) {
  const [previewUrl, setPreviewUrl] = useState('')
  useEffect(() => {
    if (!value?.data) { setPreviewUrl(''); return undefined }
    const encoded = value.data.slice(value.data.indexOf(',') + 1)
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([bytes], { type: value.mime }))
    setPreviewUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [value])
  return <div className="collection-receipt-draft">
        {value.mime?.startsWith('image/') ? <img className="collection-receipt-preview" src={value.data} alt={`Vista previa del comprobante: ${value.name}`} /> : <span className="collection-receipt-pdf" aria-hidden="true">PDF</span>}
        <div><strong>{value.name}</strong><small>{sizeLabel(value.bytes)} · listo para guardar{value.compressed ? ' · foto comprimida' : ''}</small>{previewUrl && <a className="collection-receipt-review" href={previewUrl} target="_blank" rel="noreferrer" title="Revisá el archivo seleccionado en una nueva pestaña antes de guardarlo.">Revisar archivo</a>}</div>
        <button type="button" className="secondary collection-receipt-remove" title="Quitá solo este archivo de la selección." disabled={disabled} onClick={remove} aria-label={`Quitar selección · ${value.name}`}>Quitar selección</button>
  </div>
}

export default function CollectionReceiptField({ recordId, current, active = current ? [current] : [], versions = [], value, onChange, onPreparing, editable = false, disabled = false, required = false, confirmed = false, needsReplacement = false, showHistory = false }) {
  const id = `receipt-${useId().replaceAll(':', '')}`
  const picker = useRef(null), camera = useRef(null), processing = useRef(false), mounted = useRef(true)
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState('')
  const selected = value || []
  const previous = showHistory ? versions.filter(file => !active.some(saved => saved.id === file.id)) : []
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const selectFrom = async event => {
    const files = Array.from(event.target.files || [])
    event.target.value = ''
    if (!files.length || !editable || disabled || processing.current) return
    if (selected.length + files.length > 20) {
      setError('Podés guardar hasta 20 comprobantes por vez.')
      return
    }
    processing.current = true
    setPreparing(true)
    setError('')
    onPreparing?.(true)
    const prepared = []
    try {
      // Process photos one at a time to limit mobile canvas memory.
      for (const file of files) {
        prepared.push(await prepareCollectionReceipt(file))
        if (!mounted.current) return
      }
      onChange([...selected, ...prepared])
    } catch (failure) {
      if (mounted.current) setError(`No se agregó la selección. ${files[prepared.length]?.name || ''} · ${failure.message || 'No se pudo preparar el comprobante.'}`)
    } finally {
      processing.current = false
      if (mounted.current) { setPreparing(false); onPreparing?.(false) }
    }
  }
  const remove = file => {
    const remaining = selected.filter(item => item.id !== file.id)
    onChange(remaining.length ? remaining : null)
    setError('')
  }
  return <section className="collection-receipt-field" aria-labelledby={`${id}-label`} aria-busy={preparing || undefined}>
    <h3 id={`${id}-label`}>Comprobantes{required ? <span aria-label="obligatorio para confirmar"> *</span> : <small> (opcional)</small>}</h3>
    {active.map((current, index) => <div key={current.id} className="collection-receipt-saved">
      <Icon name={current.mime?.startsWith('image/') ? 'camera' : 'accounts'} size={22} />
      <div><a className="collection-receipt-link" href={collectionReceiptUrl(recordId, current.id)} target="_blank" rel="noreferrer" title="Abrí el comprobante guardado en una nueva pestaña.">Ver comprobante{active.length > 1 ? ` ${index + 1}` : ''}</a><span>{current.name}</span><small>{sizeLabel(current.bytes)}{createdLabel(current) ? ` · ${createdLabel(current)}` : ''}</small></div>
    </div>)}
    {!current && confirmed && <p className="collection-receipt-missing">{required ? 'Este pago sigue confirmado; todavía no tiene un comprobante registrado.' : 'Este pago no tiene un comprobante registrado.'}</p>}
    {editable && <>
      <p className="collection-receipt-help">{needsReplacement ? 'Adjuntá los comprobantes del nuevo medio de pago. Los anteriores quedarán en el historial.' : required ? 'Para confirmar el pago se requiere al menos un comprobante.' : 'Podés adjuntar comprobantes del pago en efectivo.'} Hasta 20 fotos o PDF por carga, de hasta 3 MB cada uno.</p>
      <div className="collection-receipt-picker">
        <button type="button" className="secondary" title="Seleccioná una o más imágenes o archivos PDF." disabled={disabled || preparing} onClick={() => picker.current?.click()}><Icon name="upload" size={16} />{value || current ? 'Agregar archivos' : 'Adjuntar archivos'}</button>
        <button type="button" className="secondary" title="Tomá una foto del comprobante con la cámara." disabled={disabled || preparing} onClick={() => camera.current?.click()}><Icon name="camera" size={16} />Sacar foto</button>
      </div>
      <input className="collection-receipt-input" ref={picker} type="file" multiple hidden accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf" aria-label="Seleccionar comprobante" aria-describedby={`${id}-hint`} disabled={disabled || preparing} onChange={selectFrom} />
      <input className="collection-receipt-camera" ref={camera} type="file" hidden accept="image/jpeg,image/png,image/webp" capture="environment" aria-label="Fotografiar comprobante" disabled={disabled || preparing} onChange={selectFrom} />
      {selected.length > 0 && <p role="status" className="collection-receipt-help">{selected.length === 1 ? '1 comprobante listo para guardar.' : `${selected.length} comprobantes listos para guardar.`}{current && !needsReplacement ? ' Se agregarán a los comprobantes guardados.' : ''}</p>}
      {selected.map(file => <ReceiptDraft key={file.id} value={file} disabled={disabled || preparing} remove={() => remove(file)} />)}
      <p id={`${id}-hint`} className="collection-receipt-help">Verificá que se lean la fecha, el importe y los datos de la operación. Seleccionar archivos no confirma el pago.</p>
    </>}
    {!editable && !current && !confirmed && <p className="collection-receipt-missing">Sin comprobante registrado.</p>}
    {preparing && <p className="collection-receipt-preparing" role="status">Preparando comprobantes…</p>}
    {error && <p className="collection-receipt-error" role="alert">{error}</p>}
    {previous.length > 0 && <details className="collection-receipt-history"><summary>Comprobantes anteriores ({previous.length})</summary><ul>{[...previous].reverse().map(file => <li key={file.id}><a href={collectionReceiptUrl(recordId, file.id)} target="_blank" rel="noreferrer" title="Abrí esta versión anterior del comprobante.">{file.name}</a><small>{createdLabel(file)}</small></li>)}</ul></details>}
  </section>
}
