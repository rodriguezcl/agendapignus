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

function agentInstallationsTable(model, includeBilling, formatMoney) {
  const headers = ['Sección', 'Agente', 'Fecha', 'Cliente', 'Tipo de instalación', 'Recurso', 'Cantidad']
  if (includeBilling) headers.push('Facturación')
  const rows = []
  const add = (cells, cents = null, missing = 0, breakdown = false) => {
    if (!includeBilling) return rows.push(cells)
    const amount = cents === null ? 'Sin asignar' : formatMoney(cents)
    if (missing && cents !== null) cells[0] += ` · ${missing} sin asignar`
    rows.push([...cells, breakdown ? '' : amount])
  }
  const missing = model.agents.reduce((total, agent) => total + (agent.missingAmountCount || 0), 0)
  const billed = model.agents.reduce((total, agent) => total + (agent.billedCents || 0), 0)
  add(['Total del mes', '', '', '', '', '', model.total], model.total === missing ? null : billed, missing)
  for (const agent of model.agents) {
    add(['Total por agente', agent.name, '', '', '', '', agent.rows.length],
      agent.rows.length === agent.missingAmountCount ? null : agent.billedCents, agent.missingAmountCount)
    for (const [type, count] of agent.types) add(['Por tipo', agent.name, '', '', type, '', count], null, 0, true)
    for (const [resource, count] of agent.resources) add(['Por recurso', agent.name, '', '', '', resource, count], null, 0, true)
    for (const row of agent.rows) add(['Instalación', agent.name, row.date, row.client, row.types.join(' + '), row.resource, 1], row.billedCents)
  }
  return { headers, rows }
}

async function writeAgentInstallationsExport(res, state, { user, month, format, today, generatedAt }) {
  const visible = visibleStateForUser(state, user)
  const permissions = permissionSnapshot(visible.sessionUser)
  assertAgentInstallationsExport(permissions)
  const includeBilling = ['collections.view', 'records.financial'].every(permission => can(permissions, permission))
  const { installationsByAgent } = await import('../../src/domain/dashboard/installations-by-agent.mjs')
  const { collectionMoney } = await import('../../src/domain/collections/collections.mjs')
  const model = installationsByAgent(visible.history, visible.services, month, today, { includeBilling })
  const { headers, rows } = agentInstallationsTable(model, includeBilling,
    cents => format === 'pdf' ? collectionMoney(cents / 100) : cents / 100)
  const title = 'Instalaciones por agente'
  const description = 'Instalaciones completadas. Los servicios de varias jornadas cuentan una vez. Una instalación combinada figura en cada tipo que incluye.'
  const fileName = `instalaciones-por-agente-${month}.${format === 'pdf' ? 'pdf' : 'xlsx'}`
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`)
  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf')
    const monthLabel = new Date(`${month}-01T12:00:00Z`).toLocaleDateString('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    const [section, agent, , , ...metrics] = headers
    const summary = rows.filter(row => row[0] !== 'Instalación').map(([section, agent, , , ...values]) => [section, agent, ...values])
    const detail = rows.filter(row => row[0] === 'Instalación').map(([, agent, date, ...values]) => [agent, reportDate(date), ...values])
    return require('../../scripts/professional-pdf.cjs').writeProfessionalPdf(res, {
      title, description, monthLabel, generatedAt, headers, total: model.total,
      fileName,
      tables: [
        { label: 'Resumen del mes', headers: [section, agent, ...metrics], rows: summary,
          widths: includeBilling ? [132, 116, 165, 156, 72, 128] : [150, 130, 190, 215, 84] },
        { label: 'Detalle de instalaciones', headers: headers.slice(1), rows: detail,
          widths: includeBilling ? [100, 66, 155, 148, 120, 61, 119] : [110, 70, 175, 180, 159, 75] }
      ]
    })
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  res.end(require('./agent-installations-xlsx.cjs').agentInstallationsXlsx({ headers, rows, month, includeBilling }))
}

module.exports = { agentInstallationsExportOptions, writeAgentInstallationsExport }
