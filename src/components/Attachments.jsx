import { useActionPermissions } from '../presentation/hooks/useActionPermissions.mjs'
import { captureCameraPhoto } from '../infrastructure/media/camera-capture.mjs'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { requestJson } from '../infrastructure/http/json-request.mjs'
import { compactVehiclePhoto } from '../infrastructure/media/image-upload.mjs'
import AttachmentPhotoViewer from './AttachmentPhotoViewer.jsx'
import './attachments.css'

const endpoint = (scope, id) => `/api/attachments/${scope}/${encodeURIComponent(String(id))}`
export async function prepareAttachment(file) {
  if (!file) throw new Error('Seleccioná un archivo.')
  let data
  if (file.type.startsWith('image/')) {
    if (file.size > 20_000_000) throw new Error('La imagen original supera los 20 MB.')
    data = await compactVehiclePhoto(file)
  } else {
    if (file.type !== 'application/pdf' || file.size > 3_000_000) throw new Error('Seleccioná una imagen o PDF de hasta 3 MB.')
    data = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('No se pudo leer el PDF.')); reader.readAsDataURL(file) })
  }
  return { id: crypto.randomUUID(), name: file.name, data }
}
export async function uploadAttachmentBatch(scope, id, files, onSaved = () => {}) {
  for (const file of files) {
    await requestJson(endpoint(scope, id), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(file) }, `No se pudo cargar ${file.name}.`)
    onSaved(file.id)
  }
}

export function AttachmentDraftField({ files = [], onChange, disabled = false, cameraOnly = false, onPreparing = () => {}, scope = 'service' }) {
  const { can } = useActionPermissions()
  const mayUpload = can(`${scope === 'vehicle' ? 'vehicle' : 'service'}.documents.upload`)
  const gallery = useRef(null), camera = useRef(null), processingRef = useRef(false)
  const [processing, setProcessing] = useState(false), [error, setError] = useState('')
  const captureRef = useRef(false)
  const [capturing, setCapturing] = useState(false)
  const select = async (selected, source = 'file') => {
    if (!mayUpload || disabled || processingRef.current) return
    processingRef.current = true; setProcessing(true); onPreparing(true); setError('')
    const next = [...files]
    try {
      for (let i = 0; i < selected.length;) {
        if (next.length >= 20) throw new Error('Se permiten hasta 20 adjuntos por registro.')
        // Decode only one large photo at a time. Keep upload order and partial progress.
        const pair = next.length < 19 && selected[i + 1] && selected[i].size + selected[i + 1].size <= 3_000_000
        const batch = selected.slice(i, i + (pair ? 2 : 1))
        for (const result of await Promise.allSettled(batch.map(prepareAttachment))) {
          if (result.status === 'rejected') throw result.reason
          next.push({ ...result.value, source })
        }
        i += batch.length
      }
    } catch (e) { setError(e.message) }
    finally { onChange(next); processingRef.current = false; setProcessing(false); onPreparing(false) }
  }
  if (!mayUpload) return null
  return <section className="attachment-picker"><p>{cameraOnly ? 'Solo fotos tomadas con la cámara para este control vehicular. Podés sacar fotos sucesivas, hasta 20 adjuntos.' : 'Imágenes y PDF. Podés seleccionar varios archivos o sacar fotos sucesivas. Hasta 20 adjuntos; PDF de hasta 3 MB.'} Las fotos se comprimen automáticamente.</p>
    <div className="attachment-actions">{!cameraOnly && <button title="Seleccioná varias imágenes o archivos PDF para agregar." type="button" className="secondary small" disabled={disabled || processing || capturing} onClick={() => gallery.current.click()}>Agregar archivos</button>}<button title="Tomá otra foto sin reemplazar las anteriores." type="button" className="secondary small" disabled={disabled || processing || capturing} onClick={async () => {
      if (disabled || processingRef.current || captureRef.current) return
      if (!cameraOnly) return camera.current.click()
      captureRef.current = true; setCapturing(true); onPreparing(true); setError('')
      try { const file = await captureCameraPhoto(); if (file) await select([file], 'camera') }
      catch (e) { setError(e.message) }
      finally { captureRef.current = false; setCapturing(false); onPreparing(false) }
    }}>Sacar foto</button></div>
    {!cameraOnly && <input ref={gallery} type="file" hidden multiple accept="image/*,application/pdf,.pdf" onChange={e => { const selected = [...e.target.files]; e.target.value = ''; void select(selected) }} />}
    {!cameraOnly && <input ref={camera} type="file" hidden accept="image/*" capture="environment" onChange={e => { const selected = [...e.target.files]; e.target.value = ''; void select(selected, 'camera') }} />}
    {files.length > 0 && <ul className="attachment-list">{files.map(file => <li key={file.id}>{file.data.startsWith('data:image/') && <img src={file.data} alt={`Vista previa de ${file.name}`} />}<span>{file.name}</span><button title="Quitá este archivo de la selección antes de guardarlo." type="button" disabled={disabled || processing || capturing} onClick={() => onChange(files.filter(item => item.id !== file.id))}>Quitar</button></li>)}</ul>}
    {processing && <p role="status">Preparando archivos…</p>}{error && <p role="alert" className="field-error">{error}</p>}
  </section>
}

