// The original messages and audit events remain available separately.
export function conversationItems(ticket) {
  const items = [
    ...(ticket?.messages || []).map(item => ({ ...item, timelineType: 'message' })),
    ...(ticket?.events || []).map(item => ({ ...item, timelineType: 'event' }))
  ].sort((a, b) => String(a.at || a.createdAt || '').localeCompare(String(b.at || b.createdAt || '')))
  const incoming = new Map()
  const key = item => JSON.stringify([item.sourceTicketId || item.ticketId || ticket.id, item.at])
  for (const item of items) {
    if (item.timelineType === 'message' && item.at && item.channel === 'email' && item.byId === 'email') {
      incoming.set(key(item), item)
    }
  }
  return items.filter(item => {
    if (item.timelineType !== 'event' || !item.at) return true
    const parent = incoming.get(key(item))
    if (!parent || !(item.action === 'reopen' && item.byId === 'email' ||
        item.action === 'automatic-reopened' && item.automatic)) return true
    parent.relatedEvents ||= []
    parent.relatedEvents.push(item)
    return false
  })
}

// Fold only a trailing quotation. In-line replies below > lines remain visible.
export function splitQuotation(text) {
  if (!text) return { text }
  const lines = text.split('\n')
  let start = lines.length
  while (start && /^(?:\s*>|\s*$)/.test(lines[start - 1])) start--
  if (start && /^(?:El .{1,500} escribió:|On .{1,500} wrote:)\s*$/i.test(lines[start - 1].trim())) start--
  const separator = lines.findIndex(line => /^-{2,}\s*(?:Mensaje original|Original message)\s*-{2,}$/i.test(line.trim()))
  if (separator > 0) start = Math.min(start, separator)
  const quote = lines.slice(start).join('\n').trim()
  const visible = lines.slice(0, start).join('\n').trimEnd()
  return visible && quote ? { text: visible, quote } : { text }
}

export function collapseHtmlQuotes(fragment) {
  for (const block of fragment.querySelectorAll('blockquote')) {
    if (block.parentElement?.closest('blockquote') || !block.textContent.trim() && !block.querySelector('img')) continue
    const before = block.ownerDocument.createRange()
    before.selectNodeContents(fragment)
    before.setEndBefore(block)
    if (!before.toString().trim()) continue
    const details = block.ownerDocument.createElement('details')
    const summary = block.ownerDocument.createElement('summary')
    summary.textContent = 'Ver texto citado'
    block.replaceWith(details)
    details.append(summary, block)
  }
}
