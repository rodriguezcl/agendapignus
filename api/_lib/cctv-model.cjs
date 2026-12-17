const { randomUUID } = require('node:crypto')
const { validateEquipmentItems, MAX_PLAN_UPLOADS, planSeries } = require('../../shared/cctv-schema.cjs')

const fail = (message, statusCode = 400, code = 'CCTV_INPUT_INVALID') => { throw Object.assign(new Error(message), { statusCode, code }) }
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const text = (value, label, max, required = false) => {
  if (value != null && typeof value !== 'string') fail(`${label} debe ser texto.`)
  const result = String(value || '').trim()
  if (result.length > max) fail(`${label} admite hasta ${max} caracteres.`)
  if (required && !result) fail(`Completá ${label.toLowerCase()}.`)
  return result
}
const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value
const authorFor = user => ({ id: String(user.id || ''), name: String(user.name || [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email || 'Usuario') })
const emptyDossier = customerId => ({ customerId: String(customerId), version: 0, updatedAt: null, news: [], maintenance: { observation: '', nextDate: '' }, plans: [], improvements: [], equipment: [], activity: [] })

function validateCommand(input) {
  if (!object(input)) fail('La solicitud no es válida.')
  if (Buffer.byteLength(JSON.stringify(input), 'utf8') > 4_300_000) fail('El archivo y el contenido juntos son demasiado grandes. Usá un archivo más liviano.', 413, 'CCTV_REQUEST_TOO_LARGE')
  const customerId = text(input.customerId, 'Cuenta', 200, true)
  const commandId = text(input.commandId, 'Identificador de operación', 200, true)
  if (!/^[\w.-]+$/.test(commandId)) fail('El identificador de operación no es válido.')
  if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) fail('Indicá la versión actual de la ficha.')
  if (!['addNews', 'saveMaintenance', 'addPlan', 'addImprovement', 'toggleImprovement', 'saveEquipment', 'stagePlan', 'savePlans'].includes(input.action)) fail('La acción solicitada no está disponible.')
  if (!object(input.payload)) fail('Los datos de la acción no son válidos.')
  if (Object.hasOwn(input.payload, 'files') || Object.hasOwn(input.payload, 'attachments')) fail('Cada aporte admite un único archivo.')
  if (input.payload.file != null && !['addNews', 'saveMaintenance', 'addPlan', 'saveEquipment', 'stagePlan'].includes(input.action)) fail('Esta acción no admite archivos.')
  const { plans } = input.payload
  if (input.action === 'stagePlan' && (!input.payload.file || !Number.isInteger(input.payload.index) || input.payload.index < 0 || input.payload.index >= MAX_PLAN_UPLOADS)) fail('Seleccioná un archivo válido para adjuntar.')
  if (input.action === 'savePlans') {
    if (!Array.isArray(plans) || !plans.length || plans.length > MAX_PLAN_UPLOADS) fail(`Seleccioná de 1 a ${MAX_PLAN_UPLOADS} planos.`)
    for (const plan of plans) {
      if (!object(plan) || plan.drawing != null || Boolean(plan.file) === Boolean(plan.uploadId)) fail('Cada plano requiere un único archivo.')
      if (plan.uploadId != null && (typeof plan.uploadId !== 'string' || !/^[a-f0-9]{64}$/.test(plan.uploadId))) fail('El identificador del adjunto no es válido.')
      text(plan.title, 'Nombre del plano', 160, true)
      text(plan.notes, 'Notas del plano', 10000)
      if (plan.previousId != null && typeof plan.previousId !== 'string') fail('Seleccioná una versión vigente.')
    }
  } else if (plans != null) fail('Esta acción no admite una lista de planos.')
  return { customerId, commandId, expectedVersion: input.expectedVersion, action: input.action, payload: input.payload }
}

