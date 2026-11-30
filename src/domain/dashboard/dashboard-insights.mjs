import { serviceChargesMatchAmount, serviceTypesFor } from '../services/multi-service.mjs'
import { collectionNeedsReview, collectionVoided } from '../collections/collections.mjs'
import { createRecordReadFilter } from '../access/record-scope.mjs'
import { amountInCents } from './collection-chart-model.mjs'

const rounded = value => Math.round(value) || 0

function monthDate(month) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) return null
  const date = new Date(`${month}-01T12:00:00Z`)
  return Number.isFinite(date.getTime()) ? date : null
}

function validDateKey(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return false
  const date = new Date(`${value}T12:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function monthCalendar(month) {
  const first = monthDate(month)
  if (!first) return null
  const last = new Date(first)
  last.setUTCMonth(last.getUTCMonth() + 1)
  last.setUTCDate(0)
  const before = new Date(first)
  before.setUTCDate(0)
  let businessDays = 0
  const days = Array.from({ length: last.getUTCDate() }, (_, index) => {
    const day = index + 1
    const date = new Date(first)
    date.setUTCDate(day)
    const weekday = date.getUTCDay()
    if (weekday >= 1 && weekday <= 5) businessDays++
    return { day, date: `${month}-${String(day).padStart(2, '0')}`, businessDays }
  })
  return { days, businessDays, before: before.toISOString().slice(0, 10), previousMonth: before.toISOString().slice(0, 7) }
}

/** A shared zero baseline for signed counts; decreases never get clipped. */
export function netProjectionAxis(values = []) {
  const finite = values.filter(Number.isFinite)
  const lowest = Math.min(0, ...finite)
  const highest = Math.max(0, ...finite)
  if (lowest === highest) return { min: 0, max: 1, step: 1, ticks: [0, 1] }
  const roughStep = Math.max(1, (highest - lowest) / 4)
  const magnitude = 10 ** Math.floor(Math.log10(roughStep))
  const step = [1, 2, 5, 10].find(candidate => candidate * magnitude >= roughStep) * magnitude
  const min = Math.floor(lowest / step) * step || 0
  const max = Math.ceil(highest / step) * step || 0
  return { min, max, step, ticks: Array.from({ length: Math.round((max - min) / step) + 1 }, (_, index) => min + index * step) }
}

/**
 * Net completed alarm installations less equipment retirements, not a census
 * of active subscribers. The extrapolation retains the existing Monday-Friday
 * calendar (no holiday adjustment) and rounds the estimated closing count.
 * Dates are explicit local calendar keys; UTC is only used for calendar math.
 */
export function dashboardNetProjection(records = [], {
  month,
  today,
  isAlarmRecord = () => false,
  zoneOf = () => 'residencial',
  isRetirementRecord = () => false
} = {}) {
  const calendar = monthCalendar(month)
  const valid = Boolean(calendar && validDateKey(today))
  const currentMonth = valid ? today.slice(0, 7) : ''
  const period = !valid ? 'invalid' : month < currentMonth ? 'past' : month > currentMonth ? 'future' : 'current'
  const elapsedDays = period === 'past' ? calendar.days.length : period === 'current' ? Number(today.slice(8, 10)) : 0
  const elapsedBusinessDays = elapsedDays ? calendar.days[elapsedDays - 1].businessDays : 0
  const daily = new Map()
  let installations = 0
  let retirements = 0
  let previousNetGrowth = 0
  for (const record of records || []) {
    if (!valid || record?.status !== 'Completado' || !validDateKey(record.date)) continue
    const recordMonth = record.date.slice(0, 7)
    const previous = recordMonth === calendar.previousMonth
    const observed = elapsedDays > 0 && recordMonth === month && (period === 'past' || record.date <= today)
    if (!previous && !observed) continue
    const installation = Boolean(isAlarmRecord(record) && zoneOf(record) !== 'no-monitoreada')
    const retirement = Boolean(isRetirementRecord(record))
    const delta = Number(installation) - Number(retirement)
    if (previous) previousNetGrowth += delta
    if (observed) {
      installations += Number(installation)
      retirements += Number(retirement)
      daily.set(record.date, (daily.get(record.date) || 0) + delta)
    }
  }
  const netGrowth = installations - retirements
  const dailyAverage = elapsedBusinessDays ? netGrowth / elapsedBusinessDays : null
  const projectedNetGrowth = period === 'past'
    ? netGrowth
    : period === 'current' && dailyAverage !== null
      ? rounded(dailyAverage * calendar.businessDays)
      : null
  let accumulated = 0
  const actual = elapsedDays ? [
    { date: calendar.before, day: 0, value: 0 },
    ...calendar.days.slice(0, elapsedDays).map(day => {
      accumulated += daily.get(day.date) || 0
      return { date: day.date, day: day.day, value: accumulated }
    })
  ] : []
  const projected = period === 'current' && dailyAverage !== null && elapsedDays < calendar.days.length ? [
    { date: today, day: elapsedDays, value: netGrowth },
    ...calendar.days.slice(elapsedDays).map(day => ({ date: day.date, day: day.day, value: rounded(dailyAverage * day.businessDays) }))
  ] : []
  const comparison = period === 'past' ? netGrowth : period === 'current' ? projectedNetGrowth : null
  return {
    month,
    period,
    daysInMonth: calendar?.days.length || 0,
    businessDays: calendar?.businessDays || 0,
    elapsedBusinessDays,
    elapsedDays,
    installations,
    retirements,
    netGrowth,
    projectedNetGrowth,
    dailyAverage,
    previousMonth: calendar?.previousMonth || '',
    previousNetGrowth,
    variation: comparison !== null && previousNetGrowth ? rounded((comparison - previousNetGrowth) / Math.abs(previousNetGrowth) * 100) : null,
    actual,
    projected,
    axis: netProjectionAxis([...actual, ...projected].map(point => point.value)),
    hasData: installations > 0 || retirements > 0
  }
}

// Confirmations saved before the service split was preserved may still have it
// in the technical report. Use it only for the reported completed types when
// every recorded payment change confirms the same total.
function historicalCharges(record, owner, types) {
  const report = record.workCompletion
  const events = owner.collection?.events
  if (!Array.isArray(report?.originalCharges) || !Array.isArray(report.items) ||
      !Array.isArray(events) || !events.length || events.some(event =>
        !['confirm', 'correct', 'receipt'].includes(event?.action) ||
        Number(event.before?.amount) !== Number(owner.amount) || Number(event.after?.amount) !== Number(owner.amount))) return null
  const completedIds = new Set(report.items.filter(item => item?.status === 'completed').map(item => String(item.id)))
  if (completedIds.size !== types.length || types.some(type => !completedIds.has(String(type?.id)))) return null
  return report.originalCharges.filter(row => completedIds.has(String(row?.id)))
}

function addWorkBilling(record, owner, types, names, categories, readable) {
  const affected = [...new Set(names)].map(name => categories.get(name))
  if (!owner || !readable(record) || !readable(owner) || collectionNeedsReview(owner)) {
    for (const bucket of affected) bucket.missingAmountCount++
    return 0
  }
  const zero = collectionVoided(owner) || owner.paymentMethod === 'No aplica' || owner.vehicleControl ||
    /^0+(?:\.0+)?$/.test(String(owner.amount ?? '').trim())
  const cents = zero ? 0 : amountInCents(owner.amount)
  if (cents === null) {
    for (const bucket of affected) bucket.missingAmountCount++
    return 0
  }
  if (affected.length === 1 || cents === 0) {
    affected[0].billedCents += cents
  } else {
    const charges = owner.serviceCharges ?? historicalCharges(record, owner, types)
    if (!serviceChargesMatchAmount({ serviceTypes: types, serviceCharges: charges }, cents / 100)) {
      for (const bucket of affected) bucket.unallocatedCount++
      return cents
    }
    const byType = new Map(charges.map(row => [String(row.id), Math.round(Number(row.amount) * 100)]))
    types.forEach((type, index) => { categories.get(names[index]).billedCents += byType.get(String(type.id)) })
  }
  for (const bucket of affected) bucket.billedCount++
  return 0
}

/**
 * A completed work record may contain several service types. Donut shares
 * represent those service occurrences; workCount remains a separate total.
 * Uncategorized work still contributes one occurrence, avoiding a missing arc.
 * Revenue is the recorded value of that completed work, irrespective of when
 * it is collected. A multi-day service earns its shared price upon completion.
 */
export function buildWorkComposition(records = [], { includeBilling = false, history = records, user, customers = [] } = {}) {
  const categories = new Map()
  const owners = new Map(), closingVisits = new Map()
  const readable = includeBilling && createRecordReadFilter(user, customers)
  if (includeBilling) {
    for (const visit of history || []) {
      const group = visit?.serviceJourney
      if (!group?.id) continue
      if (String(visit.id) === String(group.id)) owners.set(group.id, visit)
      if (visit.status === 'Completado' && group.index > (closingVisits.get(group.id)?.serviceJourney.index ?? 0)) closingVisits.set(group.id, visit)
    }
  }
  let workCount = 0
  let serviceCount = 0
  let hasMultipleServices = false
  let unallocatedCents = 0
  for (const record of records || []) {
    if (record?.status !== 'Completado') continue
    workCount++
    const types = serviceTypesFor(record)
    const names = types.length ? types.map(type => String(type?.name || '').trim() || 'Sin especificar') : ['Sin especificar']
    if (names.length > 1) hasMultipleServices = true
    serviceCount += names.length
    for (const name of names) {
      if (!categories.has(name)) categories.set(name, { name, count: 0, billedCents: 0, billedCount: 0, missingAmountCount: 0, unallocatedCount: 0 })
      categories.get(name).count++
    }
    if (!includeBilling) continue
    const journeyId = record.serviceJourney?.id
    if (journeyId && closingVisits.get(journeyId)?.id !== record.id) continue
    const owner = journeyId ? owners.get(journeyId) : record
    unallocatedCents += addWorkBilling(record, owner, types, names, categories, readable)
  }
  const items = [...categories.values()].map(({ name, count, billedCents, billedCount, missingAmountCount, unallocatedCount }) => ({
    name, count, share: count / serviceCount, percentage: count / serviceCount * 100,
    ...(includeBilling && { billedAmount: billedCents / 100, billedCount, missingAmountCount, unallocatedCount })
  }))
    .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name, 'es'))
  return { workCount, serviceCount, items, hasMultipleServices, ...(includeBilling && { unallocatedAmount: unallocatedCents / 100 }) }
}
