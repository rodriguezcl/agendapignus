const { firstSaturday: firstSaturdayOfYear, guardForDate } = require('./annual-guard-rotation.cjs')
const { guardEligibleFrom, isCalendarDate, monthlyEligibleTechnicians } = require('./guard-eligibility.cjs')

const DEFAULT_2026_GUARD_ROTATION = [
  ['rodrigo', 'gonzalez'],
  ['pascual', 'gonzalez'],
  ['santos', 'diaz'],
  ['mariano', 'diaz', 'tillard'],
  ['leonardo', 'rivadero']
]

const normalize = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim()
const annualGuardEntryFor = technician => {
  const eligibleFrom = guardEligibleFrom(technician)
  return { technicianId: technician.id, name: technician.name, ...(eligibleFrom ? { guardEligibleFrom: eligibleFrom } : {}) }
}

const defaultAnnualGuardRotation = technicians => {
  const remaining = monthlyEligibleTechnicians(technicians)
  const preferred = DEFAULT_2026_GUARD_ROTATION.map(tokens => {
    const index = remaining.findIndex(technician => tokens.every(token => normalize(technician.name).includes(token)))
    return index < 0 ? null : remaining.splice(index, 1)[0]
  }).filter(Boolean)
  return [...preferred, ...remaining].map(annualGuardEntryFor)
}

// Most recent configuration provides the order for a new year, while
// preserving an explicitly configured rotation, including an empty one.
const suggestedAnnualGuardRotation = (year, weekly = {}, technicians = []) => {
  const configurations = weekly._annualGuards || {}
  if (Object.hasOwn(configurations, String(year))) return structuredClone(configurations[year]?.rotation || [])
  const previousYear = Object.keys(configurations).filter(value => /^\d{4}$/.test(value) && value < String(year)).sort().at(-1)
  const previous = configurations[previousYear]?.rotation || []
  const eligible = monthlyEligibleTechnicians(technicians)
  const selected = []
  const used = new Set()
  for (const entry of previous) {
    const technician = eligible.find(item => entry.technicianId != null
      ? String(item.id) === String(entry.technicianId)
      : normalize(item.name) === normalize(entry.name))
    if (!technician || used.has(String(technician.id))) continue
    selected.push(annualGuardEntryFor(technician))
    used.add(String(technician.id))
  }
  return [...selected, ...defaultAnnualGuardRotation(eligible).filter(entry => !used.has(String(entry.technicianId)))]
}

const annualGuardForDate = (date, weekly = {}) => guardForDate(date, weekly?._annualGuards?.[String(date).slice(0, 4)])

function guardForDateWithDefaults(date, weekly, activeTechs, today = new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Argentina/Buenos_Aires' })) {
  if (!isCalendarDate(date)) return null
  const year = date.slice(0, 4)
  if (Object.hasOwn(weekly?._annualGuards || {}, year)) {
    const scheduled = annualGuardForDate(date, weekly)
    if (!scheduled || date < today) return scheduled
    // Old rotations can still include collaborators enabled only for manual work.
    // Resolve just their shifts, keeping the other dates and the stored versions intact.
    const eligible = new Set(monthlyEligibleTechnicians(activeTechs))
    const manualOnly = (activeTechs || []).filter(person => !eligible.has(person) && (person.roleCode || person.role))
    const excluded = entry => manualOnly.some(person => entry.technicianId != null
      ? String(entry.technicianId) === String(person.id)
      : normalize(entry.name) === normalize(person.name))
    if (!excluded(scheduled)) return scheduled
    const config = weekly._annualGuards[year]
    const filtered = version => ({ ...version, rotation: (version.rotation || []).filter(entry => entry && !excluded(entry)) })
    return guardForDate(date, { ...filtered(config), previousRotations: (config.previousRotations || []).map(filtered) })
  }
  let rotation
  if (date < today) {
    if (year !== '2026') return null
    const historical = DEFAULT_2026_GUARD_ROTATION.map(tokens => activeTechs.find(tech => tokens.every(token => normalize(tech.name).includes(token))))
    if (!historical.every(Boolean)) return null
    rotation = historical.map(tech => ({ technicianId: tech.id, name: tech.name }))
  } else {
    rotation = suggestedAnnualGuardRotation(year, weekly, activeTechs)
  }
  return guardForDate(date, { startDate: firstSaturdayOfYear(year), rotation })
}

module.exports = {
  DEFAULT_2026_GUARD_ROTATION, firstSaturdayOfYear, annualGuardEntryFor, defaultAnnualGuardRotation,
  suggestedAnnualGuardRotation, annualGuardForDate, guardForDateWithDefaults
}
