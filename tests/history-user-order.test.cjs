const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { HistoryReadOnly, HistoryBulkView } = require('./helpers/load-app.cjs')(['HistoryReadOnly', 'HistoryBulkView'])

test('historial separa por día de servicio tras filtrar y ordena de más reciente a más antiguo', async () => {
  const { createHistorySearchIndex, filterHistoryRecords, splitHistoryByDate } = await import('../src/domain/history/history-query.mjs')
  const history = [
    { id: 'ayer', date: '2026-12-13', time: '18:30' },
    { id: 'sin hora', date: '2026-12-14' },
    { id: 'mañana', date: '2026-12-15', time: '10:30' },
    { id: 'mañana tarde', date: '2026-12-15', time: '14:00', status: 'Completado' },
    { id: 'temprano', date: '2026-12-14', scheduledTime: '9:00' },
    { id: 'tarde', date: '2026-12-14', time: '14:00' },
    { id: 'otro', date: '2026-12-14', client: 'Otro cliente' },
    { id: 'sin fecha' }
  ].map(record => ({ client: 'Prueba', service: 'Service', ...record }))
  const matches = filterHistoryRecords(createHistorySearchIndex(history), { search: 'prueba' })
  const { current, future } = splitHistoryByDate(matches, '2026-12-14')
  assert.deepEqual(current.map(row => row.id), ['tarde', 'temprano', 'sin hora', 'ayer', 'sin fecha'])
  assert.deepEqual(future.map(row => row.id), ['mañana tarde', 'mañana'])
  assert.deepEqual(splitHistoryByDate(matches, '2026-12-15').future, [])
  assert.equal(history[0].id, 'ayer')
})

for (const [view, component, supervisorView] of [
  ['gestión', HistoryBulkView, false], ['consulta', HistoryReadOnly, false], ['supervisión', HistoryReadOnly, true]
]) {
  test(view + ' muestra la primera página de cada grupo con el servicio más reciente arriba', () => {
    const history = ['2001', '2099'].flatMap(year => Array.from({ length: 51 }, (_, i) => ({
      id: year + '-' + i, date: year + '-01-01', time: '12:' + String(i).padStart(2, '0'),
      client: 'Cuenta-' + year + '-' + i, service: 'Alarma', status: 'Pendiente'
    })))
    const html = renderToStaticMarkup(React.createElement(component, { history, supervisorView, customers: [], employees: [], services: [], authUser: {} }))
    assert.match(html, /Actuales y anteriores \(51\)/)
    assert.match(html, /Futuros \(51\)/)
    assert.equal((html.match(/Página 1 de 2/g) || []).length, 2)
    const [current, future] = html.split('data-segment="future"')
    for (const [segment, year, other] of [[current, '2001', '2099'], [future, '2099', '2001']]) {
      const clients = [...segment.matchAll(/<strong>Cuenta-(\d+)-(\d+)<\/strong>/g)]
      assert.equal(clients.length, 50)
      assert.equal(clients[0][1], year)
      assert.deepEqual(clients.map(match => Number(match[2])), Array.from({ length: 50 }, (_, i) => 50 - i))
      assert.ok(!segment.includes('Cuenta-' + other))
    }
  })
}
