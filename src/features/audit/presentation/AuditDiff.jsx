import React, { memo } from 'react'

function panel(value, changed, tone) {
  if (!value) return 'No aplica.'
  const json = JSON.stringify(value, null, 2)
  if (!changed.size) return json
  // Only changed lines need elements. React escapes every JSON text node.
  const parts = []
  let start = 0
  for (const match of json.matchAll(/^([ \t]*)("(?:[^"\\]|\\.)+"):.*$/gm)) {
    if (!changed.has(JSON.parse(match[2]))) continue
    parts.push(json.slice(start, match.index))
    parts.push(<span key={match.index} className={`audit-change audit-change-${tone}`}>{match[0]}</span>)
    start = match.index + match[0].length
  }
  parts.push(json.slice(start))
  return parts
}

export default memo(function AuditDiff({ before, after }) {
  const changed = new Set()
  if (before && after && typeof before === 'object' && typeof after === 'object') {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)])
    for (const key of keys) {
      if (before[key] !== after[key] && JSON.stringify(before[key]) !== JSON.stringify(after[key])) changed.add(key)
    }
  }
  return <div className="audit-diff">
    <section><h3>Antes</h3><pre>{panel(before, changed, 'before')}</pre></section>
    <section><h3>Después</h3><pre>{panel(after, changed, 'after')}</pre></section>
  </div>
})
