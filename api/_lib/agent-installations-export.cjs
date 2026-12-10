const { can, permissionSnapshot } = require('./permission-catalog.cjs')
const { visibleStateForUser } = require('./core.cjs')
const { professionalExcelHtml, reportDate } = require('./report-formatting.cjs')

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
  const pdfWidths = includeBilling ? [83, 100, 66, 136, 130, 103, 52, 99] : [88, 110, 70, 155, 160, 127, 59]
  const excelWidths = includeBilling ? ['11%', '13%', '9%', '17%', '17%', '13%', '7%', '13%']
    : ['11%', '14%', '9%', '20%', '21%', '16%', '9%']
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
  add(['Total del mes', '', '', '', '', '', String(model.total)], model.total === missing ? null : billed, missing)
  for (const agent of model.agents) {
    add(['Total por agente', agent.name, '', '', '', '', String(agent.rows.length)],
      agent.rows.length === agent.missingAmountCount ? null : agent.billedCents, agent.missingAmountCount)
    for (const [type, count] of agent.types) add(['Por tipo', agent.name, '', '', type, '', String(count)], null, 0, true)
    for (const [resource, count] of agent.resources) add(['Por recurso', agent.name, '', '', '', resource, String(count)], null, 0, true)
    for (const row of agent.rows) add(['Instalación', agent.name, row.date, row.client, row.types.join(' + '), row.resource, '1'], row.billedCents)
  }
  return { headers, rows, pdfWidths, excelWidths }
}

async function writeAgentInstallationsExport(res, state, { user, month, format, today, generatedAt }) {
  const visible = visibleStateForUser(state, user)
  const permissions = permissionSnapshot(visible.sessionUser)
  assertAgentInstallationsExport(permissions)
  const includeBilling = ['collections.view', 'records.financial'].every(permission => can(permissions, permission))
  const { installationsByAgent } = await import('../../src/domain/dashboard/installations-by-agent.mjs')
  const { collectionMoney } = await import('../../src/domain/collections/collections.mjs')
  const model = installationsByAgent(visible.history, visible.services, month, today, { includeBilling })
  const { headers, rows, pdfWidths, excelWidths } = agentInstallationsTable(model, includeBilling,
    cents => format === 'pdf' ? collectionMoney(cents / 100) : cents / 100)
  const title = 'Instalaciones por agente'
  const description = 'Instalaciones completadas. Los servicios de varias jornadas cuentan una vez. Una instalación combinada figura en cada tipo que incluye.'
  const fileName = `instalaciones-por-agente-${month}.${format === 'pdf' ? 'pdf' : 'xls'}`
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`)
  if (format === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf')
    const monthLabel = new Date(`${month}-01T12:00:00Z`).toLocaleDateString('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    return require('../../scripts/professional-pdf.cjs').writeProfessionalPdf(res, {
      title, description, monthLabel, generatedAt, headers, total: model.total,
      rows: rows.map(([section, agent, date, ...rest]) => [section, agent, reportDate(date), ...rest]),
      widths: pdfWidths, fileName
    })
  }
  res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8')
  res.end(`\ufeff${professionalExcelHtml({ title, description, month, headers, rows, widths: excelWidths, total: model.total, numericValues: true })}`)
}

module.exports = { agentInstallationsExportOptions, writeAgentInstallationsExport }
