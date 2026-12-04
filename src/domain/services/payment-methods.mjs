import { sortOptionsAlphabetically } from '../shared/catalog-order.mjs'

export const COLLECTION_PAYMENT_METHODS = sortOptionsAlphabetically(['Efectivo', 'Transferencia', 'Débito', 'Crédito', 'ECHEQ'])

export const paymentRequiresReceipt = method => method !== 'Efectivo' && COLLECTION_PAYMENT_METHODS.includes(method)
