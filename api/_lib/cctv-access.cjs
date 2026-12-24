const policy = require('./permission-catalog.cjs')
const read = require('./granular-read-policy.cjs')
const sameId = (a, b) => a != null && b != null && String(a) === String(b)
const fail = (message, statusCode = 403) => { throw Object.assign(new Error(message), { statusCode }) }
function activeActor(user, state) {
  if (user?.id == null || user.status === 'Inactivo') return false
  const employee = (state.employees || []).find(item => sameId(item.id, user.id))
  return !employee || employee.status === 'Activo'
}
function customerAllowed(user, state, customer) {
  if (!customer || customer.cctvService !== true || !activeActor(user, state) || !policy.can(user, 'cctv.view')) return false
  if (!read.customerReadable(customer, user, state)) return false
  if (policy.roleCode(user) !== 'technician') return true
  return (state.history || []).some(record => record.awaitingConfirmation !== true && (record.technicianIds || []).some(id => sameId(id, user.id)) &&
    read.customerForRecord(record, state) === customer && read.serviceReadable(record, user, state))
}
function listCctvCustomers(user, state = {}) {
  if (!activeActor(user, state) || !policy.can(user, 'cctv.view')) fail('No tenés permiso para consultar Servicios de CCTV.')
  return (state.customers || []).filter(customer => customerAllowed(user, state, customer))
}
function assertCctvAccess(user, state = {}, customerId, { write = false, download = false } = {}) {
  const customer = (state.customers || []).find(item => sameId(item.customerId, customerId))
  if (!customerAllowed(user, state, customer)) fail('La cuenta no está disponible para consultar Servicios de CCTV.', 404)
  if (write && (policy.roleCode(user) === 'technician' || !policy.can(user, 'cctv.edit'))) fail('No tenés permiso para modificar la ficha de CCTV.')
  if (download && !policy.can(user, 'cctv.download')) fail('No tenés permiso para descargar documentos de CCTV.')
  return customer
}
function cctvCapabilities(user) {
  return { edit: policy.roleCode(user) !== 'technician' && policy.can(user, 'cctv.edit'), download: policy.can(user, 'cctv.download'), editContact: canEditCctvContact(user) }
}
function canEditCctvContact(user) {
  return ['administrator', 'supervisor'].includes(policy.roleCode(user)) && policy.can(user, 'cctv.edit') && policy.can(user, 'records.contact')
}
function cctvContactPhone(customer) {
  const phone = typeof customer.phone === 'string' ? customer.phone : ''
  if (phone.trim() && phone.trim() !== '-') return phone
  const previous = typeof customer.contactPhone === 'string' ? customer.contactPhone : ''
  return previous.trim() && previous.trim() !== '-' ? previous : phone
}
function presentCctvCustomer(customer, user, hideContact = false) {
  const result = { customerId: customer.customerId, account: customer.account, name: customer.name, cctvService: true, cctvRequirement: customer.cctvRequirement || '', type: customer.type || '', kind: customer.kind || '' }
  if (hideContact) return require('./technician-contact.cjs').account(result)
  if (result.cctvRequirement === 'Otro' && customer.cctvRequirementDetail) result.cctvRequirementDetail = customer.cctvRequirementDetail
  if (policy.can(user, 'records.contact')) {
    for (const key of ['address', 'street', 'locality', 'province', 'email', 'contact', 'contactName']) {
      if (typeof customer[key] === 'string') result[key] = customer[key]
    }
    const phone = cctvContactPhone(customer)
    if (phone || typeof customer.phone === 'string') result.phone = phone
  }
  return result
}
function assignedCctvCustomers(user, state, serviceIds) {
  if (!activeActor(user, state) || !policy.can(user, 'cctv.view')) fail('No tenés permiso para consultar Servicios de CCTV.')
  const requested = new Set(serviceIds)
  const matches = new Map()
  for (const record of state.history || []) {
    if (!requested.has(String(record.id)) || record.vehicleControl || record.awaitingConfirmation || record.subscriberReservation) continue
    if (!record.technicianIds?.some(id => sameId(id, user.id)) || !read.serviceReadable(record, user, state)) continue
    const customer = read.customerForRecord(record, state)
    if (customer?.cctvService === true && customer.customerId != null && read.customerReadable(customer, user, state)) {
      matches.set(String(record.id), String(customer.customerId))
    }
  }
  return matches
}
module.exports = { assertCctvAccess, listCctvCustomers, assignedCctvCustomers, cctvCapabilities, canEditCctvContact, cctvContactPhone, presentCctvCustomer }
