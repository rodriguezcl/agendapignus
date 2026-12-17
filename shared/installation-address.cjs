const { isAlarmInstallationSale } = require('./installation-sale.cjs')

const clean = value => String(value ?? '').trim()
const key = value => clean(value).replace(/\s+/g, ' ').toLowerCase()
const usableAddress = value => Boolean(clean(value)) && !/^(?:[-–—.]+|sin (?:direcci[oó]n|domicilio|datos)|a confirmar|s\/d)\s*(?:,|$)/i.test(clean(value))
const digits = value => clean(value).replace(/\D/g, '')
const usablePhone = value => /[1-9]/.test(clean(value))
const accountOf = record => clean(record.clientAccount || record.account || clean(record.client).split(/\s/)[0]).toUpperCase()

function linkedPig(record) {
  if (record.subscriberReservation) return null
  const account = accountOf(record)
  const id = clean(record.customerId)
  if (/^PIG-\d+$/.test(account)) return { id, account }
  if (!id || record.clientAccount || record.account || !record.reservationOriginal) return null
  return { id, account: '' }
}

function customerLookup(customers = []) {
  let byId, byAccount
  const add = (map, id, customer) => {
    if (id) map.set(id, map.has(id) ? null : customer)
  }
  return lookup => {
    if (!byId) {
      byId = new Map()
      byAccount = new Map()
      for (const customer of typeof customers === 'function' ? customers() : customers) {
        add(byId, clean(customer.customerId), customer)
        add(byAccount, clean(customer.account).toUpperCase(), customer)
      }
    }
    const customer = lookup.id ? byId.get(lookup.id) : byAccount.get(lookup.account)
    const account = clean(customer?.account).toUpperCase()
    return /^PIG-\d+$/.test(account) && (!lookup.account || lookup.account === account) ? customer : null
  }
}

const provisionalAddress = record => !usableAddress(record.address) || key(record.address) === key(record.reservationOriginal?.address)

// Resolve each field independently. Historical service phones take precedence
// over today's customer data, even when the original reservation had the same number.
function createContactResolver(customers) {
  const find = customerLookup(customers)
  return record => {
    if (record.subscriberReservation) return record
    let address = usableAddress(record.installationAddressAtCompletion) ? record.installationAddressAtCompletion : record.address
    let phone = usablePhone(record.installationPhoneAtCompletion) ? record.installationPhoneAtCompletion : record.phone
    const needsAddress = !usableAddress(record.installationAddressAtCompletion) && provisionalAddress(record)
    const lookup = (needsAddress || !usablePhone(phone)) && linkedPig(record)
    if (lookup) {
      const customer = find(lookup)
      if (needsAddress) address = usableAddress(customer?.address) ? clean(customer.address) : ''
      if (!usablePhone(phone) && usablePhone(customer?.phone)) phone = clean(customer.phone)
    }
    if (address === record.address && phone === record.phone) return record
    return { ...record, address, phone }
  }
}

// Only the server can set these fields, on completion or a subsequent PIG link.
// Never copy a client-supplied snapshot or overwrite the original reservation.
function completionContacts({ customers, services } = {}) {
  const find = customerLookup(customers)
  return (record, previous) => {
    const completed = record.status === 'Completado' && !record.subscriberReservation
    const closing = completed && (previous?.status !== 'Completado' || previous.subscriberReservation)
    let address = completed && !closing ? previous?.installationAddressAtCompletion : undefined
    let phone = completed && !closing ? previous?.installationPhoneAtCompletion : undefined
    const lookup = closing && linkedPig(record)
    if (lookup && isAlarmInstallationSale(record, services)) {
      const needsAddress = provisionalAddress(record)
      const needsPhone = !usablePhone(record.phone) || digits(record.phone) === digits(record.reservationOriginal?.phone)
      const customer = (needsAddress || needsPhone) && find(lookup)
      if (needsAddress && usableAddress(customer?.address)) address = clean(customer.address)
      if (needsPhone && usablePhone(customer?.phone)) phone = clean(customer.phone)
      else if (usablePhone(record.phone)) phone = clean(record.phone)
    }
    if (address === record.installationAddressAtCompletion && phone === record.installationPhoneAtCompletion) return record
    const next = { ...record }
    if (address) next.installationAddressAtCompletion = address
    else delete next.installationAddressAtCompletion
    if (phone) next.installationPhoneAtCompletion = phone
    else delete next.installationPhoneAtCompletion
    return next
  }
}

module.exports = { createContactResolver, completionContacts }
