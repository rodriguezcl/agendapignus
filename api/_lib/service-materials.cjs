const { isDeepStrictEqual } = require('node:util')

const hasMaterials = row => row?.materials !== undefined
const id = value => value == null ? '' : String(value)
const invalid = message => Object.assign(new Error(message), { statusCode: 400, code: 'SERVICE_MATERIAL_INVALID' })

// Link the history record to its weekly and daily cards, including drafts
// which have a task ID before their history row is created.
function groupedServices(state, historyByTask) {
  const groups = new Map()
  function add(key, row) {
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  for (const record of state?.history || []) {
    add('history:' + record.id, record)
  }
  const addTeams = (day, teams) => {
    for (const team of teams || []) for (const task of team.tasks || []) {
      const taskId = id(task.taskId || task.sourceTaskId)
      const historyId = id(task.historyId || task.sourceHistoryId) || historyByTask.get(taskId) || historyByTask.get(id(task.sourceTaskId))
      const key = historyId ? 'history:' + historyId : taskId ? JSON.stringify([day, team.teamId, taskId]) : task
      add(key, task)
    }
  }
  addTeams(state?.agenda?.date, state?.agenda?.teams)
  for (const [day, plan] of Object.entries(state?.agenda?.weekly || {})) {
    if (!day.startsWith('_')) addTeams(day, plan?.teams)
  }
  return groups
}

function selection(lines, existing) {
  if (!Array.isArray(lines)) throw invalid('Los materiales del servicio deben ser una lista de productos.')
  const ids = new Set()
  return lines.map(line => {
    if (typeof line?.productId !== 'string' || !line.productId || ids.has(line.productId)) {
      throw invalid('Seleccioná un producto del catálogo por línea. Indicá cuántas unidades necesitás.')
    }
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) throw invalid('La cantidad necesaria debe ser un número entero mayor que cero.')
    ids.add(line.productId)
    const previous = existing?.get(line.productId)
    const previousStock = previous?.stockQuantity
    const stockQuantity = line.stockQuantity !== undefined ? line.stockQuantity
      : typeof previousStock === 'number' ? Math.min(previousStock, line.quantity) : previousStock
    if (stockQuantity !== undefined) {
      if (stockQuantity !== null && (!Number.isSafeInteger(stockQuantity) || stockQuantity < 0 || stockQuantity > line.quantity)) {
        throw invalid('Las unidades en stock deben ser un número entero entre cero y la cantidad necesaria.')
      }
      return { productId: line.productId, quantity: line.quantity, stockQuantity, delivered: stockQuantity === line.quantity,
        orderFromSupplier: stockQuantity !== null && stockQuantity < line.quantity }
    }
    if (line.delivered !== undefined && typeof line.delivered !== 'boolean') throw invalid('El estado de entrega del material debe estar tildado o destildado.')
    if (line.orderFromSupplier !== undefined && typeof line.orderFromSupplier !== 'boolean') throw invalid('Marcá si es necesario pedir el material al proveedor.')
    if (line.orderFromSupplier === true && line.delivered === true) throw invalid('Un material entregado no puede quedar pendiente de pedir.')
    // Preserve the request when an older form omits the flag. Explicitly
    // confirming delivery in any form also resolves a pending request.
    const orderFromSupplier = line.delivered !== true && (line.orderFromSupplier ?? previous?.orderFromSupplier) === true
    const delivered = !orderFromSupplier && (line.delivered ?? previous?.delivered ?? true)
    return { productId: line.productId, quantity: line.quantity, delivered, orderFromSupplier }
  })
}

