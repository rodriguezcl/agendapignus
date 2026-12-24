import ServiceMaterialsSummary from '../../services/presentation/ServiceMaterialsSummary.jsx'
import { ContactScope } from './ContactScope.jsx'
import agendaGate from '../../../../api/_lib/technician-agenda-gate.cjs'
import permissionPolicy from '../../../../api/_lib/permission-catalog.cjs'
import privacy from '../../../../api/_lib/technician-contact.cjs'
import controlPause from '../../../../api/_lib/vehicle-controls-pause.cjs'
import CctvRequirement from '../../../components/CctvRequirement.jsx'
import ServicePlans, { isCameraService, useServicePlans } from './ServicePlans.jsx'
import addressChange from '../../../../api/_lib/address-change.cjs'
import AddressChangeFields from '../../../components/AddressChangeFields.jsx'
import alarmZoneModel from '../../../../api/_lib/alarm-zones.cjs'
import { AccountAlarmZones } from '../../customers/presentation/AccountAlarmZones.jsx'
import { isGranular } from '../../../domain/access/permissions.mjs'
import { usePermissions } from '../../../presentation/contexts/permissions-context.jsx'
import { canReadRecord, canWriteRecord } from '../../../domain/access/record-scope.mjs'
import FollowupSummary from '../../followups/FollowupSummary.jsx'
import useTicketNotifications from '../../tickets/useTicketNotifications.mjs'
import NotificationCenter from '../../../components/NotificationCenter.jsx'
import { selectTechnicianPendingNotifications } from '../../../domain/dashboard/dashboard-notifications.mjs'
import React, { useState, useRef, useMemo, useEffect, Suspense, lazy } from "react";
import { TechnicianPortalErrorBoundary } from "../../../presentation/components/TechnicianPortalErrorBoundary.jsx";
import { fetchWithTimeout } from "../../../infrastructure/http/fetch-timeout.mjs";
import { currentLocalDate, prettyDate } from "../../../presentation/formatting.mjs";
import { technicianAgendaCutoff, technicianRecordResolved, technicianAgendaServices, completedTechnicianHistory, filterTechnicianHistory, overdueVehicleControls, technicianTeamLabel, blockingOverdueVehicleControl, technicianAgendaGroups } from "../../../domain/technicians/technician-history.mjs";
import { setVehicleControlAssignedRecords, vehicleControlIsOpen, vehicleControlWindowLabel } from "../../../domain/vehicles/vehicle-control-window.mjs";
import { servicePhotoUrl } from "../../attachments/application/service-photo.mjs";
import { manageDrawerFocus } from "../../../infrastructure/browser/drawer-focus.mjs";
import { vehicleLabel } from "../../../domain/vehicles/vehicle-controls.mjs";
import { serviceHasStarted } from "../../../domain/agenda/service-start.mjs";
import { serviceDirections } from "../../../domain/customers/customer-location.mjs";
import Icon, { createIconElement } from "../../../components/ui/Icon.jsx";
import { startTechnicianService } from "../../../infrastructure/http/technician-start.mjs";
import { prettyReportDateTime } from "../../agenda/application/agenda-model.mjs";
import { isAdvanceRequestActive } from "../../../domain/agenda/advance-request-active.mjs";
import { submitTechnicianStatus } from "../../../infrastructure/http/technician-status.mjs";
import RefreshButton from "../../../components/ui/RefreshButton.jsx";
import SystemState from "../../../components/ui/SystemState.jsx";
import { Confirm } from "../../../presentation/components/Confirm.jsx";
import VehicleInsuranceDownload from "../../../components/VehicleInsuranceDownload.jsx";
import Attachments from "../../../components/Attachments.jsx";
import { technicianVisibleServiceExtras, formatCurrencyAmount, serviceTitleFormStatus } from "../../services/application/service-fields.mjs";
import { serviceTypesLabel } from "../../../domain/services/multi-service.mjs";
import { journeyLabel, journeyReportType } from "../../../components/ServiceJourneys.jsx";
import TechnicianServiceMap from "../../../components/TechnicianServiceMap.jsx";
import { technicianCrewLabel } from "../../../domain/agenda/technician-crew-label.mjs";
import ReschedulingHistory from "../../../components/ReschedulingHistory.jsx";
import TechnicianReportModal from "../../../components/TechnicianReportModal.jsx";
import { CustomerServiceHistory } from "../../customers/presentation/CustomerServiceHistory.jsx";
import { serviceAdvanceRepository } from "../../../infrastructure/repositories/service-advance-repository.mjs";

const Tickets = lazy(() => import('../../tickets/Tickets.jsx'))
const CctvServices = lazy(() => import('../../cctv/presentation/CctvServices.jsx'))
const PersonalInventory = lazy(() => import('../../inventory/presentation/PersonalInventory.jsx'))
const Budgets = lazy(() => import('../../budgets/presentation/Budgets.jsx'))

export const TechnicianHelpCenter = lazy(() => import('../../../HelpCenter.jsx').then(module => ({ default: module.TechnicianHelpCenter })))

