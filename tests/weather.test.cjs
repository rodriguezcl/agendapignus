const { test } = require('node:test')
const assert = require('node:assert/strict')
const { summarizeForecast, createWeatherService } = require('../api/_lib/weather.cjs')
const { operatorRouteAllowed } = require('../api/_lib/operator-access.cjs')
const point = (time, temperature, symbol, hours = 6) => ({
  time,
  data: {
    instant: { details: { air_temperature: temperature } },
    [`next_${hours}_hours`]: { summary: { symbol_code: symbol } }
  }
})
const atLocalHour = (hour, symbol, hours = 1) => point(new Date(Date.UTC(2026, 9, 10, hour + 3)).toISOString(), 20, symbol, hours)
const daysFor = (...timeseries) => summarizeForecast({ properties: { timeseries } }).days
const payload = { properties: { meta: { updated_at: '2026-10-09T00:00:00Z' }, timeseries: [
  point('2026-10-10T00:00:00Z', 15, 'clearsky_night'),
  point('2026-10-10T06:00:00Z', 18, 'partlycloudy_day'),
  point('2026-10-10T12:00:00Z', 25, 'rain'),
  point('2026-10-10T18:00:00Z', 22, 'rainandthunder'),
] } }
test('groups samples by Córdoba date and highlights storms without inventing probabilities', () => {
  const data = summarizeForecast(payload)
  assert.deepEqual(data.days, [
    { date: '2026-10-09', min: 15, max: 15, kind: 'sun', label: 'Despejado' },
    { date: '2026-10-10', min: 18, max: 25, kind: 'storm', label: 'Tormentas' }
  ])
  assert.throws(() => summarizeForecast({}))
})
test('combined dry hours outweigh a rain spell even when several kinds of sky share the day', () => {
  const [day] = daysFor(...['clearsky_day', 'clearsky_day', 'partlycloudy_day', 'partlycloudy_day', 'rain', 'rain', 'rain']
    .map((symbol, hour) => atLocalHour(hour, symbol)))
  assert.equal(day.kind, 'partly')
  assert.equal(day.intermittent, 'Lluvias por momentos')
})
test('an isolated thunderstorm is mentioned alongside the predominant sky, while sustained rain uses the rain icon', () => {
  const [cloudy] = daysFor(atLocalHour(0, 'cloudy', 6), atLocalHour(6, 'rainandthunder'))
  assert.equal(cloudy.kind, 'cloud')
  assert.equal(cloudy.intermittent, 'Tormentas por momentos')
  const [rainy] = daysFor(atLocalHour(0, 'rain', 6), atLocalHour(6, 'clearsky_day'), atLocalHour(7, 'rainandthunder'))
  assert.equal(rainy.kind, 'rain')
  assert.equal(rainy.intermittent, 'Tormentas por momentos')
})
test('a tie between wet and dry hours keeps the wet condition visible', () => {
  const [day] = daysFor(atLocalHour(8, 'clearsky_day'), atLocalHour(9, 'snow'))
  assert.equal(day.kind, 'snow')
  assert.equal(day.intermittent, undefined)
})
test('overlapping periods count each hour once using the shortest available forecast', () => {
  const [mostlyClear] = daysFor(atLocalHour(0, 'rain', 12), atLocalHour(1, 'clearsky_day', 6), atLocalHour(7, 'clearsky_day'))
  assert.equal(mostlyClear.kind, 'sun')
  assert.equal(mostlyClear.intermittent, 'Lluvias por momentos')
  const [mostlyRain] = daysFor(atLocalHour(0, 'rain', 12), atLocalHour(1, 'clearsky_day'), atLocalHour(2, 'clearsky_day'))
  assert.equal(mostlyRain.kind, 'rain')
})
test('overlapping forecasts of equal duration favor the more recent starting time', () => {
  const [day] = daysFor(atLocalHour(0, 'rain', 6), atLocalHour(1, 'cloudy', 6))
  assert.equal(day.kind, 'cloud')
  assert.equal(day.intermittent, 'Lluvias por momentos')
})
test('a forecast period crossing local midnight contributes its remaining hours to the next date', () => {
  const days = daysFor(atLocalHour(-1, 'rain', 6), atLocalHour(6, 'clearsky_day'))
  assert.deepEqual(days.map(({ date, kind }) => [date, kind]), [['2026-10-09', 'rain'], ['2026-10-10', 'rain']])
})
test('missing or unrecognized symbols never produce a rain forecast', () => {
  assert.throws(() => daysFor(atLocalHour(0, undefined), atLocalHour(1, 'unknown')), /Pronóstico no disponible/)
})
test('coalesces concurrent requests, respects Expires and revalidates with Last-Modified', async () => {
  let time = Date.parse('2026-10-09T10:00:00Z'), count = 0
  const service = createWeatherService({ now: () => time, fetchImpl: async (url, options) => {
    count++
    assert.match(url, /lat=-31.4201&lon=-64.1888/)
    assert.match(options.headers['User-Agent'], /github.com\/rodriguezcl\/agendapignus/)
    if (count === 2) assert.equal(options.headers['If-Modified-Since'], 'Fri, 09 Oct 2026 09:00:00 GMT')
    return { ok: true, status: count === 1 ? 200 : 304, json: async () => payload, headers: new Headers({ expires: new Date(time + 3600000).toUTCString(), 'last-modified': 'Fri, 09 Oct 2026 09:00:00 GMT' }) }
  } })
  const [a, b] = await Promise.all([service(), service()])
  assert.deepEqual(a, b)
  await service()
  assert.equal(count, 1)
  time += 3600001
  assert.deepEqual(await service(), a)
  assert.equal(count, 2)
})
test('provider failure keeps cached forecast marked stale and backs off', async () => {
  let time = 0, count = 0
  const service = createWeatherService({ now: () => time, fetchImpl: async () => {
    if (++count > 1) throw Error('offline')
    return { ok: true, status: 200, headers: new Headers(), json: async () => payload }
  } })
  await service()
  time += 3600000
  assert.equal((await service()).stale, true)
  await service()
  assert.equal(count, 2)
})
test('initial failure is nonblocking and read-only users can only GET weather', async () => {
  const service = createWeatherService({ fetchImpl: async () => { throw Error('offline') } })
  assert.equal((await service()).unavailable, true)
  assert.equal(operatorRouteAllowed('GET', '/weather'), true)
  assert.equal(operatorRouteAllowed('POST', '/weather'), false)
})
