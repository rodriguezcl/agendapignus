const test = require('node:test')
const assert = require('node:assert/strict')

const state = { revision: 3, history: [], sessionUser: { id: 'one' } }
const reply = (data, status = 200) => Response.json(data, { status })

test('al abrir Agenda una demora transitoria reintenta solo la lectura de la sesión actual', async () => {
  const { loadInitialState } = await import('../src/infrastructure/repositories/state-repository.mjs')
  let calls = 0
  const result = await loadInitialState('one', { retryDelay: 0, fetcher: async (url, options) => {
    assert.equal(url, '/api/state')
    assert.equal(options.method || 'GET', 'GET')
    assert.equal(options.credentials, 'same-origin')
    return ++calls === 1 ? reply({}, 503) : reply(state)
  } })
  assert.deepEqual(result, state)
  assert.equal(calls, 2)
})

test('el ingreso descarta respuestas incompletas y respeta un rechazo o un cambio de usuario', async () => {
  const { loadInitialState } = await import('../src/infrastructure/repositories/state-repository.mjs')
  for (const [response, reason, expected] of [
    [() => reply({}, 401), { status: 401 }, 1],
    [() => reply({}, 403), { status: 403 }, 1],
    [() => reply({ ...state, sessionUser: { id: 'two' } }), { status: 401 }, 1],
    [() => reply({}), { code: 'INCOMPLETE_STATE' }, 2]
  ]) {
    let calls = 0
    await assert.rejects(loadInitialState('one', { retryDelay: 0, fetcher: () => { calls++; return response() } }), reason)
    assert.equal(calls, expected)
  }
})

test('cerrar la sesión durante la carga descarta la respuesta pendiente', async () => {
  const { loadInitialState } = await import('../src/infrastructure/repositories/state-repository.mjs')
  const controller = new AbortController()
  let resolve, calls = 0
  const pending = loadInitialState('one', { signal: controller.signal, retryDelay: 0, fetcher: () => {
    calls++
    return new Promise(done => { resolve = done })
  } })
  controller.abort()
  resolve(reply(state))
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(calls, 1)
})