export function showAdvanceRequestConfirmation(record, onRequested) {
  const layer = document.createElement('div'); layer.className = 'modal-layer'; layer.setAttribute('role', 'presentation')
  const modal = document.createElement('div'); modal.className = 'modal confirm-modal'; modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', 'Confirmar inicio anticipado')
  const icon = document.createElement('span'); icon.className = 'confirm-icon'; icon.textContent = '↥'
  const title = document.createElement('h2'); title.textContent = 'Adelantar servicio'
  const detail = document.createElement('p'); detail.textContent = `¿Querés iniciar ahora el servicio de ${record.client}? Se registrará la hora real de inicio. El horario original es ${record.time || record.scheduledTime}.`
  const error = document.createElement('div'); error.className = 'notice confirm-error'; error.hidden = true; error.setAttribute('role', 'alert')
  const actions = document.createElement('div'); actions.className = 'confirm-actions'
  const cancel = document.createElement('button'); cancel.title = "Volvé sin iniciar el servicio."; cancel.type = 'button'; cancel.className = 'secondary'; cancel.textContent = 'Cancelar'
  const confirm = document.createElement('button'); confirm.title = "Confirmá el inicio anticipado del servicio."; confirm.type = 'button'; confirm.className = 'primary'; confirm.textContent = 'Adelantar e iniciar'
  const close = () => { if (!confirm.disabled) layer.remove() }
  cancel.onclick = close
  confirm.onclick = async () => {
    confirm.disabled = true; cancel.disabled = true; confirm.textContent = 'Enviando…'; error.hidden = true
    try {
      const data = await serviceAdvanceRepository.request(record.id)
      await onRequested(data.record)
      layer.remove()
    } catch (requestError) {
      error.textContent = requestError.message || 'No se pudo enviar la solicitud.'
      error.hidden = false; confirm.disabled = false; cancel.disabled = false; confirm.textContent = 'Adelantar e iniciar'
    }
  }
  layer.addEventListener('mousedown', event => { if (event.target === layer) close() })
  const escape = event => { if (event.key === 'Escape') { close(); document.removeEventListener('keydown', escape) } }
  document.addEventListener('keydown', escape)
  const observer = new MutationObserver(() => { if (!layer.isConnected) { document.removeEventListener('keydown', escape); observer.disconnect() } })
  observer.observe(document.body, { childList: true })
  actions.append(cancel, confirm); modal.append(icon, title, detail, error, actions); layer.append(modal); document.body.append(layer)
}

export function PersonalTechnicalServices({ user, agendaNoticeState, budgetNoticeState, inventoryNoticeState, sharedTicketNotices, logout, sessionInvalidated, onBack }) {
  // Keep technical snapshots isolated from management autosave and permissions.
  const [history, setHistory] = useState([])
  const [vehicles, setVehicles] = useState([])
  const [weekly, setWeekly] = useState({})
  return <TechnicianPortalErrorBoundary logout={logout}><TechnicianPortal {...{ user, history, setHistory, weekly, setWeekly, vehicles, setVehicles, agendaNoticeState, budgetNoticeState, inventoryNoticeState, sharedTicketNotices, logout, sessionInvalidated, onBack }} /></TechnicianPortalErrorBoundary>
}

export async function loadPersonalTechnicalState(revision, day) {
  const response = await fetchWithTimeout('/api/technician/state' + (revision == null ? '' : `?${new URLSearchParams({ revision: String(revision), day })}`), { credentials: 'same-origin' })
  const data = await response.json()
  if (!response.ok) throw Object.assign(new Error(data.error || 'No se pudieron cargar los servicios.'), { status: response.status })
  return data
}

