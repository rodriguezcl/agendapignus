const test = require('node:test')
const assert = require('node:assert/strict')
const types = [{ id: 4, name: 'Service de alarma' }, { id: 5, name: 'Service de cámaras' }, { id: 6, name: 'Otro service' }]
const base = { serviceId: 4, service: types[0].name, serviceTypes: types.slice(0, 2), paymentMethod: 'Efectivo' }

test('Agenda semanal muestra el aviso de formulario vacío o incompleto en instalaciones de alarma', async () => {
  const { serviceTitleFormStatus } = await import('../src/features/services/application/service-fields.mjs')
  const task = { client: 'Sofía', service: 'Instalación de alarma' }
  for (const form of [undefined, null, '', '  ', 'Incompleto (Abonado completa a mano)']) {
    assert.deepEqual(serviceTitleFormStatus({ ...task, form }), { name: 'Sofía', formMissing: true })
  }
  assert.equal(serviceTitleFormStatus({ ...task, form: 'Completo' }).formMissing, false)
  assert.equal(serviceTitleFormStatus({ ...task, service: 'Instalación de cámaras' }).formMissing, false)
})

test('un adicional de alarma permite cobrar la ampliación por separado de una reparación', async () => {
  const { multiServicePatch, serviceChargePatch } = await import('../src/domain/services/multi-service.mjs')
  const { serviceExtraAvailability, weeklyTaskMissingFields, applicableServiceExtras, serviceColorClass } = await import('../src/features/services/application/service-fields.mjs')
  const { isAlarmInstallationRecord } = await import('../src/domain/services/installation-metrics.mjs')
  const { validateCharges, applyResults } = require('../api/_lib/work-completion.cjs')
  const addition = { id: 'alarm-addition', code: 'alarm-addition', category: 'service', name: 'Adicional de alarma', status: 'Activo' }
  const repair = types[0]
  const catalog = [repair, addition]
  const single = { time: '09:00', customerId: 'c', address: 'Córdoba', phone: '123', detail: 'Agregar un sensor',
    serviceId: addition.id, service: addition.name, paymentMethod: 'Transferencia', amount: '25000' }
  assert.deepEqual(serviceExtraAvailability(addition), serviceExtraAvailability(repair))
  assert.equal(serviceExtraAvailability(addition).paymentMethod, true)
  assert.deepEqual(weeklyTaskMissingFields({ ...single, amount: '' }, addition), ['monto'])
  assert.deepEqual(weeklyTaskMissingFields(single, addition), [])
  assert.equal(applicableServiceExtras(single, addition).amount, '25000')
  assert.equal(isAlarmInstallationRecord(single, catalog), false)
  assert.notEqual(serviceColorClass(addition.name), serviceColorClass(repair.name))

  let combined = { ...single, ...multiServicePatch(single, [repair.id, addition.id], catalog) }
  combined = { ...combined, ...serviceChargePatch(combined, repair.id, '10000') }
  assert.deepEqual(weeklyTaskMissingFields(combined, repair), [])
  assert.equal(applicableServiceExtras(combined, repair).amount, '35000')
  assert.deepEqual(validateCharges(combined), [{ id: repair.id, amount: '10000' }, { id: addition.id, amount: '25000' }])
  const completed = applyResults(combined, { ...combined, status: 'Completado' }, [
    { id: repair.id, status: 'pending' }, { id: addition.id, status: 'completed' }
  ], { id: 't', name: 'Técnico' }, '2026-11-30T13:00:00Z')
  assert.equal(completed.service, 'Adicional de alarma')
  assert.equal(completed.amount, '25000')
})

test('el total surge de los costos, distingue vacío de cero y suma centavos exactos', async () => {
  const { serviceChargePatch, serviceChargesComplete, serviceChargesTotal } = await import('../src/domain/services/multi-service.mjs')
  let task = { ...base, ...serviceChargePatch(base, 4, '0') }
  assert.equal(task.amount, '0'); assert.equal(serviceChargesComplete(task), false)
  task = { ...task, ...serviceChargePatch(task, 5, '83160.25') }
  assert.equal(task.amount, '83160.25'); assert.equal(serviceChargesComplete(task), true)
  const { validateCharges } = require('../api/_lib/work-completion.cjs')
  assert.doesNotThrow(() => validateCharges(task))
  assert.equal(serviceChargesTotal([{ amount: '0.1' }, { amount: '0.2' }]), '0.3')
  assert.equal(serviceChargesTotal([{ amount: '' }, { amount: '' }]), '')
  assert.equal(serviceChargesTotal([{ amount: '0' }, { amount: '0' }]), '0')
  assert.equal(serviceChargesTotal([{ amount: '-1' }, { amount: '10' }]), '')
})

test('cambiar tipos conserva sus costos y recalcula sin trasladar el importe de un trabajo eliminado', async () => {
  const { multiServicePatch } = await import('../src/domain/services/multi-service.mjs')
  const task = { ...base, amount: '100', serviceCharges: [{ id: 4, amount: '25' }, { id: 5, amount: '75' }] }
  const changed = multiServicePatch(task, ['5', '6'], types)
  assert.deepEqual(changed.serviceCharges, [{ id: 5, amount: '75' }, { id: 6, amount: '' }]); assert.equal(changed.amount, '75')
  const single = multiServicePatch(task, ['4'], types)
  assert.equal(single.amount, '25'); assert.equal(single.serviceCharges, undefined)
  const added = multiServicePatch({ ...single }, ['4', '5'], types)
  assert.deepEqual(added.serviceCharges, [{ id: 4, amount: '25' }, { id: 5, amount: '' }])
  const legacy = multiServicePatch({ ...base, amount: '100' }, ['4', '5'], types)
  assert.equal(legacy.serviceCharges, undefined); assert.equal(legacy.amount, undefined)
})

test('guardado exige costo explícito en cada trabajo, acepta cero y mantiene el monto manual para uno solo', async () => {
  const { weeklyTaskMissingFields, normalizeCurrencyAmount } = await import('../src/features/services/application/service-fields.mjs')
  const task = { ...base, time: '08:30', customerId: 'c', address: 'Dirección', phone: '123', detail: 'Revisión', amount: '0', serviceCharges: [{ id: 4, amount: '0' }, { id: 5, amount: '' }] }
  assert.deepEqual(weeklyTaskMissingFields(task, types[0]), ['costo de cada trabajo (usá 0 si es sin cargo)'])
  assert.deepEqual(weeklyTaskMissingFields({ ...task, serviceCharges: [{ id: 4, amount: '0' }, { id: 5, amount: '0' }] }, types[0]), [])
  assert.deepEqual(weeklyTaskMissingFields({ ...task, amount: '', serviceTypes: [types[0]], serviceCharges: undefined }, types[0]), ['monto'])
  assert.deepEqual(weeklyTaskMissingFields({ ...task, paymentMethod: 'No aplica', amount: '', serviceCharges: undefined }, types[0]), [])
  assert.equal(normalizeCurrencyAmount('125,50'), '125.50'); assert.equal(normalizeCurrencyAmount('125.50'), '125.50')
})
