// Read-only reconciliation. A display match never changes tickets or agenda data.
const policy = require('./permission-catalog.cjs')
const access = require('./granular-read-policy.cjs')
const email = value => String(value || '').trim().toLowerCase()
const groupKey = record => record.serviceJourney?.id ? `journey:${record.serviceJourney.id}` : `service:${record.id}`
const installation = record => [record.service, record.serviceType, ...(record.serviceTypes || []).map(s => s.name)].some(value => /(?:instalacion de alarmas?|cambio de titularidad)/.test(String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()))
function legacyItems(state, user, tickets, nativeRows = [], targetTicket = false) {
  if (!policy.can(user, 'forms.view') || !policy.can(user, 'registration.read') || !policy.can(user, 'records.contact')) return []
  const groups = new Map()
  const byService = new Map()
  const byEmail = new Map()
  for (const record of state.history || []) {
    if (!installation(record)) continue
    const key = groupKey(record)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(record)
    byService.set(String(record.id),key)
    // Include hidden visits when checking uniqueness, but count each journey once.
    const address = email(record.formEmail)
    if (record.form === 'Completo' && address) {
      if (!byEmail.has(address)) byEmail.set(address,new Map())
      const kinds = byEmail.get(address)
      if (!kinds.has(record.installationZone)) kinds.set(record.installationZone,new Set())
      kinds.get(record.installationZone).add(key)
    }
  }
  const accessible = record => access.serviceInReadScope(record, user, state) && (!access.customerForRecord(record, state) || access.customerReadable(access.customerForRecord(record, state), user, state))
  const rows = new Map()
  const nativeIds = new Set(nativeRows.map(row => row.id))
  const nativeServices = new Set(nativeRows.map(row => row.service_id))
  // Resolve uniqueness across all visits first. For a direct notification only
  // the one possible group needs contact lookup, authorization and formatting.
  let candidates = groups
  if (targetTicket) {
    const info = tickets[0]?.form
    if (!info) return []
    const address = email(info.email || (!info.multiple && info.candidates?.length === 1 ? info.candidates[0] : ''))
    const matches = !info.multiple && byEmail.get(address)?.get(info.kind)
    const key = info.serviceId ? byService.get(String(info.serviceId)) : matches?.size === 1 ? [...matches][0] : null
    candidates = key ? [[key, groups.get(key)]] : []
  }
  for (const [key, visits] of candidates) {
    if (!visits.some(r => r.form === 'Completo' && email(r.formEmail))) continue
    visits.sort((a,b) => String(a.date).localeCompare(String(b.date)) || String(a.time).localeCompare(String(b.time)))
    const record = visits.find(r => r.status !== 'Cancelado') || visits[0]
    // Do not leak other visits through a grouped record.
    if (!visits.every(accessible) || nativeIds.has(key) || visits.some(r => nativeServices.has(String(r.id)))) continue
    const customer = access.customerForRecord(record, state)
    rows.set(key, { id:`legacy:${key}`, source:'google', kind:record.installationZone || '', client:record.client || record.clientNameAtService || 'Instalación', account:customer?.account || record.account || '', serviceId:String(record.id), recordIds:visits.map(r => String(r.id)), date:record.date, time:record.time, email:record.formEmail || visits.find(r => r.formEmail)?.formEmail || '', status:visits.every(r => r.status === 'Cancelado') ? 'cancelled' : record.subscriberReservation ? 'submitted' : 'reviewed', tickets:[], match:'service', updatedAt:record.date || '' })
  }
  for (const ticket of tickets) {
    const info = ticket.form
    const address = email(info.email || (!info.multiple && info.candidates?.length === 1 ? info.candidates[0] : ''))
    let key = ''
    if (info.serviceId) {
      key = byService.get(String(info.serviceId)) || ''
      // A linked but unreadable/native service must not be guessed onto another case.
      // Keep its authorized ticket visible, without exposing that service.
      if (!rows.has(key)) key = ''
    } else if (address && !info.multiple) {
      const matches = byEmail.get(address)?.get(info.kind)
      if (matches?.size === 1) {
        const [match] = matches
        if (rows.has(match)) key = match
      }
    }
    if (!key) {
      key = `ticket:${ticket.id}`
      rows.set(key, {id:`legacy:${key}`, source:'google', kind:info.kind, client:address || 'Formulario de Google · correo por identificar', email:address, account:'', serviceId:'', recordIds:[], date:'', time:'', status:ticket.status === 'Resuelto' ? 'reviewed' : 'submitted', tickets:[], match:'unlinked', updatedAt:ticket.updatedAt})
    }
    const row = rows.get(key)
    row.tickets.push({id:ticket.id, number:ticket.number, status:ticket.status})
    if (row.status !== 'cancelled' && ticket.status !== 'Resuelto') row.status = 'submitted'
    if (!info.serviceId && row.serviceId) row.match = 'email'
    if (!row.kind) row.kind = info.kind
  }
  return [...rows.values()]
}
// The first ticket is the one LegacyRegistration selects. Do not carry the
// conversation, attachments or any other ticket fields into the form.
function legacyDetail(item, ticketsById) {
  const selected = item.tickets.find(ticket => ticket.status !== 'Resuelto') || item.tickets[0]
  const ticket = selected && ticketsById.get(selected.id)
  if (!ticket) return item
  const { id, version, status, customerId, form } = ticket
  return { ...item, ticket: { id, version, status, customerId, registrationForm: form } }
}
function legacyNotices(items) {
  return items.filter(item => item.status === 'submitted').map(item => ({id:`registration:${item.id}`, source:'registration', title:item.match === 'unlinked' ? 'Formulario de Google recibido · vincular servicio' : 'Formulario de Google · gestión pendiente', detail:`${item.client}${item.email && item.email !== item.client ? ' · '+item.email : ''} · ${item.serviceId ? 'Revisá la vinculación del formulario y del PIG.' : 'Identificá la instalación o el cambio de titularidad correspondiente.'}`, tone:'info', target:{type:'registration', id:item.id, recordId:item.serviceId}, recordIds:item.recordIds, ticketIds:item.tickets.map(t => t.id)}))
}
module.exports = {legacyItems, legacyNotices, legacyDetail}