export function TechnicianPortal({ user, history, setHistory, weekly = {}, setWeekly, vehicles = [], setVehicles, agendaNoticeState, budgetNoticeState, inventoryNoticeState, sharedTicketNotices, logout, sessionInvalidated, onBack }) {
  const { can, user: permissionUser } = usePermissions()
  const permissionSubject = permissionUser || user
  const canViewVehicles = can('vehicle.insurance.read') || can('vehicle.documents.read')
  const canReport = (record, type) => canWriteRecord(record, permissionSubject) && can(record.vehicleControl ? 'technical.vehicleControl' : type === 'Avance registrado' ? 'technical.progress' : type === 'Cancelado' ? 'technical.cancel' : type === 'Reprogramación solicitada' ? 'technical.reschedule' : 'technical.complete')
  const [draft, setDraft] = useState(null)
  const [zonesRecordId, setZonesRecordId] = useState(null)
  const [zonesSaved, setZonesSaved] = useState(false)
  useEffect(() => {
    if (!zonesSaved) return
    const timer = window.setTimeout(() => setZonesSaved(false), 4000)
    return () => window.clearTimeout(timer)
  }, [zonesSaved])
  const [attachmentDrafts, setAttachmentDrafts] = useState({})
  const [attachmentsPreparing, setAttachmentsPreparing] = useState({})
  const updateAttachments = (recordId, files) => setAttachmentDrafts(previous => ({ ...previous, [recordId]: files }))
  const updatePreparing = (recordId, preparing) => setAttachmentsPreparing(previous => ({ ...previous, [recordId]: Math.max(0, (previous[recordId] || 0) + (preparing ? 1 : -1)) }))
  const hasPendingAttachments = Object.values(attachmentDrafts).some(files => files.length > 0)
  const attachmentOperationsBusy = Object.values(attachmentsPreparing).some(count => count > 0)
  const [confirm, setConfirm] = useState(null)
  const [view, setView] = useState('agenda')
  const [agendaReady, setAgendaReady] = useState(false)
  const refreshAgenda = useRef(null)
  const [ticketRequest, setTicketRequest] = useState(null)
  const [budgetRequest, setBudgetRequest] = useState(null)
  const canSeeTicketNotices = can('notifications.tickets')
  const localTicketNotices = useTicketNotifications({ enabled: canSeeTicketNotices && !sharedTicketNotices, userKey: user.id })
  const ticketNotificationState = canSeeTicketNotices && sharedTicketNotices ? sharedTicketNotices : localTicketNotices
  const contactPending = useMemo(() => permissionPolicy.roleCode(user) === 'technician'
    ? agendaGate.pendingContacts(history, user) : agendaGate.noPendingContacts, [user, history])
  const ticketNotices = ticketNotificationState.items.map(item => contactPending.active &&
    (contactPending.ticket({ ...item, id: item.target?.ticketId }) || (!item.customerId && !item.clientAccount))
    ? privacy.notice(item, item.title?.match(/Ticket#(\d+)/)?.[1]) : item)
  const budgetNotices = (budgetNoticeState?.items || []).map(item => contactPending.active &&
    (contactPending(item) || (!item.customerId && !item.clientAccount))
    ? { ...item, detail: 'Consultá la solicitud de presupuesto.' } : item)
  const requestTicketNavigation = proceed => { const event = new CustomEvent('pignus:before-navigate', { cancelable: true, detail: { proceed } }); if (window.dispatchEvent(event)) proceed() }
  const openTicket = detail => requestTicketNavigation(() => { setTicketRequest(detail); setView('tickets'); setMenuOpen(false) })
  const today = currentLocalDate()
  const pendingNotices = useMemo(() => selectTechnicianPendingNotifications({
    history, weekly, today, user: permissionSubject
  }), [history, weekly, today, permissionSubject])
  const personalReturnNotices = inventoryNoticeState?.items?.filter(item => item.target?.type === 'personal-returns') || []
  const openNotice = notice => {
    if (notice.target.type === 'personal-returns') return requestTicketNavigation(() => { setView('returns'); setMenuOpen(false) })
    if (notice.target.type === 'ticket') return openTicket({ ticketId: notice.target.ticketId })
    if (notice.target.type === 'budget' && can('budgets.view')) return requestTicketNavigation(() => {
      setBudgetRequest({ id: notice.target.id })
      setView('budgets')
      setMenuOpen(false)
    })
    if (notice.target.type === 'technician-pending') return requestTicketNavigation(() => {
      setView('agenda')
      setMenuOpen(false)
      void refreshAgenda.current?.()
    })
    if (notice.target.type === 'technician-agenda') requestTicketNavigation(() => {
      agendaNoticeState.open(notice)
      setView('agenda')
      setMenuOpen(false)
      void refreshAgenda.current?.()
    })
  }
  const notificationCenter = (personalReturnNotices.length > 0 || agendaNoticeState?.enabled || pendingNotices.length > 0 || can('notifications.tickets') || can('budgets.view')) && <NotificationCenter key={user.id} userKey={user.id}
    notifications={[...(agendaNoticeState?.items || []), ...pendingNotices, ...personalReturnNotices, ...budgetNotices, ...ticketNotices]}
    readySources={{ operational: agendaReady, inventory: inventoryNoticeState?.ready, technicianAgenda: agendaNoticeState?.ready, budgets: budgetNoticeState?.ready, tickets: ticketNotificationState.ready }} onSelect={openNotice} />
  const selectedNotice = agendaNoticeState?.selected
  const agendaNotice = selectedNotice && <div className="technician-agenda-notice" role="status">
    <div><strong>{selectedNotice.title}</strong><p>{selectedNotice.detail}</p></div>
    <button type="button" className="secondary" aria-label="Ocultar aviso de agenda" title="Ocultá el aviso de cambio en tu agenda." onClick={agendaNoticeState.dismiss}><Icon name="close" size={16} /></button>
  </div>
  useEffect(() => { const open = event => { if (can('tickets.view')) openTicket(event.detail) }; window.addEventListener('open-ticket', open); return () => window.removeEventListener('open-ticket', open) }, [can])
  const [menuOpen, setMenuOpen] = useState(false)
  const [historySearch, setHistorySearch] = useState('')
  const [customerHistoryRecord, setCustomerHistoryRecord] = useState(null)
  const [clock, setClock] = useState(Date.now())
  const [connectionStatus, setConnectionStatus] = useState(() => navigator.onLine ? 'online' : 'offline')
  const [expandedCards, setExpandedCards] = useState(() => new Set())
  const [startingId, setStartingId] = useState(null)
  const [startError, setStartError] = useState(null)
  const starting = useRef(false)
  const startVersion = useRef(0)
  const resolved = technicianRecordResolved
  const readControls = can('vehicle.controls.read'), readServices = can('records.read')
  const assignedServices = useMemo(() => history.filter(record =>
    (record.vehicleControl ? readControls : readServices) &&
    record.technicianIds?.some(id => String(id) === String(user.id)) &&
    !controlPause.pausedVehicleControl(record, weekly) && canReadRecord(record, permissionSubject)
  ).sort((a, b) => `${a.date}-${a.time || ''}`.localeCompare(`${b.date}-${b.time || ''}`)),
  [history, weekly, permissionSubject, user.id, readControls, readServices])
  setVehicleControlAssignedRecords(assignedServices)
  const agendaCutoff = technicianAgendaCutoff(assignedServices, null, today, weekly)
  const showHistory = view === 'history' && can('technical.history')
  const completedServices = useMemo(() => showHistory ? completedTechnicianHistory(assignedServices, user) : [], [assignedServices, showHistory, user])
  const services = view === 'agenda' ? technicianAgendaServices(assignedServices, today, weekly) : showHistory ? filterTechnicianHistory(completedServices, historySearch) : []
  const cameraServices = view === 'agenda' && can('cctv.view') ? services.filter((record, index) =>
    isCameraService(record) && (index === 0 || resolved(services[index - 1])) &&
    !blockingOverdueVehicleControl(services, index, today, weekly)) : []
  const servicePlans = useServicePlans(cameraServices, user.id)
  useEffect(() => {
    if (!hasPendingAttachments && !attachmentOperationsBusy) return undefined
    const preventLoss = event => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', preventLoss)
    return () => window.removeEventListener('beforeunload', preventLoss)
  }, [hasPendingAttachments, attachmentOperationsBusy])
  useEffect(() => {
    const refreshClock = () => setClock(Date.now())
    const interval = window.setInterval(refreshClock, 30000)
    window.addEventListener('focus', refreshClock)
    document.addEventListener('visibilitychange', refreshClock)
    return () => { window.clearInterval(interval); window.removeEventListener('focus', refreshClock); document.removeEventListener('visibilitychange', refreshClock) }
  }, [])
  useEffect(() => {
    // Todos los integrantes de un equipo consultan el mismo registro compartido.
    // Así, al informar un estado un compañero, se retira o actualiza para los demás.
    let refreshing = false
    let stopped = false
    let loadedRevision = null
    let loadedDay = null
    const refreshSharedAgenda = async () => {
      if (stopped || refreshing || document.visibilityState === 'hidden') return
      if (!navigator.onLine) { setConnectionStatus('offline'); return }
      refreshing = true
      // La actualización periódica es silenciosa para no desplazar controles
      // mientras el técnico está interactuando con una tarjeta.
      try {
        const day = currentLocalDate()
        const version = startVersion.current
        const data = await loadPersonalTechnicalState(loadedDay === day ? loadedRevision : null, day)
        if (version !== startVersion.current) return
        if (!stopped && Number.isFinite(Number(data?.revision))) { loadedRevision = Number(data.revision); loadedDay = day }
        if (!stopped && Array.isArray(data?.history)) { setHistory(data.history); setAgendaReady(true) }
        if (!stopped && Array.isArray(data?.vehicles)) setVehicles?.(data.vehicles)
        if (!stopped && data?.agenda?.weekly) setWeekly?.(data.agenda.weekly)
        if (!stopped) setConnectionStatus('online')
      } catch (error) {
        if (error.status === 401 && !stopped) sessionInvalidated(error.message)
        else if (!stopped) setConnectionStatus(navigator.onLine ? 'failed' : 'offline')
        // La agenda visible no se descarta ante un fallo temporal de conectividad.
      } finally {
        refreshing = false
      }
    }
    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'hidden') void refreshSharedAgenda()
    }
    const markOffline = () => setConnectionStatus('offline')
    // La sesión puede quedar abierta mientras un coordinador agrega otro trabajo.
    // En móviles, volver desde segundo plano dispara pageshow/visibilitychange pero
    // no necesariamente focus, por eso sincronizamos en todos esos ciclos.
    refreshAgenda.current = refreshSharedAgenda
    void refreshSharedAgenda()
    const interval = window.setInterval(refreshWhenVisible, 15000)
    window.addEventListener('focus', refreshWhenVisible)
    window.addEventListener('pageshow', refreshWhenVisible)
    window.addEventListener('online', refreshWhenVisible)
    window.addEventListener('offline', markOffline)
    document.addEventListener('visibilitychange', refreshWhenVisible)
    return () => {
      stopped = true
      refreshAgenda.current = null
      window.clearInterval(interval)
      window.removeEventListener('focus', refreshWhenVisible)
      window.removeEventListener('pageshow', refreshWhenVisible)
      window.removeEventListener('online', refreshWhenVisible)
      window.removeEventListener('offline', markOffline)
      document.removeEventListener('visibilitychange', refreshWhenVisible)
    }
  }, [setHistory])
  useEffect(() => {
    const header = document.querySelector('.technician-header')
    if (!header) return undefined
    const desktopNavigation = document.createElement('aside')
    desktopNavigation.id = 'technician-navigation'
    desktopNavigation.setAttribute('aria-label', 'Menú técnico')
    desktopNavigation.className = `sidebar technician-sidebar ${menuOpen ? 'open' : ''}`
    desktopNavigation.innerHTML = '<div class="brand" aria-label="Pignus"></div><p class="nav-label">MÓDULOS</p><nav aria-label="Módulos técnicos"><button title="Consultá tus servicios asignados y sus horarios." data-view="agenda">▣ <span>Agenda técnica</span></button><button title="Consultá los servicios que ya informaste." data-view="history">◷ <span>Historial</span></button><button title="Consultá el estado de tus solicitudes." data-view="tickets">✓ <span>Tickets</span></button><button title="Consultá novedades, planos y equipos de las cuentas de tus servicios asignados." data-view="cctv"><span>Servicios de CCTV</span></button><button title="Consultá la documentación de los vehículos de la empresa." data-view="vehicles">▰ <span>Flota</span></button><button title="Consultá las instrucciones de uso y preguntas frecuentes." data-view="help">? <span>Centro de ayuda</span></button></nav><div class="sidebar-bottom">v2.0 · Agenda técnica</div>'
    const stockAnchor = desktopNavigation.querySelector('[data-view=history]')
    for (const [key, label, icon] of [['stock', 'Mi stock', 'package'], ['returns', 'Mis devoluciones', 'history']]) {
      const button = document.createElement('button')
      button.type = 'button'
      button.title = key === 'stock' ? 'Consultá los materiales que tenés en custodia.' : 'Revisá los materiales que debés devolver a Central.'
      button.dataset.view = key
      const text = document.createElement('span')
      text.textContent = label
      button.append(createIconElement(icon), text)
      stockAnchor.before(button)
    }
    if (can('budgets.view')) {
      const budgetsButton = document.createElement('button')
      budgetsButton.title = 'Consultá las solicitudes de presupuesto disponibles para tu cuenta.'
      budgetsButton.type = 'button'
      budgetsButton.dataset.view = 'budgets'
      const label = document.createElement('span')
      label.textContent = 'Presupuestos'
      budgetsButton.append(createIconElement('audit'), label)
      desktopNavigation.querySelector('[data-view=tickets]').after(budgetsButton)
    }
    desktopNavigation.querySelectorAll('button').forEach(button => {
      if ((button.dataset.view === 'history' && !can('technical.history')) || (button.dataset.view === 'vehicles' && !canViewVehicles)) { button.remove(); return }
      button.classList.toggle('active', button.dataset.view === view)
      button.onclick = () => requestTicketNavigation(() => {
        if (button.dataset.view === 'budgets') setBudgetRequest(null)
        setView(button.dataset.view)
        setMenuOpen(false)
      })
    })
    if (!can('tickets.view')) desktopNavigation.querySelector('[data-view=tickets]')?.remove()
    const cctvButton = desktopNavigation.querySelector('[data-view=cctv]')
    if (can('cctv.view')) cctvButton.prepend(createIconElement('cctv'))
    else cctvButton.remove()
    if (onBack) {
      const back = document.createElement('button'); back.title = "Volvé a los módulos de gestión desde la vista del técnico."
      back.type = 'button'; back.textContent = '← Volver a gestión'; back.onclick = () => requestTicketNavigation(onBack)
      desktopNavigation.querySelector('nav').prepend(back)
    }
    const mobileToggle = document.createElement('button'); mobileToggle.title = "Abrí el menú para consultar la agenda, el historial, los vehículos o la ayuda."
    mobileToggle.type = 'button'; mobileToggle.className = 'mobile-menu technician-mobile-menu'; mobileToggle.setAttribute('aria-label', 'Abrir menú'); mobileToggle.textContent = '☰'; mobileToggle.onclick = () => setMenuOpen(true)
    mobileToggle.setAttribute('aria-controls', desktopNavigation.id)
    mobileToggle.setAttribute('aria-expanded', String(menuOpen))
    header.insertBefore(mobileToggle, header.firstChild)
    document.body.appendChild(desktopNavigation)
    const backdrop = menuOpen ? document.createElement('button') : null
    if (backdrop) backdrop.title = 'Cerrá el menú lateral y volvé al contenido.'
    if (backdrop) { backdrop.type = 'button'; backdrop.className = 'backdrop technician-menu-backdrop'; backdrop.setAttribute('aria-label', 'Cerrar menú'); backdrop.onclick = () => setMenuOpen(false); document.body.appendChild(backdrop) }
    const releaseFocus = menuOpen ? manageDrawerFocus(desktopNavigation, {
      trigger: () => document.querySelector('.technician-mobile-menu'),
      onClose: () => setMenuOpen(false),
      backgroundRoots: [document.querySelector('.technician-page')]
    }) : () => {}
    return () => { releaseFocus(); mobileToggle.parentNode?.removeChild(mobileToggle); desktopNavigation.parentNode?.removeChild(desktopNavigation); backdrop?.parentNode?.removeChild(backdrop) }
  }, [view, menuOpen, can, canViewVehicles])
  useEffect(() => {
    if (['help', 'tickets', 'cctv', 'budgets', 'stock', 'returns'].includes(view)) return
    const title = document.querySelector('.technician-content h1')
    const help = document.querySelector('.technician-help')
    if (title) title.textContent = view === 'agenda' ? 'Pendientes, hoy y mañana' : view === 'history' ? 'Historial de servicios' : 'Flota'
    if (help) help.textContent = view === 'agenda' ? 'Los pendientes permanecen disponibles hasta que informes su estado.' : view === 'history' ? 'Consultá los servicios que ya informaste y el estado registrado en cada uno.' : 'Descargá la documentación vigente de los vehículos de la empresa.'
  }, [view])
  useEffect(() => {
    const help = document.querySelector('.technician-help')
    if (!help) return undefined
    document.querySelector('.technician-connection-status')?.remove()
    if (connectionStatus === 'online') return undefined
    const status = document.createElement('div')
    status.className = `technician-connection-status is-${connectionStatus}`
    status.setAttribute('role', 'status')
    status.setAttribute('aria-live', 'polite')
    const messages = {
      offline: ['Sin conexión', 'La agenda visible sigue disponible. Reconectate antes de informar un servicio.'],
      failed: ['No pudimos actualizar la agenda', 'Conservamos la información visible. Podés reintentar cuando mejore la conexión.']
    }
    const [title, detail] = messages[connectionStatus] || messages.failed
    status.innerHTML = `<b>${title}</b><span>${detail}</span>`
    help.insertAdjacentElement('afterend', status)
    return () => status.remove()
  }, [connectionStatus, view])
  const blocking = view === 'agenda' ? overdueVehicleControls(services, today, weekly)[0] : null
  const applyStart = updated => {
    // Descartar una lectura en vuelo que todavía traiga la visita sin iniciar.
    startVersion.current += 1
    setClock(Date.now())
    setHistory(previous => previous.map(item => String(item.id) === String(updated.id) ? { ...item, ...updated } : item))
  }
  const startVisit = async (record, early) => {
    if (starting.current || record.startedAt || !can('technical.start') || !canWriteRecord(record, permissionSubject)) return
    setStartError(null)
    if (early) return showAdvanceRequestConfirmation(record, applyStart)
    starting.current = true
    setStartingId(record.id)
    try {
      applyStart(await startTechnicianService(record.id))
    } catch (error) {
      setStartError({ id: record.id, message: error.message || 'No se pudo iniciar el servicio.' })
    } finally {
      starting.current = false
      setStartingId(null)
    }
  }
  const renderService = record => {
    const index = services.indexOf(record)
    const agenda = view === 'agenda'
    const visit = agenda && !record.vehicleControl
    const blocked = visit && blockingOverdueVehicleControl(services, index, today, weekly)
    const unlocked = !visit || (!blocked && (index === 0 || resolved(services[index - 1])))
    const done = resolved(record)
    const writable = unlocked && !done && canWriteRecord(record, permissionSubject)
    const earlyVehicleControl = record.vehicleControl && !vehicleControlIsOpen(record, clock)
    const scheduled = serviceHasStarted(record, clock)
    const canComplete = scheduled && (record.vehicleControl || Boolean(record.startedAt))
    const pending = isAdvanceRequestActive(record, clock)
    const early = visit && !scheduled && !pending && record.date === today && can('technical.advance')
    const canStart = visit && writable && !record.startedAt && !pending && can('technical.start') && (scheduled || early)
    const contact = !record.vehicleControl && unlocked && can('records.contact') && !record.contactPendingStart && (!agenda || Boolean(record.startedAt))
    const destination = contact && agenda ? serviceDirections(record) : null
    const phone = contact && agenda ? String(record.phone || '').replace(/[^+\d]/g, '') : ''
    const account = record.clientAccount || record.client || ''
    const linkedSubscriber = /^PIG-/i.test(account) || (record.customerId && !/^CLI-/i.test(account))
    const zones = visit && unlocked && can('service.documents.read') && alarmZoneModel.alarmService(record) && linkedSubscriber
    const historyAccess = unlocked && !record.vehicleControl && can('customer.history') && !record.subscriberReservation
    const reschedule = visit && writable && canReport(record, 'Reprogramación solicitada')
    const cancel = visit && writable && canReport(record, 'Cancelado')
    const preparing = Boolean(attachmentsPreparing[record.id])
    const reportType = journeyReportType(record, history)
    const journey = journeyLabel(record, history)
    const technicianExtras = (!isGranular(permissionSubject) || can('records.financial')) ? technicianVisibleServiceExtras(record) : {}
    const photo = can('service.documents.read') ? servicePhotoUrl(record) : ''
    const expanded = !visit || index === 0 || expandedCards.has(record.id)
    const status = record.technicalStatus || record.status || 'Pendiente'
    const statusClass = /cancel/i.test(status) ? 'tech-status-cancelado' : /reprogram/i.test(status) ? 'tech-status-reprogramacion' : /complet/i.test(status) ? 'tech-status-completado' : ''
    const classes = ['technician-service', !unlocked && 'locked', earlyVehicleControl && 'vehicle-control-early',
      record.vehicleControl && 'vehicle-control-card', blocked && 'blocked-by-vehicle-control',
      agenda && index === 0 && 'technician-next-service', !expanded && 'is-collapsed'].filter(Boolean).join(' ')
    const historyButton = historyAccess && <button type="button" title="Consultá los servicios anteriores y los informes de este cliente." className="secondary technician-customer-history" onClick={() => setCustomerHistoryRecord(record)}><Icon name="history" size={17} />Ver historial del cliente</button>
    return <React.Fragment key={record.id}>
      {agenda && index === 1 && <h2 className="technician-following-services">Siguientes servicios</h2>}
      <article className={classes}>
        {agenda && index === 0 && !record.startedAt && <p className="eyebrow technician-next-label">PRÓXIMO SERVICIO</p>}
        <div className="technician-service-head"><span>{index + 1}</span>
          <div><b>{record.time ? `${record.time} Hs` : 'Horario a confirmar'}</b><small>{prettyDate(record.date)}</small></div>
          <em className={`work-status ${done ? 'completado' : 'pendiente'} ${statusClass}`}>{visit && record.startedAt ? 'Iniciado' : status}</em>
        </div>
        <h2>{serviceTypesLabel(record)}</h2>
        {journey && <p className="journey-label">{journey} · {reportType === 'Avance registrado' ? 'Al terminar, registrá el avance. El servicio continúa en otra jornada.' : 'Última jornada programada.'}</p>}
        <p className="tech-client">{serviceTitleFormStatus(record).name}{agenda && record.bringSubscriberForm === true && <> <span className="subscriber-form-reminder">(FALTA FORMULARIO)</span></>}</p>
        {visit && index > 0 && <button type="button" className="secondary technician-detail-toggle" aria-expanded={expanded}
          onClick={() => setExpandedCards(previous => {
            const next = new Set(previous)
            if (expanded) next.delete(record.id)
            else next.add(record.id)
            return next
          })}><Icon name={expanded ? 'collapse' : 'eye'} />{expanded ? 'Ocultar detalle' : 'Ver detalle'}</button>}
        {expanded && <>
          {visit && !unlocked && <p className="locked-info">{blocked ? `Completá primero el control vencido de ${vehicleLabel(blocked.vehicle || blocked)}.` : 'Informá el estado del servicio anterior para poder iniciar este trabajo.'}</p>}
          {visit && unlocked && !record.startedAt && <>
            {pending ? <p role="status">Adelanto pendiente de aprobación.</p>
              : canStart ? <div className="technician-quick-actions">
                <button type="button" className="primary technician-start-service" disabled={startingId != null || connectionStatus === 'offline'}
                  aria-busy={startingId === record.id} onClick={() => startVisit(record, early)}>
                  <Icon name={startingId === record.id ? 'history' : 'play'} />{startingId === record.id ? 'Iniciando…' : 'Iniciar servicio'}
                </button>
                <small>{connectionStatus === 'offline' ? 'Reconectate para iniciar el servicio.' : can('records.contact')
                  ? 'Iniciá antes de salir para ver la dirección y el teléfono.' : 'Iniciá antes de salir hacia el servicio.'}</small>
                {startError?.id === record.id && <p role="alert" className="field-error technician-start-error">{startError.message}</p>}
              </div> : <p className="locked-info">{!writable || !can('technical.start') ? 'El equipo debe iniciar el servicio.' : 'Podrás iniciar el servicio en la fecha y hora programadas.'}</p>}
          </>}
          {visit && unlocked && record.startedAt && <p className="technician-started-status" role="status">Servicio iniciado · {prettyReportDateTime(record.startedAt)}</p>}
          {contact && <>
            <p><b>{addressChange.isAddressChange(record) ? 'Domicilio actual · retiro:' : 'Dirección:'}</b> {record.address || 'Sin dirección'}</p>
            <AddressChangeFields record={record} readOnly />
            <p><b>Contacto:</b> {record.phone || 'Sin contacto'}</p>
            {agenda && <div className="technician-quick-actions" role="group" aria-label={`Acciones rápidas para ${record.client || 'el servicio'}`}>
              {destination?.url && <a className="secondary" target="_blank" rel="noopener noreferrer" href={destination.url} title={destination.label}><Icon name="navigation" />Cómo llegar</a>}
              {/\d/.test(phone) && <a className="secondary" href={`tel:${phone}`}><Icon name="phone" />Llamar</a>}
              {(destination?.coordinates || destination?.unresolved) && <small>{destination.label}</small>}
            </div>}
            <details className="technician-map-details"><summary>Ver mapa</summary><TechnicianServiceMap record={record} /></details>
          </>}
          {!agenda && <p className="technician-team"><b>Equipo de trabajo: </b>{technicianTeamLabel(record)}</p>}
          {agenda && <div className="technician-crew-summary"><strong>{record.team || 'Equipo asignado'}</strong><span>{technicianCrewLabel(record, user.id)}</span></div>}
          {record.subscriberReservation && <p className="technician-reservation-notice"><Icon name="alert" size={16} />Reserva de nuevo abonado: el PIG definitivo todavía no fue vinculado.</p>}
          <CctvRequirement record={contactPending(record) ? { customerCctvRequirement: record.customerCctvRequirement } : record} />
          <p><b>Detalle:</b> {record.detail || 'Sin observaciones'}</p>
          {photo && <a key={photo} href={photo} target="_blank" rel="noreferrer" className="service-photo technician-service-photo" title="Abrir foto de referencia"><img src={photo} alt={`Foto de referencia de ${record.client || 'servicio'}`} onError={event => { event.currentTarget.parentElement.hidden = true }} /></a>}
          <ServiceMaterialsSummary materials={record.materials} packingList />
          {cameraServices.includes(record) && <ServicePlans record={record} plans={servicePlans} pending={contactPending(record)} />}
          {zones && <button type="button" className="secondary technician-zones" onClick={() => requestTicketNavigation(() => {
            setZonesSaved(false)
            setZonesRecordId(record.id)
          })}><Icon name="settings" />Zonas del abonado</button>}
          {technicianExtras.paymentMethod && <p><b>Forma de pago:</b> {technicianExtras.paymentMethod}{technicianExtras.amount ? ` · Monto: ${formatCurrencyAmount(technicianExtras.amount)}` : ''}</p>}
          {technicianExtras.form && <p><b>Formulario:</b> {technicianExtras.form}</p>}
          <ReschedulingHistory record={record} />
          <FollowupSummary record={record} />
          <Attachments key={record.id} entityId={record.id} readOnly={!unlocked} disabled={preparing} pendingFiles={attachmentDrafts[record.id] || []} onPendingFilesChange={files => updateAttachments(record.id, files)} onPreparingChange={value => updatePreparing(record.id, value)} />
          {earlyVehicleControl && writable && <p className="vehicle-control-early-notice"><Icon name="lock" size={16} />Este control se habilita el {vehicleControlWindowLabel(record)}.</p>}
          {writable && (record.vehicleControl || record.startedAt) && canReport(record, reportType) && <div className="technician-actions">
            <button title="Informá el avance o la finalización del servicio." className="primary" disabled={earlyVehicleControl || !canComplete || Boolean(attachmentsPreparing[record.id])} onClick={() => setDraft({ record, type: reportType })}>
              <Icon name={earlyVehicleControl || !canComplete ? 'lock' : 'check'} />{earlyVehicleControl ? 'Todavía no disponible' : record.serviceJourney ? (reportType === 'Avance registrado' ? 'Registrar avance' : 'Completar servicio') : 'Marcar completado'}
            </button>
          </div>}
          {!agenda && historyButton}
          {visit && (historyAccess || reschedule || cancel) && <details className="technician-other-actions">
            <summary>Otras acciones</summary>
            {historyButton}
            {reschedule && <button type="button" className="secondary" disabled={pending || preparing} onClick={() => setDraft({ record, type: 'Reprogramación solicitada' })}>Solicitar reprogramación</button>}
            {cancel && <button type="button" className="secondary" disabled={pending || preparing} onClick={() => setDraft({ record, type: 'Cancelado' })}>Informar cancelación</button>}
          </details>}
          {done && record.technicalReportedAt && <small className="reported-at">Informado: {prettyReportDateTime(record.technicalReportedAt)}</small>}
        </>}
      </article>
    </React.Fragment>
  }
  const saveStatus = async payload => {
    const { record, type } = draft
    if (!canReport(record, type)) throw new Error('No tenés permiso para informar este estado.')
    const current = history.find(item => String(item.id) === String(record.id)) || record
    if (isAdvanceRequestActive(current)) throw new Error('El adelanto está pendiente de aprobación. Esperá la aprobación de Administración.')
    if (record.vehicleControl && !vehicleControlIsOpen(current, clock)) throw new Error('El control todavía no está habilitado.')
    let updated
    try {
      updated = await submitTechnicianStatus({ recordId: record.id, type, ...payload, visit: { date: record.date, time: record.time || record.scheduledTime || '', reprogrammedAt: record.reprogrammedAt || '' }, vehicleControl: Boolean(record.vehicleControl && type === 'Completado') })
    } catch (error) {
      if (error.code === 'VEHICLE_MILEAGE_CONFLICT' && Number.isFinite(error.currentMileage)) setVehicles?.(previous => previous.map(vehicle => String(vehicle.id) === String(record.vehicleId) ? { ...vehicle, mileage: error.currentMileage } : vehicle))
      throw error
    }
    if (record.vehicleControl && updated.vehicleMileage != null) setVehicles?.(previous => previous.map(vehicle => String(vehicle.id) === String(record.vehicleId) ? { ...vehicle, mileage: updated.vehicleMileage } : vehicle))
    setHistory(previous => previous.map(item => item.id === record.id ? { ...item, ...updated } : item))
    updateAttachments(record.id, [])
  }
  if (view === 'stock' || view === 'returns' || view === 'help' || view === 'tickets' || (view === 'budgets' && can('budgets.view')) || (view === 'cctv' && can('cctv.view'))) return <main className="technician-page" data-unsaved-attachments={hasPendingAttachments || undefined} aria-busy={attachmentOperationsBusy || undefined}><header className="technician-header"><img src="/logo-pignus.png" alt="Pignus" /><div><b>{user.name}</b><span>{user.email}</span></div>{notificationCenter}<RefreshButton /><button title="Cerrá tu sesión; necesitarás tus credenciales para volver a ingresar." className="logout-button" onClick={() => setConfirm({ logout: true })}><Icon name="logout" size={17} />Cerrar sesión</button></header><section className="technician-content technician-help-page"><Suspense fallback={<SystemState type="loading" title="Cargando módulo…" />}>{view === 'stock' || view === 'returns' ? <><h1>{view === 'stock' ? 'Mi stock' : 'Mis devoluciones'}</h1><PersonalInventory key={view} mode={view} user={user} /></> : view === 'budgets' ? <><h1>Presupuestos</h1><Budgets key={user.id} initialRequestId={budgetRequest?.id} openRequestKey={budgetRequest} onChange={budgetNoticeState?.refresh} /></> : view === 'cctv' ? <><h1>Servicios de CCTV</h1><p className="technician-help">Consultá novedades, planos y equipos de las cuentas de tus servicios asignados.</p><ContactScope.Provider value={contactPending}><CctvServices embedded /></ContactScope.Provider></> : view === 'tickets' ? <ContactScope.Provider value={contactPending}><Tickets openRequest={ticketRequest} /></ContactScope.Provider> : <TechnicianHelpCenter onNavigate={next => { if ((next === 'history' && !can('technical.history')) || (next === 'vehicles' && !canViewVehicles)) return; setView(next) }} />} </Suspense></section>{confirm?.logout && <Confirm title="Cerrar sesión" detail={hasPendingAttachments ? 'Tenés fotos o archivos seleccionados que todavía no guardaste. Si cerrás sesión, se descartarán. Los adjuntos ya guardados se conservan.' : '¿Querés cerrar sesión?'} action={logout} destructive={hasPendingAttachments} confirmLabel={hasPendingAttachments ? 'Descartar pendientes y cerrar sesión' : 'Sí, cerrar sesión'} close={() => setConfirm(null)} />}</main>
  if (view === 'vehicles' && canViewVehicles) return <main className="technician-page" data-unsaved-attachments={hasPendingAttachments || undefined} aria-busy={attachmentOperationsBusy || undefined}><header className="technician-header"><img src="/logo-pignus.png" alt="Pignus" /><div><b>{user.name}</b><span>{user.email}</span></div>{notificationCenter}<RefreshButton /><button title="Cerrá tu sesión; necesitarás tus credenciales para volver a ingresar." className="logout-button" onClick={() => setConfirm({ logout: true })}><Icon name="logout" size={17} />Cerrar sesión</button></header><section className="technician-content"><p className="eyebrow">DOCUMENTACIÓN DE FLOTA</p><h1>Flota</h1><p className="technician-help">Consultá la flota y descargá el seguro vigente cuando lo necesites.</p><div className="data-card technician-vehicle-table"><div className="technician-vehicle-head"><span>Vehículo</span><span>Año</span><span>Matrícula</span><span>Seguro</span></div>{vehicles.length ? vehicles.map(vehicle => <div className="technician-vehicle-row" key={vehicle.id}><b>{vehicle.brand} {vehicle.model}</b><span>{vehicle.year}</span><strong>{vehicle.plate}</strong><span>{vehicle.insuranceFileName ? <VehicleInsuranceDownload vehicle={vehicle} className="secondary" /> : 'No disponible'}<Attachments scope="vehicle" entityId={vehicle.id} readOnly /></span></div>) : <div className="empty-state">No hay vehículos registrados.</div>}</div></section>{confirm?.logout && <Confirm title="Cerrar sesión" detail={hasPendingAttachments ? 'Tenés fotos o archivos seleccionados que todavía no guardaste. Si cerrás sesión, se descartarán. Los adjuntos ya guardados se conservan.' : '¿Querés cerrar sesión?'} action={logout} destructive={hasPendingAttachments} confirmLabel={hasPendingAttachments ? 'Descartar pendientes y cerrar sesión' : 'Sí, cerrar sesión'} close={() => setConfirm(null)} />}</main>
  return <main className="technician-page" data-unsaved-attachments={hasPendingAttachments || undefined} aria-busy={attachmentOperationsBusy || undefined}><header className="technician-header"><img src="/logo-pignus.png" alt="Pignus" /><div><b>{user.name}</b><span>{user.email}</span></div>{notificationCenter}<RefreshButton /><button title="Cerrá tu sesión; necesitarás tus credenciales para volver a ingresar." className="logout-button" onClick={() => setConfirm({ logout: true })}><Icon name="logout" size={17} />Cerrar sesión</button></header><section className="technician-content"><p className="eyebrow technician-agenda-label">MI AGENDA</p><h1>Servicios asignados</h1>{view === 'agenda' && agendaNotice}
    {blocking && <div className="vehicle-control-blocker-banner" role="alert"><b>Control vehicular vencido</b><span>Completá el control de {vehicleLabel(blocking.vehicle || blocking)} antes de continuar.</span></div>}
    {view === 'agenda' && agendaCutoff && <p className="locked-info" role="status">Completá los pendientes del {agendaCutoff.split('-').reverse().join('/')} para habilitar el día siguiente.</p>}<p className={view === 'agenda' ? 'technician-help technician-agenda-help' : 'technician-help'}>Los pendientes permanecen disponibles hasta que informes su estado.</p>{view === 'history' && <div className="technician-history-search"><label htmlFor="technician-history-query">Buscar en mi historial</label><div><Icon name="search" size={18} /><input id="technician-history-query" type="search" value={historySearch} onChange={event => setHistorySearch(event.target.value)} placeholder="Cliente, código, servicio, fecha o detalle..." autoComplete="off" /></div><small>{services.length} de {completedServices.length} servicio(s)</small></div>}{(view === 'agenda' || services.length) ? (view === 'agenda' ? technicianAgendaGroups(services, today) : [{ id: 'history', services }]).map(group => <React.Fragment key={group.id}>{view === 'agenda' && <header className={`technician-day-heading technician-day-heading--${group.id}`}><h2>{group.title}</h2>{group.date && <p>{prettyDate(group.date)}</p>}</header>}{!group.services.length && <p className="empty-state">No tenés servicios pendientes para {group.id === 'today' ? 'hoy' : 'mañana'}.</p>}{group.services.map(renderService)}</React.Fragment>) : <div className="empty-state">{view === 'history' && historySearch.trim() ? 'No hay servicios que coincidan con la búsqueda.' : view === 'history' ? 'Todavía no informaste servicios.' : 'No tenés servicios pendientes para hoy ni para mañana.'}</div>}</section>
    {zonesSaved && <div className="confirmed-save-status" role="status"><p>Zonas guardadas en la ficha del abonado.</p></div>}
    {zonesRecordId && <AccountAlarmZones key={zonesRecordId} recordId={zonesRecordId}
      onClose={() => setZonesRecordId(null)} onSaved={() => setZonesSaved(true)} />}
    {draft && canReport(draft.record, draft.type) && <TechnicianReportModal key={`${draft.record.id}:${draft.type}`} record={draft.record} userId={user.id} currentVehicle={vehicles.find(vehicle => String(vehicle.id) === String(draft.record.vehicleId))} type={draft.type} initialAlarmZones={alarmZoneModel.initialZones(draft.record, history)} serviceLabel={serviceTypesLabel(draft.record)} pendingAttachments={attachmentDrafts[draft.record.id] || []} onPendingAttachmentsChange={files => updateAttachments(draft.record.id, files)} attachmentsPreparing={Boolean(attachmentsPreparing[draft.record.id])} onPreparingChange={preparing => updatePreparing(draft.record.id, preparing)} onClose={() => setDraft(null)} onSubmit={saveStatus} />}{can('customer.history') && customerHistoryRecord && <CustomerServiceHistory customer={customerHistoryRecord} history={history} close={() => setCustomerHistoryRecord(null)} technicianView />}{confirm?.logout && <Confirm title="Cerrar sesión" detail={hasPendingAttachments ? 'Tenés fotos o archivos seleccionados que todavía no guardaste. Si cerrás sesión, se descartarán. Los adjuntos ya guardados se conservan.' : '¿Querés cerrar sesión?'} action={logout} destructive={hasPendingAttachments} confirmLabel={hasPendingAttachments ? 'Descartar pendientes y cerrar sesión' : 'Sí, cerrar sesión'} close={() => setConfirm(null)} />}</main>
}
