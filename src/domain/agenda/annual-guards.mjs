import planning from '../../../api/_lib/annual-guard-planning.cjs'
import guardEligibility from '../../../api/_lib/guard-eligibility.cjs'
import guardAssignmentPolicy from '../../../api/_lib/guard-assignment-policy.cjs'

export const {
  DEFAULT_2026_GUARD_ROTATION, firstSaturdayOfYear, annualGuardEntryFor, defaultAnnualGuardRotation,
  suggestedAnnualGuardRotation, annualGuardForDate, guardForDateWithDefaults
} = planning

export const nextSaturdayAfter = day => {
  const date = new Date(`${day}T12:00:00Z`)
  date.setUTCDate(date.getUTCDate() + ((6 - date.getUTCDay() + 7) % 7 || 7))
  return date.toISOString().slice(0, 10)
}

export const guardAssignmentRestriction = (technician, date, team) => {
  if (!guardAssignmentPolicy.isGuardTeam(date, team) || guardEligibility.guardEligibleOnDate(technician, date)) return ''
  const from = guardEligibility.guardEligibleFrom(technician)
  return `${technician.name} puede cubrir guardias desde el ${from.split('-').reverse().join('/')} (60 días desde su ingreso).`
}
