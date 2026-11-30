const { resolved } = require('./technician-agenda-gate.cjs')
const { isVehicleControl } = require('./vehicle-controls-pause.cjs')

const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Cordoba' })
const timeOf = record => String(record?.time || record?.scheduledTime || '').slice(0, 5)
const activeToday = (record, day) => record?.date === day && !record.awaitingConfirmation && !resolved(record)
const crew = record => new Set((record?.technicianIds || []).filter(id => id != null && id !== '').map(String))
const serviceTypes = record => (record.serviceTypes || []).map(type => String(type.id || type.name)).sort()

function changedReference(before, after, id, label) {
  if (before[id] && after[id]) return String(before[id]) !== String(after[id])
  return String(before[label] || '').trim() !== String(after[label] || '').trim()
}

function differentVisit(before, after) {
  return timeOf(before) !== timeOf(after)
    || Number(before.estimatedMinutes || 60) !== Number(after.estimatedMinutes || 60)
    || changedReference(before, after, 'teamId', 'team')
    || changedReference(before, after, 'customerId', 'client')
    || changedReference(before, after, 'serviceId', 'service')
    || String(before.address || '').trim() !== String(after.address || '').trim()
    || (before.serviceTypes?.length > 1 || after.serviceTypes?.length > 1)
      && JSON.stringify(serviceTypes(before)) !== JSON.stringify(serviceTypes(after))
}

function agendaChangesForAudit(entries) {
  const changes = new Map()
  for (const { id, at, entity, action, before, after } of entries) {
    if (entity !== 'Servicio / historial' || (!before?.date && !after?.date)) continue
    if (action === 'Informó estado técnico' || action === 'Adelantó e inició servicio') continue
    if (after?.vehicleControlSkippedDuringPause) continue
    // Finishing a visit (including a technical report or a multi-day advance)
    // is normal progress. Only an administrative withdrawal removes a duty.
    if (after && resolved(after) && !['Cancelado', 'Reprogramado'].includes(after.status)) continue
    const instant = Date.parse(at)
    if (!id || !Number.isFinite(instant)) continue
    const day = localDay.format(instant)
    const oldCrew = crew(activeToday(before, day) ? before : null)
    const newCrew = crew(activeToday(after, day) ? after : null)
    const edited = oldCrew.size && newCrew.size && differentVisit(before, after)
    for (const userId of new Set([...oldCrew, ...newCrew])) {
      const stayed = oldCrew.has(userId) && newCrew.has(userId)
      if (stayed && !edited) continue
      const kind = stayed ? 'changed' : newCrew.has(userId) ? 'added' : 'removed'
      changes.set(`${id}:${userId}`, {
        id, userId, day, at, kind,
        time: newCrew.has(userId) ? timeOf(after) : timeOf(before),
        previousTime: oldCrew.has(userId) ? timeOf(before) : '',
        ...(isVehicleControl(before) || isVehicleControl(after) ? { vehicleControl: true } : {})
      })
    }
  }
  return [...changes.values()]
}

module.exports = { agendaChangesForAudit }
