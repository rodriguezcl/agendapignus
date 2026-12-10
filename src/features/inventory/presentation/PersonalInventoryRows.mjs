export function personalAllocations(inventory, locationId, serviceId) {
  const visits = inventory?.services || []
  const selected = visits.find(service => String(service.id) === String(serviceId))
  const related = new Set([String(serviceId)])
  if (selected?.journeyId) {
    for (const service of visits) {
      if (service.journeyId === selected.journeyId && Number(service.journeyIndex) <= Number(selected.journeyIndex)) related.add(String(service.id))
    }
  }
  return (inventory?.allocations || []).filter(row => row.locationId === locationId &&
    related.has(String(row.serviceId)) && row.kind !== 'reserved' && row.quantity > 0)
}

export function settlementItems(rows, selected) {
  return rows.map(row => ({ allocationId: row.id, expectedQuantity: row.quantity,
    installed: Object.hasOwn(selected, row.id) ? Number(selected[row.id]) : 0 }))
}

export function returnGroups(returns, locationId) {
  const groups = new Map()
  for (const row of returns || []) {
    if (row.locationId !== locationId || row.quantity <= 0) continue
    if (!groups.has(row.productId)) groups.set(row.productId, { productId: row.productId, pending: 0, declared: 0, lines: [] })
    const group = groups.get(row.productId)
    group.pending += row.quantity - row.declaredQuantity
    group.declared += row.declaredQuantity
    group.lines.push(row)
  }
  return [...groups.values()]
}

export function serviceLabel(service) {
  return [service?.date?.split('-').reverse().join('/'), service?.client, service?.service].filter(Boolean).join(' · ')
}

export function serviceFinished(service) {
  const states = ['Completado', 'Cancelado', 'Reprogramado', 'Avance registrado']
  return states.includes(service.status) || states.includes(service.technicalStatus)
}

export function pendingServiceIds(services, allocations, locationId) {
  const pending = new Set(allocations.filter(row => row.locationId === locationId && row.quantity > 0 && row.kind !== 'reserved').map(row => String(row.serviceId)))
  const firstHeldVisit = new Map()
  for (const service of services) {
    if (service.journeyId && pending.has(String(service.id))) {
      firstHeldVisit.set(service.journeyId, Math.min(Number(service.journeyIndex), firstHeldVisit.get(service.journeyId) ?? Infinity))
    }
  }
  for (const service of services) {
    if (firstHeldVisit.has(service.journeyId) && Number(service.journeyIndex) >= firstHeldVisit.get(service.journeyId)) pending.add(String(service.id))
  }
  return pending
}
