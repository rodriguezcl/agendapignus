import * as zxing from '@zxing/library'

// Node exposes the CommonJS build under default, Vite uses the ESM exports.
const { BarcodeFormat, BinaryBitmap, DecodeHintType, HybridBinarizer, MultiFormatOneDReader, NotFoundException, RGBLuminanceSource } =
  zxing.BarcodeFormat ? zxing : Reflect.get(zxing, 'default')

export function createProductBarcodeDecoder() {
  const formats = [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
    BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.CODE_93, BarcodeFormat.ITF, BarcodeFormat.CODABAR]
  const hints = new Map([[DecodeHintType.POSSIBLE_FORMATS, formats]])
  const reader = new MultiFormatOneDReader(hints)
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('El navegador no pudo procesar la imagen de la cámara.')
  return video => {
    const { videoWidth, videoHeight } = video
    if (!videoWidth || !videoHeight || video.readyState < 2) return
    // A horizontal band limits the work per frame and targets the label at the center.
    const band = Math.max(1, Math.round(Math.min(videoWidth, videoHeight) / 3))
    const width = Math.min(1280, videoWidth)
    const height = Math.max(1, Math.round(band * width / videoWidth))
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    context.drawImage(video, 0, (videoHeight - band) / 2, videoWidth, band, 0, 0, width, height)
    const { data } = context.getImageData(0, 0, width, height)
    const pixels = new Int32Array(data.buffer, data.byteOffset, width * height)
    const bitmap = new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(pixels, width, height)))
    try {
      return reader.decode(bitmap, hints).getText()
    } catch (error) {
      if (!(error instanceof NotFoundException)) throw error
    }
  }
}
