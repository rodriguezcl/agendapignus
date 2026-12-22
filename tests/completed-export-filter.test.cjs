const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { isAlarmInstallationSale } = require('../shared/installation-sale.cjs')
const { isGranular } = require('../api/_lib/permission-catalog.cjs')

for (const file of ['api/index.js', 'server.cjs']) {
  test(`${file}: exportación mensual excluye instalaciones pendientes y otros estados no completados`, () => {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    // Execute both filters and the intervening contact lookup, in their actual order.
    const start = file === 'api/index.js' ? 'const records = state.history' : "const records = rows('work_history')"
    const pipeline = source.split(start + '.filter(record => {')[1].split('.sort(compareReportRecords)')[0]
    const filter = new Function('records', 'context',
      'const {month,user,technicianId,isRetirement,isRetirementExport,alarmCategory,category,isAllCategories,isGranular,isAlarmInstallationSale,state,services,resolveContact}=context; return records.filter(record => {' + pipeline)
    const services = [{ id: 'alarm', name: 'Instalación de alarma', code: 'alarm-installation' }]
    const matches = (record, zone = 'residencial') => filter([record], {
      month: '2026-10', user: { roleCode: 'administrator' }, technicianId: null, isRetirement: false,
      isRetirementExport: false, alarmCategory: row => row.resolvedZone, category: 'all', isAllCategories: true,
      isGranular, isAlarmInstallationSale, state: { services }, services,
      resolveContact: row => ({ ...row, resolvedZone: zone })
    }).length === 1
    const base = { serviceId: 'alarm', date: '2026-10-09', client: 'PIG-6308 FRANCO GAITAN' }
    for (const status of ['Pendiente', 'En proceso', 'Cancelado', 'Reprogramado', 'Reprogramación pendiente', 'Avance registrado', undefined]) {
      assert.equal(matches({ ...base, status }), false, status)
    }
    assert.equal(matches({ ...base, status: 'Completado' }), true)
    assert.equal(matches({ ...base, status: 'Pendiente', technicalStatus: 'Completado' }), false)
    assert.equal(matches({ ...base, status: 'Completado', date: '2026-09-30' }), false)
    assert.equal(matches({ ...base, status: 'Completado', subscriberReservation: true }), false)
    assert.equal(matches({ ...base, status: 'Completado' }, 'no-monitoreada'), false)
  })
}
