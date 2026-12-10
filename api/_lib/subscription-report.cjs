const { saleReportColumns } = require('../../shared/installation-sale.cjs')
const subscriptionHeaders = ['Monto de abono mensual', 'Meses congelados', 'Cantidad de meses']
function formatReportCurrency(value) {
  const raw = String(value ?? '').trim().replace(/^\$\s*/, '')
  if (!raw) return ''
  const normalized = raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.')
    : /^\d{1,3}(\.\d{3})+$/.test(raw) ? raw.replace(/\./g, '') : raw
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return ''
  const amount = Number(normalized)
  if (!Number.isFinite(amount)) return ''
  const hasCents = Number(normalized.split('.')[1] || 0) !== 0
  return `$ ${amount.toLocaleString('es-AR', { minimumFractionDigits: hasCents ? 2 : 0, maximumFractionDigits: 2 })}`
}
function subscriptionColumns(record, roleCode, installationCategory = record.installationZone) {
  if (['docta', 'nobu-town'].includes(installationCategory)) return ['No aplica', 'No aplica', 'No aplica']
  if (roleCode === 'technician') return ['', '', '']
  const amount = formatReportCurrency(record.monthlyFee)
  const decision = record.freezeMonthlyFee === true ? 'Sí' : record.freezeMonthlyFee === false ? 'No' : 'Sin registrar'
  return [amount, decision, record.freezeMonthlyFee === true ? String(record.frozenMonths || '') : '']
}
function installationReportTable(records, { includeSubscription, roleCode, zoneOf }) {
  const headers = ['Fecha', 'Cliente', 'Dirección', 'Contacto', 'Técnicos asignados', 'Agente', 'Recurso']
  if (includeSubscription) headers.push(...subscriptionHeaders)
  const rows = records.map(record => [
    record.date, record.client, record.address, record.phone, record.technicians?.join(' / '),
    ...saleReportColumns(record), ...(includeSubscription ? subscriptionColumns(record, roleCode, zoneOf(record)) : [])
  ])
  // Ancho imprimible de una página A4 apaisada, en puntos.
  const pdfWidths = includeSubscription ? [52, 100, 113, 64, 86, 77, 74, 73, 63, 67] : [58, 150, 163, 86, 118, 95, 99]
  const excelWidths = pdfWidths.map(width => (width * 100 / 769).toFixed(2) + '%')
  return { headers, rows, pdfWidths, excelWidths }
}
module.exports = { subscriptionHeaders, subscriptionColumns, formatReportCurrency, installationReportTable }
