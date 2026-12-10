import { InstallationSaleSummary } from '../../services/presentation/InstallationSaleFields.jsx'
import ServiceMaterialsSummary from '../../services/presentation/ServiceMaterialsSummary.jsx'
import { serviceOrderReference } from '../../services/application/service-material-orders.mjs'
import ServiceObservationHistory from '../../../components/ServiceObservationHistory.jsx'
import CctvRequirement from '../../../components/CctvRequirement.jsx'
import addressChange from '../../../../api/_lib/address-change.cjs'
import AddressChangeFields from '../../../components/AddressChangeFields.jsx'
import RegistrationForms from '../../registration/RegistrationForms.jsx'
import { AlarmZoneReport } from '../../../components/AlarmZonesSection.jsx'
import { useActionPermissions } from '../../../presentation/hooks/useActionPermissions.mjs'
import { serviceTypesFor, serviceTypesLabel } from "../../../domain/services/multi-service.mjs";
import { serviceExtraAvailability, formatCurrencyAmount } from "../../services/application/service-fields.mjs";
import Icon from "../../../components/ui/Icon.jsx";
import { prettyDate } from "../../../presentation/formatting.mjs";
import { historyStatusLabel } from "../../../domain/dashboard/dashboard-metrics.mjs";
import { technicalReporter, prettyReportDateTime } from "../../agenda/application/agenda-model.mjs";
import { servicePhotoUrl } from "../../attachments/application/service-photo.mjs";
import { ServicePhoto } from "../../attachments/presentation/ServicePhoto.jsx";
import ServiceCustomerMap from "../../../components/ServiceCustomerMap.jsx";
import Attachments from "../../../components/Attachments.jsx";
import { JourneyHistory } from "../../../components/ServiceJourneys.jsx";
import { useLegacyPreparationDetails } from '../../services/presentation/LegacyPreparationDetails.jsx'
import React from "react";

export function HistoryDetail({ record, customers = [], close, hideInternal = false, actions = null }) {
  const { can } = useActionPermissions()
  const legacyDetails = useLegacyPreparationDetails()
  const hasMonthlyFee = record.monthlyFee != null && String(record.monthlyFee).trim() !== ''
  const showSubscription = hasMonthlyFee || record.freezeMonthlyFee === true || serviceTypesFor(record).some(type => serviceExtraAvailability(type, record.installationZone).monthlyFee)
  const hasTechnicalReport = Boolean(record.technicalReportedAt || record.technicalStatus || record.technicalObservation)
  return <div className="modal-layer"><div className="modal detail-modal history-detail"><button title="Cerrá esta ventana y volvé a la pantalla anterior." className="close-modal" onClick={close}><Icon name="close" /></button><p className="eyebrow">{prettyDate(record.date)} · {historyStatusLabel(record).toUpperCase()}</p><h2>{record.client}</h2>{actions}<CctvRequirement record={record} /><div className="history-detail-grid"><div><b>Servicio</b><span>{serviceTypesLabel(record)}</span></div><div><b>Hora asignada</b><span>{record.time || record.scheduledTime ? `${record.time || record.scheduledTime} Hs` : 'Sin horario'}</span></div>{!hideInternal && <InstallationSaleSummary record={record} />}<div><b>Equipo</b><span>{record.team}</span></div><div><b>Técnicos asignados</b><span>{record.technicians?.join(' / ') || 'Sin técnicos asignados'}</span></div>{can('records.contact') && <div><b>{addressChange.isAddressChange(record) ? 'Domicilio actual · retiro' : 'Dirección'}</b><span>{record.address || 'Sin dirección'}</span></div>}{can('records.contact') && <div><b>Contacto</b><span>{record.phone || 'Sin contacto'}</span></div>}{can('records.financial', !hideInternal) && !record.vehicleControl && <><div><b>Monto a abonar</b><span>{record.amount !== null && record.amount !== undefined && String(record.amount).trim() !== '' ? formatCurrencyAmount(record.amount) : 'Sin registrar'}</span></div><div><b>Forma de pago</b><span>{record.paymentMethod || 'Sin registrar'}</span></div>{showSubscription && <><div><b>Abono mensual</b><span>{hasMonthlyFee ? formatCurrencyAmount(record.monthlyFee) : 'Sin registrar'}</span></div><div><b>Meses congelados</b><span>{record.freezeMonthlyFee === true ? 'Sí' : record.freezeMonthlyFee === false ? 'No' : 'Sin registrar'}</span></div>{record.freezeMonthlyFee === true && <div><b>Cantidad de meses congelados</b><span>{Number(record.frozenMonths) > 0 ? `${record.frozenMonths} ${Number(record.frozenMonths) === 1 ? 'mes' : 'meses'}` : 'Sin registrar'}</span></div>}</>}</>}{can('records.financial') && record.formEmail && <div><b>Email del formulario</b><span>{record.formEmail}</span></div>}<div className="detail-notes"><b>Detalle / observaciones de agenda</b><span>{record.detail || 'Sin observaciones'}</span></div>{!record.vehicleControl && servicePhotoUrl(record) && <div className="detail-notes history-service-photo-detail"><b>Foto de referencia del servicio</b><ServicePhoto record={record} className="history-service-photo" showAttachments={false} /></div>}</div>{can('service.documents.read') && hasTechnicalReport && <ServiceObservationHistory record={record} />}<Attachments key={record.id} entityId={record.id} expanded /><ServiceMaterialsSummary materials={record.materials} orderReference={serviceOrderReference(record.id, record.sourceTaskId)}>{!hideInternal && legacyDetails(record)}</ServiceMaterialsSummary>{can('service.documents.read') && record.alarmZones?.zones?.length > 0 && <section className="alarm-zones-section"><h3>Zonas de la alarma</h3><AlarmZoneReport report={record.alarmZones} /></section>}{can('records.contact') && <AddressChangeFields record={record} readOnly />}<RegistrationForms record={record} /><ServiceCustomerMap record={record} customers={customers} /><JourneyHistory record={record} /></div></div>
}
