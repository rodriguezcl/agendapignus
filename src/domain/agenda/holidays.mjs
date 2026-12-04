import { applyHolidayOverrides } from '../../features/agenda/application/agenda-model.mjs'
export const holidayDecisionForDate = (weekly, date) => weekly?._holidayOverrides?.[date] || null

export function holidayForDate(records, date, weekly = {}) {
  const record = (records || []).find(item => item.date === date) || null
  const decision = holidayDecisionForDate(weekly, date)
  if (decision?.status !== 'working' && decision?.status !== 'closed' && !decision?.transferredFrom) return record
  return { ...record, date, name: decision.holidayName || record?.name || 'Feriado nacional' }
}

export const holidayIsBlocked = (holiday, decision) => decision?.status === 'closed' || Boolean(holiday) && decision?.status !== 'working'

export const holidayDecisionLabel = decision => decision?.status === 'working'
  ? 'Día laboral habilitado'
  : decision?.status === 'closed'
    ? 'Día no operativo'
    : 'Definición pendiente'

export function transferHoliday(state, { from, to, holiday, user, today, now = new Date().toISOString() }) {
  const valid = day => /^\d{4}-\d{2}-\d{2}$/.test(day || '') && !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day
  if (!valid(from) || !valid(to) || from === to || from < today || to < today) throw new Error('Elegí una fecha distinta, desde hoy en adelante.')
  if (!holiday || holiday.date !== from) throw new Error('No se encontró el feriado de origen.')
  const weekly = state.agenda?.weekly || {}, overrides = weekly._holidayOverrides || {}
  if (overrides[from]?.transferredTo) throw new Error('Este feriado ya fue trasladado. Abrí su nueva fecha.')
  if (overrides[to]?.transferredFrom || overrides[to]?.transferredTo) throw new Error('La fecha de destino ya participa en otro traslado.')
  const metadata = { holidayName: holiday.name, decidedAt: now, decidedById: user.id, decidedByName: user.name }
  return applyHolidayOverrides(state, { ...overrides,
    [from]: { ...metadata, status: 'working', transferredTo: to },
    [to]: { ...metadata, status: 'closed', transferredFrom: from }
  }, today).state
}
