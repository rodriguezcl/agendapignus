import sale from '../../../shared/installation-sale.cjs'
import { serviceChargesMatchAmount, serviceTypesFor } from '../services/multi-service.mjs'
import { collectionNeedsReview, collectionVoided } from '../collections/collections.mjs'
import { amountInCents } from './collection-chart-model.mjs'

const localDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' })
const compareNames = (a, b) => a.localeCompare(b, 'es-AR', { sensitivity: 'base' })
const cancelled = record => record.status === 'Cancelado' || record.technicalStatus === 'Cancelado'
const completed = record => record.status === 'Completado' && !cancelled(record)

function installationLocation(record, owner, services) {
  if (!sale.isAlarmInstallationSale(record, services)) return 'No aplica'
  const zone = record.installationZone || owner?.installationZone
  if (zone === 'docta') return 'Docta'
  if (zone === 'nobu-town') return 'Nobu Town'
  if (zone === 'residencial' || zone === 'no-monitoreada') return 'Residencial'
  const address = `${record.address || owner?.address || ''} ${record.client || owner?.client || ''}`
  if (/docta/i.test(address)) return 'Docta'
  if (/nobu/i.test(address)) return 'Nobu Town'
  return 'Residencial'
}

function closingDate(record) {
  const timestamp = Date.parse(record.journeyClosedAt || record.completedAt)
  return Number.isFinite(timestamp) ? localDate.format(timestamp) : String(record.date || '')
}

function finalVisits(history) {
  const individual = []
  const journeys = new Map()
  for (const record of history) {
    const id = record.serviceJourney?.id
    if (!id) {
      if (completed(record)) individual.push(record)
      continue
    }
    if (!journeys.has(id)) journeys.set(id, [])
    journeys.get(id).push(record)
  }
  for (const visits of journeys.values()) {
    const active = visits.filter(visit => !cancelled(visit))
    const last = active.reduce((latest, visit) =>
      !latest || visit.serviceJourney.index > latest.serviceJourney.index ? visit : latest, null)
    if (!last || !completed(last)) continue
    const cancelledIndexes = new Set(visits.filter(cancelled).map(visit => visit.serviceJourney.index))
    const expected = last.journeyActiveIndexes ?? Array.from({ length: last.serviceJourney.total }, (_, index) => index + 1)
      .filter(index => !cancelledIndexes.has(index))
    if (expected.some(index => index > last.serviceJourney.index)) continue
    individual.push(last)
  }
  return individual
}

function addCount(counts, label) {
  counts.set(label, (counts.get(label) || 0) + 1)
}

const breakdown = counts => [...counts].sort(([a, totalA], [b, totalB]) => totalB - totalA || compareNames(a, b))

function installationBilling(owner, serviceTypes, installationTypes) {
  if (!owner || collectionNeedsReview(owner)) return null
  if (collectionVoided(owner) || owner.paymentMethod === 'No aplica') return 0
  const cents = amountInCents(owner.amount)
  if (cents === null || cents === 0 || serviceTypes.length === installationTypes.length) return cents
  if (!serviceChargesMatchAmount({ serviceTypes, serviceCharges: owner.serviceCharges }, cents / 100)) return null
  const ids = new Set(installationTypes.map(type => String(type.id)))
  return owner.serviceCharges.reduce((sum, charge) => ids.has(String(charge.id))
    ? sum + Math.round(Number(charge.amount) * 100) : sum, 0)
}

export function installationsByAgent(history, services, month, today, { includeBilling = false } = {}) {
  const catalog = new Map(services.map(type => [String(type.id), type.name]))
  const journeyOwners = new Map(history.filter(record => record.serviceJourney?.id != null &&
    String(record.id) === String(record.serviceJourney.id)).map(record => [String(record.id), record]))
  const rows = []
  for (const record of finalVisits(history)) {
    if (record.subscriberReservation || !sale.isInstallationSale(record, services)) continue
    const date = closingDate(record)
    if (!date.startsWith(month + '-') || date > today) continue
    const serviceTypes = serviceTypesFor(record)
    const installationTypes = serviceTypes.filter(type => sale.isInstallationSale({ serviceTypes: [type] }, services))
    const types = [...new Set(installationTypes.map(type => catalog.get(String(type.id)) || type.name))].sort(compareNames)
    const owner = record.serviceJourney?.id ? journeyOwners.get(String(record.serviceJourney.id)) : record
    const attribution = owner?.saleAgentId || owner?.saleAgentName ? owner : record
    const agentId = String(attribution.saleAgentId ?? '').trim()
    const agentName = String(attribution.saleAgentName || '').trim()
    const [, resource] = sale.saleReportColumns(owner?.saleResource ? owner : record)
    rows.push({
      id: record.id, date, types, location: installationLocation(record, owner, services), resource, client: record.client || 'Sin cliente',
      agentKey: agentId ? 'id:' + agentId : agentName ? 'name:' + agentName.toLocaleLowerCase('es-AR') : '',
      agentName,
      ...(includeBilling && { billedCents: installationBilling(owner, serviceTypes, installationTypes) })
    })
  }
  rows.sort((a, b) => b.date.localeCompare(a.date) || compareNames(a.client, b.client))
  const byAgent = new Map()
  for (const row of rows) {
    if (!byAgent.has(row.agentKey)) byAgent.set(row.agentKey, {
      id: row.agentKey, name: row.agentName || (row.agentKey ? 'Agente sin nombre' : 'Sin agente'),
      rows: [], types: new Map(), resources: new Map()
    })
    const agent = byAgent.get(row.agentKey)
    if (agent.name === 'Agente sin nombre' && row.agentName) agent.name = row.agentName
    agent.rows.push(row)
    for (const type of row.types) addCount(agent.types, type)
    addCount(agent.resources, row.resource)
  }
  const agents = [...byAgent.values()].sort((a, b) =>
    Number(!a.id) - Number(!b.id) || b.rows.length - a.rows.length || compareNames(a.name, b.name))
  return { total: rows.length, agents: agents.map(agent => ({
    ...agent, types: breakdown(agent.types), resources: breakdown(agent.resources),
    ...(includeBilling && {
      billedCents: agent.rows.reduce((sum, row) => sum + (row.billedCents ?? 0), 0),
      missingAmountCount: agent.rows.filter(row => row.billedCents === null).length
    })
  })) }
}
