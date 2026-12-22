const { frontendSource } = require('./helpers/frontend-source.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const source = frontendSource()
const end = source.indexOf('const refreshWhenVisible =')
const start = source.lastIndexOf('const refreshRemoteState = async (sessionRevision) => {', end)
assert.ok(start >= 0 && end > start)

async function refresh({ dirty = false, failures = 0, attempts = 1, initialNotice = '', repeatThenDiscard = false, hasUnsavedFormFields = () => dirty } = {}) {
  const notices = []
  const applied = []
  const state = { revision: 2 }
  const { canRefreshRemote, createRemoteCheckStatus, REMOTE_EDIT_NOTICE } = await import('../src/features/state/application/remote-refresh-policy.mjs')
  const { createRevisionSnapshotCache } = await import('../src/domain/shared/revision-snapshot-cache.mjs')
  let downloads = 0
  let activeNotice = initialNotice
  const setNotice = notice => {
    const value = typeof notice === 'function' ? notice(activeNotice) : notice
    if (value && value !== activeNotice) notices.push(value)
    activeNotice = value
  }
  const context = {
    pendingRemoteSnapshot: createRevisionSnapshotCache(),
    canRefreshRemote, REMOTE_EDIT_NOTICE, isReadOnly: false, hasUnsavedFormFields, weeklyNavigationGuard: { current: null },
    confirmedSaveRef: { current: false }, loggingOutRef: { current: false },
    refreshing: false, stopped: false, pendingStateSaves: { current: 0 },
    document: { visibilityState: 'visible', activeElement: null },
    stateRepository: {
      revision: async () => { if (failures-- > 0) throw new Error('offline'); return { revision: 2 } },
      load: async () => { downloads++; return state }
    },
    stateRevisionRef: { current: 1 }, isSupervisor: false,
    currentSnapshotRef: { current: dirty ? 'edited' : 'saved' },
    lastPersistedSnapshotRef: { current: 'saved' },
    remoteConflictRevisionRef: { current: null },
    remoteCheckStatus: createRemoteCheckStatus(setNotice),
    setNotice,
    applyRemoteState: value => applied.push(value)
  }
  const run = vm.runInNewContext(source.slice(start, end) + '\nrefreshRemoteState', context)
  for (let index = 0; index < attempts; index++) await run()
  if (repeatThenDiscard) {
    await run(); await run()
    dirty = false
    context.currentSnapshotRef.current = 'saved'
    await run()
  }
  return { notices, applied, state, downloads, activeNotice }
}

test('pending remote state is downloaded once and applied after discarding the draft', async () => {
  const { applied, state, downloads } = await refresh({ dirty: true, repeatThenDiscard: true })
  assert.equal(downloads, 1)
  assert.deepEqual(applied, [state])
})

test('remote refresh applies updates silently', async () => {
  const { notices, applied, state } = await refresh()
  assert.deepEqual(applied, [state])
  assert.deepEqual(notices, [])
})

test('una revisión global conserva los borradores de Tickets y Colaboradores y protege los demás módulos', async () => {
  const { transformSync } = require('esbuild')
  const hook = fs.readFileSync(path.join(__dirname, '../src/features/state/application/useUnsavedFormFields.js'), 'utf8')
  const listeners = new Map()
  const context = {
    module: { exports: {} },
    require: () => ({ useRef: current => ({ current }), useEffect: start => { start() } }),
    document: { addEventListener: (event, handler) => listeners.set(event, handler) }
  }
  vm.runInNewContext(transformSync(hook, { format: 'cjs' }).code, context)
  const hasUnsavedFormFields = context.module.exports.useUnsavedFormFields()
  function editTextarea(scope, text) {
    const field = {
      value: '', isConnected: true, matches: selector => selector.includes('.modal textarea'),
      closest: selector => scope && selector === '[data-draft-scope]' ? { dataset: { draftScope: scope } } : null
    }
    listeners.get('focusin')({ target: field })
    field.value = text
    listeners.get('input')({ target: field })
    return field
  }
  const response = editTextarea('ticket', 'Resuelto por correo')
  const ticketOnly = await refresh({ hasUnsavedFormFields })
  assert.deepEqual(ticketOnly.notices, [])
  assert.deepEqual(ticketOnly.applied, [ticketOnly.state])
  assert.equal(response.value, 'Resuelto por correo')
  assert.equal(hasUnsavedFormFields(), true, 'la recarga manual sigue reconociendo el borrador del ticket')

  const employee = editTextarea('employee', 'Cambio de perfil')
  const withEmployee = await refresh({ hasUnsavedFormFields })
  assert.deepEqual(withEmployee.notices, [])
  assert.deepEqual(withEmployee.applied, [withEmployee.state])
  assert.equal(employee.value, 'Cambio de perfil')
  assert.equal(hasUnsavedFormFields(), true)

  editTextarea(null, 'Observación sin guardar de la agenda')
  const withAgenda = await refresh({ hasUnsavedFormFields })
  assert.deepEqual(withAgenda.applied, [])
  assert.match(withAgenda.notices[0], /edición en curso/)
})

test('remote refresh keeps local conflict warnings', async () => {
  const { notices, applied } = await refresh({ dirty: true })
  assert.deepEqual(applied, [])
  assert.equal(notices.length, 1)
  assert.match(notices[0], /edición en curso: guardala o cancelala/)
})

test('un fallo temporal se reintenta en silencio', async () => {
  const { notices, applied, state } = await refresh({ failures: 1, attempts: 2 })
  assert.deepEqual(notices, [])
  assert.deepEqual(applied, [state])
})

test('una demora continua avisa una vez y limpia su aviso al recuperarse', async () => {
  const { notices, applied, state, activeNotice } = await refresh({ failures: 6, attempts: 7 })
  assert.equal(notices.length, 1)
  assert.match(notices[0], /actualización automática está demorada/)
  assert.deepEqual(applied, [state])
  assert.equal(activeNotice, '')
})

test('la demora de la consulta no sustituye un aviso de guardado', async () => {
  const initialNotice = 'No se guardó el servicio.'
  const { notices, applied, activeNotice } = await refresh({ failures: 4, attempts: 4, initialNotice })
  assert.deepEqual(applied, [])
  assert.deepEqual(notices, [])
  assert.equal(activeNotice, initialNotice)
})
