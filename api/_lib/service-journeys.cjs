const { workingEnd, workdayForDate } = require('./workday.cjs')
const ADVANCE = 'Avance registrado'
function activeJourneyIndexes(record, history = []) {
  if (!record?.serviceJourney) return []
  const cancelled = new Set(history.filter(item => item.serviceJourney?.id === record.serviceJourney.id && (item.status === 'Cancelado' || item.technicalStatus === 'Cancelado')).map(item => item.serviceJourney.index))
  return Array.from({ length: record.serviceJourney.total }, (_, index) => index + 1).filter(index => !cancelled.has(index))
}
const isIntermediate = (record, history = []) => activeJourneyIndexes(record, history).some(index => index > record.serviceJourney.index)
const completedVisit = record => [ADVANCE, 'Completado'].includes(record?.status)

function assertJourneyReport(record, type, history = []) {
  if (type === ADVANCE && !isIntermediate(record, history)) throw new Error('Registrar avance corresponde únicamente a una jornada intermedia.')
  if (type === 'Completado' && isIntermediate(record, history)) throw new Error('Esta es una jornada intermedia. Registrá el avance; el servicio se completa en la última jornada vigente.')
  if (record?.serviceJourney && [ADVANCE, 'Completado'].includes(type)) {
    const earlier = history.filter(item => item.serviceJourney?.id === record.serviceJourney.id && item.serviceJourney.index < record.serviceJourney.index)
    if (earlier.some(item => !completedVisit(item) && item.status !== 'Cancelado' && item.technicalStatus !== 'Cancelado')) throw new Error('Hay jornadas anteriores sin informar. Administración debe revisarlas antes de cerrar esta jornada.')
  }
}

function validateServiceJourneys(state, previous = null, regroupedIds = new Set()) {
  const history = state?.history || [], old = new Map((previous?.history || []).map(record => [String(record.id), record]))
  const groups = new Map()
  for (const record of history) {
    const journey = record.serviceJourney, prior = old.get(String(record.id))
    const regrouped = prior && regroupedIds.has(String(record.id))
    if (!regrouped && previous && journey?.historicalTerms !== prior?.serviceJourney?.historicalTerms) throw new Error('La vinculación histórica se gestiona desde Historial.')
    if (!regrouped && prior?.serviceJourney && ['id', 'index', 'total'].some(key => prior.serviceJourney[key] !== journey?.[key])) throw new Error('La identidad de las jornadas no puede modificarse desde una edición individual.')
    if (!journey) {
      if (record.status === ADVANCE) throw new Error('Un servicio de una jornada no admite registrar avance.')
      continue
    }
    if (!journey.id || typeof journey.id !== 'string' || !Number.isInteger(journey.index) || !Number.isInteger(journey.total) || journey.total < 2 || journey.total > 20 || journey.index < 1 || journey.index > journey.total) throw new Error('La identificación de las jornadas no es válida.')
    if (record.vehicleControl || String(record.service || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim() === 'reunion mensual') throw new Error('Este tipo de servicio no admite varias jornadas.')
    const group = groups.get(journey.id) || []
    group.push(record); groups.set(journey.id, group)
    if (!regrouped && !prior?.serviceJourney && prior && (prior.startedAt || prior.technicalStatus || prior.status !== 'Pendiente')) throw new Error('No se puede convertir un servicio que ya tiene gestión en varias jornadas.')
    if ((!regrouped && !prior?.serviceJourney) || record.date !== prior?.date || record.time !== prior?.time || record.estimatedMinutes !== prior?.estimatedMinutes) {
      const date = new Date(`${record.date}T12:00:00Z`)
      const time = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(record.time || '')
      const weekday = date.getUTCDay()
      const hours = workdayForDate(record.date, state.agenda?.weekly, record.teamId)
      const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3))
      const end = hours ? minutes(hours.end) : 0
      const start = time ? Number(time[1]) * 60 + Number(time[2]) : NaN
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== record.date || !weekday || !Number.isFinite(start) || start < (hours ? minutes(hours.start) : 480) || workingEnd(start, Number(record.estimatedMinutes), workdayForDate(record.date, state.agenda?.weekly, record.teamId)) > end) throw new Error('La jornada está fuera de los días u horarios habilitados.')
      if (state.agenda?.weekly?._holidayOverrides?.[record.date]?.status === 'closed') throw new Error('No se puede reservar una jornada en un feriado cerrado.')
    }
    // A later cancellation must not invalidate an advance already reported.
    if (!(record.status === ADVANCE && prior?.status === ADVANCE)) assertJourneyReport(record, record.status, history)
  }
  for (const [id, group] of groups) {
    group.sort((a, b) => a.serviceJourney.index - b.serviceJourney.index)
    if (group.length !== group[0].serviceJourney.total || group.some((record, index) => record.serviceJourney.index !== index + 1 || record.serviceJourney.total !== group.length)) throw new Error('Deben guardarse todas las jornadas del servicio juntas.')
    if (String(group[0].id) !== id) throw new Error('La primera jornada debe identificar el servicio original.')
    group.forEach((record, index) => {
      if (record.customerId !== group[0].customerId || String(record.serviceId) !== String(group[0].serviceId)) throw new Error('Las jornadas deben pertenecer al mismo cliente y tipo de servicio.')
      if (index && record.date <= group[index - 1].date) throw new Error('Cada jornada debe tener una fecha posterior a la anterior.')
    })
  }
  for (const record of previous?.history || []) if (record.serviceJourney && !history.some(item => String(item.id) === String(record.id))) throw new Error('No se puede eliminar una jornada vinculada. Cancelala para conservar el historial del servicio.')
}

// Active indexes are response metadata, derived from canonical cancellations.
// Never store a client projection as the source of truth for later visits.
function stripJourneyProjection(value) {
  if (Array.isArray(value)) return value.map(stripJourneyProjection)
  if (!value || typeof value !== 'object') return value
  const copy = { ...value }
  delete copy.journeyActiveIndexes
  for (const key of Object.keys(copy)) {
    if (copy[key] && typeof copy[key] === 'object') copy[key] = stripJourneyProjection(copy[key])
  }
  return copy
}

module.exports = { ADVANCE, activeJourneyIndexes, isIntermediate, assertJourneyReport, validateServiceJourneys, stripJourneyProjection }