function updateCopies(state, patches) {
  if (!patches.size) return state
  const patch = row => patches.has(row) ? { ...row, materials: patches.get(row) } : row
  const withTeams = plan => !plan?.teams ? plan : { ...plan, teams: plan.teams.map(team => team.tasks ? { ...team, tasks: team.tasks.map(patch) } : team) }
  const next = { ...state, history: (state.history || []).map(patch) }
  if (state.agenda) {
    next.agenda = withTeams(state.agenda)
    if (state.agenda.weekly) next.agenda = { ...next.agenda, weekly: Object.fromEntries(Object.entries(state.agenda.weekly)
      .map(([day, plan]) => [day, day.startsWith('_') ? plan : withTeams(plan)])) }
  }
  return next
}

function prepareServiceMaterials(state, previous) {
  const historyByTask = new Map()
  for (const records of [previous?.history, state.history]) {
    for (const record of records || []) {
      for (const key of [record.sourceTaskId, record.taskId]) if (key) historyByTask.set(id(key), id(record.id))
    }
  }
  const prior = groupedServices(previous, historyByTask), pending = []
  let needsCatalog = false
  for (const [key, copies] of groupedServices(state, historyByTask)) {
    const old = prior.get(key)?.find(hasMaterials)?.materials
    if (old === undefined && !copies.some(hasMaterials)) continue
    const baseline = old || []
    // The normal save and replay have identical snapshots in all projections.
    if (copies.every(row => isDeepStrictEqual(row.materials, old))) continue
    const initial = selection(baseline)
    const existing = new Map(baseline.map(line => [line.productId, line]))
    let requested
    for (const row of copies.filter(hasMaterials)) {
      const lines = selection(row.materials, existing)
      if (isDeepStrictEqual(lines, initial)) continue
      if (requested && !isDeepStrictEqual(lines, requested)) {
        throw Object.assign(new Error('Los materiales del servicio no coinciden entre Agenda e Historial. Volvé a abrir el servicio.'), { statusCode: 409, code: 'SERVICE_MATERIAL_CONFLICT' })
      }
      requested = lines
    }
    const lines = requested || initial
    if (lines.some(line => !existing.has(line.productId))) needsCatalog = true
    pending.push({ copies, existing, lines })
  }
  return {
    needsCatalog,
    apply(overrides = []) {
      const products = needsCatalog ? new Map(require('../../shared/product-catalog.cjs').mergeCatalog(overrides).map(product => [product.id, product])) : null
      const patches = new Map()
      for (const { copies, existing, lines } of pending) {
        const materials = lines.map(({ productId, quantity, stockQuantity, delivered, orderFromSupplier }) => {
          const stock = stockQuantity === undefined ? {} : { stockQuantity, delivered }
          if (existing.has(productId)) {
            const previous = existing.get(productId)
            const item = { ...previous, quantity, ...stock }
            if (delivered !== (previous.delivered !== false)) item.delivered = delivered
            if (orderFromSupplier) item.orderFromSupplier = true
            else delete item.orderFromSupplier
            return item
          }
          const product = products.get(productId)
          if (!product?.active) throw invalid('Un material del servicio ya no está disponible. Revisá la selección en el catálogo.')
          const name = require('../../shared/product-name.cjs').productName(product)
          const snapshot = { productId, model: product.model, brand: product.brand, name, quantity, ...stock }
          if (orderFromSupplier) {
            snapshot.orderFromSupplier = true
            snapshot.delivered = false
          }
          for (const row of copies) {
            const supplied = row.materials?.find(line => line.productId === productId)
            if (supplied?.delivered !== undefined) snapshot.delivered = delivered
            if (supplied && ['model', 'brand', 'name'].some(key => supplied[key] !== undefined && supplied[key] !== snapshot[key])) {
              throw Object.assign(new Error('El producto cambió en el catálogo. Actualizá el catálogo y volvé a seleccionarlo.'), { statusCode: 409, code: 'SERVICE_MATERIAL_PRODUCT_CHANGED' })
            }
          }
          return snapshot
        })
        for (const row of copies) {
          if (!isDeepStrictEqual(row.materials, materials)) patches.set(row, materials)
        }
      }
      return updateCopies(state, patches)
    }
  }
}

module.exports = { prepareServiceMaterials }
