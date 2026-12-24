import { createContext, useContext, useMemo } from 'react'
import gate from '../../../../api/_lib/technician-agenda-gate.cjs'
import privacy from '../../../../api/_lib/technician-contact.cjs'

export const ContactScope = createContext(gate.noPendingContacts)
export const useContactScope = () => useContext(ContactScope)

// No esperar la siguiente consulta del módulo para proteger datos en memoria.
export function useVisibleTicket(ticket) {
  const blocked = useContactScope()
  return useMemo(() => blocked.ticket(ticket) ? privacy.ticket(ticket) : ticket, [ticket, blocked])
}

export function useVisibleCustomers(customers) {
  const blocked = useContactScope()
  return useMemo(() => blocked.active ? customers?.map(item => blocked(item) ? privacy.account(item) : item) : customers, [customers, blocked])
}
