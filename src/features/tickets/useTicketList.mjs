import { useEffect, useRef, useState } from 'react'
import { readList } from '../../infrastructure/http/json-request.mjs'
import { createTicketListRefresh } from './ticket-list-refresh.mjs'

export default function useTicketList({ accessKey, enabled, params, paused }) {
  const controller = useRef(null), pause = useRef(paused)
  pause.current = paused
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== '')).toString()
  const key = `${accessKey}:${query}`
  const [snapshot, setSnapshot] = useState(null)
  const optionsRef = useRef(null)
  const [options, setOptions] = useState(null)
  useEffect(() => {
    if (!enabled) {
      optionsRef.current = null
      setOptions(null)
      return
    }
    const list = createTicketListRefresh({
      fetchList: async signal => {
        const include = optionsRef.current?.accessKey !== accessKey
        try {
          const { listOptions, ...data } = await readList(`/api/tickets?view=list&compact=1&${query}${include ? '&includeListOptions=1' : ''}`, 'items', { signal })
          if (listOptions && !signal.aborted) {
            optionsRef.current = { accessKey, value: listOptions }
            setOptions(optionsRef.current)
          }
          return data
        } catch (error) {
          if (!signal.aborted && [401, 403].includes(error.status)) {
            optionsRef.current = null
            setOptions(null)
          }
          throw error
        }
      },
      onChange: value => setSnapshot({ key, ...value })
    })
    controller.current = list
    list.refresh()
    const refresh = () => { if (!document.hidden && !pause.current) list.refresh({ background: true }) }
    const timer = setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      list.dispose()
      controller.current = null
      clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [key, query, enabled])
  const value = enabled && snapshot?.key === key ? snapshot : { data: { items: [], total: 0, counts: {} }, loading: enabled, refreshing: false, pending: null, error: '' }
  return { ...value, listOptions: enabled && options?.accessKey === accessKey ? options.value : null,
    refresh: () => controller.current?.refresh(), apply: () => controller.current?.apply() }
}
