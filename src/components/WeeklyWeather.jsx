import React, { useEffect, useState } from 'react'
import './weekly-weather.css'

// The forecast is public and common to all weeks. Never keep a failed response.
let forecast
const freshForecast = () => forecast && Date.now() < forecast.until ? forecast.value : null

export function useWeeklyWeather() {
  const [weather, setWeather] = useState(() => freshForecast() || { days: [], loading: true })
  useEffect(() => {
    let active = true
    let controller
    const refresh = async () => {
      if (document.hidden) return
      controller?.abort()
      const cached = freshForecast()
      if (cached) { setWeather(cached); return }
      const current = new AbortController()
      controller = current
      const timeout = setTimeout(() => current.abort(), 9000)
      try {
        const response = await fetch('/api/weather', { credentials: 'same-origin', signal: current.signal })
        if (!response.ok) throw new Error('Clima no disponible')
        const data = await response.json()
        if (!Array.isArray(data.days)) throw new Error('Pronóstico inválido')
        if (!active || current !== controller) return
        if (data.days.length && !data.stale && !data.unavailable) forecast = { value: data, until: Date.now() + 5 * 60000 }
        setWeather(data)
      } catch {
        if (active && current === controller) setWeather(previous => ({ ...previous, loading: false, unavailable: !previous.days.length, stale: Boolean(previous.days.length) }))
      } finally { clearTimeout(timeout) }
    }
    refresh()
    const interval = setInterval(refresh, 30 * 60 * 1000)
    document.addEventListener('visibilitychange', refresh)
    return () => { active = false; controller?.abort(); clearInterval(interval); document.removeEventListener('visibilitychange', refresh) }
  }, [])
  return weather
}

export function WeatherArt({ kind }) {
  if (!kind || kind === 'none') return null
  return <svg className="weekly-weather-art" viewBox="0 0 120 80" fill="none" aria-hidden="true">
    {['sun', 'partly'].includes(kind) && <g stroke="#d79b16" strokeWidth="3"><circle cx="77" cy="29" r="16" fill="#ffd05b" /><path d="M77 3v6m0 40v6M51 29h6m40 0h6M59 11l5 5m26 26 5 5m0-36-5 5M64 42l-5 5" /></g>}
    {kind !== 'sun' && <path d="M31 53c-16-1-16-23 0-25 2-21 35-23 42-3 23-5 34 28 9 28Z" fill="#9ab4c9" stroke="#718fa7" strokeWidth="2" />}
    {['rain', 'storm'].includes(kind) && <path d="m34 61-5 10m25-10-5 10m25-10-5 10m25-10-5 10" stroke="#428ac4" strokeWidth="4" strokeLinecap="round" />}
    {kind === 'storm' && <path d="m66 43-10 17h10l-6 17 22-25H68l7-9" fill="#efb524" />}
    {kind === 'fog' && <path d="M24 62h71M34 70h51" stroke="#718fa7" strokeWidth="4" strokeLinecap="round" />}
    {kind === 'snow' && <g fill="#668eac"><circle cx="35" cy="65" r="3" /><circle cx="60" cy="70" r="3" /><circle cx="85" cy="64" r="3" /></g>}
  </svg>
}

export function WeeklyWeather({ day, today, weather }) {
  const forecast = day >= today && weather.days.find(item => item.date === day)
  if (!forecast) return <small className="weekly-weather-line">{day < today ? 'Sin pronóstico histórico' : weather.loading ? 'Consultando clima…' : weather.unavailable ? 'Clima no disponible' : 'Sin pronóstico disponible'}</small>
  return <div className="weekly-weather-copy" title="Pronóstico para Córdoba capital. El ícono muestra el tiempo predominante durante el período cubierto. Las temperaturas indican el rango aproximado para ese período.">
    <small className="weekly-weather-line">{forecast.label} · {forecast.min}–{forecast.max} °C · Córdoba{weather.stale ? ' · Sin actualizar' : ''}</small>
    {forecast.intermittent && <small className="weekly-weather-line">{forecast.intermittent}</small>}
  </div>
}

export function WeatherCredit() {
  return <details className="weekly-weather-attribution"><summary title="Información del pronóstico" aria-label="Información del pronóstico">ⓘ</summary><p className="weekly-weather-credit">El ícono indica si predomina el tiempo seco o con precipitaciones en Córdoba capital. Debajo se indican las lluvias o tormentas previstas por momentos. Datos de <a href="https://www.met.no/" target="_blank" rel="noreferrer">MET Norway</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>.</p></details>
}
