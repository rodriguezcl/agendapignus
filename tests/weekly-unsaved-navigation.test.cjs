const { frontendSource } = require('./helpers/frontend-source.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const source = frontendSource()
const start = source.indexOf('  const requestWeeklyLeave =')
const body = source.slice(start, source.indexOf('  useEffect(', start))
test('discard closes the local draft and continues without saving or deleting records', () => {
  const start = source.indexOf('  const discardAndLeave =')
  const code = source.slice(start, source.indexOf('\n  }', start) + 4)
  const calls = []
  const discard = vm.runInNewContext(code + '\ndiscardAndLeave', {
    leaveRequest: { action: () => calls.push('continue') },
    taskEditorSaveGuardRef: { current: false },
    setLeaveRequest: value => calls.push(['request', value]),
    setTaskEditor: value => calls.push(['editor', value])
  })
  discard()
  assert.deepEqual(calls, [['request', null], ['editor', null], 'continue'])
  assert.doesNotMatch(code, /persistWeeklyService|setHistory|setWeekly/)
})
function harness(overrides = {}) {
  const requests = [], opened = []
  overrides = { memberSelectionsRef: { current: {} }, ...overrides }
  const context = { readOnly: false, taskEditorSaveGuardRef: { current: false }, taskEditor: null, weekly: {}, authUser: { id: 'me' }, operationalHistory: [], taskHasContent: task => Boolean(task.client), taskWithServiceEstimate: task => task, serviceForWeeklyTask: () => null, historyRecordForTask: task => task.saved, dayHasFinished: () => false, dayPlan: day => context.weekly[day], setLeaveRequest: request => requests.push(request), openTaskEditor: (...args) => opened.push(args), ...overrides }
  return { requests, opened, run: vm.runInNewContext(body + '\nrequestWeeklyLeave', context) }
}
test('clean navigation continues and empty cards do not block', () => {
  const h = harness({ weekly: { '2026-09-17': { teams: [{ tasks: [{ client: '', createdBy: { id: 'me' } }] }] } } })
  let continued = false
  h.run(() => { continued = true })
  assert.equal(continued, true)
  assert.equal(h.requests.length, 0)
})
test('pending technician selections guard navigation until the queue is confirmed', () => {
  const selections = { current: { team: { phase: 'acknowledged' } } }
  const notices = []
  const h = harness({ memberSelectionsRef: selections, setNotice: notice => notices.push(notice) })
  let continued = false
  h.run(() => { continued = true })
  assert.equal(continued, false)
  assert.match(notices[0], /guardando las asignaciones/)
  selections.current = {}
  h.run(() => { continued = true })
  assert.equal(continued, true)
})
test('own unsaved service is opened and the requested action is deferred', () => {
  const h = harness({ weekly: { '2026-09-17': { teams: [{ tasks: [{ client: 'Capacitación', createdBy: { id: 'me' } }] }] } } })
  let continued = false
  h.run(() => { continued = true })
  assert.equal(continued, false)
  assert.equal(h.opened.length, 1)
  h.requests[0].action()
  assert.equal(continued, true)
})
test('other users drafts do not block navigation', () => {
  const h = harness({ weekly: { '2026-09-17': { teams: [{ tasks: [{ client: 'Otro', createdBy: { id: 'someone-else' } }] }] } } })
  let continued = false
  h.run(() => { continued = true })
  assert.equal(continued, true)
})
test('leaving the planner only opens current or future days to check for unsaved work', () => {
  const visits = []
  const h = harness({ weekly: { '2026-09-15': {}, '2026-09-16': {}, '2026-09-17': {} },
    dayHasFinished: day => day < '2026-09-17',
    dayPlan: day => { visits.push(day); return { teams: [{ tasks: [{ client: 'Actual', createdBy: { id: 'me' } }] }] } } })
  h.run(() => assert.fail('must preserve the active draft'))
  assert.deepEqual(visits, ['2026-09-17'])
  assert.equal(h.opened.length, 1)
})
test('local editor changes prevent navigation and unsuccessful saves never resume it', () => {
  const h = harness({ taskEditor: { draft: { client: 'Nuevo' }, baseTask: { client: 'Anterior' }, baseRecord: { id: 'saved' } } })
  let continued = false
  h.run(() => { continued = true })
  assert.equal(continued, false)
  assert.equal(h.requests.length, 1)
  assert.match(source, /if \(await saveTaskEditor\(\)\) setResumeNavigation\(request\)/)
})

test('a new local editor can close untouched but prompts after changes without needing a persisted placeholder', () => {
  const initialDraft = { client: '', time: '11:00', estimatedMinutes: 60 }
  for (const changed of [false, true]) {
    const h = harness({ taskEditor: { initialDraft, baseTask: null, baseRecord: null, draft: { ...initialDraft, detail: changed ? 'Instalar equipo' : undefined } } })
    // Undefined fields are omitted by the draft comparison, as in a pristine form.
    let continued = false
    h.run(() => { continued = true })
    assert.equal(continued, !changed)
    assert.equal(h.requests.length, changed ? 1 : 0)
  }
})

test('navigation skips fully loaded days owned by others but resolves incomplete teams', () => {
  const visits = []
  const h = harness({
    weekly: {
      '2026-09-17': { teams: [{ tasks: [{ client: 'Other', createdBy: { id: 'other' } }] }] },
      '2026-09-18': { teams: [{}] }
    },
    dayPlan: day => {
      visits.push(day)
      return { teams: [{ tasks: [{ client: 'Draft', createdBy: { id: 'me' } }] }] }
    }
  })
  h.run(() => assert.fail('must preserve draft on a partial day'))
  assert.deepEqual(visits, ['2026-09-18'])
  assert.equal(h.opened.length, 1)
})
