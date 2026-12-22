import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from '../../../components/ui/Icon.jsx'
import AlphabeticalSelect from '../../../presentation/components/forms/AlphabeticalSelect.jsx'
import { cctvAttachmentUrl, cctvRepository } from '../../../infrastructure/repositories/cctv-repository.mjs'
import { drawingSvg } from '../../cctv/domain/planimetry.mjs'

function PlanPreview({ plan, customerId }) {
  const [zoom, setZoom] = useState(1)
  const [page, setPage] = useState(1)
  const [pdf, setPdf] = useState(null)
  const [image, setImage] = useState('')
  const [error, setError] = useState(false)
  const [retry, setRetry] = useState(0)
  const [rendering, setRendering] = useState(false)
  const canvas = useRef(null)
  const viewport = useRef(null)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let task, url, timer
    const load = async () => {
      let blob
      if (!plan.file) {
        blob = new Blob([drawingSvg(plan.drawing)], { type: 'image/svg+xml' })
      } else {
        timer = setTimeout(() => { setError(true); controller.abort() }, 30000)
        const response = await fetch(cctvAttachmentUrl(customerId, plan.file.id), { signal, credentials: 'same-origin' })
        if (!response.ok) throw new Error()
        blob = await response.blob()
        clearTimeout(timer)
        if (blob.type === 'application/pdf') {
          const [reader, data] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), blob.arrayBuffer()])
          if (signal.aborted) return
          reader.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).href
          task = reader.getDocument({ data, isEvalSupported: false, useWasm: false })
          const document = await task.promise
          if (!signal.aborted) setPdf(document)
          return
        }
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(blob.type)) throw new Error()
      }
      if (!signal.aborted) {
        url = URL.createObjectURL(blob)
        setImage(url)
      }
    }
    load().catch(() => { if (!signal.aborted) setError(true) }).finally(() => clearTimeout(timer))
    return () => {
      clearTimeout(timer)
      controller.abort()
      if (url) URL.revokeObjectURL(url)
      task?.destroy()
    }
  }, [customerId, plan, retry])
  useEffect(() => {
    if (!pdf || error) return
    let stopped = false, renderingTask
    const draw = async () => {
      setRendering(true)
      const sheet = await pdf.getPage(page)
      if (stopped) return
      const element = canvas.current
      const original = sheet.getViewport({ scale: 1 })
      const scale = viewport.current.clientWidth * zoom * Math.min(2, window.devicePixelRatio || 1) / original.width
      const size = sheet.getViewport({ scale: Math.min(scale, 4096 / Math.max(original.width, original.height)) })
      element.width = size.width
      element.height = size.height
      renderingTask = sheet.render({ canvasContext: element.getContext('2d'), viewport: size })
      await renderingTask.promise
      if (!stopped) setRendering(false)
    }
    draw().catch(() => { if (!stopped) setError(true) })
    return () => { stopped = true; renderingTask?.cancel() }
  }, [pdf, page, zoom, error])
  const style = { width: `${zoom * 100}%` }
  if (error) return <div role="alert">No se pudo mostrar el plano. <button title="Volvé a cargar el plano seleccionado." type="button" className="secondary" onClick={() => {
    setError(false); setPdf(null); setImage(''); setPage(1); setRendering(false); setRetry(value => value + 1)
  }}>Reintentar</button></div>
  if (!image && !pdf) return <p role="status">Cargando plano…</p>
  return <>
    <div className="tech-plan-tools">
      <div>
        <button title="Reducí el tamaño del plano en pantalla." type="button" className="secondary" aria-label="Alejar" disabled={zoom <= 1} onClick={() => setZoom(zoom - 0.5)}>−</button>
        <span>{zoom * 100}%</span>
        <button title="Ampliá el plano para ver más detalles." type="button" className="secondary" aria-label="Acercar" disabled={zoom >= 4} onClick={() => setZoom(zoom + 0.5)}>+</button>
      </div>
      {pdf?.numPages > 1 && <div>
        <button title="Mostrá la página anterior del plano." type="button" className="secondary" aria-label="Página anterior" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</button>
        <span aria-live="polite">{page} de {pdf.numPages}</span>
        <button title="Mostrá la página siguiente del plano." type="button" className="secondary" aria-label="Página siguiente" disabled={page >= pdf.numPages} onClick={() => setPage(page + 1)}>›</button>
      </div>}
    </div>
    <div className="tech-plan-viewport" ref={viewport} aria-busy={rendering} tabIndex={0}>
      {image ? <img alt={plan.title} src={image} style={style} onError={() => setError(true)} /> :
        <canvas ref={canvas} style={style} aria-label={`${plan.title}, página ${page}`} />}
    </div>
  </>
}

export default function ServicePlanViewer({ summary, client, onClose }) {
  const dialog = useRef(null)
  const [plans, setPlans] = useState(null)
  const [selected, setSelected] = useState('')
  const [retry, setRetry] = useState(0)
  const [failed, setFailed] = useState(false)
  const { customerId, serviceId } = summary
  useEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    cctvRepository.servicePlans([serviceId], { includePlans: true, signal }).then(({ services }) => {
      const current = services.find(service => service.serviceId === serviceId && service.customerId === customerId)
      if (!signal.aborted) setPlans(current?.plans || [])
    }).catch(() => { if (!signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [customerId, serviceId, retry])
  const plan = plans?.find(item => item.id === selected) || plans?.[0]
  return createPortal(<dialog className="tech-plan-dialog" ref={dialog} aria-label="Planos vigentes" onCancel={onClose}>
    <div className="tech-plan-heading">
      <div><strong>Planos vigentes</strong><small>{client}</small></div>
      <button title="Cerrá el visor de planos y volvé al servicio." type="button" className="secondary" aria-label="Cerrar planos" onClick={onClose}><Icon name="close" /></button>
    </div>
    {failed ? <div role="alert">No se pudieron consultar los planos. <button title="Volvé a consultar los planos del objetivo." type="button" className="secondary" onClick={() => { setFailed(false); setRetry(value => value + 1) }}>Reintentar</button></div>
      : !plans ? <p role="status">Consultando planos…</p> : !plan ? <p>Sin planos disponibles para este servicio.</p> : <>
        <AlphabeticalSelect aria-label="Plano vigente" value={plan.id} onChange={event => setSelected(event.target.value)}>
          {plans.map(item => <option key={item.id} value={item.id}>{item.title} · Versión {item.version || 1}</option>)}
        </AlphabeticalSelect>
        {plan.notes && <p className="tech-plan-notes">{plan.notes}</p>}
        <PlanPreview key={plan.id} plan={plan} customerId={customerId} />
      </>}
  </dialog>, document.body)
}
