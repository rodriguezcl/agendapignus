const { frontendSource } = require('./helpers/frontend-source.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { parse } = require('@babel/parser')
const traverse = require('@babel/traverse').default
const source = frontendSource()

test('clear resets all history filters, selection and native fields', () => {
  const calls = {}
  const context = {}
  for (const name of ['setSearch', 'setFromDate', 'setToDate', 'setStatusFilter', 'setServiceFilter', 'setHistoryPage', 'setSelected', 'clearReminderFilter']) {
    context[name] = value => { calls[name] = value === undefined ? true : value }
  }
  const dates = [{ value: '2026-09-18' }, { value: '2026-09-19' }]
  const selects = [{ value: 'Pendiente' }, { value: 'alarma' }]
  context.document = { querySelectorAll: selector => selector.endsWith('input') ? dates : selects }
  const start = source.indexOf('  const clearFilters = () => {', source.indexOf('function HistoryBulkView'))
  const end = source.indexOf('  const historyServiceOptions', start)
  vm.runInNewContext(source.slice(start, end) + '\nclearFilters()', context)
  for (const name of ['setSearch', 'setFromDate', 'setToDate', 'setServiceFilter']) assert.equal(calls[name], '')
  assert.equal(calls.setStatusFilter, 'all')
  assert.match(source, /filters=\{\[search, fromDate, toDate, statusFilter, serviceFilter, reminderFilter\]\}/)
  assert.equal(calls.setSelected.length, 0)
  assert.equal(calls.clearReminderFilter, true)
  assert.deepEqual(dates.map(input => input.value), ['', ''])
  assert.deepEqual(selects.map(input => input.value), ['all', ''])
})

test('header owns conditional clear button and reminder banner is removed', () => {
  const history = source.slice(source.indexOf('function History({'), source.indexOf('function HistoryManagementDetail'))
  assert.doesNotMatch(history, /Quitar filtro|className="pending-reminder"/)
  const clearButtons = []
  traverse(parse(history, { sourceType: 'module', plugins: ['jsx'] }), {
    JSXElement(path) {
      const opening = path.node.openingElement
      if (opening.name.name !== 'button' || !opening.attributes.some(attribute => attribute.name?.name === 'onClick' && attribute.value?.expression?.name === 'clearFilters')) return
      const header = path.findParent(parent => parent.isJSXElement() && parent.node.openingElement.attributes.some(attribute => attribute.name?.name === 'className' && attribute.value?.value === 'history-header-actions'))
      assert.ok(header, 'Clear filters must remain inside the history header actions')
      const conditional = path.parentPath.node
      assert.equal(conditional.type, 'LogicalExpression')
      assert.equal(conditional.operator, '&&')
      assert.equal(conditional.left.name, 'hasActiveFilters')
      clearButtons.push(opening)
    }
  })
  assert.equal(clearButtons.length, 1)
  assert.match(history, /Boolean\(reminderFilter \|\| search \|\| fromDate \|\| toDate \|\| statusFilter !== 'all' \|\| serviceFilter\)/)
})
