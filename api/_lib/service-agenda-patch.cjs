const { isDeepStrictEqual } = require('node:util')

// Only merge complete days. Changed settings, date switches and deleted keys
// require the general replacement path (a JSONB merge would retain old keys).
function serviceAgendaPatch(before, after) {
  const record = x => x && typeof x === 'object' && !Array.isArray(x)
  if (!record(before?.weekly) || !record(after?.weekly) || before === after) return null
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const key of keys) {
    if (key === 'weekly' || key === 'teams') continue
    if (Object.hasOwn(before, key) !== Object.hasOwn(after, key) || !isDeepStrictEqual(before[key], after[key])) return null
  }
  if (Object.keys(before.weekly).some(day => !Object.hasOwn(after.weekly, day))) return null
  const days = Object.keys(after.weekly).filter(day => !isDeepStrictEqual(before.weekly[day], after.weekly[day]))
  if (!days.length || days.some(day => !/^\d{4}-\d{2}-\d{2}$/.test(day) || !record(after.weekly[day]))) return null
  const mirrored = !isDeepStrictEqual(before.teams, after.teams)
  if (mirrored && (!days.includes(after.date) || !Array.isArray(after.teams))) return null
  const snapshot = agenda => ({
    ...(days.includes(agenda.date) ? { date: agenda.date, teams: agenda.teams } : {}),
    weekly: Object.fromEntries(days.filter(day => Object.hasOwn(agenda.weekly, day)).map(day => [day, agenda.weekly[day]]))
  })
  const snapshots = [snapshot(before), snapshot(after)]
  return { snapshots, weekly: snapshots[1].weekly, mirror: mirrored ? { teams: after.teams } : {} }
}

module.exports = { serviceAgendaPatch }
