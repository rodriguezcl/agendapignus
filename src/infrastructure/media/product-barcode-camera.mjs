function cameraAccessError(error) {
  if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(error.name)) {
    return new Error('Permití el acceso a la cámara en los permisos del navegador y volvé a intentar.')
  }
  if (error.name === 'NotFoundError') return new Error('No se encontró una cámara en este dispositivo.')
  if (error.name === 'NotReadableError') return new Error('La cámara está ocupada. Cerrá la aplicación que la está usando y volvé a intentar.')
  return new Error('No se pudo abrir la cámara. Volvé a intentar desde el navegador de tu celular.')
}

export async function startProductBarcodeCamera(video, { signal, onCode, onError }) {
  if (signal.aborted) throw signal.reason || new DOMException('Cancelado', 'AbortError')
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Abrí Agenda con HTTPS en un navegador con acceso a cámara.')
  let stream, timer, closed = false, running = false, rejectStartup
  const interrupted = new Promise((_, reject) => { rejectStartup = reject })
  function stop() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    video.removeEventListener('error', cameraEnded)
    document.removeEventListener('visibilitychange', visibilityChanged)
    for (const track of stream?.getTracks() || []) {
      track.removeEventListener('ended', cameraEnded)
      track.stop()
    }
    if (stream && video.srcObject === stream) video.srcObject = null
  }
  function cancel() {
    stop()
    rejectStartup(signal.reason || new DOMException('Cancelado', 'AbortError'))
  }
  function fail(error) {
    if (closed) return
    stop()
    if (running) onError(error)
    else rejectStartup(error)
  }
  function cameraEnded() { fail(new Error('Se interrumpió la cámara. Volvé a abrirla para seguir escaneando.')) }
  function visibilityChanged() { if (document.hidden) cameraEnded() }

  async function start() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
      })
    } catch (error) {
      throw cameraAccessError(error)
    }
    // Permission dialogs can finish after the editor was closed or switched to another item.
    if (closed) { stream.getTracks().forEach(track => track.stop()); return }
    for (const track of stream.getTracks()) track.addEventListener('ended', cameraEnded)
    video.addEventListener('error', cameraEnded)
    video.playsInline = true
    video.muted = true
    video.srcObject = stream
    const [decoder] = await Promise.all([
      import('./product-barcode-decoder.mjs').catch(() => { throw new Error('No se pudo cargar el lector de códigos. Revisá la conexión y volvé a abrir la cámara.') }),
      video.play().catch(() => { throw new Error('No se pudo iniciar el video. Cerrá la cámara y volvé a intentarlo.') })
    ])
    if (closed) return
    const decode = decoder.createProductBarcodeDecoder()
    function scan() {
      if (closed) return
      try {
        const code = decode(video)
        if (code) onCode(code)
      } catch {
        fail(new Error('No se pudo leer la imagen de la cámara. Volvé a abrir el escáner.'))
        return
      }
      if (!closed) timer = setTimeout(scan, 180)
    }
    running = true
    timer = setTimeout(scan, 0)
  }
  signal.addEventListener('abort', cancel, { once: true })
  document.addEventListener('visibilitychange', visibilityChanged)
  try {
    await Promise.race([start(), interrupted])
  } catch (error) {
    stop()
    throw error
  }
}
