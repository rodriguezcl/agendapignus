import { sortOperationalHistory } from '../../../domain/history/history-order.mjs'
import { serviceTypesLabel } from '../../../domain/services/multi-service.mjs'
import { historyRecordForTask } from './agenda-model.mjs'

export function pendingMaterialRows(history, weekly, historyIndex, canRead) {
  const rows = []
  const listed = new Set()

  function add(record, key, materials) {
    if (listed.has(key) || !canRead(record)) return
    listed.add(key)
    if (record.status === 'Cancelado' || record.technicalStatus === 'Cancelado') return
    const date = record.scheduledDate || record.date
    for (const material of materials) {
      if (material.orderFromSupplier !== true) continue
      rows.push({
        key: JSON.stringify([key, material.productId]),
        name: material.name || material.model,
        model: material.model,
        quantity: material.quantity,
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
        if (!Array.isArray(task.materials) || !task.materials.some(material => material.orderFromSupplier === true)) continue
        const record = historyRecordForTask(task, date, historyIndex)
        if (Array.isArray(record?.materials)) continue
        const historyId = record?.id || task.historyId || task.sourceHistoryId
        const key = historyId ? `history:${historyId}` : JSON.stringify([date, team.teamId || teamIndex, task.taskId || taskIndex])
        add({ date, ...task, ...record }, key, task.materials)
      }
    }
  }

  return rows.sort(sortOperationalHistory)
}
