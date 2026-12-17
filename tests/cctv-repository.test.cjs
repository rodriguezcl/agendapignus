const test = require('node:test')
const assert = require('node:assert/strict')

test('un reintento después de una respuesta incierta envía el mismo comando y conserva el borrador', async () => {
  const { cctvRepository, createCctvCommandSession } = await import('../src/infrastructure/repositories/cctv-repository.mjs')
  let nextId = 0
  const session = createCctvCommandSession(() => `command-${++nextId}`)
  const input = { customerId: 'account', expectedVersion: 2, action: 'addNews', payload: { title: 'Informe', body: 'Observación original' } }
  const received = [], oldFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    received.push({ url, method: options.method, body: JSON.parse(options.body) })
    if (received.length === 1) throw new Error('Conexión interrumpida')
    return { ok: true, json: async () => ({ customer: { customerId: 'account' }, dossier: { version: 3 } }) }
  }
  try {
    await assert.rejects(cctvRepository.save(session.prepare(input)), /Conexión interrumpida/)
    const command = session.prepare(structuredClone(input))
    const saved = await cctvRepository.save(command)
    session.accepted(command)
    assert.deepEqual(received[0], received[1])
    assert.equal(saved.dossier.version, 3)
    assert.equal(input.payload.body, 'Observación original')
    assert.notEqual(session.prepare({ ...input, expectedVersion: 3 }).commandId, command.commandId)
  } finally { globalThis.fetch = oldFetch }
})

test('un conflicto conserva contenido y requiere un comando nuevo después de revisar la versión actual', async () => {
  const { createCctvCommandSession } = await import('../src/infrastructure/repositories/cctv-repository.mjs')
  let id = 0
  const session = createCctvCommandSession(() => String(++id))
  const draft = { customerId: 'account', expectedVersion: 1, action: 'saveMaintenance', payload: { observation: 'Podar árbol norte', nextDate: '2026-12-10' } }
  const original = session.prepare(draft)
  assert.equal(session.prepare(structuredClone(draft)).commandId, original.commandId)
  const reviewed = session.prepare({ ...draft, expectedVersion: 2 })
  assert.notEqual(reviewed.commandId, original.commandId)
  assert.deepEqual(reviewed.payload, original.payload)
  draft.payload.observation = 'Texto corregido'
  assert.equal(original.payload.observation, 'Podar árbol norte')
  assert.notEqual(session.prepare(draft).commandId, original.commandId)
})

test('adjuntos validan formato y tamaño antes del envío y codifican el contenido original', async () => {
  const { encodeCctvFile, CCTV_FILE_LIMIT, cctvAttachmentUrl } = await import('../src/infrastructure/repositories/cctv-repository.mjs')
  const bytes = Buffer.from('%PDF-1.7\nInforme de CCTV')
  const file = { name: 'informe.pdf', type: 'application/pdf', size: bytes.length, arrayBuffer: async () => bytes }
  const encoded = await encodeCctvFile(file)
  assert.deepEqual(encoded, { fileName: 'informe.pdf', mimeType: 'application/pdf', data: bytes.toString('base64') })
  await assert.rejects(encodeCctvFile({ ...file, size: CCTV_FILE_LIMIT + 1 }), /3 MB/)
  await assert.rejects(encodeCctvFile({ ...file, size: 0 }), /contenido/)
  await assert.rejects(encodeCctvFile({ ...file, name: 'imagen.png', type: 'image/png' }), /PDF/)
  assert.equal((await encodeCctvFile({ ...file, name: 'imagen.png', type: 'image/png' }, { allowImages: true })).mimeType, 'image/png')
  assert.equal(cctvAttachmentUrl('cuenta con espacio', 'adjunto&1'), '/api/cctv/attachments?customerId=cuenta+con+espacio&attachmentId=adjunto%261')
})

test('el límite conjunto evita enviar un archivo y esquema que el servidor no puede aceptar', async () => {
  const { cctvRepository } = await import('../src/infrastructure/repositories/cctv-repository.mjs')
  assert.throws(() => cctvRepository.save({ payload: { body: 'á'.repeat(2_200_000) } }), /demasiado grandes/)
})

test('los planos pequeños viajan juntos y los grandes se preparan antes de confirmar toda la ficha', async () => {
  const { cctvRepository } = await import('../src/infrastructure/repositories/cctv-repository.mjs')
  const plan = (title, size) => ({ title, previousId: '', file: new File([new Uint8Array(size)], title + '.pdf', { type: 'application/pdf' }) })
  const batch = { action: 'savePlans', customerId: 'a', commandId: 'intento', expectedVersion: 0, payload: { items: [], cameraCount: 12, plans: [plan('PB', 35), plan('PA', 66)] } }
  const received = [], oldFetch = globalThis.fetch
  let failSecond = false
  globalThis.fetch = async (url, { body }) => {
    assert.ok(Buffer.byteLength(body) <= 4300000)
    const cmd = JSON.parse(body)
    received.push(cmd)
    if (failSecond && cmd.payload.index === 1) throw new Error('Sin conexión')
    return { ok: true, json: async () => ({ uploadId: 'temp-' + cmd.payload.index }) }
  }
  try {
    await cctvRepository.save(batch)
    assert.equal(received.length, 1)
    assert.deepEqual(received.pop().payload.plans.map(p => p.file.fileName), ['PB.pdf', 'PA.pdf'])
    batch.payload.plans = [plan('PB', 2100000), plan('PA', 2100000)]
    failSecond = true
    await assert.rejects(cctvRepository.save(batch), /PA.pdf.*Sin conexión/)
    assert.deepEqual(received.map(cmd => cmd.action), ['stagePlan', 'stagePlan'])
    received.length = 0
    failSecond = false
    await cctvRepository.save(batch)
    assert.deepEqual(received.map(cmd => cmd.action), ['stagePlan', 'stagePlan', 'savePlans'])
    assert.deepEqual(received.at(-1).payload.plans.map(p => p.uploadId), ['temp-0', 'temp-1'])
    assert.equal(received.at(-1).payload.cameraCount, 12)
    assert.ok(received.every(cmd => cmd.commandId === batch.commandId))
  } finally { globalThis.fetch = oldFetch }
})
