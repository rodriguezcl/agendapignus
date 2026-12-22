import { vehicleControlFriday } from '../../../domain/vehicles/vehicle-controls.mjs'

export function sameGeneratedVehicleControl(item, record, day = '') {
  if (!item?.vehicleControl || !record?.vehicleControl) return false
  const aliases = [item.id, item.historyId, item.taskId, item.sourceTaskId].filter(Boolean).map(String)
  if ([record.id, record.historyId, record.taskId, record.sourceTaskId].filter(Boolean).some(id => aliases.includes(String(id)))) return true
  return item.vehicleId != null && String(item.vehicleId) === String(record.vehicleId)
    && vehicleControlFriday({ ...item, date: item.date || day }) === vehicleControlFriday(record)
}

// A rescheduled control can match by alias on a different day, or by
// vehicle and original Friday. Keep all candidates, including duplicates.
export function indexGeneratedControls(records) {
  const byAlias = new Map(), byVehicle = new Map()
  const aliases = row => [row.id, row.historyId, row.taskId, row.sourceTaskId].filter(Boolean).map(String)
  const add = (map, key, row) => {
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(row)
  }
  for (const record of records) {
    if (!record?.vehicleControl) continue
    for (const key of new Set(aliases(record))) add(byAlias, key, record)
    const vehicle = String(record.vehicleId)
    if (!byVehicle.has(vehicle)) byVehicle.set(vehicle, new Map())
    add(byVehicle.get(vehicle), vehicleControlFriday(record), record)
  }
  return (item, day = '') => {
    if (!item?.vehicleControl) return []
    const matches = new Set()
    for (const key of aliases(item)) {
      for (const row of byAlias.get(key) || []) matches.add(row)
    }
    const vehicle = item.vehicleId != null && byVehicle.get(String(item.vehicleId))
    if (vehicle) {
      const friday = vehicleControlFriday({ ...item, date: item.date || day })
      for (const row of vehicle.get(friday) || []) matches.add(row)
    }
    return [...matches]
  }
}

const protectedControl = (record, fromDate, day = '') => (record.date || day) < fromDate
  || Boolean(record.startedAt || record.completedAt || record.technicalStatus || record.technicalReportedAt)
  || Boolean(record.status && record.status !== 'Pendiente')

// Generation may refresh a pending future control, never erase an old control
// or overwrite a report. Inspect both projections because older tasks can hold
// progress that has not yet been copied into their history row.
export function prepareVehicleControlGeneration(snapshot, generated, fromDate) {
  const history = snapshot.history || []
  const plans = [...Object.entries(snapshot.agenda?.weekly || {}).filter(([day]) => !day.startsWith('_'))]
  if (snapshot.agenda?.date) plans.push([snapshot.agenda.date, snapshot.agenda])
  const matches = indexGeneratedControls(generated)
  const blocked = new Set(), originals = new Map()
  for (const row of history) {
    for (const candidate of matches(row)) {
      if (!originals.has(candidate)) originals.set(candidate, row)
      if (protectedControl(row, fromDate)) blocked.add(candidate)
    }
  }
  for (const [day, plan] of plans) {
    for (const team of plan.teams || []) for (const task of team.tasks || []) {
      if (!task?.vehicleControl || !protectedControl(task, fromDate, day)) continue
      for (const candidate of matches(task, day)) blocked.add(candidate)
    }
  }
  const records = generated.flatMap(candidate => {
    if (protectedControl(candidate, fromDate) || blocked.has(candidate)) return []
    const original = originals.get(candidate)
    return [{
      ...original, ...candidate,
      id: original?.id || candidate.id,
      sourceTaskId: original?.sourceTaskId || original?.id || candidate.sourceTaskId
    }]
  })
  const updates = new Map(records.map(record => [String(record.id), record]))
  const existingIds = new Set(history.map(record => String(record.id)))
  return {
    records,
    history: [...history.map(record => updates.get(String(record.id)) || record), ...records.filter(record => !existingIds.has(String(record.id)))]
  }
}
