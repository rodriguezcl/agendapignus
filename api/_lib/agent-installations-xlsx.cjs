const { strToU8, zipSync } = require('fflate')

const spreadsheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const relationshipNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRelationshipNs = 'http://schemas.openxmlformats.org/package/2006/relationships'
const escapeXml = value => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[character]))
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'

function worksheet(rows, widths, { filter = false, dateColumn, moneyColumn, headerRow = 1 } = {}) {
  const columns = widths.map((width, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`).join('')
  const data = rows.map((row, index) => {
    const rowNumber = index + 1
    const cells = row.map((value, column) => {
      if (value === '' || value == null) return ''
      const reference = String.fromCharCode(65 + column) + rowNumber
      if (rowNumber !== headerRow && column === dateColumn) {
        const serial = (Date.parse(value + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000
        if (Number.isFinite(serial)) return `<c r="${reference}" s="3"><v>${serial}</v></c>`
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        return `<c r="${reference}"${column === moneyColumn ? ' s="2"' : ''}><v>${value}</v></c>`
      }
      return `<c r="${reference}" t="inlineStr"${rowNumber === headerRow ? ' s="1"' : ''}><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`
    }).join('')
    return `<row r="${rowNumber}">${cells}</row>`
  }).join('')
  const views = filter ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : ''
  const filterRange = `A1:${String.fromCharCode(64 + widths.length)}${rows.length}`
  return `<worksheet xmlns="${spreadsheetNs}">${views}<cols>${columns}</cols><sheetData>${data}</sheetData>${filter ? `<autoFilter ref="${filterRange}"/>` : ''}</worksheet>`
}

const styles = `<styleSheet xmlns="${spreadsheetNs}">
  <numFmts count="2"><numFmt numFmtId="164" formatCode="&quot;$&quot; #,##0.00"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts>
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF123122"/><bgColor indexed="64"/></patternFill></fill></fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="4">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
  </cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`

function agentInstallationsXlsx({ headers, rows, month, includeBilling }) {
  const detail = rows.filter(row => row[0] === 'Instalación').map(row => row.slice(1))
  const summary = rows.filter(row => row[0] !== 'Instalación').map(([section, agent, , , ...values]) => [section, agent, ...values])
  const [section, agent, , , ...metrics] = headers
  const sheets = [
    worksheet([headers.slice(1), ...detail], [25, 14, 44, 45, 33, 12, ...(includeBilling ? [19] : [])],
      { filter: true, dateColumn: 1, moneyColumn: 6 }),
    worksheet([['Instalaciones por agente'], ['Mes de análisis', month], [section, agent, ...metrics], ...summary],
      [38, 25, 45, 33, 12, ...(includeBilling ? [19] : [])], { headerRow: 3, moneyColumn: 5 })
  ]
  const files = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
      <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
      <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
    </Types>`,
    '_rels/.rels': `<Relationships xmlns="${packageRelationshipNs}"><Relationship Id="rId1" Type="${relationshipNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${spreadsheetNs}" xmlns:r="${relationshipNs}"><bookViews><workbookView activeTab="0"/></bookViews><sheets><sheet name="Detalle" sheetId="1" r:id="rId1"/><sheet name="Resumen" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${packageRelationshipNs}">
      <Relationship Id="rId1" Type="${relationshipNs}/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="${relationshipNs}/worksheet" Target="worksheets/sheet2.xml"/>
      <Relationship Id="rId3" Type="${relationshipNs}/styles" Target="styles.xml"/>
    </Relationships>`,
    'xl/styles.xml': styles,
    'xl/worksheets/sheet1.xml': sheets[0],
    'xl/worksheets/sheet2.xml': sheets[1]
  }
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(declaration + xml)]))))
}

module.exports = { agentInstallationsXlsx }
