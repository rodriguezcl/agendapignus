const { assertCctvAccess, canEditCctvContact, cctvContactPhone } = require('./cctv-access.cjs')
const { applyCctvRequirement } = require('./cctv-requirement.cjs')

const contactLimits = { phone: 80, email: 254, contactName: 160 }
const fail = (message, statusCode) => { throw Object.assign(new Error(message), { statusCode }) }

function applyCctvAccountEdit(state, input, user) {
  if (input?.action !== 'saveContact') {
    const result = applyCctvRequirement(state, input, user)
    const auditFields = customer => ({
      cctvRequirement: customer.cctvRequirement || '', cctvRequirementDetail: customer.cctvRequirementDetail || ''
    })
    return { ...result, auditFields, auditAction: 'Actualizó el requerimiento de CCTV' }
  }

  const before = assertCctvAccess(user, state, input.customerId, { write: true })
  if (!canEditCctvContact(user)) fail('No tenés permiso para editar los datos de contacto de CCTV.', 403)
  const { contact, expectedContact } = input
  if (!contact || typeof contact !== 'object' || Array.isArray(contact) ||
    !expectedContact || typeof expectedContact !== 'object' || Array.isArray(expectedContact)) {
    fail('Indicá los datos de contacto que querés actualizar.', 400)
  }
  const keys = Object.keys(contact)
  if (!keys.length || keys.some(key => !Object.hasOwn(contactLimits, key) || typeof contact[key] !== 'string' ||
    !Object.hasOwn(expectedContact, key) || typeof expectedContact[key] !== 'string')) {
    fail('Seleccioná campos de contacto válidos.', 400)
  }
  const updates = Object.fromEntries(keys.map(key => [key, contact[key].trim()]))
  if (keys.some(key => updates[key].length > contactLimits[key]) ||
    updates.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updates.email)) {
    fail('Revisá el correo electrónico y la longitud de los datos ingresados.', 400)
  }
  const current = key => key === 'phone' ? cctvContactPhone(before) : before[key] || ''
  if (keys.some(key => current(key) !== updates[key] && current(key) !== expectedContact[key])) {
    fail('Los datos de contacto cambiaron desde otra sesión. Actualizá la ficha antes de guardar.', 409)
  }
  const changed = keys.filter(key => (before[key] || '') !== updates[key])
  const removeLegacyPhone = Object.hasOwn(updates, 'phone') && Object.hasOwn(before, 'contactPhone')
  if (removeLegacyPhone) changed.push('contactPhone')
  const auditFields = customer => Object.fromEntries(changed.map(key => [key, customer[key] || '']))
  const auditAction = 'Actualizó los datos de contacto desde CCTV'
  if (!changed.length) return { before, after: before, state, auditFields, auditAction }
  const after = { ...before, ...updates }
  if (removeLegacyPhone) delete after.contactPhone
  return { before, after, state: { ...state, customers: state.customers.map(item => item === before ? after : item) }, auditFields, auditAction }
}

module.exports = { applyCctvAccountEdit }
