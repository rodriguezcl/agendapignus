import React from 'react'
import observations from '../../api/_lib/service-observation-history.cjs'
import { prettyReportDateTime, technicalReporter } from '../features/agenda/application/agenda-model.mjs'
export default function ServiceObservationHistory({ record, showReportedStatus = false }) {
  const reports = observations.serviceObservations(record)
  if (showReportedStatus && record.technicalReportedAt && !record.technicalObservation) {
    reports.push({ id: 'reported-status', label: 'Informe técnico', byName: technicalReporter(record),
      status: record.technicalStatus || 'Estado informado', at: record.technicalReportedAt })
  }
  return reports.map(report => <div key={report.id} className="detail-notes technician-report-detail agenda-technical-note">
    <b>{report.label} · {report.byName}{report.status ? ' · ' + report.status : ''}</b>
    {report.body && <p>{report.body}</p>}
    {report.at && <small>{prettyReportDateTime(report.at)}</small>}
  </div>)
}
