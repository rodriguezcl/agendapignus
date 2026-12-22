import { noticeFreshness, scheduleNotices } from '../../../infrastructure/http/notice-freshness.mjs'
import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import AlarmZonesEditor from '../../../components/AlarmZonesEditor.jsx'
import AlarmZonesSection, { AlarmZoneReport } from '../../../components/AlarmZonesSection.jsx'
import EditorModal from '../../../components/ui/EditorModal.jsx'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import zonesModel from '../../../../api/_lib/alarm-zones.cjs'
import { usePermissions } from '../../../presentation/contexts/permissions-context.jsx'
import { sameAccountZones, saveAccountZones } from '../application/account-zone-save.mjs'

const endpoint = '/api/customers/alarm-zone-profile'
const read = (params, signal) => requestJson(endpoint + '?' + new URLSearchParams(params), { signal, cache: 'no-store' })
const write = payload => requestJson(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
const changed = () => window.dispatchEvent(new Event('account-alarm-zones-changed'))
const dateTime = value => new Date(value).toLocaleString('es-AR', { timeZone: 'America/Argentina/Buenos_Aires' })
const empty = []

function ZoneList({ profile }) {
  if (!profile?.zones.length) return <p>Sin zonas registradas.</p>
  return <AlarmZoneReport report={profile} showMetadata={false} />
}

function ProfileUpdatedAt({ profile }) {
  if (!profile?.updatedAt || !Number.isFinite(Date.parse(profile.updatedAt))) return null
  return <p><strong>Última actualización de zonas</strong> · <time dateTime={profile.updatedAt}>{dateTime(profile.updatedAt)}</time>
    {profile.updatedBy && ` · ${profile.updatedBy}`}</p>
}

function ZoneChanges({ change }) {
  const description = zone => [zone?.name, zone?.attribute, zone?.sensor === 'Otro' ? zone.sensorOther : zone?.sensor].filter(Boolean).join(' · ')
  return <ul className="alarm-zone-changes">{change.differences.map(({ number, before, after }) => <li key={number}>
    <strong>Zona {number} · {before && after ? 'Modificada' : after ? 'Agregada' : 'Retirada'}</strong>
    {before && <p>Antes · {description(before)}</p>}
    {after && <p>Ahora · {description(after)}</p>}
  </li>)}</ul>
}

export function InstallationZonesButton({ record, customers = empty, count, onSaved }) {
  const { user, can } = usePermissions()
  const [open, setOpen] = useState(false)
  if (user?.roleCode !== 'administrator' || !can('accounts.view') || !can('service.documents.read') ||
    !record?.id || !zonesModel.installation(record) || record.subscriberReservation ||
    ['Cancelado', 'Reprogramado'].includes(record.status) || record.technicalStatus === 'Cancelado') return null
  const account = String(record.clientAccount || record.client?.trim().split(/\s+/)[0] || '').trim().toUpperCase()
  const customer = record.customerId
    ? customers.find(item => String(item.customerId) === String(record.customerId))
    : customers.find(item => account && String(item.account || '').trim().toUpperCase() === account)
  if (!customer || !(customer.kind === 'subscriber' || /^PIG-/i.test(customer.account))) return null
  return <>
    <button type="button" className="secondary" title="Abrí el editor de zonas del abonado." onClick={() => setOpen(true)}>
      {count === 0 ? 'Cargar zonas' : 'Cargar o editar zonas'}
    </button>
    {open && <AccountAlarmZones key={record.id} recordId={record.id} onClose={() => setOpen(false)} onSaved={onSaved} />}
  </>
}

export function AccountAlarmZones({ customerId, recordId, onClose, onBusyChange, onSaved }) {
  const [data, setData] = useState(null)
  const [draft, setDraft] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [saved, setSaved] = useState(false)
  const [reload, setReload] = useState(0)
  const [open, setOpen] = useState(Boolean(recordId))
  const saving = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    read(recordId ? { recordId } : { customerId }, controller.signal).then(result => {
      if (controller.signal.aborted) return
      setData(result)
      setConflict(false)
    }).catch(error => { if (!controller.signal.aborted) setError(error.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [customerId, recordId, reload])

  async function save(event) {
    event.preventDefault()
    event.stopPropagation()
    if (saving.current || busy || loading || conflict || !data?.canEdit || !dirty) return
    saving.current = true
    setBusy(true)
    setError('')
    setSaved(false)
    try {
      const result = await saveAccountZones(recordId ? { recordId } : { customerId }, data.profile, draft, { write, read })
      changed()
      if (recordId) {
        close()
        onSaved?.()
        return
      }
      setData(previous => ({ ...previous, ...result }))
      setDraft(null)
      setSaved(true)
      setReload(value => value + 1)
    } catch (error) {
      setError(error.message)
      setConflict(error.status === 409)
    } finally {
      saving.current = false
      setBusy(false)
    }
  }

  const profile = data?.profile
  const pending = draft && draft.some(zonesModel.zoneHasData) && draft.some(zone => zonesModel.zoneHasData(zone) && !zonesModel.zoneComplete(zone))
  const dirty = Boolean(draft && !sameAccountZones(draft, profile?.zones || empty))
  const feedback = <>
    {loading && <p role="status">Consultando zonas…</p>}
    {error && <div role="alert"><p>{error}</p>{(conflict || !data) && <button title="Descartá el borrador y cargá la ficha vigente." type="button" className="secondary" onClick={() => {
      setDraft(null)
      setReload(value => value + 1)
    }}>{conflict ? 'Descartar borrador y actualizar' : 'Reintentar'}</button>}</div>}
    {saved && <p role="status">Zonas guardadas en la ficha del abonado.</p>}
  </>
  const close = () => { setOpen(false); setDraft(null); setSaved(false); onClose?.() }

  return <>
    {!recordId && <section className="alarm-zones-section" aria-label="Ficha vigente de zonas">
      <h3>Ficha vigente de zonas</h3>
      {!open && feedback}
      {profile?.source === 'installation' && <p>Tomada del último informe de instalación.</p>}
      <ProfileUpdatedAt profile={profile} />
      {!loading && profile && <ZoneList profile={profile} />}
      {data?.canEdit && <button title="Abrí el editor de zonas de esta cuenta." type="button" className="secondary" disabled={loading} onClick={() => setOpen(true)}>
        {profile?.zones.length ? 'Editar zonas' : 'Cargar zonas'}
      </button>}
      {profile && <AlarmZonesSection customerId={customerId} accountProfile={profile} onBusyChange={onBusyChange} />}
      {Boolean(data?.changes?.length) && <details><summary>Historial de cambios de la ficha ({data.changes.length})</summary>
        {data.changes.map(change => <article key={change.id} className="alarm-zone-saved">
          <p>{change.updatedBy} · {dateTime(change.updatedAt)}{change.service && ` · ${change.service}`}</p>
          <ZoneChanges change={change} />
        </article>)}
      </details>}
    </section>}
    {open && createPortal(<EditorModal active title="Zonas del abonado" eyebrow="ALARMA" busy={busy} dirty={dirty} onClose={close}>
      {(!data?.canEdit || loading) && feedback}
      <ProfileUpdatedAt profile={profile} />
      {!loading && profile && (data.canEdit ? <form className="account-alarm-zones-form" onSubmit={save}>
        {profile.source === 'installation' && <p>Ficha inicial tomada del informe de instalación.</p>}
        {!profile.zones.length && !draft?.length && <p>Sin zonas registradas.</p>}
        <AlarmZonesEditor key={profile.version} account value={draft || profile.zones} onChange={setDraft} disabled={busy || conflict} />
        {pending && <p>Las zonas con datos faltantes quedarán pendientes de completar.</p>}
        {feedback}
        <button title="Guardá la ficha de zonas de esta cuenta." type="submit" className="primary" disabled={busy || conflict || !dirty}>{busy ? 'Guardando…' : 'Guardar zonas'}</button>
      </form> : <ZoneList profile={profile} />)}
    </EditorModal>, document.querySelector('.app-shell') || document.body)}
  </>
}

export function AccountAlarmZoneNotice({ id, onResolved, onBusyChange }) {
  const [change, setChange] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [verified, setVerified] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    read({ view: 'change', id }, controller.signal).then(({ change }) => {
      if (!controller.signal.aborted) setChange(change)
    }).catch(error => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [id])
  async function confirm() {
    if (busy || !verified) return
    setBusy(true)
    setError('')
    onBusyChange?.(true)
    try {
      await write({ action: 'confirm', id })
      changed()
      onResolved?.()
    } catch (error) { setError(error.message) }
    finally { setBusy(false); onBusyChange?.(false) }
  }
  return <section className="alarm-zones-section">
    {error && <p role="alert">{error}</p>}
    {!change && !error && <p role="status">Consultando el cambio…</p>}
    {change && <>
      <p><strong>{change.account} · {change.customerName}</strong></p>
      <p>{change.updatedBy} · {dateTime(change.updatedAt)}{change.service && ` · ${change.service} del ${change.serviceDate.split('-').reverse().join('/')}`}</p>
      <ZoneChanges change={change} />
      {change.confirmedAt ? <p>Actualización confirmada por {change.confirmedBy}.</p> : <>
        <label className="alarm-zone-verify"><input type="checkbox" checked={verified} disabled={busy}
          onChange={event => setVerified(event.target.checked)} />Confirmé estos cambios en SoftGuard</label>
        <button title="Registrá que verificaste la carga de zonas en SoftGuard." type="button" className="primary" disabled={!verified || busy} onClick={confirm}>Registrar confirmación</button>
      </>}
    </>}
  </section>
}

export function useAccountAlarmZoneNotices(enabled, userKey) {
  const [snapshot, setSnapshot] = useState(null)
  useEffect(() => {
    setSnapshot(null)
    if (!enabled) return
    const controller = new AbortController()
    let loading = false
    let queued = false
    const freshness = noticeFreshness()
    async function refresh(event) {
      if (freshness.skip(event)) return
      if (document.hidden || controller.signal.aborted) return
      if (loading) { if (event?.type !== 'focus' && event?.type !== 'visibilitychange') queued = true; return }
      poll.requested()
      loading = true
      try {
        const result = await read({ view: 'notifications' }, controller.signal)
        if (!controller.signal.aborted && Array.isArray(result.notifications) &&
            result.notifications.every(item => item?.id && typeof item.title === 'string')) {
          freshness.received()
          setSnapshot({ userKey, items: result.notifications })
        }
      } catch (error) {
        if (!controller.signal.aborted && [401, 403].includes(error.status)) setSnapshot(null)
      } finally {
        loading = false
        if (queued) { queued = false; void refresh() }
      }
    }
    const poll = scheduleNotices('zones', refresh, 30000)
    window.addEventListener('focus', refresh)
    window.addEventListener('account-alarm-zones-changed', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      controller.abort()
      poll.stop()
      window.removeEventListener('focus', refresh)
      window.removeEventListener('account-alarm-zones-changed', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [enabled, userKey])
  const ready = Boolean(enabled && snapshot?.userKey === userKey)
  return { ready, items: ready ? snapshot.items : empty }
}
