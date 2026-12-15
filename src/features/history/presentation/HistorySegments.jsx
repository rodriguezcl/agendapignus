import React, { useEffect, useMemo, useRef, useState } from 'react'
import Icon from '../../../components/ui/Icon.jsx'
import { splitHistoryByDate } from '../../../domain/history/history-query.mjs'
import { currentLocalDate } from '../../../presentation/formatting.mjs'

export default function HistorySegments({ records, filters, ...props }) {
  const [today, setToday] = useState(currentLocalDate)
  useEffect(() => {
    const refresh = () => setToday(currentLocalDate())
    const timer = setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  const { current, future } = useMemo(() => splitHistoryByDate(records, today), [records, today])
  const futureRef = useRef(null)
  const filterKey = JSON.stringify([today, ...filters])
  const dateLabel = today.split('-').reverse().join('/')
  return <div className="history-segments">
    <HistorySegment {...props} id="current" title="Actuales y anteriores" description={`Hasta el ${dateLabel} inclusive`}
      records={current} filterKey={filterKey} shortcut={future.length > 0 &&
        <button title="Consultá los servicios previstos para fechas futuras." type="button" className="secondary" onClick={() => focusSection(futureRef.current)}>
          <Icon name="calendar" size={16} />Ver futuros ({future.length})
        </button>} />
    <HistorySegment {...props} id="future" title="Futuros" description={`Después del ${dateLabel}`}
      records={future} filterKey={filterKey} sectionRef={futureRef} />
  </div>
}

function focusSection(section) {
  section?.focus({ preventScroll: true })
  section?.scrollIntoView({ block: 'start', behavior: 'instant' })
}

function HistorySegment({ id, title, description, records, filterKey, sectionRef, shortcut, children, management, selection }) {
  const localRef = useRef(null)
  const ref = sectionRef || localRef
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)
  const pageCount = Math.max(1, Math.ceil(records.length / pageSize))
  const currentPage = Math.min(page, pageCount)
  const offset = (currentPage - 1) * pageSize
  const visible = records.slice(offset, offset + pageSize)
  useEffect(() => setPage(1), [filterKey])
  useEffect(() => { if (page > pageCount) setPage(pageCount) }, [page, pageCount])
  const navigate = next => {
    setPage(next)
    focusSection(ref.current)
  }
  return <section className="history-segment" data-segment={id} ref={ref} tabIndex={-1} aria-labelledby={`history-${id}`}>
    <header className="history-segment-heading">
      <div><h2 id={`history-${id}`}>{title} ({records.length})</h2><small>{description}</small></div>
      {shortcut}
      {selection && visible.length > 0 && <PageSelection {...selection} records={visible} title={title} />}
    </header>
    {children(visible, title)}
    {(pageCount > 1 || (management && records.length > 0)) &&
      <nav className="history-pagination" aria-label={`Paginación del historial · ${title}`}>
        {management && <label>Mostrar <select value={pageSize} onChange={event => { setPageSize(Number(event.target.value)); navigate(1) }}>
          {[25, 50, 100].map(size => <option key={size} value={size}>{size}</option>)}
        </select> registros</label>}
        {management && <span>{offset + 1}–{offset + visible.length} de {records.length}</span>}
        <button title="Mostrá la página anterior de este grupo de servicios." type="button" className="secondary" disabled={currentPage <= 1} onClick={() => navigate(currentPage - 1)}>Anterior</button>
        <span>Página {currentPage} de {pageCount}{!management && ` · ${records.length} servicios`}</span>
        <button title="Mostrá la página siguiente de este grupo de servicios." type="button" className="secondary" disabled={currentPage >= pageCount} onClick={() => navigate(currentPage + 1)}>Siguiente</button>
      </nav>}
  </section>
}

function PageSelection({ records, writable, selected, setSelected, title }) {
  const ids = records.filter(writable).map(record => record.id)
  if (!ids.length) return null
  const all = ids.every(id => selected.includes(id))
  const toggle = () => setSelected(previous => all
    ? previous.filter(id => !ids.includes(id))
    : [...new Set([...previous, ...ids])])
  return <label className="history-page-selection">
    <input type="checkbox" aria-label={`Seleccionar esta página · ${title}`} checked={all}
      ref={node => { if (node) node.indeterminate = !all && ids.some(id => selected.includes(id)) }} onChange={toggle} />
    <span>Seleccionar esta página</span>
  </label>
}
