const { can, permissionSnapshot } = require('./permission-catalog.cjs')
const { visibleStateForUser } = require('./core.cjs')
const { reportDate } = require('./report-formatting.cjs')

function assertAgentInstallationsExport(user) {
  const allowed = ['dashboard.view', 'dashboard.detail', 'records.read', 'records.export']
  if (!allowed.every(permission => can(user, permission))) {
    throw Object.assign(new Error('No tenés permiso para exportar instalaciones por agente.'), { statusCode: 403 })
  }
}

function agentInstallationsExportOptions(user, month, format, now = new Date()) {
  assertAgentInstallationsExport(permissionSnapshot(user))
  const timeZone = 'America/Argentina/Buenos_Aires'
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now)
  const selectedMonth = month || today.slice(0, 7)
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth) || !['excel', 'pdf'].includes(format)) {
    throw Object.assign(new Error('Seleccioná un mes y un formato válidos.'), { statusCode: 400 })
  }
  return {
    user, month: selectedMonth, format, today,
    generatedAt: new Intl.DateTimeFormat('es-AR', { dateStyle: 'short', timeStyle: 'short', timeZone }).format(now)
  }
}

function agentInstallationsTables(model, includeBilling, formatMoney) {
  const billingHeader = includeBilling ? ['Facturación'] : []
  const summary = { headers: ['Sección', 'Agente', 'Tipo de instalación', 'Recurso', 'Cantidad', ...billingHeader], rows: [] }
  const detail = { headers: ['Agente', 'Fecha', 'Cliente', 'Tipo de instalación', 'Ubicación', 'Recurso', 'Cantidad', ...billingHeader], rows: [] }
  const amount = cents => cents == null ? 'Sin asignar' : formatMoney(cents)
  const addSummary = (cells, cents = null, missing = 0, breakdown = false) => {
    if (!includeBilling) return summary.rows.push(cells)
    if (missing && cents !== null) cells[0] += ` · ${missing} sin asignar`
    summary.rows.push([...cells, breakdown ? '' : amount(cents)])
  }
  const missing = model.agents.reduce((total, agent) => total + (agent.missingAmountCount || 0), 0)
  const billed = model.agents.reduce((total, agent) => total + (agent.billedCents || 0), 0)
  addSummary(['Total del mes', '', '', '', model.total], model.total === missing ? null : billed, missing)
  for (const agent of model.agents) {
    addSummary(['Total por agente', agent.name, '', '', agent.rows.length],
      agent.rows.length === agent.missingAmountCount ? null : agent.billedCents, agent.missingAmountCount)
    for (const [type, count] of agent.types) addSummary(['Por tipo', agent.name, type, '', count], null, 0, true)
    for (const [resource, count] of agent.resources) addSummary(['Por recurso', agent.name, '', resource, count], null, 0, true)
    for (const row of agent.rows) detail.rows.push([agent.name, row.date, row.client, row.types.join(' + '), row.location, row.resource, 1,
      ...(includeBilling ? [amount(row.billedCents)] : [])])
  }
  return { summary, detail }
}

async function writeAgentInstallationsExport(res, state, { user, month, format, today, generatedAt }) {
  const visible = visibleStateForUser(state, user)
  const permissions = permissionSnapshot(visible.sessionUser)
  assertAgentInstallationsExport(permissions)
  const includeBilling = ['collections.view', 'records.financial'].every(permission => can(permissions, permission))
  const { installationsByAgent } = await import('../../src/domain/dashboard/installations-by-agent.mjs')
  const { collectionMoney } = await import('../../src/domain/collections/collections.mjs')
  const model = installationsByAgent(visible.history, visible.services, month, today, { includeBilling })
  const { summary, detail } = agentInstallationsTables(model, includeBilling,
    cents => format === 'pdf' ? collectionMoney(cents / 100) : cents / 100)
  const title = 'Instalaciones por agente'
  const description = 'Instalaciones completadas. Los servicios de varias jornadas cuentan una vez. Una instalación combinada figura en cada tipo que incluye.'
  const fileName = `instalaciones-por-agente-${month}.${format === 'pdf' ? 'pdf' : 'xlsx'}`
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`)
  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf')
    const monthLabel = new Date(`${month}-01T12:00:00Z`).toLocaleDateString('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    return require('../../scripts/professional-pdf.cjs').writeProfessionalPdf(res, {
      title, description, monthLabel, generatedAt, total: model.total,
      fileName,
      tables: [
        { label: 'Resumen del mes', ...summary,
          widths: includeBilling ? [132, 116, 165, 156, 72, 128] : [150, 130, 190, 215, 84] },
        { label: 'Detalle de instalaciones', headers: detail.headers,
          rows: detail.rows.map(([agent, date, ...values]) => [agent, reportDate(date), ...values]),
          widths: includeBilling ? [92, 61, 145, 132, 82, 112, 49, 96] : [101, 70, 174, 155, 93, 116, 60] }
      ]
    })
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.end(require('./agent-installations-xlsx.cjs').agentInstallationsXlsx({ summary, detail, month, includeBilling }))
}

module.exports = { agentInstallationsExportOptions, writeAgentInstallationsExport }
