import React, { useEffect, useRef, useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import { startProductBarcodeCamera } from '../../../infrastructure/media/product-barcode-camera.mjs'
import './product-barcode.css'

export default function ProductBarcodeInput({ onScan, disabled = false, autoFocus = false, single = false, initiallyOpen = false }) {
  const video = useRef(null)
  const scan = useRef(onScan)
  scan.current = onScan
  const lastSeen = useRef('')
  const lastAccepted = useRef(null)
  const [open, setOpen] = useState(initiallyOpen && !disabled)
  const [starting, setStarting] = useState(initiallyOpen && !disabled)
  const [feedback, setFeedback] = useState(null)

  useEffect(() => {
    if (disabled) { setOpen(false); return }
    if (!open) return
    const controller = new AbortController()
    lastSeen.current = ''
    lastAccepted.current = null
    function close() {
      controller.abort()
      setOpen(false)
    }
    function failed(error) {
      if (controller.signal.aborted) return
      close()
      setFeedback({ error: error.message || 'No se pudo abrir la cámara. Volvé a intentarlo.' })
    }
    function detected(value) {
      if (controller.signal.aborted) return
      const code = value.trim()
      if (!code || lastSeen.current === code) return
      lastSeen.current = code
      if (lastAccepted.current?.code === code) {
        setFeedback(lastAccepted.current.result)
        return
      }
      const result = scan.current(code)
      setFeedback(result)
      if (result.error) return
      lastAccepted.current = { code, result }
      if (single) close()
    }
    function visibilityChanged() { if (document.hidden) close() }
    document.addEventListener('visibilitychange', visibilityChanged)
    window.addEventListener('pagehide', close)
    startProductBarcodeCamera(video.current, { signal: controller.signal, onCode: detected, onError: failed })
      .then(() => { if (!controller.signal.aborted) setStarting(false) }).catch(failed)
    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', visibilityChanged)
      window.removeEventListener('pagehide', close)
    }
  }, [open, disabled, single])

  function countAgain() {
    lastAccepted.current = null
    lastSeen.current = ''
    setFeedback(null)
  }

  return <div className="product-barcode-input">
    <div className="product-camera-actions">
      <button title="Abrí o cerrá la cámara para escanear códigos de barras." type="button" className="secondary small" autoFocus={autoFocus} aria-expanded={open} disabled={disabled}
        onClick={() => { setFeedback(null); setStarting(!open); setOpen(!open) }}>
        <Icon name={open ? 'close' : 'camera'} size={16} />{open ? 'Cerrar cámara' : 'Abrir cámara'}
      </button>
      {open && !single && feedback?.message && <button title="Permití que el lector vuelva a contar el mismo código." type="button" className="secondary small" onClick={countAgain}>
        Volver a contar este código
      </button>}
    </div>
    {open && !disabled && <>
      <div className="product-camera-preview">
        <video ref={video} muted playsInline autoPlay aria-label="Vista de la cámara para escanear productos" />
      </div>
      <small>{starting ? 'Abriendo la cámara…' : 'Centrá una etiqueta a la vez, con las barras verticales.'}</small>
    </>}
    <span role="status" aria-live="polite" aria-atomic="true" className={feedback?.error ? 'field-error' : undefined}>
      {feedback?.error || feedback?.message}
    </span>
  </div>
}
