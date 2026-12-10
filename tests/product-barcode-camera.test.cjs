const test = require('node:test')
const assert = require('node:assert/strict')

function replaceGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, value })
  t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name])
}

test('la cámara decodifica EAN-13 y Code 128 alfanumérico con ceros, y tolera los cuadros sin código', async t => {
  const { createProductBarcodeDecoder } = await import('../src/infrastructure/media/product-barcode-decoder.mjs')
  let bars = '00000000000010100010110100111011001100100110111101001110101010110011011011001000010101110010011101000100101000000000000'
  let blank = false
  const context = { drawImage() {}, getImageData(x, y, width, height) {
    const data = new Uint8ClampedArray(width * height * 4).fill(255)
    for (let i = 0; !blank && i < width * height; i++) {
      if (bars[Math.floor((i % width) / 3)] === '1') data.fill(0, 4 * i, 4 * i + 3)
    }
    return { data }
  } }
  replaceGlobal(t, 'document', { createElement: () => ({ getContext: () => context }) })
  const read = createProductBarcodeDecoder()
  const video = { videoWidth: bars.length * 3, videoHeight: 120, readyState: 2 }
  assert.equal(read(video), '5901234123457')
  bars = '00000000000011010010000100111011001001110110010100011000100100001101001101110011101101110101111011101100011101011000000000000'
  video.videoWidth = bars.length * 3
  assert.equal(read(video), '00Ab-7')
  blank = true
  assert.equal(read(video), undefined)
})

test('cerrar mientras se solicita permiso cancela de inmediato y libera cualquier cámara concedida después', async t => {
  const { startProductBarcodeCamera } = await import('../src/infrastructure/media/product-barcode-camera.mjs')
  let grant, stopped = 0
  const controller = new AbortController()
  replaceGlobal(t, 'document', new EventTarget())
  replaceGlobal(t, 'navigator', { mediaDevices: { getUserMedia: () => new Promise(resolve => { grant = resolve }) } })
  const video = new EventTarget()
  const opening = startProductBarcodeCamera(video, { signal: controller.signal })
  controller.abort()
  await assert.rejects(opening, { name: 'AbortError' })
  grant({ getTracks: () => [{ stop() { stopped++ } }] })
  await Promise.resolve()
  assert.equal(stopped, 1)
  assert.equal(video.srcObject, undefined)
})

test('al salir de la pestaña se detiene el video y se informa cómo reabrir la cámara', async t => {
  const { startProductBarcodeCamera } = await import('../src/infrastructure/media/product-barcode-camera.mjs')
  const controller = new AbortController()
  t.after(() => controller.abort())
  const track = new EventTarget()
  let stopped = 0, incident
  track.stop = () => { stopped++ }
  const stream = { getTracks: () => [track] }
  replaceGlobal(t, 'navigator', { mediaDevices: { getUserMedia: async options => {
    assert.equal(options.video.facingMode.ideal, 'environment')
    assert.equal(options.audio, false)
    return stream
  } } })
  const doc = Object.assign(new EventTarget(), { createElement: () => ({ getContext: () => ({}) }) })
  replaceGlobal(t, 'document', doc)
  const video = Object.assign(new EventTarget(), { play: async () => {} })
  await startProductBarcodeCamera(video, { signal: controller.signal, onError: error => { incident = error } })
  assert.equal(video.srcObject, stream)
  doc.hidden = true
  doc.dispatchEvent(new Event('visibilitychange'))
  controller.abort()
  assert.equal(stopped, 1)
  assert.equal(video.srcObject, null)
  assert.match(incident.message, /cámara/i)
})

test('un fallo de reproducción al abrir limpia la cámara y deja un aviso en castellano', async t => {
  const { startProductBarcodeCamera } = await import('../src/infrastructure/media/product-barcode-camera.mjs')
  const track = new EventTarget()
  let stopped = 0
  track.stop = () => { stopped++ }
  replaceGlobal(t, 'navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track] }) } })
  replaceGlobal(t, 'document', new EventTarget())
  const video = Object.assign(new EventTarget(), { play: async () => { throw new Error('play() failed') } })
  await assert.rejects(startProductBarcodeCamera(video, { signal: new AbortController().signal }), /No se pudo iniciar el video/)
  assert.equal(stopped, 1)
  assert.equal(video.srcObject, null)
})
