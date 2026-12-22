const { frontendSource, functionSource } = require('./helpers/frontend-source.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const {
  authorizeIncomingState, compareReportRecords, hashPassword, normalizeRetirementCustomers, normalizeStateForSave,
  secureEmployees, statePersistenceChanged, technicianSafeRecord, userCan, userForEmployee, verifyPassword, visibleStateForUser
} = require('../api/_lib/core.cjs')

const roles = [
  { id: '1', code: 'administrator', name: 'Administrador', permissions: {} },
  { id: '3', code: 'technician', name: 'Técnico', permissions: {} },
  { id: '4', code: 'viewer', name: 'Consulta', permissions: { history: true } }
]

const employee = { id: 'e1', firstName: 'Ana', lastName: 'Técnica', name: 'Ana Técnica', email: 'ana@example.com', roleId: '3', role: 'Técnico', status: 'Activo' }

test('declara los hooks usados por la alerta de recuperación de contraseña', () => {
  const source = frontendSource()
  const hook = fs.readFileSync(path.resolve(__dirname, '../src/features/auth/application/usePasswordResetRequests.js'), 'utf8')
  assert.match(hook, /import \{[^}]*useCallback[^}]*useEffect[^}]*useRef[^}]*useState[^}]*\} from 'react'/)
  assert.match(source, /usePasswordResetRequests\(/)
  assert.match(hook, /const resolve = useCallback\(/)
  assert.match(hook, /\}, \[enabled, accountKey\]\)/)
  assert.doesNotMatch(hook, /\}, \[employees, roles\]\)/)
})

test('todos los roles muestran una recuperación en lugar de una pantalla blanca', () => {
  const main = fs.readFileSync(path.resolve(__dirname, '../src/main.jsx'), 'utf8')
  const boundary = fs.readFileSync(path.resolve(__dirname, '../src/components/AppErrorBoundary.jsx'), 'utf8')
  assert.match(main, /<AppErrorBoundary>[\s\S]*?<App \/>[\s\S]*?<\/AppErrorBoundary>/)
  assert.match(boundary, /static getDerivedStateFromError\(\)/)
  assert.match(boundary, /No pudimos mostrar esta pantalla/)
  assert.match(boundary, /Actualizar página/)
  assert.match(boundary, /Cerrar sesión/)
})

test('cada correo conserva una sola sesión y la sesión desplazada lo explica', () => {
  const source = frontendSource()
  const apiSource = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const serverSource = fs.readFileSync(path.resolve(__dirname, '../server.cjs'), 'utf8')
  assert.match(apiSource, /delete from pignus_sessions where employee_id/)
  assert.match(apiSource, /select id from pignus_employees where id[\s\S]*for update/)
  assert.match(apiSource, /order by newest\.created_at desc, newest\.token_hash desc/)
  assert.match(apiSource, /replacedSessions: revoked\.length/)
  assert.match(serverSource, /sessions\.delete\(activeToken\)/)
  assert.match(source, /function Login\(\{ onLogin, initialError = '' \}\)/)
  assert.match(source, /endInvalidatedSession\(error\.message\)/)
  assert.match(source, /cuenta fue abierta en otro dispositivo/)
})

test('el acceso explica las credenciales sin mencionar módulos restringidos', () => {
  const source = frontendSource()
  assert.match(source, /Usá el correo y la contraseña definidos por el administrador\./)
  assert.doesNotMatch(source, /Usá el correo y la contraseña definidos en el módulo Empleados\./)
})

test('normaliza el tiempo estimado de los tipos de servicio existentes', () => {
  const base = { roles, employees: [], vehicles: [], customers: [], history: [], reviews: [], agenda: {} }
  const normalized = normalizeStateForSave({ ...base, services: [
    { id: 'legacy', code: 'legacy', name: 'Servicio existente', description: '', status: 'Activo' },
    { id: 'installation', code: 'installation', name: 'Instalación de alarma', description: '', estimatedMinutes: '150', status: 'Activo' }
  ] }, { reviews: [] })
  assert.equal(normalized.services[0].estimatedMinutes, 60)
  assert.equal(normalized.services[1].estimatedMinutes, 150)
})

test('el ABM permite administrar y mostrar el tiempo estimado', () => {
  const source = [
    frontendSource(),
    fs.readFileSync(path.resolve(__dirname, '../src/features/services/presentation/ServiceTypes.jsx'), 'utf8')
  ].join('\n')
  assert.match(source, /<RequiredLabel>Tiempo estimado<\/RequiredLabel>/)
  assert.match(source, /<span>Tiempo estimado<\/span>/)
  assert.match(source, /formatServiceEstimatedTime\(service\.estimatedMinutes\)/)
})

test('el tiempo estimado queda compacto y alineado con los demás campos', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/features/services/presentation/ServiceTypes.jsx'), 'utf8')
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/style.css'), 'utf8')
  assert.match(source, /className="service-duration-inputs"/)
  assert.doesNotMatch(source, /<small>\{formatServiceEstimatedTime\(form\.estimatedMinutes\)\}<\/small>/)
  assert.match(styles, /\.service-duration-inputs :is\(input,select\)\{height:40px;min-height:40px\}/)
})

test('las agendas distinguen el tiempo predeterminado de un ajuste manual', () => {
  const source = frontendSource()
  const help = fs.readFileSync(path.resolve(__dirname, '../src/HelpCenter.jsx'), 'utf8')
  assert.match(source, /estimatedMinutesCustomized: false/)
  assert.match(source, /estimatedMinutesCustomized: true/)
  assert.match(source, /serviceDefaultsRef/)
  assert.match(source, /previousDefaults\.get/)
  assert.match(help, /se actualizan los servicios pendientes/)
  assert.match(help, /ajustado manualmente/)
})

test('el buscador del historial técnico contempla todos los datos útiles', async () => {
  const { filterTechnicianHistory, technicianTeamLabel } = await import('../src/technician-history.mjs')
  const records = [
    { id: 'a', client: 'PIG-6425 LORENA MAZZAGLIA', service: 'Service de alarma', detail: 'Falsos disparos por humedad', address: 'Docta', phone: '351152022189', date: '2026-08-26', status: 'Completado' },
    { id: 'b', client: 'CLI-0093 OTRO CLIENTE', service: 'Instalación de cámaras', detail: 'Cambio de equipos', date: '2026-01-02', status: 'Cancelado' }
  ]

  for (const query of ['lorena', 'PIG-6425', 'alarma humedad', 'docta', '351152022189', '26 agosto 2026', 'completado']) {
    assert.deepEqual(filterTechnicianHistory(records, query).map(record => record.id), ['a'])
  }
  assert.deepEqual(filterTechnicianHistory(records, 'camaras cancelado').map(record => record.id), ['b'])
  assert.deepEqual(filterTechnicianHistory(records, 'registro inexistente'), [])
  assert.equal(technicianTeamLabel({ team: 'Equipo 1', technicians: ['Rodrigo Gonzalez', 'Mariano Diaz Tillard'] }), 'Equipo 1 · Rodrigo Gonzalez / Mariano Diaz Tillard')
  assert.equal(technicianTeamLabel({ technicians: ['Rodrigo Gonzalez', 'Rodrigo Gonzalez'] }), 'Rodrigo Gonzalez')
})

test('la agenda técnica muestra pendientes vencidos, de hoy y de mañana, pero ninguno posterior', async () => {
  const { technicianAgendaServices } = await import('../src/technician-history.mjs')
  const records = [
    { id: 'past-service', date: '2026-08-30', status: 'Pendiente' },
    { id: 'overdue-control', date: '2026-08-30', status: 'Pendiente', vehicleControl: true },
    { id: 'today', date: '2026-08-31', status: 'Pendiente' },
    { id: 'tomorrow', date: '2026-09-01', status: 'Pendiente' },
    { id: 'tomorrow-completed', date: '2026-09-01', status: 'Completado' },
    { id: 'later-service', date: '2026-09-02', status: 'Pendiente' },
    { id: 'later-control', date: '2026-09-04', status: 'Pendiente', vehicleControl: true },
    { id: 'missing-date', date: '', status: 'Pendiente' }
  ]
  assert.deepEqual(technicianAgendaServices(records, '2026-08-31').map(record => record.id), ['past-service', 'overdue-control'])
})

test('el resumen sólo contabiliza pendientes cuya fecha efectiva ya llegó', async () => {
  const { pendingDefinitionRecords } = await import('../src/dashboard-metrics.mjs')
  const records = [
    { id: 'past', date: '2026-08-30', status: 'Pendiente' },
    { id: 'today', date: '2026-08-31', status: 'Pendiente' },
    { id: 'today-review', date: '2026-08-31', status: 'Requiere revisión' },
    { id: 'tomorrow', date: '2026-09-01', status: 'Pendiente' },
    { id: 'future-control', date: '2026-09-04', status: 'Pendiente', vehicleControl: true },
    { id: 'rescheduled-future', date: '2026-08-20', scheduledDate: '2026-09-03', status: 'Reprogramado' },
    { id: 'completed', date: '2026-08-30', status: 'Completado' },
    { id: 'cancelled', date: '2026-08-30', status: 'Cancelado' }
  ]
  assert.deepEqual(pendingDefinitionRecords(records, '2026-08-31').map(record => record.id), ['past', 'today', 'today-review'])
})

test('el acceso cancela solicitudes bloqueadas y permite reintentar', async () => {
  const { AUTH_LOGIN_TIMEOUT_MS, AUTH_REQUEST_TIMEOUT_MS, fetchAuthWithRetry, fetchWithTimeout } = await import('../src/fetch-timeout.mjs')
  assert.equal(AUTH_REQUEST_TIMEOUT_MS, 15_000)
  assert.equal(AUTH_LOGIN_TIMEOUT_MS, 30_000)
  let aborted = false
  const hangingFetch = (resource, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      aborted = true
      const error = new Error('aborted')
      error.name = 'AbortError'
      reject(error)
    })
  })
  await assert.rejects(fetchWithTimeout('/api/auth/login', {}, 5, hangingFetch), /La conexión demoró demasiado/)
  assert.equal(aborted, true)

  const response = { ok: true }
  assert.equal(await fetchWithTimeout('/api/auth/session', {}, 100, async () => response), response)

  let attempts = 0
  const recovered = await fetchAuthWithRetry('/api/auth/session', {}, 100, async () => {
    attempts += 1
    if (attempts === 1) {
      const error = new Error('offline')
      error.name = 'TypeError'
      throw error
    }
    return { ok: true, status: 200 }
  }, 0)
  assert.equal(recovered.ok, true)
  assert.equal(attempts, 2)

  attempts = 0
  const rejectedCredentials = await fetchAuthWithRetry('/api/auth/login', {}, 100, async () => {
    attempts += 1
    return { ok: false, status: 401 }
  }, 0)
  assert.equal(rejectedCredentials.status, 401)
  assert.equal(attempts, 1)
})

