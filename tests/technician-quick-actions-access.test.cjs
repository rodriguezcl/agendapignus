const test = require('node:test')
const assert = require('node:assert/strict')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const { PermissionsProvider, TechnicianPortal } = require('./helpers/load-app.cjs')(['PermissionsProvider', 'TechnicianPortal'])
const { visibleStateForUser, visibleTechnicianStateForUser } = require('../api/_lib/core.cjs')
const { startTechnicianServiceRecord } = require('../api/_lib/technician-service-start.cjs')
const { startServiceEarly } = require('../api/_lib/service-advance.cjs')
const user = { id: 'tech', name: 'Técnico', roleCode: 'technician' }
const granular = { ...user, permissions: { __catalogV2: true, 'technical.view': true, 'technical.history': true, 'technical.start': true, 'records.read': true, 'records.contact': true, 'scope.services.read.assigned': true, 'scope.services.write.assigned': true } }
const visit = { id: 'v', date: '2020-01-02', time: '11:00', status: 'Pendiente', client: 'PIG-01 Prueba', service: 'Cambio de domicilio', serviceId: 'address-change',
  technicianIds: ['tech', 'other'], address: 'Calle origen 456', newAddress: 'Calle destino 123', phone: '3510000000',
  visitLocation: { address: 'Calle origen 456', coordinates: [-32, -64] }, subscriber: { contactPhone: '3510000000' }, detail: 'Revisar equipo' }
const started = startTechnicianServiceRecord(visit, { id: 'other' }, '2020-01-02T15:00:00Z')
const early = startServiceEarly(visit, user, '2020-01-02T13:00:00Z')
const render = (history, actor = user) => renderToStaticMarkup(React.createElement(PermissionsProvider, { user: actor },
  React.createElement(TechnicianPortal, { user: actor, history, setHistory() {}, logout() {} })))
const privateData = /Calle origen|Calle destino|3510000000|maps\/|tel:|<iframe|Cómo llegar|Llamar|visitLocation/
const state = { history: [visit], roles: [], employees: [], vehicles: [], customers: [], services: [], agenda: { teams: [], weekly: {} } }

test('la hora cumplida no habilita datos del domicilio ni accesos rápidos antes de salir', () => {
  const html = render([visit])
  assert.doesNotMatch(html, privateData)
  assert.match(html, /Iniciar servicio/)
  assert.match(html, /Revisar equipo/)
  assert.doesNotMatch(html, /Marcar completado/)
  assert.match(html, /Otras acciones.*Solicitar reprogramación.*Informar cancelación/s)
})

test('el inicio normal de un compañero o el adelanto confirmado habilitan el contacto y el cierre', () => {
  for (const record of [started, early]) {
    const html = render([record])
    for (const expected of [/Calle origen/, /Calle destino/, /tel:3510000000/, /Cómo llegar/, /Marcar completado/, /<iframe/]) assert.match(html, expected)
    assert.doesNotMatch(html, /technician-start-service/)
  }
  assert.doesNotMatch(render([started], { ...granular, permissions: { ...granular.permissions, 'records.contact': false } }), privateData)
})

test('el servicio siguiente queda bloqueado incluso si otro integrante lo inició', () => {
  const html = render([{ ...visit, id: 'first', time: '09:00' }, started])
  assert.doesNotMatch(html, privateData)
  assert.match(html, /Ver detalle/)
  assert.equal(html.match(/technician-start-service/g).length, 1)
})

test('la proyección técnica protege los campos y coordenadas sin alterar la ficha ni la vista administrativa', () => {
  for (const actor of [user, granular]) {
    for (const project of [visibleStateForUser, visibleTechnicianStateForUser]) {
      const hidden = project(state, actor).history[0]
      assert.doesNotMatch(JSON.stringify(hidden), privateData)
      assert.equal(hidden.detail, visit.detail)
      for (const record of [started, early, { ...visit, status: 'Completado' }]) {
        const visible = project({ ...state, history: [record] }, actor).history[0]
        assert.equal(visible.address, visit.address)
        assert.equal(visible.phone, visit.phone)
      }
    }
  }
  assert.equal(visibleStateForUser(state, { roleCode: 'administrator', id: 'a' }).history[0].phone, '3510000000')
  assert.equal(visit.visitLocation.coordinates.length, 2)
})

