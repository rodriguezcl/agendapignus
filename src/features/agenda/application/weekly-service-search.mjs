export const normalizeWeeklyQuery = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

const searchText = task => normalizeWeeklyQuery([task.client, task.clientAccount, task.clientNameAtService].join(' '))

export function createWeeklyServiceSearch(weekly, getPlan, isTaskHidden) {
  let days
  const visibleEntries = new Map()
  return needle => {
    if (!needle) return []
    // Monthly templates only contribute empty slots. A client can match only
    // on a stored day, but its final card position comes from the visible plan.
    days ??= Object.keys(weekly || {}).filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day)).sort().map(day => ({
      day,
      texts: (weekly[day]?.teams || []).flatMap(team => (team.tasks || []).filter(task => task.client).map(searchText))
    }))
    const matches = []
    for (const { day, texts } of days) {
      if (!texts.some(text => text.includes(needle))) continue
      if (!visibleEntries.has(day)) {
        const entries = []
        const teams = getPlan(day).teams || []
        teams.forEach((team, teamIndex) => (team.tasks || []).forEach((task, taskIndex) => {
          if (task.client && !isTaskHidden(task, day)) entries.push({ day, teamIndex, taskIndex, key: `${day}/${teamIndex}/${taskIndex}`, text: searchText(task) })
        }))
        visibleEntries.set(day, entries)
      }
      for (const entry of visibleEntries.get(day)) if (entry.text.includes(needle)) matches.push(entry)
    }
    return matches
  }
}