export default function Attachments({ scope = 'service', entityId, expanded = false, openWhenFiles = false, readOnly = false, pendingFiles, onPendingFilesChange, onPreparingChange, disabled = false }) {
  const { can, user } = useActionPermissions()
  const mayRead = can(`${scope === 'vehicle' ? 'vehicle' : 'service'}.documents.read`)
  const mayUpload = can(`${scope === 'vehicle' ? 'vehicle' : 'service'}.documents.upload`)
  const mayDelete = file => scope === 'vehicle'
    ? can('vehicle.documents.delete')
    : can('service.documents.deleteAny') || (user?.id != null && file.uploadedBy != null && String(file.uploadedBy) === String(user.id) && can('service.documents.deleteOwn'))
  const [files, setFiles] = useState([]), [localPending, setLocalPending] = useState([]), [loaded, setLoaded] = useState(false)
  const pending = pendingFiles ?? localPending
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const setPending = next => {
    const updated = typeof next === 'function' ? next(pendingRef.current) : next
    pendingRef.current = updated
    if (onPendingFilesChange) onPendingFilesChange(updated)
    else setLocalPending(updated)
  }
  const [canWrite, setCanWrite] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [cameraOnly, setCameraOnly] = useState(false)
  const [removing, setRemoving] = useState(null)
  const [photoId, setPhotoId] = useState(null)
  const detailsRef = useRef(null)
  const hasFiles = files.length > 0
  const guard = useRef(false)
  const load = useCallback(async () => {
    const result = await requestJson(endpoint(scope, entityId))
    setFiles(result.attachments); setCanWrite(result.canWrite); setCameraOnly(Boolean(result.cameraOnly)); setLoaded(true)
  }, [scope, entityId])
  const perform = useCallback(async action => {
    if (guard.current) return
    guard.current = true; setBusy(true); setError(''); onPreparingChange?.(true)
    try { await action() } catch (e) { setError(e.message) } finally { guard.current = false; setBusy(false); onPreparingChange?.(false) }
  }, [onPreparingChange])
  useEffect(() => {
    if ((expanded || openWhenFiles) && mayRead && entityId) void perform(load)
  }, [expanded, openWhenFiles, mayRead, entityId, load, perform])
  useEffect(() => {
    if (openWhenFiles && hasFiles && detailsRef.current) detailsRef.current.open = true
  }, [openWhenFiles, hasFiles, mayRead, entityId])
  if (!mayRead) return null
  if (!entityId) return <p>Guardá el registro para agregar adjuntos.</p>
  const Container = expanded ? 'section' : 'details'
  const Heading = expanded ? 'h3' : 'summary'
  const fileUrl = file => `${endpoint(scope, entityId)}/${encodeURIComponent(file.id)}`
  const photos = photoId ? files.filter(file => file.mime.startsWith('image/')) : []
  return <Container ref={expanded ? undefined : detailsRef} className="attachments" onToggle={expanded ? undefined : e => { if (e.currentTarget.open && !loaded) void perform(load) }} onClick={e => e.stopPropagation()} onKeyDown={e => {
    if (e.key === 'Escape' && removing && !photoId) { e.preventDefault(); e.stopPropagation(); setRemoving(null) }
    else if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
  }}>
    <Heading>Fotos y archivos adjuntos{loaded ? ` (${files.length})` : error ? ' · No se pudieron consultar' : ''}</Heading>
    {loaded && <>
      <button title="Consultá nuevamente los adjuntos de este registro." type="button" className="secondary small" disabled={busy || disabled} onClick={() => perform(load)}>Actualizar adjuntos</button>
      {files.length > 0 ? <ul className="attachment-list">{files.map(file => <li key={file.id}>
        {file.mime.startsWith('image/') ?
          <button title="Abrí esta foto en el visor de adjuntos." className="attachment-photo-link" type="button" aria-haspopup="dialog" onClick={() => setPhotoId(file.id)}>
            {expanded && <img loading="lazy" src={fileUrl(file)} alt="" />}<span>Foto · {file.name}</span>
          </button> :
          <a href={fileUrl(file)} target="_blank" rel="noreferrer" title={`Abrí ${file.name}`}>PDF · {file.name}</a>}
        <small>{Math.ceil(file.bytes / 1024)} KB</small>
        {file.canDelete && mayDelete(file) && !readOnly && <button type="button" title="Solicitá quitar únicamente este adjunto." disabled={busy || disabled} onClick={() => setRemoving(file)}>Quitar</button>}
      </li>)}</ul> : <p>No hay adjuntos adicionales.</p>}
    </>}
    {loaded && canWrite && mayUpload && !readOnly && <><AttachmentDraftField scope={scope} cameraOnly={cameraOnly} files={pending} onChange={setPending} onPreparing={onPreparingChange} disabled={busy || disabled} />{pending.length > 0 && <button title="Guardá los archivos seleccionados; los demás adjuntos se conservan." type="button" className="primary" disabled={busy || disabled} onClick={() => perform(async () => {
      await uploadAttachmentBatch(scope, entityId, pending, id => setPending(previous => previous.filter(file => file.id !== id)))
      await load()
    })}>Guardar {pending.length} adjunto(s)</button>}<small>Los adjuntos se guardan con este botón, independientemente del formulario.</small></>}
    {removing && mayDelete(removing) && <div role="alertdialog" aria-label="Quitar adjunto"><p>¿Quitar {removing.name}?</p><button title="Cancelá la eliminación y conservá este adjunto." type="button" disabled={busy || disabled} onClick={() => setRemoving(null)}>Cancelar</button><button title="Confirmá la eliminación de este adjunto." type="button" disabled={busy || disabled} onClick={() => perform(async () => { await requestJson(`${endpoint(scope, entityId)}/${removing.id}`, { method: 'DELETE' }); setRemoving(null); await load() })}>Quitar adjunto</button></div>}
    {busy && <p role="status">Procesando adjuntos…</p>}{error && <p role="alert" className="field-error">{error} <button title="Volvé a consultar los adjuntos de este registro." type="button" disabled={busy || disabled} onClick={() => perform(load)}>Reintentar</button></p>}
    {photos.some(file => file.id === photoId) && <AttachmentPhotoViewer photos={photos} photoId={photoId}
      photoUrl={fileUrl} onSelect={setPhotoId} onClose={() => setPhotoId(null)} />}
  </Container>
}
