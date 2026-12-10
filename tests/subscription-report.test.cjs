const { frontendSource } = require('./helpers/frontend-source.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const { subscriptionHeaders, subscriptionColumns, installationReportTable } = require('../api/_lib/subscription-report.cjs')
test('exporta monto, decisión y meses guardados, no el catálogo actual', () => {
  assert.equal(subscriptionHeaders.length, 3)
  assert.deepEqual(subscriptionColumns({ monthlyFee: '45000', freezeMonthlyFee: true, frozenMonths: 4 }), ['$ 45.000', 'Sí', '4'])
  assert.deepEqual(subscriptionColumns({ monthlyFee: 0, freezeMonthlyFee: false, frozenMonths: 6 }), ['$ 0', 'No', ''])
  assert.deepEqual(subscriptionColumns({}), ['', 'Sin registrar', ''])
  assert.deepEqual(subscriptionColumns({ monthlyFee: '25000' }), ['$ 25.000', 'Sin registrar', ''])
  assert.deepEqual(subscriptionColumns({ monthlyFee: '45000', freezeMonthlyFee: true, frozenMonths: 6 }, 'technician'), ['', '', ''])
})

test('moneda argentina con miles, centavos y valores ausentes', () => {
  const { formatReportCurrency } = require('../api/_lib/subscription-report.cjs')
  for (const value of [80000, '80000', '80.000', '$ 80.000']) assert.equal(formatReportCurrency(value), '$ 80.000')
  for (const value of [80000.5, '80000.50', '80.000,50']) assert.equal(formatReportCurrency(value), '$ 80.000,50')
  assert.equal(formatReportCurrency('1234567.89'), '$ 1.234.567,89')
  assert.equal(formatReportCurrency('0.01'), '$ 0,01')
  for (const value of ['', null, undefined, 'incorrecto']) assert.equal(formatReportCurrency(value), '')
})
test('Excel y PDF incluyen agente y recurso por instalación, también cuando no se informa el abono', () => {
  const records = [
    { saleAgentName: 'María Gómez', saleResource: 'pignus_prospect', technicians: ['Pedro Ramos'] },
    { saleAgentName: 'Juan Gil', saleResource: 'agent_source' },
    { createdBy: { name: 'Usuario de carga' }, technicians: ['Otro técnico'] }
  ]
  for (const includeSubscription of [true, false]) {
    const { headers, rows, pdfWidths, excelWidths } = installationReportTable(records, {
      includeSubscription, roleCode: 'administrator', zoneOf: () => 'residencial'
    })
    assert.deepEqual(headers.slice(5, 7), ['Agente', 'Recurso'])
    assert.deepEqual(rows.map(row => row.slice(5, 7)), [
      ['María Gómez', 'Prospecto de Pignus'], ['Juan Gil', 'Fuente propia del agente'], ['Sin informar', 'Sin informar']
    ])
    assert.equal(headers.includes('Meses congelados'), includeSubscription)
    assert.ok(rows.every(row => row.length === headers.length))
    assert.equal(pdfWidths.length, headers.length)
    assert.equal(excelWidths.length, headers.length)
    assert.equal(pdfWidths.reduce((a, b) => a + b), 769)
    assert.ok(Math.abs(excelWidths.reduce((sum, width) => sum + parseFloat(width), 0) - 100) < 0.05)
  }
})
test('ambos servidores usan la tabla compartida y respetan los permisos de lectura del abono', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  for (const file of ['api/index.js', 'server.cjs']) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
    assert.ok(source.includes('installationReportTable(records,'))
    const expression = source.match(/const includeSubscription = (.+)/)?.[1]
    assert.ok(expression, 'both adapters declare the subscription-column predicate')
    const includes = new Function('user', 'category', 'isGranular', 'canPermission', `return ${expression}`)
    for (const category of ['docta', 'nobu-town']) assert.equal(includes({}, category, () => false, () => true), false)
    assert.equal(includes({}, 'residencial', () => false, () => false), true)
    assert.equal(includes({}, 'residencial', () => true, () => false), false)
    assert.equal(includes({}, 'residencial', () => true, (_, permission) => permission === 'records.financial'), true)
  }
})

test('Docta y Nobu no aplican abono ni meses congelados sin modificar el histórico', () => {
  for (const installationZone of ['docta', 'nobu-town']) {
    const record = { installationZone, monthlyFee: '45000', freezeMonthlyFee: true, frozenMonths: 6 }
    const original = { ...record }
    assert.deepEqual(subscriptionColumns(record), ['No aplica', 'No aplica', 'No aplica'])
    assert.deepEqual(subscriptionColumns({}, 'administrator', installationZone), ['No aplica', 'No aplica', 'No aplica'])
    assert.deepEqual(record, original)
  }
  assert.deepEqual(subscriptionColumns({ installationZone: 'residencial', monthlyFee: '45000', freezeMonthlyFee: true, frozenMonths: 4 }), ['$ 45.000', 'Sí', '4'])
})

test('el formulario limita abono y congelamiento a instalaciones residenciales', () => {
  const source = frontendSource()
  assert.ok(source.includes('freezeMonthlyFee: residentialAlarm'))
  assert.ok(source.includes("(key === 'amount' || key === 'monthlyFee') && !enabled"))
})
