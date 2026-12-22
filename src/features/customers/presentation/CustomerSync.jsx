import React, { useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from '../../../components/ui/Icon.jsx'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import './customer-sync.css'
import { CustomerSyncContext, useCustomerSync } from './useCustomerSync.mjs'

const date = value => value ? new Date(value).toLocaleString('es-AR') : 'Todavía sin registro'
const labels = { cancelled: 'Cancelada', pending: 'Pendiente', running: 'Sincronizando', completed: 'Completada', error: 'Error' }
const errors = {
  REPORT_DROP: 'El total de cuentas bajó más del 10 %. Revisá el filtro PIG y el informe antes de continuar.',
  INVALID_REPORT: 'El informe no pasó la validación. Verificá el archivo en la PC.',
  RECEIPT_MISSING: 'No se pudo comprobar la importación. Revisá la auditoría antes de repetirla.',
  PREVIEW_MISMATCH: 'El total de la vista previa no coincide con el reporte.',
  SUSPICIOUS_DROP: 'SoftGuard informó una caída excesiva de cuentas. Revisá la exportación.',
  IMPORT_NOT_ENABLED: 'El conector está en modo de prueba. No se aplicaron los cambios.',
  WORKER_TIMEOUT: 'La PC no confirmó el resultado. Revisá el conector antes de volver a intentar.',
  REQUEST_EXPIRED: 'La PC no atendió la solicitud en una hora.',
  IMPORT_UNCERTAIN: 'Hay un intento del conector anterior sin comprobante verificable. Requiere revisar su resultado antes de repetirlo.',
  IMPORT_RETRY: 'El servidor confirmó que el intento no se guardó. El conector volverá a intentarlo automáticamente con datos actualizados.',
  RECOVERY_UNAVAILABLE: 'No se pudo verificar el resultado con el servidor. El conector lo consultará nuevamente sin duplicar la importación.',
  RECOVERY_UPDATE_REQUIRED: 'Esta versión del conector requiere publicar la actualización de Agentec.',
  WORKER_INTERRUPTED: 'Se interrumpió el conector. En el próximo intento verificará el comprobante antes de importar.',
  AUTH_REJECTED: 'Revisá los accesos del conector.',
  DOWNLOAD_TIMEOUT: 'SoftGuard no completó la descarga.',
  LOCKED: 'Ya había otra ejecución en esa PC.'
}
const historyLabels = {
  completed: 'Ciclo correcto', error: 'Error', cancelled: 'Solicitud cancelada',
  paired: 'Clave generada', reconnected: 'Comunicación recuperada'
}

export default function CustomerSync({ administrator, onComplete }) {
  const shared = useContext(CustomerSyncContext)
  const local = useCustomerSync(!shared, 'accounts', true)
  const monitor = shared || local
  const { status, unavailable, items } = monitor
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState(false)
  const [token, setToken] = useState('')
  const [confirm, setConfirm] = useState(null)
  const completed = useRef(null)
  const callback = useRef(onComplete)
  callback.current = onComplete
  const job = status?.job
  const active = ['pending', 'running'].includes(job?.status)
  const needsAttention = Boolean(error || unavailable || items.length || job?.status === 'error')
  const connection = unavailable ? 'No se pudo verificar el estado' : !status ? 'Consultando conexión'
    : !status.configured ? 'PC pendiente de vincular' : status.online ? 'PC conectada' : 'PC sin conexión reciente'
  const failure = status?.failure || (job?.status === 'error' && job)
  const confirmedAt = job?.importedAt || status?.lastSuccess?.at || 0
  useEffect(() => {
    if (!status) return
    if (completed.current !== null && confirmedAt > completed.current) Promise.resolve(callback.current?.()).catch(() => {})
    completed.current = Math.max(completed.current || 0, confirmedAt)
  }, [confirmedAt, Boolean(status)])
  useEffect(() => {
    if (monitor.openRequested) {
      setOpen(true)
      monitor.consumeOpen()
    }
  }, [monitor.openRequested])
  const close = () => {
    if (busy) return
    setOpen(false)
    setToken('')
    setError('')
    setConfirm(null)
  }
  useEffect(() => {
    if (!open) return
    const escape = event => { if (event.key === 'Escape') { event.stopImmediatePropagation(); close() } }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [open, busy])

  const execute = async action => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const options = { method: 'POST' }
      if (action === 'cancel') {
        options.headers = { 'Content-Type': 'application/json' }
        options.body = JSON.stringify({jobId: confirm.jobId})
      }
      const result = await requestJson('/api/customers/sync' + (action ? '/' + action : ''), options)
      if (action === 'token') setToken(result.token)
      monitor.publish(action === 'token' ? null : result)
    } catch (e) {
      setError(e.message)
      setOpen(true)
      void monitor.reload()
    } finally { setConfirm(null); setBusy(false) }
  }
  const cannotRequest = busy || unavailable || !status?.configured || !status.online || active
  return <div className="customer-sync-control">
    <button className="secondary" title={status?.online && !unavailable ? 'Solicitá una actualización de abonados.' : 'Revisá la conexión en Estado.'} disabled={cannotRequest} onClick={() => execute('')}><Icon name="refresh" />{active ? labels[job.status] : 'Sincronizar abonados'}</button>
    <button className={'secondary customer-sync-status' + (needsAttention ? ' customer-sync-status-alert' : '')}
      aria-label={needsAttention ? 'Estado de sincronización: requiere atención' : 'Estado de sincronización'} aria-haspopup="dialog"
      title={connection} onClick={() => { setOpen(true); void monitor.reload() }}>
      <Icon name={needsAttention ? 'alert' : 'clock'} />Estado
    </button>
    {open && createPortal(<div className="modal-layer" onClick={event => { if (event.target === event.currentTarget) close() }}>
      <div className="modal customer-sync-modal" role="dialog" aria-modal="true" aria-label="Sincronización de abonados">
        <button title="Cerrar" aria-label="Cerrar" className="close-modal" disabled={busy} onClick={close}><Icon name="close" /></button>
        <h2>Sincronización de abonados</h2>
        <p role="status"><strong>{connection}</strong> · {labels[job?.status] || 'Sin solicitudes'}</p>
        {unavailable && <p>Los últimos datos pueden estar desactualizados. <button className="secondary" onClick={monitor.reload}>Reintentar</button></p>}
        <dl className="sync-times">
          <div><dt>Último contacto válido</dt><dd>{date(status?.lastSeen)}</dd></div>
          <div><dt>Último ciclo correcto</dt><dd>{date(status?.lastSuccess?.at)}{status?.lastSuccess?.count != null && ' · ' + status.lastSuccess.count + ' cuentas'}</dd></div>
        </dl>
        {items.filter(item => !['customer-sync:FAILED', 'customer-sync:UNKNOWN'].includes(item.id)).map(item =>
          <p className="sync-problem" key={item.id}><strong>{item.title}</strong><br/>{item.detail}
            {item.id === 'customer-sync:AUTH_SIGNAL' && <> El rechazo de {date(status.lastRejectedAt)} no identifica a la PC ni comprueba la contraseña de SoftGuard.</>}
          </p>)}
        {failure && <p className="sync-problem" role="alert"><strong>Último problema · {date(failure.at || failure.finishedAt)}</strong><br/>
          {(failure.imported || failure.importedAt) && <>La importación quedó guardada. Falta verificar el cierre. No repitas la carga manualmente. </>}
          {errors[failure.code] || 'Revisá el resultado en la PC del conector.'} <small>{failure.code}</small></p>}
        {job?.status === 'running' && <p>{job.importedAt ? 'Importación guardada. Esperando la confirmación del informe.' : 'La PC tomó la solicitud. Esperando el resultado.'}</p>}
        {status?.online && !unavailable && status.nextAutomaticAt > status.checkedAt && <p>Próxima ventana automática · {date(status.nextAutomaticAt)}</p>}
        {job?.status === 'pending' && <p>Pedido de {date(job.createdAt)}. Vence en una hora si la PC no lo toma.</p>}
        <p>{status?.presenceEnabled ? 'Detección de bajas habilitada. Requiere dos informes completos consecutivos.' : 'Detección de bajas pendiente de informes válidos consecutivos.'}</p>
        {!!status?.events?.length && <details><summary>Actividad reciente ({status.events.length})</summary>
          <ol className="sync-history">{status.events.map((e,i) => <li key={e.at + '-' + i}>
            <small>{date(e.at)}</small> · {historyLabels[e.type] || e.type}
            {e.automatic != null && (e.automatic ? ' · Automático' : ' · Solicitado desde Agenda')}
            {e.recovered && ' · Sincronización recuperada'}
            {e.result === 'unchanged' && ' · Sin cambios'}{e.result === 'imported' && ' · Importado'}
            {e.importedAt && e.type === 'error' && ' · Importación guardada'}
            {e.count != null && ' · ' + e.count + ' cuentas'}{e.code && ' · ' + e.code}
          </li>)}</ol>
        </details>}
        {administrator && <section>
          <h3>Conectar la PC Windows</h3>
          <p>La clave se guarda en la PC del conector con Conectar.ps1. Generar otra invalida la anterior.</p>
          {token ? <><label>Clave de conexión (se muestra una sola vez)<input readOnly value={token} autoComplete="off" onFocus={e => e.target.select()} /></label><p>Guardala únicamente en la PC del conector. Al cerrar se oculta.</p></>
            : confirm ? <>
              <p>{confirm.action === 'cancel' ? '¿Cancelar este pedido sin iniciar? Si la PC ya lo tomó, la ejecución continuará.' : '¿Generar la clave de conexión? Tendrás que guardarla en la PC para restablecer el acceso.'}</p>
              <div className="customer-sync-control">
                <button className="secondary" disabled={busy} onClick={() => setConfirm(null)}>Volver</button>
                <button className="primary" disabled={busy || unavailable} onClick={() => execute(confirm.action)}>{busy ? 'Procesando…' : 'Confirmar'}</button>
              </div>
            </> : job?.status === 'pending'
              ? <button className="secondary" disabled={busy || unavailable} onClick={() => setConfirm({action:'cancel',jobId:job.id})}>Cancelar solicitud pendiente</button>
              : <button className="secondary" disabled={busy || !status || unavailable || active} onClick={() => setConfirm({action:'token'})}>Generar clave de conexión</button>}
        </section>}
        {error && <p role="alert">{error}</p>}
      </div>
    </div>, document.body)}
  </div>
}
