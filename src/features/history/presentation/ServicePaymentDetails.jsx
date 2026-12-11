import React from 'react'
import { formatCurrencyAmount } from '../../services/application/service-fields.mjs'

export default function ServicePaymentDetails({ record }) {
  const hasAmount = String(record.amount ?? '').trim() !== ''
  return <>
    <div><b>Monto a abonar</b><span>{hasAmount ? formatCurrencyAmount(record.amount) : 'Sin registrar'}</span></div>
    <div><b>Forma de pago</b><span>{record.paymentMethod || 'Sin registrar'}</span></div>
  </>
}
