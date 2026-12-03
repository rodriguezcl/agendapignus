const test = require('node:test')
const assert = require('node:assert/strict')

test('lista solo pedidos marcados en todas las fechas sin duplicar las tarjetas de Historial', async () => {
  const { pendingMaterialRows } = await import('../src/features/agenda/application/pending-materials.mjs')
  const { createTaskHistoryIndex } = await import('../src/features/agenda/application/agenda-model.mjs')
  const pending = { productId: 'p1', model: 'MAG-1', name: 'Magnético', quantity: 3, delivered: false, orderFromSupplier: true }
  const installed = { ...pending, productId: 'p2', delivered: true, orderFromSupplier: false }
  const legacy = { productId: 'p3', model: 'PIR-1', name: 'Sensor', quantity: 1 }
  const unmarked = { ...legacy, productId: 'p4', delivered: false }
  const partial = { ...pending, stockQuantity: 1 }
  const service = { service: 'Instalación de alarma', client: 'CLI-001 Cliente' }
  const history = [
    { ...service, id: 'current', date: '2026-12-10', time: '10:30', materials: [partial, installed, legacy, unmarked] },
    { ...service, id: 'done', date: '2026-12-01', status: 'Completado', materials: [pending] },
    { ...service, id: 'delivered', date: '2026-12-03', materials: [installed] },
    { ...service, id: 'cancelled', date: '2026-12-03', technicalStatus: 'Cancelado', materials: [pending] },
    { ...service, id: 'older', date: '2026-12-12' }
  ]
  const plan = (...tasks) => ({ teams: [{ teamId: 'team', tasks }] })
  const weekly = {
    '2026-12-02': plan({ ...service, historyId: 'current', time: '08:30', materials: [pending] }),
    '2026-12-03': plan({ ...service, historyId: 'delivered', materials: [pending] }),
    '2026-12-12': plan({ ...service, historyId: 'older', materials: [{ ...partial, orderFromSupplier: false, quantity: 4 }] }),
    '2027-01-05': plan({ ...service, client: 'CLI-002 Otro cliente', taskId: 'legacy', materials: [pending, unmarked] })
  }
  const rows = pendingMaterialRows(history, weekly, createTaskHistoryIndex(history), () => true)
  assert.deepEqual(rows.map(({ date, time, name, quantity, client, service }) => [date, time, name, quantity, client, service]), [
    ['2026-12-01', undefined, 'Magnético', 3, 'CLI-001 Cliente', 'Instalación de alarma'],
    ['2026-12-10', '10:30', 'Magnético', 2, 'CLI-001 Cliente', 'Instalación de alarma'],
    ['2026-12-12', undefined, 'Magnético', 3, 'CLI-001 Cliente', 'Instalación de alarma'],
    ['2027-01-05', undefined, 'Magnético', 3, 'CLI-002 Otro cliente', 'Instalación de alarma']
  ])
  const scoped = record => record.client === 'CLI-002 Otro cliente'
  assert.deepEqual(pendingMaterialRows(history, weekly, createTaskHistoryIndex(history), scoped), [rows.at(-1)])
})
