import { sortOperationalHistory } from '../../../domain/history/history-order.mjs'
import { serviceTypesLabel } from '../../../domain/services/multi-service.mjs'
import { historyRecordForTask } from './agenda-model.mjs'
import materialStock from '../../../../shared/service-material-stock.cjs'

const { materialOrderQuantity, materialStockQuantity } = materialStock

export function pendingMaterialRows(history, weekly, historyIndex, canRead, { includeSettled = false, canWrite = () => false, service } = {}) {
  const rows = []
  const listed = new Set()

  function add(record, key, materials) {
    const aliases = [record.sourceTaskId, record.taskId].filter(Boolean).map(id => `task:${id}`)
    if (service && service !== key && !aliases.includes(service)) return
    if (listed.has(key) || !canRead(record)) return
    listed.add(key)
    if (!service && (record.status === 'Cancelado' || record.technicalStatus === 'Cancelado')) return
    const date = record.scheduledDate || record.date
    for (const material of materials) {
      const quantity = materialOrderQuantity(material)
      if (!includeSettled && !(quantity > 0)) continue
      rows.push({
        key: JSON.stringify([key, material.productId]),
        aliases: aliases.map(alias => JSON.stringify([alias, material.productId])),
        name: material.name || material.model,
        model: material.model,
        required: material.quantity,
        finished: ['Completado', 'Cancelado', 'Reprogramado'].includes(record.status) || ['Completado', 'Cancelado'].includes(record.technicalStatus),
        quantity,
        stock: materialStockQuantity(material),
        canOrder: !key.startsWith('[') && canWrite(record),
        client: record.client,
        service: serviceTypesLabel(record),
        date,
        time: record.time || record.scheduledTime
      })
    }
  }

  for (const record of history) {
    if (Array.isArray(record.materials)) add(record, `history:${record.id}`, record.materials)
  }

  // Older cards can hold the only recorded list, including services that have
  // yet to be synchronized to Historial. Prefer the record when both have it.
  for (const [date, plan] of Object.entries(weekly)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    for (const [teamIndex, team] of (plan?.teams || []).entries()) {
      for (const [taskIndex, task] of (team.tasks || []).entries()) {
        if (!Array.isArray(task.materials) || (!includeSettled && !task.materials.some(material => materialOrderQuantity(material) > 0))) continue
        const record = historyRecordForTask(task, date, historyIndex)
        if (Array.isArray(record?.materials)) continue
        const historyId = record?.id || task.historyId || task.sourceHistoryId
        const key = historyId ? `history:${historyId}` : task.taskId ? `task:${task.taskId}` : JSON.stringify([date, team.teamId || teamIndex, taskIndex])
        add({ date, technicianIds: team.memberIds || [], ...task, ...record }, key, task.materials)
      }
    }
  }

  return rows.sort(sortOperationalHistory)
}