test('el acceso reutiliza el estado del login y recupera por F5 con una verificación liviana', () => {
  const source = frontendSource()
  const api = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const server = fs.readFileSync(path.resolve(__dirname, '../server.cjs'), 'utf8')
  assert.match(source, /onLogin\(data\.user, data\.state\)/)
  assert.match(source, /initialRemoteStateRef\.current = data\?\.state \|\| null/)
  assert.match(source, /if \(initialState\) \{[\s\S]*?applyRemoteState\(initialState\)[\s\S]*?return/)
  assert.doesNotMatch(source, /discardDailyAgenda/)
  assert.doesNotMatch(source.slice(source.indexOf('const logout = async'), source.indexOf('const requestLogout')), /\/api\/agenda\/daily\/clear/)
  assert.match(api, /state: visibleStateForUser\(await saveSnapshots\.forRequest\(sql\), user\)/)
  assert.match(server, /state: readStateForUser\(user\)/)
  assert.match(api, /route === '\/auth\/session'[\s\S]*?send\(res, 200, \{ user: session\.user \}\)/)
  assert.match(server, /url\.pathname === '\/api\/auth\/session'[\s\S]*?send\(res, 200, \{ user \}\)/)
})

test('cerrar sesión no borra datos compartidos en ninguno de los servidores y avisa sólo por edición local', () => {
  const source = frontendSource()
  const api = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const server = fs.readFileSync(path.resolve(__dirname, '../server.cjs'), 'utf8')
  const cloudLogout = api.slice(api.indexOf('async function handleLogout('), api.indexOf('async function handleSaveState('))
  const localLogout = server.slice(server.indexOf("if (req.method === 'POST' && url.pathname === '/api/auth/logout')"), server.indexOf("if (req.method === 'GET' && url.pathname === '/api/auth/session-status')"))
  assert.doesNotMatch(cloudLogout, /clearDailyAgenda\(/)
  assert.doesNotMatch(localLogout, /clearDailyAgenda\(/)
  assert.match(source, /const requestLogout = \(\) => requestNavigation\(\(\) => setConfirmation\(hasUnsavedFormFields\(\)/)
  assert.doesNotMatch(source, /agendaHasUnsavedServices|discardDailyAgenda/)
})

test('cerrar sesión fuerza el guardado del último cambio aunque siga dentro del debounce', () => {
  const source = frontendSource()
  const logout = source.slice(source.indexOf('const logout = async'), source.indexOf('const requestLogout'))
  assert.match(logout, /await stateSaveQueue\.current\.catch\(\(\) => \{\}\)/)
  assert.match(logout, /const hadPendingStateSave = pendingStateSaves\.current > 0 \|\| Boolean\(stateSaveTimerRef\.current\)/)
  assert.match(logout, /const latestSerializedSnapshot = currentSnapshotRef\.current/)
  assert.match(logout, /hadPendingStateSave && latestSerializedSnapshot && latestSerializedSnapshot !== lastPersistedSnapshotRef\.current/)
  assert.match(logout, /await stateRepository\.save\(\{ revision: stateRevisionRef\.current,[\s\S]*?\.\.\.snapshot \}\)/)
  assert.match(logout, /No se pudo guardar la agenda antes de cerrar sesión\. La sesión sigue abierta/)
  assert.ok(logout.indexOf('await stateRepository.save') < logout.indexOf("fetchWithTimeout('/api/auth/logout'"))
  assert.ok(logout.indexOf('setLoggingOut(true)') > logout.indexOf('await stateRepository.save'))
})

test('una sesión nueva no hereda avisos de guardado de la sesión anterior', () => {
  const source = frontendSource()

  assert.match(source, /setAuthUser\(null\); setDatabaseReady\(false\); setDatabaseError\(''\); setStateRevision\(null\); setModule\('dashboard'\); setNotice\(''\)/)
  assert.match(source, /onLogin=\{\(user, initialState\) => \{ setSessionEndedMessage\(''\); setNotice\(''\); initialRemoteStateRef\.current/)
})

test('la agenda técnica usa una descripción neutral sin la palabra únicamente', () => {
  const source = frontendSource()
  const help = fs.readFileSync(path.resolve(__dirname, '../src/HelpCenter.jsx'), 'utf8')
  const portal = source.slice(source.indexOf('function TechnicianPortal'), source.indexOf('function History('))
  const helpSection = help.slice(help.indexOf("title: 'Servicios asignados'"), help.indexOf("title: 'Marcar un servicio como completado'"))
  assert.match(portal, /Pendientes, hoy y mañana/)
  assert.match(portal, /Los pendientes permanecen disponibles hasta que informes su estado\./)
  assert.doesNotMatch(portal, /únicamente/i)
  assert.doesNotMatch(helpSection, /únicamente/i)
})

test('un fallo del recordatorio de contraseñas no se muestra como pérdida general de conexión', () => {
  const reminder = fs.readFileSync(path.resolve(__dirname, '../src/features/auth/application/usePasswordResetRequests.js'), 'utf8')
  assert.match(reminder, /console\.warn\('No se pudieron actualizar las solicitudes de contraseña\.'/)
  assert.doesNotMatch(reminder, /catch \(loadError\) \{ setError\(loadError\.message\) \}/)
})

test('el estado técnico reintenta una indisponibilidad temporal sin duplicar el contenido', async () => {
  const { submitTechnicianStatus } = await import('../src/technician-status.mjs')
  const requests = []
  const fetcher = async (_url, options) => {
    requests.push(JSON.parse(options.body))
    if (requests.length === 1) return { ok: false, status: 503, json: async () => ({ error: 'Base ocupada' }) }
    return { ok: true, status: 200, json: async () => ({ record: { id: 'service-1', status: 'Completado' } }) }
  }

  const record = await submitTechnicianStatus({ recordId: 'service-1', type: 'Completado', observation: 'Trabajo realizado.', fetcher, retryDelay: 0 })
  assert.equal(record.status, 'Completado')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1])
})

test('el estado técnico conserva el error funcional y no lo reintenta', async () => {
  const { submitTechnicianStatus } = await import('../src/technician-status.mjs')
  let requests = 0
  const fetcher = async () => {
    requests += 1
    return { ok: false, status: 409, json: async () => ({ error: 'Este servicio ya fue informado desde otra sesión.' }) }
  }

  await assert.rejects(
    submitTechnicianStatus({ recordId: 'service-1', type: 'Completado', observation: 'Trabajo informado.', fetcher, retryDelay: 0 }),
    /otra sesión/
  )
  assert.equal(requests, 1)
})

test('el guardado técnico cancela una solicitud colgada y reintenta sin refrescar la página', async () => {
  const { submitTechnicianStatus } = await import('../src/technician-status.mjs')
  let attempts = 0
  const fetcher = (_url, options) => {
    attempts += 1
    if (attempts === 2) return Promise.resolve({ ok: true, status: 200, json: async () => ({ record: { id: 'service-timeout', status: 'Completado' } }) })
    return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => {
      const error = new Error('aborted')
      error.name = 'AbortError'
      reject(error)
    }))
  }
  const record = await submitTechnicianStatus({ recordId: 'service-timeout', type: 'Completado', observation: 'Trabajo realizado.', fetcher, retryDelay: 0, requestTimeout: 5 })
  assert.equal(record.status, 'Completado')
  assert.equal(attempts, 2)
})

test('el guardado técnico informa la demora y permite un nuevo intento desde el modal', async () => {
  const { submitTechnicianStatus } = await import('../src/technician-status.mjs')
  const fetcher = (_url, options) => new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => {
    const error = new Error('aborted')
    error.name = 'AbortError'
    reject(error)
  }))
  await assert.rejects(
    submitTechnicianStatus({ recordId: 'service-timeout', type: 'Completado', observation: 'Trabajo realizado.', fetcher, retryDelay: 0, requestTimeout: 5 }),
    /no duplicará el servicio/i
  )
})

test('el técnico no puede informar un servicio sin observación', async () => {
  const { submitTechnicianStatus } = await import('../src/technician-status.mjs')
  let requests = 0
  await assert.rejects(
    submitTechnicianStatus({ recordId: 'service-1', type: 'Completado', observation: '   ', fetcher: async () => { requests += 1 } }),
    /observación es obligatoria/i
  )
  assert.equal(requests, 0)

  const report = fs.readFileSync(path.resolve(__dirname, '../src/components/TechnicianReportModal.jsx'), 'utf8')
  assert.match(report, /<RequiredLabel>Observación<\/RequiredLabel>/)
  assert.match(report, /zonesValid && Boolean\(observation\.trim\(\)\) && !linkedTicketsLoading/)
  assert.match(report, /disabled=\{!valid \|\| busy\}/)
  assert.doesNotMatch(report, /Observación técnica \(opcional\)/)
})

test('el control vehicular permite enviar foto y kilometraje sin observación', async () => {
  const { submitTechnicianStatus } = await import('../src/technician-status.mjs')
  let body
  const fetcher = async (_url, options) => {
    body = JSON.parse(options.body)
    return { ok: true, status: 200, json: async () => ({ record: { id: 'vehicle-control-1', vehicleMileage: 123456 } }) }
  }
  const record = await submitTechnicianStatus({ recordId: 'vehicle-control-1', type: 'Completado', observation: '', vehicleMileage: 123456, vehiclePhoto: 'data:image/jpeg;base64,YQ==', vehicleControl: true, fetcher })
  assert.equal(record.vehicleMileage, 123456)
  assert.equal(body.vehicleMileage, 123456)
  assert.match(body.vehiclePhoto, /^data:image\/jpeg/)
})

test('la confirmación espera el guardado y el servidor admite reintentos idempotentes', () => {
  const source = frontendSource()
  const apiSource = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const conflictSource = fs.readFileSync(path.resolve(__dirname, '../src/features/state/application/state-save-conflict.mjs'), 'utf8')
  assert.match(source, /await action\(\)/)
  assert.match(source, /submitting \? 'Guardando…' : label/)
  assert.match(source, /role="alert"/)
  assert.match(source, /void refreshSharedAgenda\(\)/)
  assert.match(source, /window\.setInterval\(refreshWhenVisible, 15000\)/)
  assert.match(source, /window\.addEventListener\('pageshow', refreshWhenVisible\)/)
  assert.match(source, /window\.addEventListener\('online', refreshWhenVisible\)/)
  assert.match(source, /document\.addEventListener\('visibilitychange', refreshWhenVisible\)/)
  assert.match(source, /window\.setInterval\(refreshWhenVisible, 5000\)/)
  assert.match(conflictSource, /error\?\.status === 409/)
  assert.match(conflictSource, /applyRemoteState\(remoteState\)/)
  assert.match(conflictSource, /No se guardó el último cambio porque otra sesión había actualizado la información/)
  assert.match(apiSource, /set local lock_timeout = '5s'/)
  assert.match(apiSource, /set local statement_timeout = '15s'/)
  assert.match(apiSource, /record\.technicalStatus === type/)
  assert.match(apiSource, /technicalReportedById\) === String\(user\.id\)/)
})

test('el historial ordena por fecha y hora sin agrupar por estado', async () => {
  const { sortOperationalHistory } = await import('../src/history-order.mjs')
  const records = [
    { id: 'completed-friday', date: '2026-08-28', time: '08:30', status: 'Completado', client: 'Completado viernes' },
    { id: 'completed-monday', date: '2026-08-31', time: '08:30', status: 'Completado', client: 'Completado lunes' },
    { id: 'cancelled-later', date: '2026-09-01', time: '08:30', status: 'Cancelado', client: 'Cancelado posterior' },
    { id: 'monday-early', date: '2026-08-31', time: '08:30', status: 'Pendiente', client: 'Lunes temprano' },
    { id: 'friday-late', date: '2026-08-28', time: '13:00', status: 'Pendiente', client: 'Viernes tarde' },
    { id: 'friday-early', date: '2026-08-28', time: '08:30', status: 'Pendiente', client: 'Viernes temprano' },
    { id: 'review', date: '2026-08-28', time: '10:00', status: 'Requiere revisión', client: 'Revisión' },
    { id: 'friday-no-time', date: '2026-08-28', status: 'Pendiente', client: 'Sin horario' }
  ]
  assert.deepEqual(records.sort(sortOperationalHistory).map(record => record.id), ['completed-friday', 'friday-early', 'review', 'friday-late', 'friday-no-time', 'completed-monday', 'monday-early', 'cancelled-later'])
})

test('el historial muestra la hora asignada como una columna propia', () => {
  const source = frontendSource()
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(source, /<span role="columnheader">Hora<\/span>/)
  assert.match(source, /Hora asignada:/)
  assert.match(source, /filterHistoryRecords\(searchIndex/)
  assert.match(styles, /\.history-bulk \.history-time/)
  assert.match(styles, /\.history-bulk \.role-chip \{[\s\S]*display: inline-block;[\s\S]*width: fit-content;/)
})

test('el botón Editar datos conserva el icono y el texto dentro de su marco', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(styles, /\.history-detail-heading > \.detail-edit \{[\s\S]*?flex: 0 0 auto;[\s\S]*?min-width: max-content !important;[\s\S]*?min-height: 40px;[\s\S]*?white-space: nowrap;/)
})

test('el técnico usa el mismo menú móvil desplegable que los demás roles', () => {
  const source = frontendSource()
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/style.css'), 'utf8')
  assert.match(source, /sidebar technician-sidebar/)
  assert.match(source, /technician-mobile-menu/)
  assert.match(source, /setMenuOpen\(true\)/)
  assert.match(source, /backdrop/)
  assert.match(styles, /@media\(max-width:640px\)\{\.technician-sidebar\{display:flex;z-index:8\}/)
})

test('el control para compactar la barra lateral no se activa en smartphones', () => {
  const source = frontendSource()
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/weekly-enhancements.css'), 'utf8')
  assert.match(source, /matchMedia\?\.\('\(min-width: 641px\)'\)/)
  assert.match(source, /desktopSidebar && sidebarCollapsed \? 'sidebar-collapsed' : ''/)
  assert.match(source, /onClick=\{\(\) => desktopSidebar \? setSidebarCollapsed\(value => !value\) : setMenuOpen\(value => !value\)\}/)
  assert.doesNotMatch(source, /zIndex: '20', display: 'grid'/)
  assert.match(styles, /\.sidebar-collapse-toggle \{\s*display: none !important;/)
  assert.match(styles, /\.sidebar\.sidebar-compact nav button::after \{\s*display: none;\s*content: none;/)
})

test('la evolución anual oculta meses futuros y conserva años cerrados', async () => {
  const { visibleAnnualMonthLabels } = await import('../src/annual-chart.mjs')
  const august2026 = new Date(2026, 7, 26, 12)
  assert.deepEqual(visibleAnnualMonthLabels('2026', august2026), ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago'])
  assert.equal(visibleAnnualMonthLabels('2025', august2026).length, 12)
  assert.deepEqual(visibleAnnualMonthLabels('2027', august2026), [])
})

test('los helpers de acumulado anual cuentan sólo registros completados desde enero hasta la fecha indicada', async () => {
  const { countYearToDateAlarmInstallations, countYearToDateCompletedRecords } = await import('../src/dashboard-metrics.mjs')
  const records = [
    { id: 'jan', date: '2026-01-10', status: 'Completado', alarm: true, zone: 'docta' },
    { id: 'today', date: '2026-08-27', status: 'Completado', alarm: true, zone: 'docta' },
    { id: 'future', date: '2026-09-01', status: 'Completado', alarm: true, zone: 'docta' },
    { id: 'pending', date: '2026-05-01', status: 'Pendiente', alarm: true, zone: 'docta' },
    { id: 'service', date: '2026-05-02', status: 'Completado', alarm: false, zone: 'docta' },
    { id: 'nobu', date: '2026-05-03', status: 'Completado', alarm: true, zone: 'nobu-town' },
    { id: 'previous-year', date: '2025-12-31', status: 'Completado', alarm: true, zone: 'docta' }
  ]
  const total = countYearToDateAlarmInstallations(records, {
    throughDate: '2026-08-27',
    isAlarmRecord: record => record.alarm,
    zoneOf: record => record.zone
  })
  assert.equal(total, 2)

  assert.equal(countYearToDateCompletedRecords(records, {
    throughDate: '2026-08-27',
    matches: record => record.id === 'today' || record.id === 'future' || record.id === 'pending'
  }), 1)
})

test('las exportaciones usan una descarga compatible con navegadores móviles', async () => {
  const { reportDownloadName, triggerBrowserDownload } = await import('../src/browser-download.mjs')
  const created = []
  const appended = []
  const documentRef = {
    body: { append: element => appended.push(element) },
    createElement: tag => {
      const element = { tag, style: {}, clicked: false, removed: false, click() { this.clicked = true }, remove() { this.removed = true } }
      created.push(element)
      return element
    }
  }
  triggerBrowserDownload('/api/history/export?format=pdf', 'reporte.pdf', documentRef)
  assert.equal(created[0].tag, 'a')
  assert.equal(created[0].download, 'reporte.pdf')
  assert.equal(created[0].target, '_blank')
  assert.equal(created[0].clicked, true)
  assert.equal(created[0].removed, true)
  assert.deepEqual(appended, created)
  assert.equal(reportDownloadName('2026-08', 'all'), 'instalaciones-alarma-all-2026-08.xls')
  assert.equal(reportDownloadName('2026-08', 'retirements', 'pdf'), 'bajas-servicio-2026-08.pdf')
})

test('la agenda diaria restablece una grilla angosta en smartphones', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(styles, /\.content > \.team-card \.task-row \{[\s\S]*?grid-template-columns: minmax\(76px, \.7fr\) minmax\(0, 1\.3fr\) !important;/)
  assert.match(styles, /\.content > \.team-card \.task-row > label:nth-of-type\(1\) \{\s*grid-column: 1 !important;/)
  assert.match(styles, /\.content > \.team-card \.task-row > label:nth-of-type\(2\) \{\s*grid-column: 2 !important;/)
  assert.match(styles, /\.content > \.team-card \.task-row > \.customer-autocomplete,[\s\S]*?grid-column: 1 \/ -1 !important;/)
  assert.match(styles, /\.app-shell > main \{[\s\S]*?overflow-x: clip;/)
})

test('todos los roles comparten protecciones responsive para controles y modales', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(styles, /zoom automático[\s\S]*?font-size: 16px;/)
  assert.match(styles, /button \{\s*min-height: 44px !important;/)
  assert.match(styles, /\.audit-row \{\s*min-width: 0;\s*grid-template-columns: minmax\(0, 1fr\) auto;/)
  assert.match(styles, /max-height: calc\(100dvh - 20px\)/)
  assert.match(styles, /\.history-edit-grid,[\s\S]*?\.monthly-team-list \{\s*grid-template-columns: minmax\(0, 1fr\) !important;/)
  assert.match(styles, /\.technician-header,[\s\S]*?\.technician-history-search \{\s*width: 100%;/)
  assert.match(styles, /\.mobile-menu,[\s\S]*?\.technician-header-nav button\) \{\s*min-height: 44px !important;/)
  assert.match(styles, /\.weekly-remove-team,[\s\S]*?\.weekly-task-delete,[\s\S]*?min-height: 44px !important;/)
  assert.match(styles, /\.profile-trigger,[\s\S]*?\.logout-button,[\s\S]*?min-width: 44px !important;/)
  assert.match(styles, /\.history-toolbar > label,[\s\S]*?flex: 0 0 auto;/)
  assert.match(styles, /\.vehicle-control-blocker-banner \{[\s\S]*?width: 100%;[\s\S]*?max-width: 100%;[\s\S]*?overflow-wrap: anywhere;/)
  assert.match(styles, /\.vehicle-control-report-fields input \{[\s\S]*?min-block-size: 48px !important;/)
})

test('los controles nativos permanecen contenidos dentro de todos los modales', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(styles, /Contención transversal:[\s\S]*?\.weekly-task-modal[\s\S]*?min-width: 0;[\s\S]*?max-width: 100%;/)
  assert.match(styles, /:not\(\[type='checkbox'\]\):not\(\[type='radio'\]\) \{\s*width: 100%;/)
  assert.match(styles, /input\[type='time'\],[\s\S]*?input\[type='date'\],[\s\S]*?input\[type='month'\][\s\S]*?min-inline-size: 0;/)
  assert.match(styles, /\.weekly-task-modal \.week-task-top \{\s*grid-template-columns: minmax\(132px, \.36fr\) minmax\(0, 1fr\);/)
  assert.match(styles, /@media \(max-width: 640px\)[\s\S]*?\.weekly-task-modal \.week-task-top \{\s*grid-template-columns: minmax\(0, 1fr\) !important;/)
})

test('los campos obligatorios usan un único indicador junto a la etiqueta', () => {
  const source = frontendSource()
  const requiredLabel = fs.readFileSync(path.resolve(__dirname, '../src/presentation/components/forms/RequiredLabel.jsx'), 'utf8')
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  const legacyStyles = fs.readFileSync(path.resolve(__dirname, '../src/style.css'), 'utf8')
  assert.match(requiredLabel, /function RequiredLabel\(\{ children, required = true \}\)/)
  assert.doesNotMatch(source, /<b>\s*\*\s*<\/b>/)
  assert.doesNotMatch(legacyStyles, /task-row>label:nth-of-type\(1\)::after/)
  assert.doesNotMatch(legacyStyles, /installation-zone legend::after/)
  assert.match(styles, /span\.field-label-text \{[\s\S]*?display: inline-flex;[\s\S]*?align-items: baseline;/)
  assert.match(styles, /span\.field-label-text > span\.required-mark,[\s\S]*?color: #b93832;/)
  assert.match(source, /<RequiredLabel>Hora<\/RequiredLabel>/)
  assert.match(source, /<RequiredLabel>Correo electrónico<\/RequiredLabel>/)
  const report = fs.readFileSync(path.resolve(__dirname, '../src/components/TechnicianReportModal.jsx'), 'utf8')
  assert.match(report, /<RequiredLabel>Observación<\/RequiredLabel>/)
})

test('la evolución anual reserva espacio para valores y separa la leyenda', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/components/AnnualEvolutionChart.jsx'), 'utf8')
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/components/annual-evolution-chart.css'), 'utf8')
  assert.match(source, /const margin = \{ left: Math\.max\(44,[\s\S]*?top: 30, bottom:/)
  assert.match(source, /model\.axis\.ticks\.map\(value =>/)
  assert.match(source, /className="annual-evolution-legend"/)
  assert.match(styles, /\.annual-evolution-legend\s*\{[\s\S]*?display: flex;/)
  assert.match(styles, /:is\(\.sr-only, \.annual-evolution-data\)\s*\{[\s\S]*?max-width: 1px;/)
})

test('configura formulario, forma de pago y monto según el servicio', async () => {
  const source = frontendSource()
  const { PAYMENT_OPTIONS } = await import('../src/features/services/application/service-fields.mjs')
  assert.deepEqual(PAYMENT_OPTIONS, ['A confirmar', 'Crédito', 'Débito', 'ECHEQ', 'Efectivo', 'No aplica', 'Transferencia'])
  assert.match(source, /form: alarmInstallation \|\| ownershipChange/)
  assert.match(source, /!\['A confirmar', 'No aplica'\]\.includes\(paymentMethod\)/)
  assert.match(source, /task\.paymentMethod !== 'No aplica'/)
  assert.match(source, /event\.target\.value === 'No aplica' \? \{ amount: '', serviceCharges: undefined \}/)
  assert.match(source, /if \(\(key === 'amount' \|\| key === 'monthlyFee'\) && !enabled\) return null/)
  assert.match(source, /amount: paymentMethod && paymentMethod !== 'No aplica' \? task\?\.amount \|\| '' : ''/)
  assert.match(source, /const formatCurrencyAmount = value =>/)
  assert.match(source, /toLocaleString\('es-AR'/)
  assert.match(source, /<CurrencyInput \{\.\.\.amountProps\}/)
  assert.match(source, /<CurrencyInput \{\.\.\.monthlyFeeProps\}/)
  assert.match(source, /onCommit=\{value => onChange\(\{ monthlyFee: value \}\)\}/)
  assert.match(source, /`Monto: \$\{previewValue\(formatCurrencyAmount\(technicianExtras\.amount\)\)\}`/)
  assert.match(source, /requiresPaymentAmount\(task, serviceForTask\(task\)\)/)
  assert.match(source, /requiresPaymentAmount\(draft, serviceForWeeklyTask\(draft\)\)/)
})

test('el técnico y la agenda compartida reciben únicamente efectivo y formulario incompleto', () => {
  const hidden = technicianSafeRecord({ paymentMethod: 'Transferencia', amount: '25000', monthlyFee: '8000', form: 'Completo' })
  assert.equal('paymentMethod' in hidden, false)
  assert.equal('amount' in hidden, false)
  assert.equal('monthlyFee' in hidden, false)
  assert.equal('form' in hidden, false)

  const visible = technicianSafeRecord({ paymentMethod: 'Efectivo', amount: '25000', monthlyFee: '8000', form: 'Incompleto (Abonado completa a mano)' })
  assert.equal(visible.paymentMethod, 'Efectivo')
  assert.equal(visible.amount, '25000')
  assert.equal(visible.form, 'Incompleto (Abonado completa a mano)')
  assert.equal('monthlyFee' in visible, false)

  const source = frontendSource()
  const preview = source.slice(source.indexOf('const previewDetails = task =>'), source.indexOf('const taskMessage = task =>'))
  assert.match(preview, /technicianVisibleServiceExtras\(extras\)/)
  assert.doesNotMatch(preview, /Abono mensual|monthlyFee/)
  assert.match(source, /technicianExtras\.paymentMethod && <p><b>Forma de pago:<\/b>/)
  assert.match(source, /technicianExtras\.form && <p><b>Formulario:<\/b>/)

  const localServer = fs.readFileSync(path.resolve(__dirname, '../server.cjs'), 'utf8')
  assert.match(localServer, /return require\('\.\/api\/_lib\/core\.cjs'\)\.technicianSafeRecord\(record, user\)/)
})

test('permite copiar un servicio individual de la agenda diaria', () => {
  const source = frontendSource()
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(source, /const copyTextToClipboard = async text =>/)
  assert.match(source, /const individualTaskMessage = \(task, team, teamIndex\) =>/)
  assert.match(source, /const copySingleTask = async \(task, team, teamIndex, taskIndex\) =>/)
  assert.match(source, /className="icon-btn daily-copy-button"/)
  assert.match(source, /aria-label=\{\x60Copiar servicio/)
  assert.match(source, /No se pudo acceder al portapapeles/)
  assert.match(styles, /\.task-row > \.daily-task-actions/)
  assert.match(styles, /grid-template-columns: repeat\(auto-fit, minmax\(96px, 1fr\)\)/)
})

test('ordena los campos y centra las acciones de cada servicio diario', () => {
  const source = frontendSource()
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(source, /className="daily-field-time"/)
  assert.match(source, /className="daily-field-service"/)
  assert.match(source, /className="daily-field-address"/)
  assert.match(source, /className="daily-field-contact"/)
  assert.match(source, /className="observations daily-field-observations"/)
  assert.match(source, /className="icon-btn move daily-move-button"/)
  // La consulta actual enfoca y valida la fila al guardar; ya no construye sus acciones.
  assert.match(source, /const saveDailyService = async taskId => \{[\s\S]*?pignus:validate-required[\s\S]*?registerHistory\(teams, taskId\)/)
  assert.match(source, /<div className="daily-task-actions">/)
  assert.match(styles, /\.content > \.team-card \.task-row > \.daily-field-observations \{[\s\S]*?grid-column: 2 \/ 5 !important;/)
  assert.match(styles, /\.content > \.team-card \.task-row > \.daily-task-actions \{[\s\S]*?align-self: stretch;[\s\S]*?justify-content: center;/)
})

test('la agenda diaria renderiza sus acciones inmediatamente y separa hora de servicio', () => {
  const source = frontendSource()
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(source, /className="secondary save-agenda-button" onClick=\{saveAgenda\}/)
  assert.doesNotMatch(source, /actionGroup\.querySelector\('\.save-agenda-button'\)\?\.remove\(\)/)
  assert.match(source, /\(team.tasks.length > 1 \|\| taskHasContent\(task\)\) && <button type="button" className="icon-btn delete daily-delete-button"/)
  assert.match(styles, /grid-template-columns: 132px minmax\(220px, 1fr\) minmax\(220px, 1fr\)/)
  assert.match(styles, /\.daily-field-time input\[type='time'\] \{[\s\S]*?max-width: 100%;/)
  assert.match(styles, /label\.daily-field-time,[\s\S]*?label\.daily-field-service \{\s*grid-column: 1 \/ -1 !important;/)
})

test('la agenda diaria respeta espacios quitados y no copia servicios vacíos', () => {
  const source = frontendSource()
  assert.match(source, /const visibleWeeklyTeams = renumberVisibleWeeklyTeams\(applyRemovedWeeklyTeams\(applyRemovedWeeklySlots\(applyRemovedWeeklyTasks\(weeklyDay\?\.teams \|\| \[\], weeklyDay\?\.removedTaskIds \|\| \[\]\), weeklyDay\?\.removedSlots \|\| \[\]\), weeklyDay\?\.removedTeams \|\| \[\]\)\)/)
  assert.match(source, /const agendaTeamsWithRealServices = \(agendaTeams = teams\) => agendaTeams\.map\(team => \(\{[\s\S]*?tasks: \(team\.tasks \|\| \[\]\)\.filter\(task => taskHasContent\(task\) && !taskIsResolvedForPlanning\(task, date, history\)\)/)
  assert.match(source, /const messageSections = teams\.flatMap\(\(team, index\) => \{/)
  assert.match(source, /agendaPreviewTasks\(team.tasks/)
  assert.match(source, /agendaTeams = agendaTeamsWithRealServices\(agendaTeams\)/)
})

test('eliminar un servicio semanal deja una baja persistente y limpia su copia diaria', () => {
  const source = frontendSource()
  const removal = fs.readFileSync(path.resolve(__dirname, '../src/features/state/application/weekly-task-removal.mjs'), 'utf8')

  assert.match(source, /const applyRemovedWeeklyTasks = \(teams = \[\], removedTaskIds = \[\]\) =>/)
  assert.match(source, /command\.operation === 'task-remove'/)
  assert.match(source, /await persistWeeklyService\(\{ operation: 'task-remove'/)
  assert.match(removal, /const removedTaskIds = \[\.\.\.new Set\(\[\.\.\.\(plan\.removedTaskIds \|\| \[\]\), \.\.\.aliases\(task\)\]\)\]/)
  assert.match(removal, /if \(snapshot\?\.agenda\?\.date === day\)/)
  assert.match(removal, /if \(!matches \|\| closedRecord\(record\)\) continue/)
  assert.doesNotMatch(removal, /structuredClone\(snapshot\)|stateOperations\(snapshot, next\)/)
})

test('eliminar un control vencido desde Historial usa la misma baja atómica', () => {
  const source = frontendSource()
  const repository = fs.readFileSync(path.resolve(__dirname, '../src/infrastructure/repositories/history-record-repository.mjs'), 'utf8')
  const apiSource = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  assert.match(source, /const persistHistoryRecordRemoval = async record =>/)
  assert.match(source, /persistHistoryRecordRemoval=\{persistHistoryRecordRemoval\}/)
  assert.match(source, /await persistHistoryRecordRemoval\(record\)/)
  assert.match(source, /historyRecordRepository\.remove\(record\)/)
  assert.match(repository, /method: 'DELETE'/)
  assert.match(apiSource, /async function handleHistoryRecordRemoval/)
  assert.match(apiSource, /removeHistoryRecord\(currentState, recordId\)/)
})

test('los controles vehiculares conservan un único responsable coherente entre nombre e identificador', () => {
  const source = frontendSource()
  assert.match(source, /const taskHasResponsible = record\.vehicleControl && assignedTask\?\.technicianIds\?\.length/)
  assert.match(source, /const technicianIds = taskHasResponsible \? assignedTask\.technicianIds/)
  assert.match(source, /assignedById\.length \? assignedById : assignedByName/)
})

test('la gestión múltiple del historial se confirma de forma atómica en el servidor', () => {
  const source = frontendSource()
  const repository = fs.readFileSync(path.resolve(__dirname, '../src/infrastructure/repositories/history-record-repository.mjs'), 'utf8')
  const apiSource = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  assert.match(source, /await persistHistoryRecord\(updates\)/)
  assert.match(repository, /writeHistoryRequest\('\/api\/history\/bulk'/)
  assert.match(apiSource, /async function handleHistoryRecordsBulkUpdate/)
  assert.match(apiSource, /route === '\/history\/bulk'/)
})

test('la gestión del historial reintenta una indisponibilidad temporal con la misma operación', async () => {
  const { writeHistoryRequest, HISTORY_WRITE_TIMEOUT_MS } = await import('../src/infrastructure/repositories/history-record-repository.mjs')
  const requests = []
  const options = { method: 'PATCH', body: JSON.stringify({ base: { id: 'record-1' }, record: { id: 'record-1', status: 'Completado' } }) }
  const fetcher = async (_url, receivedOptions) => {
    requests.push(receivedOptions.body)
    if (requests.length === 1) return { ok: false, status: 503, json: async () => ({ code: 'DATABASE_BUSY', error: 'Base ocupada' }) }
    return { ok: true, status: 200, json: async () => ({ ok: true, revision: 4 }) }
  }

  const payload = await writeHistoryRequest('/api/history/record-1', options, 'No se pudo actualizar.', { fetcher, retryDelay: 0, requestTimeout: 100 })

  assert.equal(payload.revision, 4)
  assert.equal(HISTORY_WRITE_TIMEOUT_MS, 40_000)
  assert.deepEqual(requests, [options.body, options.body])
})

test('la gestión del historial no reintenta un conflicto funcional', async () => {
  const { writeHistoryRequest } = await import('../src/infrastructure/repositories/history-record-repository.mjs')
  let requests = 0
  const fetcher = async () => {
    requests += 1
    return { ok: false, status: 409, json: async () => ({ error: 'El servicio cambió desde otra sesión.' }) }
  }

  await assert.rejects(
    writeHistoryRequest('/api/history/record-1', { method: 'PATCH' }, 'No se pudo actualizar.', { fetcher, retryDelay: 0, requestTimeout: 100 }),
    /cambió desde otra sesión/
  )
  assert.equal(requests, 1)
})

test('la gestión del historial dispone de tiempo para sincronizar y evita una segunda lectura completa', () => {
  const apiSource = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const pointHandler = apiSource.slice(apiSource.indexOf('async function handleHistoryRecordUpdate'), apiSource.indexOf('async function handleHistoryRecordsBulkUpdate'))
  const bulkHandler = apiSource.slice(apiSource.indexOf('async function handleHistoryRecordsBulkUpdate'), apiSource.indexOf('async function handleHistoryRecordRemoval'))

  assert.match(pointHandler, /set local statement_timeout = '30s'/)
  assert.match(bulkHandler, /set local statement_timeout = '30s'/)
  assert.match(pointHandler, /state: nextState/)
  assert.match(bulkHandler, /state: nextState/)
  for (const handler of [pointHandler, bulkHandler]) {
    assert.equal((handler.match(/saveSnapshots\.read\(transaction\)/g) || []).length, 1)
    assert.doesNotMatch(handler, /readState\(|saveSnapshots\.forRequest\(/)
    assert.ok(handler.indexOf('for update') >= 0 && handler.indexOf('for update') < handler.indexOf('saveSnapshots.read(transaction)'))
  }
  assert.match(bulkHandler, /lockHistoryBatch\(transaction, identifiers\)/)
})

test('el alta de agenda espera la escritura doble y reintenta una indisponibilidad transitoria', async () => {
  const { writeState, STATE_WRITE_TIMEOUT_MS } = await import('../src/infrastructure/repositories/state-repository.mjs')
  const requests = []
  const options = { method: 'PATCH', body: JSON.stringify({ revision: 7, operations: [{ path: ['history', { key: 'id', id: 'new' }], existed: false, exists: true, after: { id: 'new' } }] }) }
  const fetcher = async (_url, receivedOptions) => {
    requests.push(receivedOptions.body)
    if (requests.length === 1) return { ok: false, status: 503, json: async () => ({ code: 'DATABASE_BUSY', error: 'Base ocupada' }) }
    return { ok: true, status: 200, json: async () => ({ ok: true, revision: 8, state: { revision: 8, history: [] } }) }
  }

  const payload = await writeState(options, 'No se pudo guardar el servicio.', { fetcher, retryDelay: 0, requestTimeout: 100 })

  assert.equal(payload.revision, 8)
  assert.equal(STATE_WRITE_TIMEOUT_MS, 50_000)
  assert.deepEqual(requests, [options.body, options.body])
})

test('el alta de agenda no confunde un conflicto real con una base ocupada', async () => {
  const { writeState } = await import('../src/infrastructure/repositories/state-repository.mjs')
  let requests = 0
  const fetcher = async () => {
    requests += 1
    return { ok: false, status: 409, json: async () => ({ code: 'RECORD_WRITE_CONFLICT', error: 'El servicio cambió desde otra sesión.' }) }
  }

  await assert.rejects(
    writeState({ method: 'PATCH' }, 'No se pudo guardar el servicio.', { fetcher, retryDelay: 0, requestTimeout: 100 }),
    /cambió desde otra sesión/
  )
  assert.equal(requests, 1)
})

test('el servidor concede margen suficiente al guardado general de Agenda', () => {
  const apiSource = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const stateHandler = apiSource.slice(apiSource.indexOf('async function handleSaveState'), apiSource.indexOf('function serviceOperationForRequest'))

  assert.match(stateHandler, /set_config\('lock_timeout', '15s', true\)/)
  assert.match(stateHandler, /set_config\('statement_timeout', '40s', true\)/)
  assert.match(stateHandler, /select 'state_revision', '0' from settings\s+on conflict \(key\) do nothing/)
  assert.match(stateHandler, /retryPreparedWrite\(\(\) => sql.begin/)
  assert.match(stateHandler, /assertPreparedRevision\(currentRevision,/)
  assert.ok(stateHandler.indexOf('const current = await saveSnapshots.read(transaction)') < stateHandler.indexOf("state_revision' for update"))
  assert.ok(stateHandler.indexOf("timing.mark('prepare_projection')") < stateHandler.lastIndexOf('await verifyRevision()'))
})

test('el repositorio normalizado reconstruye el estado en una sola consulta', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../api/_lib/normalized-state-repository.cjs'), 'utf8')
  const reader = source.slice(source.indexOf('async function readNormalizedState'), source.indexOf('const TABLE_KEYS'))

  assert.equal((reader.match(/await queryRows\(/g) || []).length, 1)
  assert.match(reader, /json_agg\(original_payload order by source_position\)/)
  assert.match(reader, /json_object_agg\(preference_key, preference_value\)/)
})

test('eliminar un equipo semanal deja una excepción persistente y limpia agenda e historial', () => {
  const source = frontendSource()
  const removal = fs.readFileSync(path.resolve(__dirname, '../src/features/state/application/weekly-team-removal.mjs'), 'utf8')

  assert.match(source, /const applyRemovedWeeklyTeams = \(teams = \[\], removedTeams = \[\]\) =>/)
  assert.match(source, /command\.operation === 'team-remove'/)
  assert.match(source, /await persistWeeklyService\(\{ operation: 'team-remove'/)
  assert.match(removal, /const removedTeams = \[\.\.\.\(plan\.removedTeams \|\| \[\]\)\.filter\(item => item\.id !== marker\.id\), marker\]/)
  assert.match(removal, /operations\.push\(operation\(teamPath\(weeklyPrefix, removedTeam\.teamId\), removedTeam, undefined\)\)/)
  assert.doesNotMatch(removal, /structuredClone\(snapshot\)|stateOperations\(snapshot, next\)/)
})

test('los equipos visibles se renumeran consecutivamente después de una baja', () => {
  const source = frontendSource()
  const removal = fs.readFileSync(path.resolve(__dirname, '../src/features/state/application/weekly-team-removal.mjs'), 'utf8')

  assert.match(source, /const renumberVisibleWeeklyTeams = \(teams = \[\]\) => teams\.map\(\(team, teamIndex\) =>/)
  assert.match(source, /label: \/\^Equipo \\d\+\$\/\.test\(team\?\.label \|\| ''\) \? `Equipo \$\{teamIndex \+ 1\}`/)
  assert.match(removal, /operations\.push\(\.\.\.renumberOperations\(plan\.teams \|\| \[\], resolvedIndex, weeklyPrefix\)\)/)
})

test('un equipo nuevo no es absorbido ni ocultado por el equipo mensual eliminado', () => {
  const source = frontendSource()

  assert.match(source, /if \(targetIndex < 0 && !storedId && storedNumber\) targetIndex = merged\.findIndex/)
  assert.match(source, /if \(markerTeamId\) return Boolean\(teamId && markerTeamId === teamId\)/)
  assert.match(source, /removedTeams: \(plan\.removedTeams \|\| \[\]\)\.filter\(marker => !removedWeeklyTeamMatches\(marker, team, plan\.teams\.length\)\)/)
})

test('las agendas diaria y semanal renderizan directamente el estado de cada servicio', () => {
  const source = frontendSource()
  const polishStyles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  const weeklyStyles = fs.readFileSync(path.resolve(__dirname, '../src/weekly-enhancements.css'), 'utf8')
  assert.match(source, /function TaskStatusBadge\(\{ task, date, history, weekly = false, statusOnly = false \}\)/)
  assert.match(source, /<TaskStatusBadge task=\{task\} date=\{date\} history=\{history\} \/>/)
  assert.match(source, /<TaskStatusBadge task=\{task\} date=\{day\} history=\{operationalHistory\} weekly \/>/)
  assert.doesNotMatch(source, /appendTaskStatusElement/)
  assert.match(polishStyles, /\.daily-agenda-task-status \{[\s\S]*?grid-column: 1;[\s\S]*?grid-row: 2;/)
  assert.match(weeklyStyles, /\.week-task-summary > \.weekly-agenda-task-status \{\s*display: flex;/)
})

test('los servicios cerrados no ofrecen guardado y una finalización anticipada puede liberar agenda hoy', () => {
  const source = frontendSource()
  assert.match(source, /const taskIsResolvedForPlanning = \(task, date, history\) => \{[\s\S]*?\['Completado', 'Avance registrado'\]\.includes\(status\) \|\| serviceSlotReleased\(historyRecordForTask\(task, date, history\) \|\| task, date\)/)
  assert.match(source, /const showSaveAgenda = hasPendingAgendaServices \|\| !hasResolvedAgendaServices/)
  assert.match(source, /\{canWritePlan && showSaveAgenda && <button\b[^>]*type="button" className="secondary save-agenda-button"/)
  assert.doesNotMatch(source, /weekly-save-day/)
  assert.match(source, /conflictsForDay = day =>[\s\S]*?taskForScheduleOccupancy\(task, day, operationalHistory\)/)
  assert.match(source, /\['Completado', 'Avance registrado'\]\.includes\(status\) && String\(date \|\| ''\) !== currentLocalDate\(\)/)
})

test('una reprogramación al sábado conserva el equipo estable y adopta la guardia del día', () => {
  const source = frontendSource()
  const move = source.slice(source.indexOf('const moveRecordInWeeklyAgenda'), source.indexOf('const blankEmployee'))

  assert.match(move, /activeTechs = \[\]/)
  assert.match(move, /weekly\?\.\[date\]\?\.teams\?\.\[index\]\?\.teamId/)
  assert.match(move, /normalizedSaturdayDestination\?\.\[0\]\?\.guardOverride/)
  assert.match(move, /memberIds: \[\], members: \[\]/)
  assert.match(move, /assignGuardToEmptySaturday\(saturdayDestinationForGuard, nextDate, weekly, activeTechs\)/)
  assert.match(source, /guardOverride: isSaturday\(day\) \? true : undefined/)
  assert.match(source, /moveRecordInWeeklyAgenda\(previous, record, nextDate, sourceDate, activeTechs\)/)
})

test('los conflictos de agenda identifican fecha, integrantes y servicios afectados', () => {
  const source = frontendSource()
  assert.match(source, /const planningTeamDescription = \(team, teamIndex\) =>/)
  assert.match(source, /El equipo conformado por \$\{memberList\}/)
  assert.match(source, /const planningConflictMessage = \(date, team, teamIndex, conflict\) =>[\s\S]*?del \$\{prettyDate\(date\)[\s\S]*?tiene un conflicto de horarios/)
  assert.match(source, /return `Servicio \$\{conflictTaskIndex\(task, index\) \+ 1\}\$\{details\.length/)
  assert.match(source, /El \$\{currentName\} no puede comenzar a las \$\{currentInterval\.startTime\} porque se superpone con el \$\{otherName\}/)
  assert.match(source, /scheduleConflictForTaskMessage\(taskConflict, taskIndex\)/)
  assert.doesNotMatch(source, /No se puede agendar en este horario porque \{scheduleConflictMessage\(taskConflict\)\}/)
})

test('la agenda semanal muestra el tipo de servicio junto al estado y la diaria muestra solo el estado', () => {
  const source = frontendSource()
  const polishStyles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  const weeklyStyles = fs.readFileSync(path.resolve(__dirname, '../src/weekly-enhancements.css'), 'utf8')
  assert.match(source, /className=\{`role-chip agenda-service-chip \$\{serviceColorClass\(type.name\)\}`\}/)
  assert.match(source, /\{weekly && serviceTypesFor\(task\).map\(type => <em/)
  assert.match(source, /title=\{type.name\}>\{type.name\}<\/em>/)
  assert.match(polishStyles, /\.agenda-task-status \{[\s\S]*?display: flex;[\s\S]*?gap: 6px;/)
  assert.match(polishStyles, /\.agenda-task-status > \.agenda-service-chip \{[\s\S]*?text-overflow: ellipsis;/)
  assert.match(polishStyles, /\.agenda-service-chip\.service-alarm \{ background: #e1edff; color: #315d98; \}/)
  assert.match(polishStyles, /\.agenda-service-chip\.service-ownership \{ background: #fff1c9; color: #8a6500; \}/)
  assert.match(weeklyStyles, /\.week-task-summary > \.weekly-agenda-task-status \{[\s\S]*?display: flex;/)
})

test('la agenda diaria mantiene visibles los nombres de los técnicos del equipo', () => {
  const source = frontendSource()
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(source, /className="daily-team-identity"/)
  assert.match(source, /className="daily-team-member-names"[\s\S]*?team\.members\.map\(name =>[\s\S]*?\.join\(' · '\)/)
  assert.doesNotMatch(source, /dataset\.technicianNames|insertAdjacentElement\('afterend', names\)/)
  assert.match(styles, /\.daily-team-member-names \{[\s\S]*?text-overflow: ellipsis;[\s\S]*?white-space: nowrap;/)
})

test('los horarios predeterminados cambian desde septiembre sin alterar servicios cargados', () => {
  const source = frontendSource()
  assert.match(source, /DEFAULT_SERVICE_TIME_CHANGE_DATE = '2026-09-01'/)
  assert.match(source, /fallbackDefaultServiceTimesForDate = date =>[\s\S]*?\? \['09:00', '14:00'\][\s\S]*?: \['08:30', '13:00'\]/)
  assert.match(source, /monthlyDefaultTimePeriods\(weekly\?\._monthlyTeams\?\.\[month\], month\)/)
  assert.match(source, /periods\.filter\(period => period\.from <= date\)\.at\(-1\)\?\.times/)
  assert.match(source, /!taskHasContent\(task\) && !task\.manualSlot && replacements\[task\.time\]/)
  assert.match(source, /tasks: isSaturday\(date\) \? defaultServiceTasksForDate\(date, weekly\)\.slice\(0, 1\) : defaultServiceTasksForDate\(date, weekly\)/)
  assert.match(source, /const createTeam = \(index, source, day\)[\s\S]*?tasks: defaultServiceTasksForDate\(day, weekly\)/)
})

test('cada equipo reserva un mínimo de 15 minutos y oculta turnos vacíos incompatibles', () => {
  const source = frontendSource()
  const help = fs.readFileSync(path.resolve(__dirname, '../src/HelpCenter.jsx'), 'utf8')
  const scheduling = fs.readFileSync(path.resolve(__dirname, '../src/domain/agenda/service-scheduling.mjs'), 'utf8')
  assert.match(scheduling, /MINIMUM_SERVICE_RESERVATION_MINUTES = 15/)
  assert.match(scheduling, /Math\.max\([\s\S]*MINIMUM_SERVICE_RESERVATION_MINUTES/)
  assert.match(source, /removeUnavailableDefaultSlots\(\(team\.tasks \|\| \[\]\)\.map/)
  assert.match(source, /minimumServiceGapConflicts\(occupancyTeams\)/)
  assert.match(source, /No se puede reasignar porque/)
  assert.match(source, /className="task-schedule-alert" role="alert"/)
  assert.match(source, /separación operativa mínima/)
  assert.match(help, /reserva operativa mínima de 15 minutos/)
})

test('jornada laboral y horarios mensuales tienen permisos y editores separados', () => {
  const source = frontendSource()
  assert.match(source, /canConfigureWorkday=\{granularAccess \? allowed\('settings\.workday\.read'\) : isAdministrator \|\| Boolean\(modulePermissions.weeklyHours\)\}/)
  assert.match(fs.readFileSync(path.resolve(__dirname, '../src/features/settings/presentation/Configuration.jsx'), 'utf8'), /<WorkdaySettings/)
  const monthly = fs.readFileSync(path.resolve(__dirname, '../src/components/MonthlyHoursSettings.jsx'), 'utf8')
  assert.match(monthly, /can\('weekly\.monthlyHours\.read'\)/)
  assert.match(monthly, /can\('weekly\.monthlyHours\.manage'\)/)
  assert.match(monthly, /month >= today\.slice\(0, 7\)/)
})

test('los meses finalizados se consultan sin edición y la agenda no abre configuraciones automáticamente', () => {
  const planning = functionSource('OperationalPlanning')
  const weekly = functionSource('WeeklyPlanner')
  assert.match(planning, /const pastMonthSelected = monthKey < today\.slice\(0, 7\)/)
  assert.match(planning, /key === 'weeklyGuards' \|\| !pastMonthSelected/)
  assert.match(planning, /disabled=\{!canConfigureWeekly\('weeklyTeams'\) \|\| busy\}/)
  assert.match(planning, /disabled=\{!canConfigureWeekly\('weeklyVehicles'\) \|\| busy\}/)
  assert.match(planning, /if \(busyRef\.current \|\| pastMonthSelected \|\|/)
  assert.match(planning, /Este mes finalizó\. La configuración es de solo lectura\./)
  assert.doesNotMatch(weekly, /setMonthlySetup|setMonthlyVehicleSetup|openMonthlySetup|openMonthlyVehicles/)
  assert.match(weekly, /onOpenPlanning\(monthKey\)/)
})

test('equipos del mes escala la rotación según técnicos y vehículos', () => {
  const source = frontendSource()
  const help = fs.readFileSync(path.resolve(__dirname, '../src/HelpCenter.jsx'), 'utf8')
  assert.match(source, /import \{ monthlyTeamRotation, monthlyEligibleTechnicians \} from ["'][^"']*\/domain\/agenda\/monthly-team-rotation\.mjs["']/)
  assert.match(source, /const rotation = monthlyTeamRotation\(monthlyEligibleTechnicians\(activeTechs\), monthKey, '2026-01', vehicles\.length \|\| 3\)/)
  assert.match(source, /const savedMatchesFleet = saved\?\.length === vehicles\.length && vehicles\.every/)
  assert.match(source, /suggestedVehicleAssignments\(vehicles, teams, \{ month: monthKey, assignmentHistory: priorVehicleAssignmentHistory \}\)/)
  assert.match(source, /Ford Ka debe quedar asignado a uno de los técnicos que trabaja solo durante el mes/)
  assert.match(help, /La sugerencia considera los técnicos y vehículos disponibles y rota compañeros y salidas individuales/)
})

test('el administrador configura una rotación anual editable para las guardias de los sábados', () => {
  const source = functionSource('OperationalPlanning')
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/features/planning/presentation/operational-planning.css'), 'utf8')
  assert.match(source, /Guardias de fin de semana/)
  assert.match(source, /Guardar guardias del año/)
  assert.match(source, /suggestedAnnualGuardRotation/)
  assert.match(source, /assignGuardToEmptySaturday/)
  assert.match(source, /_annualGuards/)
  assert.match(source, /canConfigureWeekly\('weeklyGuards'\)/)
  assert.match(styles, /\.planning-panel/)
  assert.match(styles, /\.annual-guard-row/)
})

test('la agenda semanal confirma cada servicio desde el modal sin guardar la columna', () => {
  const source = frontendSource()
  assert.match(source, /const saveTaskEditor = async/)
  assert.match(source, /await persistWeeklyService/)
  assert.doesNotMatch(source, /const saveWeeklyDay|dayNeedsSave\(day\)|weekly-save-day/)
})

test('la agenda semanal reasigna un servicio por equipo o fecha con guardado puntual', () => {
  const source = frontendSource()
  const operations = fs.readFileSync(path.resolve(__dirname, '../src/features/state/application/weekly-service-save.mjs'), 'utf8')
  const help = fs.readFileSync(path.resolve(__dirname, '../src/HelpCenter.jsx'), 'utf8')
  assert.match(source, /Cambiar equipo, horario o fecha/)
  assert.match(source, /type="date" min=\{today\}/)
  assert.match(source, /Hora de inicio<input type="time"/)
  assert.match(source, /ServiceEstimatedDurationField className="task-move-duration"/)
  assert.match(source, /!moveSchedule\.valid \|\| Boolean\(moveConflict\)/)
  assert.match(source, /time: taskMove\.time,[\s\S]*?estimatedMinutes: originalTask\.vehicleControl \? 15 : taskMove\.estimatedMinutes/)
  assert.match(source, /await persistWeeklyService\(\{[\s\S]*?sourceDay: day,[\s\S]*?sourceTeamId: sourceTeam\.teamId/)
  assert.match(source, /status: changedDate \? 'Pendiente'/)
  assert.doesNotMatch(source.slice(source.indexOf('const confirmWeeklyTaskMove'), source.indexOf('const updateTeam', source.indexOf('const confirmWeeklyTaskMove'))), /setWeekly\(/)
  assert.match(operations, /const removeFromTeams/)
  assert.match(help, /otro equipo del mismo día o una fecha diferente/)
})

test('el sábado comparte el mismo equipo entre sesiones y conserva el identificador previamente guardado', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../src/features/agenda/presentation/WeeklyPlanner.jsx'), 'utf8')
  const body = source.slice(source.indexOf('  const createTeam ='), source.indexOf('  const days = useMemo'))
  const makePlan = () => require('node:vm').runInNewContext(body + '\ncreateDay', {
    weekly: {}, activeTechs: [], isSaturday: () => true,
    createTeamId: () => require('node:crypto').randomUUID(),
    defaultServiceTasksForDate: () => [], assignGuardToEmptySaturday: teams => teams
  })
  const saturday = '2026-11-28'
  assert.equal(makePlan()(saturday).teams[0].teamId, makePlan()(saturday).teams[0].teamId)
  assert.notEqual(makePlan()(saturday).teams[0].teamId, makePlan()('2026-12-05').teams[0].teamId)
  assert.equal(makePlan()(saturday, { [saturday]: { teams: [{ teamId: 'guardia-previa' }] } }).teams[0].teamId, 'guardia-previa')
})

test('el escritorio aprovecha el ancho y el servicio del historial no ocupa dos líneas', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(styles, /@media \(min-width: 1200px\)[\s\S]*?max-width: 1640px;/)
  assert.match(styles, /\.history-bulk \.role-chip \{[\s\S]*?text-overflow: ellipsis;[\s\S]*?white-space: nowrap;/)
  assert.match(styles, /minmax\(175px, \.9fr\)/)
})

test('la columna Estado reserva espacio para reprogramación y contiene etiquetas largas', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(styles, /minmax\(120px, \.75fr\) 190px 125px/)
  assert.match(styles, /\.history-bulk \.history-row > div:nth-child\(7\) \.work-status \{[\s\S]*?width: max-content;[\s\S]*?max-width: 100%;[\s\S]*?white-space: normal;[\s\S]*?overflow-wrap: anywhere;/)
})

test('el historial reduce Fecha y reserva ancho suficiente para Gestionar', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(styles, /grid-template-columns: 42px minmax\(128px, \.75fr\)[^;]+190px 125px !important;/)
  assert.match(styles, /@media \(min-width: 1200px\)[\s\S]*?grid-template-columns: 42px minmax\(130px, \.7fr\)[^;]+190px 132px !important;/)
  assert.match(styles, /\.history-bulk \.history-row > div:last-child \{[\s\S]*?padding-right: 14px;[\s\S]*?justify-self: stretch;/)
  assert.match(styles, /\.history-bulk \.history-row > div:last-child > \.detail-button \{[\s\S]*?width: 100%;[\s\S]*?min-inline-size: 0 !important;[\s\S]*?padding-inline: 8px !important;/)
})

test('genera y verifica hashes compatibles con las credenciales existentes', () => {
  const hash = hashPassword('Prueba1234')
  assert.equal(verifyPassword('Prueba1234', hash), true)
  assert.equal(verifyPassword('Incorrecta123', hash), false)
})

test('resuelve el rol y limita el estado visible del técnico', () => {
  const user = userForEmployee(employee, roles)
  const state = { revision: 4, roles, employees: [employee], services: [], vehicles: [{ id: 'v1', brand: 'Ford', model: 'Ka', year: 2017, mileage: 76294, plate: 'AB403KZ', insuranceFileName: 'seguro.pdf', insuranceExpiresOn: '2026-09-30', internalNote: 'privado' }], customers: [], agenda: {}, preferences: {}, history: [{ id: 'a', technicianIds: ['e1'], internalNote: 'Hay stock', internalChecklist: [{ id: 'i1', text: 'Preparar central', completed: false }] }, { id: 'b', technicianIds: ['e2'] }] }
  const visible = visibleStateForUser(state, user)
  assert.deepEqual(visible.history.map(record => record.id), ['a'])
  assert.equal('internalNote' in visible.history[0], false)
  assert.equal('internalChecklist' in visible.history[0], false)
  assert.equal(visible.agenda, null)
  assert.deepEqual(visible.customers, [])
  assert.deepEqual(visible.vehicles, [{ id: 'v1', brand: 'Ford', model: 'Ka', year: 2017, plate: 'AB403KZ', insuranceFileName: 'seguro.pdf' }])
})

test('la nota y el checklist internos se conservan para administración y no aparecen en el portal técnico', () => {
  const source = frontendSource()
  const apiSource = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const localServer = fs.readFileSync(path.resolve(__dirname, '../server.cjs'), 'utf8')
  const materials = [{ productId: 'sensor', model: 'PIR', name: 'Sensor', quantity: 2, delivered: false }]
  const record = { id: 'service-a', technicianIds: ['e1'], materials, internalNote: 'No pedir al proveedor', internalChecklist: [{ id: 'c1', text: 'Reservar sensor', completed: true }] }
  const state = { revision: 1, roles, employees: [employee], services: [], vehicles: [], customers: [], agenda: {}, preferences: {}, history: [record] }
  const administratorState = visibleStateForUser(state, { id: 'admin', roleCode: 'administrator', permissions: {} })

  assert.equal(administratorState.history[0].internalNote, 'No pedir al proveedor')
  assert.deepEqual(administratorState.history[0].internalChecklist, record.internalChecklist)
  const technicianRecord = visibleStateForUser(state, userForEmployee(employee, roles)).history[0]
  assert.deepEqual(technicianRecord.materials, materials)
  assert.equal(technicianRecord.internalNote, undefined)
  assert.equal(technicianRecord.internalChecklist, undefined)
  assert.match(source, /\.\.\.legacyPreparationFields\(task\)/)
  assert.doesNotMatch(source.slice(source.indexOf('function TechnicianPortal'), source.indexOf('function History(')), /internalNote|internalChecklist|Nota interna|Checklist de preparación/)
  assert.match(apiSource, /record: isGranular\(user\) \? granularRead\.sanitizeService\(updated, user\) : technicianSafeRecord\(updated, user\)/)
  assert.match(localServer, /history:[\s\S]*?\.map\(record => technicianSafeRecord\(/)
})

test('el editor semanal aprovecha un ancho mayor sólo en pantallas de escritorio', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(styles, /@media \(min-width: 1024px\)[\s\S]*?\.weekly-editor-backdrop \.weekly-task-modal \{[\s\S]*?width: min\(960px, calc\(100vw - 96px\)\);[\s\S]*?max-width: 960px;/)
  assert.match(styles, /\.weekly-task-modal \.weekly-task-form \{\s*grid-template-columns: minmax\(150px, \.45fr\) minmax\(260px, 1fr\) minmax\(260px, \.8fr\);/)
  assert.match(styles, /\.weekly-task-modal \.weekly-task-form \.week-task-top \{ display: contents; \}/)
  assert.match(styles, /\.weekly-task-modal \.weekly-task-form > \.task-duration-field \{ grid-column: 3; \}/)
  assert.match(styles, /\.weekly-task-form > \.task-duration-field,[\s\S]*?padding: 9px 10px;[\s\S]*?border: 1px solid #d9e5da;/)
  assert.match(styles, /\.weekly-task-modal \.weekly-task-form > label > textarea \{ min-height: 150px; \}/)
  assert.match(styles, /@media \(max-width: 640px\)[\s\S]*?\.weekly-task-modal \.week-task-top/)
})

test('el técnico dispone del módulo Flota como tabla de solo lectura y puede descargar seguros', () => {
  const source = frontendSource()
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/style.css'), 'utf8')
  const technicianPortal = source.slice(source.indexOf('function TechnicianPortal'), source.indexOf('function History('))
  assert.match(technicianPortal, /data-view="vehicles"[\s\S]*?<span>Flota<\/span>/)
  assert.match(technicianPortal, /data-view="help"[\s\S]*?<span>Centro de ayuda<\/span>/)
  assert.match(technicianPortal, /<TechnicianHelpCenter onNavigate=\{next => \{[\s\S]*?can\('technical.history'\)[\s\S]*?setView\(next\)/)
  assert.match(technicianPortal, /technician-vehicle-head[\s\S]*?<span>Vehículo<\/span><span>Año<\/span><span>Matrícula<\/span><span>Seguro<\/span>/)
  assert.match(technicianPortal, /<VehicleInsuranceDownload vehicle=\{vehicle\}/)
  const download = fs.readFileSync(path.resolve(__dirname, '../src/components/VehicleInsuranceDownload.jsx'), 'utf8')
  assert.match(download, /fetchPdf\(`\/api\/vehicle-insurance\/\$\{encodeURIComponent\(String\(vehicle\.id\)\)\}`/)
  assert.match(download, /Descargar PDF/)
  assert.doesNotMatch(technicianPortal, /view === 'vehicles'[\s\S]*?Kilometraje[\s\S]*?function DashboardStatusView/)
  assert.match(styles, /\.technician-vehicle-head, \.technician-vehicle-row/)
})

test('el técnico recibe contexto histórico sólo de clientes con trabajos vigentes asignados', () => {
  const user = userForEmployee(employee, roles)
  const state = {
    revision: 7, roles, employees: [employee], services: [], customers: [], agenda: {}, preferences: {},
    history: [
      { id: 'assigned-current', date: '2999-01-10', status: 'Pendiente', customerId: 'customer-a', clientAccount: 'PIG-100', technicianIds: ['e1'] },
      { id: 'same-customer-previous', date: '2025-01-10', status: 'Completado', customerId: 'customer-a', clientAccount: 'PIG-100', technicianIds: ['e2'], technicalObservation: 'Revisar magnético.' },
      { id: 'same-account-legacy', date: '2024-01-10', status: 'Completado', client: 'PIG-100 CLIENTE HISTÓRICO', technicianIds: ['e3'] },
      { id: 'own-old', date: '2023-01-10', status: 'Completado', customerId: 'customer-b', technicianIds: ['e1'] },
      { id: 'unrelated', date: '2025-01-10', status: 'Completado', customerId: 'customer-z', clientAccount: 'PIG-999', technicianIds: ['e2'] }
    ]
  }
  const visible = visibleStateForUser(state, user)
  assert.deepEqual(visible.history.map(record => record.id), ['assigned-current', 'same-customer-previous', 'same-account-legacy', 'own-old'])
  assert.deepEqual(visible.customers, [])
  assert.equal(visible.history.some(record => record.id === 'unrelated'), false)
})

test('vincula abonados con su historial y conserva autoría de las observaciones técnicas', () => {
  const source = frontendSource()
  const apiSource = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  assert.match(source, /serviceHistoryForCustomer/)
  assert.match(source, /Ver historial de servicios/)
  assert.match(source, /Ver historial del cliente/)
  assert.match(source, /CONSULTA TÉCNICA · SOLO LECTURA/)
  assert.match(source, /Observación de agenda \/ administración/)
  const report = fs.readFileSync(path.resolve(__dirname, '../src/components/TechnicianReportModal.jsx'), 'utf8')
  assert.match(report, /<RequiredLabel>Observación<\/RequiredLabel>/)
  assert.match(apiSource, /La observación es obligatoria para informar el servicio/)
  assert.match(apiSource, /technicalReportedById: user\.id/)
  assert.match(apiSource, /technicalReportedByName: user\.name/)
  assert.match(styles, /\.customer-history-modal/)
})

test('ignora roles nulos al resolver una sesión', () => {
  const user = userForEmployee(employee, [null, undefined, ...roles])
  assert.equal(user.id, employee.id)
  assert.equal(user.roleCode, 'technician')
  assert.equal(userForEmployee(employee, [null]), null)
})

test('dos sesiones simultáneas no crean revisiones al guardar el mismo estado', () => {
  const current = { roles, employees: [employee], services: [], customers: [], history: [], reviews: [], agenda: { date: '2026-08-25', teams: [], weekly: {} }, preferences: { theme: 'light' } }
  let revision = 12
  const save = (sessionRevision, next) => {
    if (!statePersistenceChanged(current, next)) return revision
    if (sessionRevision !== revision) throw new Error('conflict')
    revision += 1
    return revision
  }

  assert.equal(save(12, structuredClone(current)), 12)
  assert.equal(save(12, structuredClone(current)), 12)
  assert.equal(save(12, { ...structuredClone(current), preferences: { theme: 'light' }, agenda: { weekly: {}, teams: [], date: '2026-08-25' } }), 12)
  assert.equal(revision, 12)
  assert.equal(statePersistenceChanged(current, { ...current, agenda: { ...current.agenda, date: '2026-08-26' } }), true)
})

test('impide que un rol de consulta modifique colecciones sin permiso', () => {
  const user = userForEmployee({ ...employee, roleId: '4', role: 'Consulta' }, roles)
  const current = { roles, employees: [employee], services: [{ id: 1 }], vehicles: [{ id: 'v1', plate: 'AB123CD' }], customers: [{ account: 'CLI-1' }], history: [{ id: 'old' }], reviews: [], agenda: { date: '2026-01-01', teams: [], weekly: {} } }
  const incoming = { ...current, services: [], vehicles: [], customers: [], history: [], agenda: { date: '2030-01-01', teams: [{ teamId: 'x' }], weekly: {} } }
  const authorized = authorizeIncomingState(incoming, current, user)
  assert.deepEqual(authorized.services, current.services)
  assert.deepEqual(authorized.vehicles, current.vehicles)
  assert.deepEqual(authorized.customers, current.customers)
  assert.deepEqual(authorized.agenda, current.agenda)
})

test('un planificador puede crear un cliente CLI sin modificar clientes existentes', () => {
  const planningRole = { id: 'weekly-role', code: 'weekly-role', name: 'Planificador', permissions: { weekly: true } }
  const planningUser = userForEmployee({ ...employee, roleId: planningRole.id, role: planningRole.name }, [...roles, planningRole])
  const existing = { customerId: 'customer-1', kind: 'subscriber', account: 'PIG-0001', name: 'EXISTENTE' }
  const created = { customerId: 'customer-2', kind: 'client', account: 'CLI-0001', name: 'NUEVO', address: 'Calle 1', street: 'Calle 1', phone: '351' }
  const current = { roles: [...roles, planningRole], employees: [employee], services: [], vehicles: [], customers: [existing], history: [], reviews: [], agenda: { weekly: {} } }
  const incoming = { ...current, customers: [{ ...existing, name: 'ALTERADO' }, created] }
  const authorized = authorizeIncomingState(incoming, current, planningUser)
  assert.deepEqual(authorized.customers, [existing, created])
})

test('los permisos granulares no se heredan del módulo y sólo se habilitan de forma explícita', () => {
  const legacyUser = { roleCode: 'user', permissions: { weekly: true, history: true, accounts: true } }
  for (const permission of ['weeklyTeams', 'weeklyHours', 'weeklyVehicles', 'weeklyGuards', 'historyManage', 'accountsEdit', 'accountsDelete', 'accountsImport']) assert.equal(userCan(legacyUser, permission), false)
  assert.equal(userCan({ ...legacyUser, permissions: { ...legacyUser.permissions, weeklyTeams: true, historyManage: true, accountsImport: true } }, 'weeklyTeams'), true)
  assert.equal(userCan({ ...legacyUser, permissions: { ...legacyUser.permissions, weeklyTeams: true, historyManage: true, accountsImport: true } }, 'historyManage'), true)
  assert.equal(userCan({ roleCode: 'user', permissions: { weekly: false, weeklyTeams: true } }, 'weeklyTeams'), false)
  assert.equal(userCan({ roleCode: 'user', permissions: { history: false, historyManage: true } }, 'historyManage'), false)
  assert.equal(userCan({ roleCode: 'administrator', permissions: {} }, 'accountsImport'), true)
})

test('sólo Administración puede omitir o eliminar un control vehicular', () => {
  const control = { id: 'control-history', sourceTaskId: 'control-task', vehicleControl: true, status: 'Pendiente' }
  const task = { taskId: 'control-task', historyId: control.id, vehicleControl: true }
  const current = { roles, employees: [employee], services: [], vehicles: [], customers: [], history: [control], reviews: [], agenda: { weekly: { '2026-09-11': { teams: [{ teamId: 'team', tasks: [task] }], removedTaskIds: [] } } } }
  const omitted = structuredClone(current)
  omitted.agenda.weekly['2026-09-11'].teams[0].tasks = []
  omitted.agenda.weekly['2026-09-11'].removedTaskIds = ['task:control-task', 'history:control-history']
  omitted.history = []
  const planner = { roleCode: 'user', permissions: { weekly: true, history: true } }
  const historyManager = { roleCode: 'user', permissions: { weekly: true, history: true, historyManage: true } }
  const omittedWithTeam = structuredClone(current)
  omittedWithTeam.agenda.weekly['2026-09-11'].teams = []
  omittedWithTeam.agenda.weekly['2026-09-11'].removedTeams = [{ id: 'team:team', teamId: 'team', teamNumber: 1 }]

  assert.throws(() => authorizeIncomingState(omitted, current, planner), error => error.statusCode === 403 && /administrador.*control vehicular/i.test(error.message))
  assert.throws(() => authorizeIncomingState(omittedWithTeam, current, planner), error => error.statusCode === 403 && /administrador.*control vehicular/i.test(error.message))
  assert.throws(() => authorizeIncomingState({ ...current, history: [] }, current, historyManager), error => error.statusCode === 403 && /administrador.*control vehicular/i.test(error.message))
  assert.doesNotThrow(() => authorizeIncomingState(omitted, current, { roleCode: 'administrator', permissions: {} }))
})

test('los marcadores prefijados impiden restaurar un historial pendiente eliminado', () => {
  const planningRole = { id: 'planner', code: 'user', name: 'Planificador', permissions: { weekly: true } }
  const user = userForEmployee({ ...employee, roleId: planningRole.id, role: planningRole.name }, [...roles, planningRole])
  const record = { id: 'control-history', sourceTaskId: 'control-task', status: 'Pendiente' }
  const current = { roles: [...roles, planningRole], employees: [employee], services: [], vehicles: [], customers: [], history: [record], reviews: [], agenda: { weekly: { '2026-09-11': { teams: [{ teamId: 'team', tasks: [] }], removedTaskIds: [] } } } }
  const incoming = structuredClone(current)
  incoming.history = []
  incoming.agenda.weekly['2026-09-11'].removedTaskIds = ['task:control-task', 'history:control-history']

  const authorized = authorizeIncomingState(incoming, current, user)

  assert.deepEqual(authorized.history, [])
})

test('vehículos del mes recibe la flota sin habilitar el módulo completo de vehículos', () => {
  const role = { id: 'weekly-vehicles-role', code: 'user', name: 'Usuario', permissions: { weekly: true, weeklyVehicles: true, vehicles: false } }
  const user = userForEmployee({ ...employee, roleId: role.id, role: role.name }, [...roles, role])
  const vehicle = { id: 'v1', brand: 'Ford', model: 'Ka', plate: 'AB403KZ' }
  const visible = visibleStateForUser({ revision: 1, roles: [...roles, role], employees: [{ ...employee, roleId: role.id, role: role.name }], services: [], vehicles: [vehicle], customers: [], history: [], agenda: { weekly: {} }, preferences: {} }, user)
  assert.deepEqual(visible.vehicles, [vehicle])
})

test('vehículos del mes espera la confirmación atómica antes de informar el guardado', () => {
  const source = frontendSource()
  const save = source.slice(source.indexOf('const saveMonthlyVehicleSetup'), source.indexOf('const annualGuardDraft'))

  assert.match(source, /const persistWeeklyConfiguration = buildNext => persistStateCommand/)
  assert.match(source, /rebaseOnRecordConflict: true/)
  assert.match(source, /const remote = await stateRepository\.load\(\)/)
  assert.match(source, /stateRepository\.commit\(await buildOperations\(remote\), Number\(remote\.revision\)\)/)
  assert.match(save, /const saveMonthlyVehicleSetup = async \(scheduleOnly = false\) =>/)
  assert.match(save, /await persistWeeklyConfiguration\(snapshot =>/)
  assert.ok(save.indexOf('await persistWeeklyConfiguration') < save.indexOf('reloadDrafts()'))
  assert.ok(save.indexOf('await persistWeeklyConfiguration') < save.indexOf('Se guardaron los responsables'))
  assert.match(save, /No se guardaron los responsables\./)
  assert.doesNotMatch(save, /setHistory\(previous/)
  assert.doesNotMatch(save, /setWeekly\(previous/)
})

test('el servidor protege configuraciones, historial y clientes según cada función concedida', () => {
  const baseRole = { id: 'user-role', code: 'user', name: 'Usuario', permissions: { weekly: true, history: true, accounts: true } }
  const baseUser = userForEmployee({ ...employee, roleId: baseRole.id, role: baseRole.name }, [...roles, baseRole])
  const currentCustomer = { customerId: 'c1', kind: 'subscriber', account: 'PIG-1', name: 'ORIGINAL' }
  const currentHistory = { id: 'h1', status: 'Pendiente', detail: 'Original' }
  const current = { roles: [...roles, baseRole], employees: [employee], services: [], vehicles: [], customers: [currentCustomer], history: [currentHistory], reviews: [], agenda: { weekly: { _monthlyTeams: { '2026-09': { teams: [{ teamId: 'original' }], defaultTimes: ['09:00'], vehicleAssignments: [] } }, _annualGuards: { 2026: ['e1'] } } } }
  const incoming = structuredClone(current)
  incoming.customers[0].name = 'ALTERADO'
  incoming.history[0].detail = 'Alterado'
  incoming.agenda.weekly._monthlyTeams['2026-09'] = { teams: [{ teamId: 'alterado' }], defaultTimes: ['10:00'], vehicleAssignments: ['v1'] }
  incoming.agenda.weekly._annualGuards = { 2026: ['otro'] }
  const protectedState = authorizeIncomingState(incoming, current, baseUser)
  assert.deepEqual(protectedState.customers, current.customers)
  assert.deepEqual(protectedState.history, current.history)
  assert.deepEqual(protectedState.agenda.weekly._monthlyTeams, current.agenda.weekly._monthlyTeams)
  assert.deepEqual(protectedState.agenda.weekly._annualGuards, current.agenda.weekly._annualGuards)

  const enabledRole = { ...baseRole, permissions: { ...baseRole.permissions, weeklyTeams: true, accountsEdit: true, historyManage: true } }
  const enabledUser = userForEmployee({ ...employee, roleId: enabledRole.id, role: enabledRole.name }, [...roles, enabledRole])
  const enabledState = authorizeIncomingState(incoming, { ...current, roles: [...roles, enabledRole] }, enabledUser)
  assert.equal(enabledState.customers[0].name, 'ALTERADO')
  assert.equal(enabledState.history[0].detail, 'Alterado')
  assert.equal(enabledState.agenda.weekly._monthlyTeams['2026-09'].teams[0].teamId, 'alterado')
  assert.deepEqual(enabledState.agenda.weekly._monthlyTeams['2026-09'].defaultTimes, ['09:00'])
})

test('un planificador puede actualizar la ficha pendiente vinculada a la agenda sin alterar su estado', () => {
  const planningRole = { id: 'planner', code: 'user', name: 'Usuario', permissions: { weekly: true, history: true } }
  const planningUser = userForEmployee({ ...employee, roleId: planningRole.id, role: planningRole.name }, [...roles, planningRole])
  const record = { id: 'h-plan', sourceTaskId: 'task-plan', status: 'Pendiente', detail: 'Original' }
  const current = { roles: [...roles, planningRole], employees: [employee], services: [], vehicles: [], customers: [], history: [record], reviews: [], agenda: { weekly: { '2026-09-03': { teams: [{ teamId: 'team', tasks: [{ taskId: 'task-plan', historyId: 'h-plan' }] }] } } } }
  const incoming = structuredClone(current)
  incoming.history[0] = { ...incoming.history[0], detail: 'Corregido desde agenda', status: 'Completado', completedAt: '2026-09-03T15:00:00.000Z' }
  const authorized = authorizeIncomingState(incoming, current, planningUser)
  assert.equal(authorized.history[0].detail, 'Corregido desde agenda')
  assert.equal(authorized.history[0].status, 'Pendiente')
  assert.equal(authorized.history[0].completedAt, undefined)
})

test('la interfaz ofrece equipos semanales editables, permisos por función e importación confirmada y reversible', () => {
  const source = frontendSource()
  const weeklyToggle = source.slice(source.indexOf('const toggleWeeklyTech'), source.indexOf('const addTeam = day', source.indexOf('const toggleWeeklyTech')))
  const weeklyMemberSave = source.slice(source.indexOf('const persistMemberSelection'), source.indexOf('const toggleWeeklyTech'))
  assert.match(weeklyToggle, /activeTechs\.find\(item => item\.name === technician\)/)
  assert.doesNotMatch(weeklyToggle, /destinationTeam|movedTask/)
  assert.match(weeklyToggle, /await persistMemberSelection/)
  assert.match(weeklyMemberSave, /operation: 'team-members'/)
  assert.match(weeklyMemberSave, /await persistWeeklyService/)
  assert.doesNotMatch(weeklyToggle, /tasks: .*stampServiceRecord/)
  for (const permission of ['weeklyTeams', 'weeklyVehicles', 'weeklyGuards', 'historyManage', 'accountsEdit', 'accountsDelete', 'accountsImport']) assert.match(source, new RegExp(permission))
  assert.match(source, /Consulta de solo lectura\. Las modificaciones requieren permisos adicionales/)
  assert.match(source, /Confirmar importación/)
  assert.match(source, /Deshacer última importación/)
})

test('el ABM de vehículos integra estado, permisos, seguro privado y campos requeridos', async () => {
  const source = [
    frontendSource(),
    fs.readFileSync(path.resolve(__dirname, '../src/domain/access/permissions.mjs'), 'utf8')
  ].join('\n')
  const api = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const apiCore = fs.readFileSync(path.resolve(__dirname, '../api/_lib/core.cjs'), 'utf8')
  const database = fs.readFileSync(path.resolve(__dirname, '../api/_lib/database.cjs'), 'utf8')
  const icon = fs.readFileSync(path.resolve(__dirname, '../src/components/ui/Icon.jsx'), 'utf8')
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  const { NAVIGATION_ITEMS } = await import('../src/domain/access/navigation.mjs')
  assert.match(source, /\['vehicles', 'Flota', 'Administrar la flota de la empresa'\]/)
  assert.equal(NAVIGATION_ITEMS.find(item => item.id === 'vehicles')?.label, 'Flota')
  assert.equal(NAVIGATION_ITEMS.find(item => item.id === 'vehicles')?.icon, 'vehicle')
  assert.match(source, /function Vehicles\(\{ history = \[\], weekly = \{\}, persistWeeklyConfiguration, vehicles, setVehicles, setNotice, ask, isAdministrator, stateRevision, refreshRemoteState, editRequest, onEditRequestHandled \}\)/)
  for (const label of ['Marca', 'Modelo', 'Año', 'Kilometraje', 'Matrícula']) assert.match(source, new RegExp(`<RequiredLabel>${label}<\\/RequiredLabel>`))
  assert.match(source, /Ya existe un vehículo con esa matrícula/)
  assert.match(source, /Seguro vigente \(PDF\)/)
  assert.match(source, /\/api\/vehicle-insurance\//)
  assert.match(source, /insuranceExpiresOn: record\.insuranceExpiresOn, vehicle: record, revision: stateRevision/)
  assert.match(source, /if \(refreshRemoteState\) await refreshRemoteState\(\)/)
  assert.match(source, /DOCUMENTACIÓN DE FLOTA/)
  assert.match(apiCore, /unique\(state\.vehicles, 'plate', 'Matrícula'\)/)
  assert.match(apiCore, /el kilometraje no es válido/)
  assert.match(apiCore, /vehicles: userCan\(user, 'vehicles'\) \|\| userCan\(user, 'weeklyVehicles'\)/)
  assert.match(apiCore, /vehicles: state\.vehicles \|\| \[\]/)
  assert.match(apiCore, /fecha de vencimiento del seguro no es válida/)
  assert.match(database, /pignus_vehicle_insurance_documents/)
  assert.match(database, /JSON\.stringify\(state\.vehicles \|\| \[\]\)/)
  assert.match(api, /handleVehicleInsurance[\s\S]*?sql\.begin\(async transaction/)
  assert.match(api, /pignus_vehicle_insurance_documents[\s\S]*?pignus_preferences[\s\S]*?state_revision/)
  assert.match(icon, /vehicle:/)
  assert.match(styles, /\.vehicles-table \.table-head,[\s\S]*?\.vehicle-row/)
})

test('normaliza matrícula, año y kilometraje de los vehículos antes de persistir', () => {
  const normalized = normalizeStateForSave({ roles, employees: [], services: [], vehicles: [{ id: 'v1', brand: ' Ford ', model: ' Ranger ', year: '2025', mileage: '125000', plate: ' ab 123 cd ' }], customers: [], history: [], reviews: [], agenda: {} }, { reviews: [] })
  assert.deepEqual(normalized.vehicles, [{ id: 'v1', brand: 'Ford', model: 'Ranger', year: 2025, mileage: 125000, plate: 'AB 123 CD' }])
})

test('normaliza el control semanal como servicio de sistema de 15 minutos', () => {
  const state = { roles, employees: [], services: [], vehicles: [], customers: [], history: [], reviews: [], agenda: { teams: [], weekly: {} } }
  const normalized = normalizeStateForSave(state, { ...state, reviews: [] })
  const control = normalized.services.find(service => service.code === 'vehicle-weekly-control')
  assert.equal(control?.name, 'Control semanal de vehículo')
  assert.equal(control?.estimatedMinutes, 15)
  assert.equal(control?.system, true)
})

test('las agendas comparten las ubicaciones de instalación y distinguen reservas PIG de clientes CLI', async () => {
  const source = frontendSource()
  const api = fs.readFileSync(path.resolve(__dirname, '../api/index.js'), 'utf8')
  const help = fs.readFileSync(path.resolve(__dirname, '../src/HelpCenter.jsx'), 'utf8')
  assert.match(source, /\['residencial', 'Residencial con monitoreo'\]/)
  assert.match(source, /\['no-monitoreada', 'Residencial sin monitoreo'\]/)
  assert.match(source, /<fieldset disabled=\{!canEditTask\(task\)\} className="installation-zone">.*?\{INSTALLATION_ZONES\.map/s)
  assert.doesNotMatch(source, /daily-unmonitored-zone/)
  assert.match(source, />Reservar nuevo abonado<\/button>/)
  assert.match(source, /onReserveSubscriber=\{serviceCode\(serviceForTask\(task\)\) === 'alarm-installation' \? beginSubscriberReservation : undefined\}/)
  assert.match(source, /const selectedService = serviceForWeeklyTask\(task\)[\s\S]*?onReserveSubscriber=\{serviceCode\(selectedService\) === 'alarm-installation' \? beginDraftSubscriberReservation : undefined\}/)
  assert.match(source, /const exact = availableCustomers\.find\(customer => \[customer\.account, `\$\{customer\.account\} \$\{customer\.name\}`\]/)
  assert.doesNotMatch(source, /const exact = availableCustomers\.find\(customer => \[customer\.account, customer\.name/)
  assert.match(source, />Agregar cliente CLI<\/button>/)
  assert.match(source, /const createQuickClient/)
  assert.match(source, /const subscriberReservationPatch/)
  assert.match(source, /const customerLinkPatch/)
  assert.match(source, /Reserva · PIG pendiente/)
  assert.match(source, /selectDashboardNotifications\(/)
  const { selectDashboardNotifications } = await import('../src/domain/dashboard/dashboard-notifications.mjs')
  const notifications = selectDashboardNotifications({ history: [{ id: 'pending-pig', subscriberReservation: true, date: '2026-10-20', status: 'Pendiente' }], today: '2026-10-20', isAdministrator: true })
  assert.ok(notifications.some(notification => notification.id === 'reservation:pending-pig'))
  assert.match(functionSource('CustomerAutocomplete'), /customers\.filter\(customer => customer\.softguardPresence\?\.status !== 'inactive' && \(!subscriberReservation \|\| customerKind\(customer\) === 'subscriber'\)\)/)
  assert.match(source, /subscriberReservation=\{record.subscriberReservation\}/)
  assert.match(source, /kind: 'client'/)
  assert.match(fs.readFileSync(path.resolve(__dirname, '../src/features/dashboard/presentation/Dashboard.jsx'), 'utf8'), /zoneOf\(record\) !== 'no-monitoreada'/)
  assert.match(api, /!record\.subscriberReservation && isAlarmInstallationSale\(record, state\.services\)/)
  assert.match(api, /installationCategory !== 'no-monitoreada'/)
  assert.match(api, /allowEarlyCompletion: isGranular\(user\) \? canPermission\(user, 'history.completeEarly'\) : user\.roleCode === 'administrator'/)
  assert.match(help, /La reserva ocupa el turno sin crear un CLI/)
})

test('hidrata la fecha diaria junto con sus tarjetas para no atribuir servicios futuros a hoy', () => {
  const source = frontendSource()
  const hydration = source.slice(source.indexOf('const applyRemoteState ='), source.indexOf('const refreshRemoteState =', source.indexOf('const applyRemoteState =')))

  assert.match(hydration, /const persistedAgendaDate = \/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\//)
  assert.match(hydration, /const loaded_teams = sortPlanTasksByTime\(\{ teams: data\.agenda\?\.teams\?\.length \? data\.agenda\.teams/)
  assert.match(hydration, /const loaded_date = persistedAgendaDate/)
  assert.match(hydration, /setTeams\(display.agenda.teams\); setDate\(display.agenda.date\)/)
  assert.doesNotMatch(hydration, /setDate\(currentLocalDate\(\)\)/)
})

test('conserva el hash al editar un empleado sin cambiar su contraseña', () => {
  const passwordHash = hashPassword('Prueba1234')
  const current = [{ ...employee, passwordHash }]
  const normalized = normalizeStateForSave({ roles, employees: [{ ...employee, lastName: 'Actualizada' }], services: [], customers: [], history: [], reviews: [], agenda: {} }, { reviews: [] })
  const secured = secureEmployees(normalized.employees, current)
  assert.equal(secured[0].passwordHash, passwordHash)
  assert.equal(secured[0].name, 'Ana Actualizada')
})

test('ordena reportes desde la fecha más antigua y por hora dentro del día', () => {
  const records = [
    { id: 'old', date: '2026-01-01', time: '08:00' },
    { id: 'late', date: '2026-01-03', time: '15:00' },
    { id: 'early', date: '2026-01-03', time: '08:00' }
  ].sort(compareReportRecords)
  assert.deepEqual(records.map(record => record.id), ['old', 'early', 'late'])
})

test('convierte el abonado y todas sus referencias al completar una baja', () => {
  const state = {
    customers: [{ customerId: 'c1', account: 'PIG-001', name: 'CLIENTE', kind: 'subscriber' }],
    history: [{ id: 'h1', customerId: 'c1', clientAccount: 'PIG-001', service: 'Retiro de equipo de alarma', status: 'Completado' }],
    reviews: [],
    agenda: { teams: [{ tasks: [{ customerId: 'c1', clientAccount: 'PIG-001' }] }], weekly: {} }
  }
  const result = normalizeRetirementCustomers(state)
  assert.equal(result.conversions.length, 1)
  assert.equal(result.state.customers[0].account, 'CLI-0001')
  assert.equal(result.state.history[0].clientAccount, 'CLI-0001')
  assert.equal(result.state.agenda.teams[0].tasks[0].clientAccount, 'CLI-0001')
})

test('el menú móvil cubre las tarjetas y todos los accesos usan el icono institucional', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  const html = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8')
  const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../public/manifest.webmanifest'), 'utf8'))
  const icon = fs.readFileSync(path.resolve(__dirname, '../public/apple-touch-icon.png'))

  assert.match(styles, /\.app-shell > \.sidebar\.open[\s\S]*z-index: 120 !important/)
  assert.match(styles, /\.app-shell > \.backdrop[\s\S]*z-index: 110 !important/)
  assert.match(html, /rel="apple-touch-icon"[^>]+href="\/apple-touch-icon\.png\?v=3"/)
  assert.match(html, /rel="manifest" href="\/manifest\.webmanifest\?v=3"/)
  assert.equal(manifest.short_name, 'Agenda Pignus')
  assert.ok(manifest.icons.some(item => item.src === '/pignus-app-icon-192.png?v=3'))
  assert.equal(icon.readUInt32BE(16), 180)
  assert.equal(icon.readUInt32BE(20), 180)
})

test('todas las cruces de los modales quedan ancladas arriba a la derecha', () => {
  const styles = fs.readFileSync(path.resolve(__dirname, '../src/ui-polish.css'), 'utf8')
  const closeRule = styles.match(/:is\(\.modal,[^}]+:is\(\.modal-close, \.close-modal\)\s*\{([^}]*)\}/s)?.[1] || ''

  assert.match(closeRule, /position:\s*absolute/)
  assert.match(closeRule, /top:\s*10px/)
  assert.match(closeRule, /right:\s*12px/)
  assert.match(closeRule, /left:\s*auto/)
})
