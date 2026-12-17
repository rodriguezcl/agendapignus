const { isAlarmInstallationSale } = require('./installation-sale.cjs')

const clean = value => String(value ?? '').trim()
const key = value => clean(value).replace(/\s+/g, ' ').toLowerCase()
const usable = value => Boolean(clean(value)) && !/^(?:[-–—.]+|sin (?:direcci[oó]n|domicilio|datos)|a confirmar|s\/d)\s*(?:,|$)/i.test(clean(value))
const accountOf = record => clean(record.clientAccount || record.account || clean(record.client).split(/\s/)[0]).toUpperCase()

// Only recover an address when the service still contains the reservation or
// a placeholder. A real service address must survive later changes of domicile.
function recoveryKey(record) {
  if (record.subscriberReservation || usable(record.installationAddressAtCompletion)) return null
  if (usable(record.address) && key(record.address) !== key(record.reservationOriginal?.address)) return null
  const account = accountOf(record)
  const id = clean(record.customerId)
  if (!/^PIG-\d+$/.test(account)) {
    if (!id || record.clientAccount || !record.reservationOriginal) return null
    return { id, account: '' }
  }
  return { id, account }
}

function createAddressResolver(customers = []) {
  let byId, byAccount
  const add = (map, id, customer) => {
    if (id) map.set(id, map.has(id) ? null : customer)
  }
  return record => {
    if (record.subscriberReservation) return record
    if (usable(record.installationAddressAtCompletion)) return { ...record, address: record.installationAddressAtCompletion }
    const lookup = recoveryKey(record)
    if (!lookup) return record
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
    const matched = /^PIG-\d+$/.test(account) && (!lookup.account || lookup.account === account)
    return { ...record, address: matched && usable(customer.address) ? clean(customer.address) : '' }
  }
}

// Keep the original service and reservation intact, including linked visits.
// Only the server can set this value, on completion or a subsequent PIG link.
function completionAddresses({ customers, services } = {}) {
  const resolve = createAddressResolver(customers)
  return (record, previous) => {
    const completed = record.status === 'Completado' && !record.subscriberReservation
    const closing = completed && (previous?.status !== 'Completado' || previous.subscriberReservation)
    let address = completed && !closing ? previous?.installationAddressAtCompletion : undefined
    if (closing) {
      const { installationAddressAtCompletion: ignored, ...service } = record
      if (recoveryKey(service) && isAlarmInstallationSale(service, services)) address = resolve(service).address || undefined
    }
    if (address === record.installationAddressAtCompletion) return record
    const next = { ...record }
    if (address) next.installationAddressAtCompletion = address
    else delete next.installationAddressAtCompletion
    return next
  }
}

module.exports = { createAddressResolver, recoveryKey, completionAddresses }
