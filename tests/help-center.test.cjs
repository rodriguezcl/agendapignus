const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const helpSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'HelpCenter.jsx'), 'utf8')

test('el Centro de ayuda documenta las funciones operativas vigentes', () => {
  for (const expected of [
    'Día laboral',
    'Día no operativo',
    'entre las 16:00 y las 20:00',
    'Guardar y consultar',
    'No aplica',
    'Ver el historial de un cliente',
    'Observación técnica',
    'En Agenda semanal, cada tarjeta muestra su estado vigente',
    'tipo de servicio con el mismo color utilizado en Historial',
    'Jornada laboral',
    'No es necesario guardar la columna del día',
    'La ficha muestra también si el servicio está Pendiente',
    'Marca, Modelo, Año, Kilometraje y Matrícula',
    'La matrícula se guarda en mayúsculas y no puede repetirse',
    "id: 'technician'",
    "id: 'mobile'"
  ]) assert.match(helpSource, new RegExp(expected, 'i'))
})

test('la ayuda explica el orden actual del Historial', () => {
  assert.match(helpSource, /Actuales y anteriores reúne los servicios de hoy y de días pasados/)
  assert.match(helpSource, /Futuros muestra los servicios a partir de mañana/)
  assert.match(helpSource, /fecha más reciente a la más antigua/)
  assert.match(helpSource, /horario más tarde al más temprano/)
  assert.doesNotMatch(helpSource, /También podés limitar los resultados por fecha y estado/)
})

test('la búsqueda indexa solo la ayuda habilitada, conserva el orden y soporta acentos', async () => {
  const { createHelpSearch } = await import('../src/domain/shared/help-search.mjs')
  const visible = { id: 'agenda', title: 'Agenda', articles: [
    { title: 'Turnos', steps: ['Elegí técnico'] }, { title: 'Visita', note: 'Técnico asignado' }
  ] }
  const search = createHelpSearch([visible], [['Técnico', 'Mi jornada']])
  assert.deepEqual(search('   '), [])
  assert.deepEqual(search(' TECNICO ').map(item => [item.section.id, item.index]), [['agenda', 0], ['agenda', 1], ['faq', 0]])
  assert.deepEqual(search('agenda').map(item => item.index), [0, 1])
  assert.equal(search('jornada')[0].section.id, 'faq')
  assert.deepEqual(createHelpSearch([], [])('tecnico'), [])
  assert.match(helpSource, /choose\(result\.section\.id, result\.index\)/)
})

test('la fecha visible de actualización corresponde a esta revisión', () => {
  assert.match(helpSource, /Actualizado · 21 de octubre de 2026/)
})

test('el perfil técnico recibe ayuda propia y los demás roles sólo ven módulos permitidos', () => {
  assert.match(helpSource, /export function TechnicianHelpCenter/)
  assert.match(helpSource, /TECHNICIAN_MODULE_IDS = new Set\(\['technician', 'vehicles', 'mobile'\]\)/)
  assert.match(helpSource, /allowedModules\.includes\(item\.module\)/)
  assert.match(helpSource, /const faqEntries = technicianOnly \? TECHNICIAN_FAQ : FAQ/)
  assert.match(helpSource, /Consultar la foto de referencia/)
  assert.match(helpSource, /observación técnica obligatoria/)
})