test('una visita pendiente protege la misma cuenta en Historial, CCTV y Tickets sin bloquear una jornada ya iniciada', () => {
  const { pendingContactFilter } = require('../api/_lib/granular-read-policy.cjs')
  const { presentCctvCustomer } = require('../api/_lib/cctv-access.cjs')
  const { snapshot, present } = require('../api/_lib/tickets.cjs')
  const customer = { customerId: 'c1', account: 'PIG-01', name: 'Prueba', phone: visit.phone, address: visit.address }
  const old = { ...visit, id: 'previous', customerId: 'c1', status: 'Completado' }
  const current = { ...state, customers: [customer], history: [old, visit] }
  const blocked = pendingContactFilter(user, current)
  const ticket = { number: '1', customerSnapshot: snapshot(customer), title: 'Revisión' }
  assert.equal(blocked(customer), true)
  assert.equal(blocked({ customerId: 'other' }), false)
  assert.equal(pendingContactFilter({roleCode: 'administrator'}, current)(customer), false)
  assert.doesNotMatch(JSON.stringify(presentCctvCustomer(customer, user, blocked(customer))), privateData)
  assert.doesNotMatch(JSON.stringify(present(ticket, user, [], [], true, null, blocked(ticket.customerSnapshot))), privateData)
  assert.equal(visibleTechnicianStateForUser(current, user).history[0].address, undefined)
  assert.equal(ticket.customerSnapshot.phone, visit.phone)
  const active = { ...current, history: [old, started, { ...visit, id: 'next' }] }
  assert.equal(pendingContactFilter(user, active)(customer), false)
  assert.equal(visibleTechnicianStateForUser(active, user).history[1].address, visit.address)
  assert.equal(visibleTechnicianStateForUser(active, user).history[2].address, undefined)
})

test('la primera carga y la actualización protegen los antecedentes aunque el servicio anterior tenga inicio registrado', () => {
  const old = { ...started, id: 'previous', date: '2020-01-01', status: 'Completado', technicalStatus: 'Completado' }
  const unrelated = { ...old, id: 'different', client: 'PIG-02 Otro', clientAccount: 'PIG-02' }
  const current = { ...visit, clientAccount: 'pig-01' }
  for (const actor of [user, granular]) {
    for (const project of [visibleStateForUser, visibleTechnicianStateForUser]) {
      const read = pending => project({ ...state, history: [old, unrelated, pending] }, actor).history
      const [hidden, other] = read(current)
      assert.equal(hidden.contactPendingStart, true)
      assert.doesNotMatch(JSON.stringify(hidden), privateData)
      assert.equal(hidden.detail, old.detail)
      assert.equal(other.address, unrelated.address)
      assert.equal(other.phone, unrelated.phone)
      for (const next of [started, early, { ...current, technicianIds: ['other'] }]) {
        const [restored] = read(next)
        assert.equal(restored.address, old.address)
        assert.equal(restored.phone, old.phone)
        assert.equal(restored.contactPendingStart, undefined)
      }
    }
  }
  assert.equal(visibleStateForUser({ ...state, history: [old, current] }, { roleCode: 'administrator', id: 'a' }).history[0].phone, old.phone)
  assert.equal(old.address, visit.address)
  assert.equal(old.contactPendingStart, undefined)
})

test('una respuesta anterior sin protección tampoco permite buscar el contacto en el historial móvil', async () => {
  const { completedTechnicianHistory, filterTechnicianHistory } = await import('../src/domain/technicians/technician-history.mjs')
  const old = { ...started, id: 'old', client: 'Cliente anterior', customerId: 'c1', status: 'Completado' }
  const pending = { ...visit, customerId: 'c1' }
  const visible = completedTechnicianHistory([old, pending], user)
  assert.equal(visible[0].contactPendingStart, true)
  assert.equal(filterTechnicianHistory(visible, visit.address).length, 0)
  assert.equal(filterTechnicianHistory(visible, visit.phone).length, 0)
  assert.equal(filterTechnicianHistory(visible, 'anterior').length, 1)
  assert.equal(completedTechnicianHistory(visible, user)[0].contactPendingStart, true)
  assert.equal(completedTechnicianHistory([old, { ...started, customerId: 'c1' }], user)[0], old)
  assert.equal(completedTechnicianHistory([old, pending], { ...user, roleCode: 'administrator' })[0], old)
})

test('un control vencido o una visita de otro día no permiten iniciar la salida', () => {
  const future = new Date(Date.now() + 86400000).toLocaleDateString('sv-SE', {timeZone:'America/Argentina/Buenos_Aires'})
  const control = {id: 'control', date: visit.date, time: '08:30', vehicleControl: true, technicianIds: [user.id]}
  for (const records of [[{ ...visit, date: future }], [control, visit]]) {
    const markup = render(records)
    assert.doesNotMatch(markup, /technician-start-service/)
    assert.doesNotMatch(markup, privateData)
  }
})
