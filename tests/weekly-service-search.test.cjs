const test = require('node:test')
const assert = require('node:assert/strict')

test('weekly search resolves only candidate days, using the visible card order and hiding removed services', async () => {
  const { createWeeklyServiceSearch, normalizeWeeklyQuery } = await import('../src/features/agenda/application/weekly-service-search.mjs')
  const weekly = {}
  for (let index = 0; index < 365; index++) {
    const day = new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10)
    weekly[day] = { teams: [{ tasks: [{ client: 'Otro' }] }] }
  }
  const day = '2026-12-11'
  const selected = { client: 'José Díaz', clientAccount: 'CLI-123' }
  weekly[day].teams[0].tasks.push(selected, { client: 'José eliminado' }, { client: 'José oculto', hidden: true })
  const visits = []
  const search = createWeeklyServiceSearch(weekly, key => {
    visits.push(key)
    return { teams: [{ tasks: [] }, { tasks: [{ client: 'José oculto', hidden: true }, selected] }] }
  }, task => task.hidden)
  for (const query of ['', 'sin coincidencias', 'José', 'CLI-123', '', 'José']) {
    const rows = search(normalizeWeeklyQuery(query))
    assert.deepEqual(rows.map(row => row.key), query === 'José' || query === 'CLI-123' ? [day + '/1/1'] : [])
  }
  assert.deepEqual(visits, [day])
})
