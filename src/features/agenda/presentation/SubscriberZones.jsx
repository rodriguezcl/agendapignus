import React, { useEffect, useRef, useState } from 'react'
import { requestJson } from '../../../infrastructure/http/json-request.mjs'
import { usePermissions } from '../../../presentation/contexts/permissions-context.jsx'
import { InstallationZonesButton } from '../../customers/presentation/AccountAlarmZones.jsx'
import './subscriber-zones.css'

export default function SubscriberZones({ task, customers = [], installationRecord }) {
  const { can } = usePermissions()
  if (!can('accounts.view') || !can('service.documents.read') ||
    task.newCustomer || task.subscriberReservation) return null

  const account = String(task.clientAccount || '').trim().toUpperCase()
  const customer = task.customerId
    ? customers.find(item => String(item.customerId) === String(task.customerId))
    : account && customers.find(item => String(item.account || '').trim().toUpperCase() === account)
  if (!customer?.customerId || !(customer.kind === 'subscriber' || /^PIG-/i.test(customer.account))) return null

  return <ZoneDisclosure key={customer.customerId} customer={customer} installationRecord={installationRecord} />
}

function ZoneDisclosure({ customer, installationRecord }) {
  const { customerId } = customer
  const section = useRef(null)
  const [visible, setVisible] = useState(false)
  const [open, setOpen] = useState(false)
  const [count, setCount] = useState(null)
  const [zones, setZones] = useState(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!window.IntersectionObserver) {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      setVisible(true)
    })
    observer.observe(section.current)
    return () => observer.disconnect()
  }, [])

  const view = open ? 'current-zones' : visible && count === null ? 'zone-count' : ''
  useEffect(() => {
    if (!view) return
    const controller = new AbortController()
    const { signal } = controller
    const params = new URLSearchParams({ customerId, view })
    requestJson('/api/customers/alarm-zone-profile?' + params, { signal, cache: 'no-store' })
      .then(result => {
        if (signal.aborted) return
        if (!Number.isInteger(result?.count) || result.count < 0 ||
          (view === 'current-zones' && (!Array.isArray(result.zones) || result.zones.length !== result.count))) {
          throw new Error('No se pudieron consultar las zonas.')
        }
        setCount(result.count)
        if (view === 'current-zones') setZones(result.zones)
      })
      .catch(failure => { if (!signal.aborted) setError(failure.message) })
    return () => controller.abort()
  }, [customerId, view, retry])

  return <details className="weekly-subscriber-zones" ref={section} onToggle={event => {
    setZones(null)
    setError('')
    setOpen(event.currentTarget.open)
  }}>
    <summary>Zonas del abonado{count !== null ? ` (${count})` : error ? ' · No disponible' : '…'}</summary>
    {open && (error ? <div role="alert">{error} <button title="Volvé a consultar las zonas del abonado." type="button" className="secondary"
      onClick={() => { setError(''); setRetry(value => value + 1) }}>Reintentar</button></div>
      : !zones ? <p role="status">Consultando zonas…</p>
        : !zones.length ? <p>Sin zonas registradas.</p>
          : <div className="weekly-zone-list">
            <table aria-label="Zonas vigentes del abonado">
              <thead><tr><th>Zona</th><th>Nombre</th><th>Atributo</th><th>Sensor</th></tr></thead>
              <tbody>{zones.map(zone => <tr key={zone.number}>
                <th scope="row">{String(zone.number).padStart(2, '0')}</th>
                <td>{zone.name || 'Nombre pendiente'}</td>
                <td>{zone.attribute || 'Pendiente'}</td>
                <td>{(zone.sensor === 'Otro' ? zone.sensorOther : zone.sensor) || 'Pendiente'}</td>
              </tr>)}</tbody>
            </table>
          </div>)}
    {open && zones && <InstallationZonesButton record={installationRecord} customers={[customer]} count={count}
      onSaved={() => setRetry(value => value + 1)} />}
  </details>
}
