// Proyecciones de lectura compartidas por la API y la vista móvil. Un dato
// escrito a mano, una firma HTML o un plano no siempre coinciden con la ficha.
const pendingLabel = 'Disponible al iniciar el servicio'
const pick = (source, fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]))

function account(customer) {
  return {
    ...pick(customer, ['id', 'customerId', 'account', 'name', 'kind', 'type', 'cctvService',
      'cctvRequirement', 'updatedAt', 'equipmentCount', 'cameraCount', 'pendingImprovements']),
    contactPendingStart: true
  }
}

function ticket(item) {
  const result = pick(item, ['id', 'number', 'displayNumber', 'version', 'origin', 'customerId',
    'customerName', 'clientAccount', 'status', 'priority', 'categoryId', 'subcategoryId', 'eventId', 'eventType',
    'createdAt', 'updatedAt', 'occurredAt', 'eventAt', 'areaId', 'assigneeId', 'assigneeName',
    'createdById', 'createdByName', 'mergedIntoId', 'legacyId', 'slaSummary', 'serviceIds'])
  if (item.customerSnapshot) result.customerSnapshot = account(item.customerSnapshot)
  result.title = pendingLabel
  result.description = pendingLabel
  result.contactPendingStart = true
  if (item.messages) result.messages = []
  if (item.events) result.events = []
  return result
}

function notice(item, number) {
  return {
    ...pick(item, ['id', 'notificationId', 'tone', 'createdAt', 'target', 'soundKeys', 'pendingCount']),
    title: number ? `Ticket#${number}` : 'Novedad de ticket',
    detail: pendingLabel
  }
}

module.exports = { account, ticket, notice, pendingLabel }
