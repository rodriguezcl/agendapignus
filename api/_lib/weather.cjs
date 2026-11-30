const URL = 'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=-31.4201&lon=-64.1888'
const USER_AGENT = 'PignusAgenda/1.0 https://github.com/rodriguezcl/agendapignus'
const dateFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Argentina/Cordoba' })
const HOUR_MS = 60 * 60 * 1000
const precipitationKinds = new Set(['rain', 'snow', 'storm'])

function conditionFor(symbol) {
  if (typeof symbol !== 'string') return null
  if (symbol.includes('thunder')) return { kind: 'storm', label: 'Tormentas', rank: 6 }
  if (/snow|sleet/.test(symbol)) return { kind: 'snow', label: 'Nieve / aguanieve', rank: 5 }
  if (/rain/.test(symbol)) return { kind: 'rain', label: 'Lluvias', rank: 4 }
  if (symbol.includes('fog')) return { kind: 'fog', label: 'Niebla', rank: 3 }
  if (/partlycloudy|fair/.test(symbol)) return { kind: 'partly', label: 'Parcialmente nublado', rank: 1 }
  if (symbol.includes('cloudy')) return { kind: 'cloud', label: 'Nublado', rank: 2 }
  if (symbol.includes('clearsky')) return { kind: 'sun', label: 'Despejado', rank: 0 }
  return null
}

// MET gives symbols for overlapping 1, 6 or 12 hour periods. Each forecast
// hour belongs to the shortest available period that covers it.
function collectForecastHours(hours, start, data) {
  for (const length of [1, 6, 12]) {
    const condition = conditionFor(data?.[`next_${length}_hours`]?.summary?.symbol_code)
    if (!condition) continue
    const period = { condition, start, length }
    for (let offset = 0; offset < length; offset++) {
      const time = start + offset * HOUR_MS
      const previous = hours.get(time)
      if (!previous || length < previous.length || (length === previous.length && start > previous.start)) {
        hours.set(time, period)
      }
    }
  }
}

function summarizeDay({ date, min, max, hoursByKind }) {
  const conditions = [...hoursByKind.values()].sort((a, b) => b.hours - a.hours || b.rank - a.rank)
  let wetHours = 0, dryHours = 0, strongestPrecipitation
  for (const condition of conditions) {
    if (precipitationKinds.has(condition.kind)) {
      wetHours += condition.hours
      if (!strongestPrecipitation || condition.rank > strongestPrecipitation.rank) strongestPrecipitation = condition
    } else {
      dryHours += condition.hours
    }
  }
  // Different cloud covers can together represent most of a dry day.
  const predominantlyWet = wetHours >= dryHours
  const main = conditions.find(condition => precipitationKinds.has(condition.kind) === predominantlyWet)
  const day = { date, min: Math.round(min), max: Math.round(max), kind: main.kind, label: main.label }
  if (strongestPrecipitation && strongestPrecipitation.rank > main.rank) {
    day.intermittent = `${strongestPrecipitation.label} por momentos`
  }
  return day
}

// Temperatures are a range of forecast samples, not observed daily extrema.
function summarizeForecast(payload) {
  const groups = new Map()
  const hours = new Map()
  for (const point of payload?.properties?.timeseries || []) {
    const time = Date.parse(point?.time)
    if (!Number.isFinite(time)) continue
    collectForecastHours(hours, time, point.data)
    const temperature = point.data?.instant?.details?.air_temperature
    if (!Number.isFinite(temperature)) continue
    const date = dateFormatter.format(time)
    const group = groups.get(date) || { date, min: temperature, max: temperature, hoursByKind: new Map() }
    group.min = Math.min(group.min, temperature)
    group.max = Math.max(group.max, temperature)
    groups.set(date, group)
  }
  for (const [time, { condition }] of hours) {
    const group = groups.get(dateFormatter.format(time))
    if (!group) continue
    const tally = group.hoursByKind.get(condition.kind)
    if (tally) tally.hours++
    else group.hoursByKind.set(condition.kind, { ...condition, hours: 1 })
  }
  const days = [...groups.values()].filter(group => group.hoursByKind.size).map(summarizeDay)
  if (!days.length) throw new Error('Pronóstico no disponible')
  return { location: 'Córdoba capital', updatedAt: payload.properties.meta?.updated_at || null, days }
}

function createWeatherService({ fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  let cached, expiresAt = 0, lastModified, pending, retryAt = 0
  return async function fetchWeather() {
    if (cached && now() < expiresAt) return { ...cached, stale: false }
    if (pending) return pending
    if (now() < retryAt) return cached ? { ...cached, stale: true } : { location: 'Córdoba capital', days: [], unavailable: true }
    pending = (async () => {
      try {
        const response = await fetchImpl(URL, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...(lastModified ? { 'If-Modified-Since': lastModified } : {}) }, signal: AbortSignal.timeout(6000) })
        if (response.status !== 304 && !response.ok) throw new Error('Proveedor no disponible')
        if (response.status === 304 && !cached) throw new Error('Sin pronóstico almacenado')
        if (response.status !== 304) {
          cached = summarizeForecast(await response.json())
          lastModified = response.headers.get('last-modified')
        }
        const expiry = Date.parse(response.headers.get('expires'))
        expiresAt = Number.isFinite(expiry) && expiry > now() ? expiry : now() + 30 * 60 * 1000
        return { ...cached, stale: false }
      } catch {
        retryAt = now() + 5 * 60 * 1000
        return cached ? { ...cached, stale: true } : { location: 'Córdoba capital', days: [], unavailable: true }
      } finally { pending = null }
    })()
    return pending
  }
}

module.exports = { fetchWeather: createWeatherService(), createWeatherService, summarizeForecast, conditionFor }
