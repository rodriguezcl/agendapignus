// Owned by one source effect. Never share data, timers or freshness across
// users. Only adjacent focus/visibility events may reuse a successful read.
export function noticeFreshness(now = Date.now) {
  let success = -Infinity
  return {
    skip(event) {
      const elapsed = now() - success
      if ((event?.type === 'focus' || event?.type === 'visibilitychange') &&
          elapsed >= 0 && elapsed < 2500) return true
      success = -Infinity
      return false
    },
    received() { success = now() },
    invalidate() { success = -Infinity }
  }
}

// Stagger only automatic reads. A change, reconnect or user action still
// goes straight to the source and cancels any redundant pending first read.
const offsets = { tickets: 180, forms: 480, zones: 820, budgets: 1180, passwords: 1520, experience: 1900 }
export function scheduleNotices(source, read, period, clock = window) {
  let interval, pending = true
  const first = clock.setTimeout(() => {
    if (pending) void read()
    interval = clock.setInterval(read, period)
  }, offsets[source])
  return {
    requested() { pending = false },
    stop() {
      clock.clearTimeout(first)
      if (interval !== undefined) clock.clearInterval(interval)
    }
  }
}
