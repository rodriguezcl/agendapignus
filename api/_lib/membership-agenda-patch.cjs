// The team editor shares unchanged days and settings with its base snapshot.
// If anything else changed, use the general persistence path.
function membershipAgendaPatch(before, after, day) {
  if (!day || !before?.weekly || !after?.weekly?.[day] || before === after) return null
  const unchangedExcept = (left, right, exceptions) => [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .every(key => exceptions.includes(key) || (Object.hasOwn(left, key) === Object.hasOwn(right, key) && left[key] === right[key]))
  if (!unchangedExcept(before, after, ['weekly', 'teams']) || !unchangedExcept(before.weekly, after.weekly, [day])) return null
  const dailyChanged = before.teams !== after.teams
  if (dailyChanged && (after.date !== day || !Array.isArray(after.teams))) return null
  return { weekly: { [day]: after.weekly[day] }, mirror: dailyChanged ? { teams: after.teams } : {} }
}

module.exports = { membershipAgendaPatch }
