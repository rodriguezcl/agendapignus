export const COLLECTION_PAYMENT_METHODS = ['Efectivo', 'Transferencia', 'Débito', 'Crédito', 'ECHEQ']

export const paymentRequiresReceipt = method => method !== 'Efectivo' && COLLECTION_PAYMENT_METHODS.includes(method)
