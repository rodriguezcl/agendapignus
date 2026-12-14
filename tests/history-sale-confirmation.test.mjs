import test from 'node:test'
import assert from 'node:assert/strict'
import { correctSale } from '../src/infrastructure/repositories/history-record-repository.mjs'

const base = { id: 'last', serviceJourney: { id: 'first', index: 2 } }
const first = { id: 'first', serviceJourney: { id: 'first', index: 1 } }
const snapshot = { revision: 7, sessionUser: { id: 'admin' }, history: [first, base] }
const fields = { saleAgentId: 'martin', saleResource: 'pignus_prospect' }
const saved = { ...snapshot, revision: 8, history: snapshot.history.map(row => ({ ...row, ...fields })) }
const response = (body, status = 200) => ({ ok: status === 200, status, json: async () => body })

test('una confirmación que vence se recupera con una lectura, sin repetir la escritura', async () => {
  const requests = []
  const result = await correctSale(base, fields, snapshot, {
    requestTimeout: 15, fetcher: async (url, options) => {
      requests.push([url, options.method || 'GET'])
      if (options.method === 'POST') return new Promise(() => {})
      assert.equal(options.cache, 'no-store')
      return response(saved)
    }
  })
  assert.deepEqual(requests, [['/api/history/sale-correction', 'POST'], ['/api/state', 'GET']])
  assert.deepEqual(result.state, saved)
})

test('una revisión anterior, otra sesión o una jornada con datos distintos no confirman el cambio', async () => {
  for (const state of [snapshot, { ...saved, sessionUser: { id: 'otro' } },
    { ...saved, revision: 7 }, { ...saved, history: [first, saved.history[1]] }, { ...saved, history: [] }]) {
    const fetcher = async (url, options) => options.method === 'POST' ? response({}, 504) : response(state)
    await assert.rejects(correctSale(base, fields, snapshot, { fetcher }), { code: 'SALE_WRITE_UNCONFIRMED' })
  }
})

test('un rechazo por permisos se informa directamente', async () => {
  const fetcher = async url => {
    assert.equal(url, '/api/history/sale-correction')
    return response({ error: 'Sin permiso' }, 403)
  }
  await assert.rejects(correctSale(base, fields, snapshot, { fetcher }), { status: 403, message: 'Sin permiso' })
})

test('aplica al reporte el cambio confirmado por el servidor', async () => {
  const delta = { baseRevision: 7, revision: 8, changes: { history: { id: 'id', upsert: saved.history, removed: [] } } }
  const fetcher = async (url, options) => {
    assert.equal(JSON.parse(options.body).revision, 7)
    return response({ ok: true, revision: 8, delta })
  }
  assert.deepEqual((await correctSale(base, fields, snapshot, { fetcher })).state, saved)
})
