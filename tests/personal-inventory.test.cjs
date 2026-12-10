const { test } = require('node:test')
const assert = require('node:assert/strict')
const model = import('../src/features/inventory/presentation/PersonalInventoryRows.mjs')

test('cada persona rinde solo lo recibido para esa visita y sus jornadas anteriores', async () => {
  const { personalAllocations, pendingServiceIds, settlementItems } = await model
  const services = [1, 2, 3].map(i => ({ id: 's' + i, journeyId: 'visita', journeyIndex: i }))
  const held = (id, serviceId, locationId = 'person:a', kind = 'issued') => ({ id, serviceId, locationId, kind, productId: 'cam', quantity: 3 })
  const allocations = [held('previa', 's1'), held('actual', 's2', 'person:a', 'opportunity'), held('tercero', 's2', 'person:b'),
    held('futura', 's3'), held('otra', 's4'), held('solo reservada', 's1', 'person:a', 'reserved')]
  const rows = personalAllocations({ services, allocations }, 'person:a', 's2')
  assert.deepEqual([...pendingServiceIds(services, [allocations[0]], 'person:a')], ['s1', 's2', 's3'])
  assert.deepEqual(rows.map(line => line.id), ['previa', 'actual'])
  assert.deepEqual(settlementItems(rows, { previa: '2' }), [
    { allocationId: 'previa', expectedQuantity: 3, installed: 2 },
    { allocationId: 'actual', expectedQuantity: 3, installed: 0 }
  ])
})

test('la devolución por producto distingue las cantidades pendientes, declaradas y las de otro usuario', async () => {
  const { returnGroups } = await model
  const rows = [
    { id: '1', productId: 'cam', serviceId: 's1', locationId: 'person:a', quantity: 3, declaredQuantity: 1 },
    { id: '2', productId: 'cam', serviceId: 's2', locationId: 'person:a', quantity: 2, declaredQuantity: 0 },
    { id: '3', productId: 'cam', serviceId: 's3', locationId: 'person:b', quantity: 4, declaredQuantity: 0 }
  ]
  const groups = returnGroups(rows, 'person:a')
  assert.deepEqual(groups.map(({ pending, declared, lines }) => [pending, declared, lines.map(row => row.serviceId)]), [[4, 1, ['s1', 's2']]])
})