function applyCctvCommand(current, command, user, file = null, at = new Date().toISOString()) {
  const dossier = structuredClone(current), payload = command.payload, author = authorFor(user)
  let summary, details
  const entry = fields => ({ id: randomUUID(), at, author: { ...author }, ...fields })
  const appendPlan = () => {
    if (!file || payload.drawing != null) fail('Adjuntá el plano terminado como imagen o PDF.')
    const plan = entry({ title: text(payload.title, 'Título', 160, true), notes: text(payload.notes, 'Observaciones del plano', 10000), version: dossier.plans.length + 1, file })
    dossier.plans.push(plan)
    return plan
  }
  switch (command.action) {
    case 'addNews': {
      const news = entry({ title: text(payload.title, 'Título', 160, true), body: text(payload.body, 'Novedad', 20000, true), ...(file ? { file } : {}) })
      dossier.news.push(news); summary = `Novedad: ${news.title}`; details = { newsId: news.id }
      break
    }
    case 'saveMaintenance': {
      const nextDate = text(payload.nextDate, 'Próxima fecha', 10)
      if (nextDate && !validDate(nextDate)) fail('La próxima fecha de mantenimiento no es válida.')
      const maintenance = {
        observation: text(payload.observation, 'Observación', 20000), nextDate, at, author: { ...author },
        ...(file ? { file } : {})
      }
      details = { before: structuredClone(dossier.maintenance), after: structuredClone(maintenance) }
      dossier.maintenance = maintenance; summary = 'Actualizó el mantenimiento preventivo'
      break
    }
    case 'addPlan': {
      const plan = appendPlan()
      summary = `Plano versión ${plan.version}: ${plan.title}`; details = { planId: plan.id, version: plan.version }
      break
    }
    case 'addImprovement': {
      const priority = payload.priority == null ? 'Normal' : payload.priority
      if (!['Normal', 'Alta', 'Baja'].includes(priority)) fail('Seleccioná una prioridad válida.')
      const improvement = entry({ title: text(payload.title, 'Título', 160, true), description: text(payload.description, 'Descripción', 10000), priority, completed: false, completedAt: null, completedBy: null })
      dossier.improvements.push(improvement); summary = `Mejora pendiente: ${improvement.title}`; details = { improvementId: improvement.id }
      break
    }
    case 'toggleImprovement': {
      const improvement = dossier.improvements.find(item => item.id === payload.id)
      if (!improvement) fail('No se encontró la mejora en esta cuenta.', 404, 'CCTV_IMPROVEMENT_NOT_FOUND')
      if (typeof payload.completed !== 'boolean') fail('Indicá si la mejora está completada.')
      details = { improvementId: improvement.id, before: improvement.completed, after: payload.completed }
      improvement.completed = payload.completed; improvement.completedAt = payload.completed ? at : null; improvement.completedBy = payload.completed ? { ...author } : null
      summary = `${payload.completed ? 'Completó' : 'Reabrió'} la mejora: ${improvement.title}`
      break
    }
    case 'savePlans':
    case 'saveEquipment': {
      if (command.action === 'savePlans' && !Object.hasOwn(payload, 'items') && !Object.hasOwn(payload, 'cameraCount')) {
        details = {}
        break
      }
      let items
      if (!Array.isArray(payload.items)) fail('Indicá la lista completa de equipos para guardarla.')
      try { items = validateEquipmentItems(payload.items) } catch (error) { fail(error.message) }
      details = { before: structuredClone(dossier.equipment), after: structuredClone(items) }
      if (Object.hasOwn(payload, 'cameraCount')) {
        const count = payload.cameraCount
        if (count !== null && (!Number.isSafeInteger(count) || count < 0)) fail('La cantidad de cámaras debe ser un número entero mayor o igual a cero.')
        details.previousCameraCount = dossier.cameraCount ?? null
        details.cameraCount = count
        dossier.cameraCount = count
      }
      dossier.equipment = items; summary = 'Actualizó el equipamiento instalado'
      if (command.action === 'saveEquipment' && file) {
        const plan = appendPlan()
        details.planId = plan.id
        details.version = plan.version
        summary = `Actualizó la ficha técnica y adjuntó el plano (versión ${plan.version}): ${plan.title}`
      }
      break
    }
    default: fail('La acción no modifica la ficha.')
  }
  if (command.action === 'savePlans') {
    const latest = new Map(planSeries(current.plans).map(series => [series.at(-1).id, series.at(-1)]))
    details.plans = payload.plans.map((draft, index) => {
      const previous = latest.get(draft.previousId)
      if (draft.previousId && !previous) fail('Elegí un plano vigente de esta cuenta. Solo se admite una actualización por plano en cada guardado.')
      if (previous) latest.delete(previous.id)
      const plan = entry({
        title: draft.title.trim(), notes: (draft.notes || '').trim(), file: file[index],
        version: previous ? Number(previous.version || 1) + 1 : 1
      })
      if (!plan.file) fail('Falta el archivo del plano.')
      plan.seriesId = previous ? previous.seriesId || previous.id : plan.id
      if (previous) plan.previousId = previous.id
      dossier.plans.push(plan)
      return { planId: plan.id, seriesId: plan.seriesId, version: plan.version, title: plan.title }
    })
    summary = details.plans.length === 1 ? `Guardó el plano ${details.plans[0].title} · Versión ${details.plans[0].version}` : `Guardó ${details.plans.length} planos`
  }
  dossier.version += 1; dossier.updatedAt = at
  dossier.activity.push(entry({ action: command.action, summary, details }))
  return dossier
}

module.exports = { emptyDossier, authorFor, validateCommand, applyCctvCommand, fail }
