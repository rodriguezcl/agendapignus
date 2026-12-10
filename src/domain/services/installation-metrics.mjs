import { normalizeServiceName } from '../shared/normalization.mjs'
import { serviceTypesFor } from './multi-service.mjs'
import installationSale from '../../../shared/installation-sale.cjs'

function matchesInstallation(type, services) {
  const configured = services.find(service => type.id != null && String(service.id) === String(type.id))
    || services.find(service => normalizeServiceName(service.name) === normalizeServiceName(type.name))
  const name = normalizeServiceName(configured?.name || type.name)
  if (/^reinstalacion\b/.test(name)) return false
  return configured?.category === 'installation' || /^instalacion\b/.test(name)
}

export const isInstallationRecord = (record, services = []) =>
  serviceTypesFor(record).some(type => matchesInstallation(type, services))

export const isAlarmInstallationRecord = (record, services = []) =>
  !record.subscriberReservation && installationSale.isAlarmInstallationSale(record, services)
