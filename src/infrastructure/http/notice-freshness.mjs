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
