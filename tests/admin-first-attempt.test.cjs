const test = require('node:test')
const assert = require('node:assert/strict')
const http = import('../src/infrastructure/http/json-request.mjs')
const catalog = import('../src/infrastructure/repositories/confirmed-catalog-write.mjs')
const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data })
const temporary = Object.assign(new Error('Respuesta perdida'), { status: 504 })

test('los listados recuperan una falla transitoria o una respuesta incompleta con un intento adicional', async () => {
  const { readList, requestJson } = await http
  for (const failure of [response({}, 503), response({}), new Response('<html>error'), new Response('{"items":')]) {
    let calls = 0
    const data = await readList('/list', 'items', {}, undefined, async () =>
      ++calls === 1 ? failure : response({ items: [1] }), 1000)
    assert.deepEqual(data.items, [1])
    assert.equal(calls, 2)
  }
  await assert.rejects(requestJson('/save', { method: 'POST' }, undefined, async () => new Response('not-json')), { code: 'INCOMPLETE_RESPONSE' })
  assert.deepEqual(await requestJson('/empty', {}, undefined, async () => new Response(null, { status: 204 })), {})
})

test('el reintento no repite permisos denegados, conflictos, mutaciones ni filtros cancelados', async () => {
  const { readList } = await http
  for (const status of [400, 401, 403, 409, 422]) {
    let calls = 0
    await assert.rejects(readList('/list', 'items', {}, 'error', async () => { calls++; return response({}, status) }), { status })
    assert.equal(calls, 1)
  }
  await assert.rejects(readList('/list', 'items', { method: 'POST' }), /GET/)
  let calls = 0
  const controller = new AbortController()
  const pending = readList('/list', 'items', { signal: controller.signal }, undefined, async () => {
    calls++
    setTimeout(() => controller.abort(), 5)
    return response({}, 502)
  }, 1000)
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('los avisos incompletos no eliminan avisos válidos ni interrumpen el menú', async () => {
  const { combineRegistrationNotifications: combine } = await import('../shared/registration/notifications.mjs')
  const other = { id: 'reservation:s' }
  for (const invalid of [undefined, {}, [null], [{ id: 'bad', title: 'Aviso', recordIds: 12 }]]) {
    assert.deepEqual(combine([other], [], invalid), [other])
  }
})

for (const [collection, draft] of Object.entries({
  vehicles: { id: 'a', brand: 'VW', model: 'Uno', mileage: 42, year: 2020, plate: 'XX000AA' },
  services: { id: 'a', name: 'QA', estimatedMinutes: 60, category: 'service', code: 'service-a', status: 'Activo' }
})) {
  test(collection + ' verifica la escritura perdida y distingue otro registro, otra sesión y errores de actualización', async () => {
    const { saveCatalogRecord } = await catalog
    let writes = 0
    const read = async () => ({ sessionUser: { id: 'admin' }, [collection]: [{ ...draft }] })
    const input = { collection, draft, actorId: 'admin', refresh: read, write: async () => { writes++; throw temporary } }
    assert.deepEqual((await saveCatalogRecord(input)).saved, draft)
    assert.equal(writes, 1)
    for (const row of [{...draft, [collection === 'vehicles' ? 'plate' : 'name']: 'otro'}]) {
      await assert.rejects(saveCatalogRecord({ ...input, refresh: async () => ({ sessionUser: { id: 'admin' }, [collection]: [row] }) }), temporary)
    }
    await assert.rejects(saveCatalogRecord({ ...input, actorId: 'other' }), temporary)
    assert.equal(writes, 3)
    const result = await saveCatalogRecord({ ...input, write: read, refresh: async () => { throw temporary } })
    assert.equal(result.refreshFailed, true)
    assert.deepEqual(result.saved, draft)
    let attempts = 0
    const recovered = await saveCatalogRecord({ ...input, refresh: async () => ({sessionUser:{id:'admin'},[collection]:[]}),
      write: async () => { if (++attempts === 1) throw temporary; return read() } })
    assert.equal(attempts, 2)
    assert.deepEqual(recovered.saved, draft)
  })
}

test('inventario reenvía exactamente el mismo comando una vez y respeta los conflictos', async () => {
  const { submitMovement } = await import('../src/features/inventory/application/movement-request.mjs')
  const command = { commandId: 'same-id', expectedActorId: 'admin', quantity: 0 }
  const signal = new AbortController().signal
  const requests = []
  const stock = { centralId: 'central', locations: [], balances: [] }
  const result = await submitMovement('/inventory', command, signal, async (_, options) => {
    requests.push(options.body)
    return requests.length === 1 ? response({}, 504) : response(stock)
  })
  assert.deepEqual(requests, [JSON.stringify(command), JSON.stringify(command)])
  assert.deepEqual(result, stock)
  let calls = 0
  await assert.rejects(submitMovement('/inventory', command, signal, async () => {
    calls++
    return response({}, 409)
  }), { status: 409 })
  assert.equal(calls, 1)
})
