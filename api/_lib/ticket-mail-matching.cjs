const { createHash } = require('node:crypto')
const { ticketParticipantEmails } = require('./ticket-mail.cjs')

// Both IMAP processing and the sender's timestamp must be close. Retain every
// Message-ID separately for future replies, even when we suppress the copy.
const WINDOW = 20_000
function fingerprint(mail, namespace, mode) {
  const body = mail.text?.trim()
  if (!body || body === '(Mensaje sin texto)' || mail.truncated || mail.textTruncated ||
      mail.subject.length >= 300 || mail.mailReviewRequired || mail.reviewRequired) return null
  const files = (mail.attachments || []).map(file => [
    file.name || file.fileName, file.mime || file.mimeType,
    createHash('sha256').update(file.data).digest('hex')
  ])
  // A short confirmation or a different link can be a separate request.
  if (body.length < 16 && !files.length) return null
  const html = mail.formattedBody || ''
  const visible = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
  const links = Array.from(html.matchAll(/\b(?:href|data-remote-image)="([^"]+)"/gi), match => match[1])
  // Some mailing services personalize the URLs of simultaneous copies.
  // Allow only long, attachment-free messages with the same visible text
  // and destinations. Keep any different HTML accessible on the original.
  const destinations = body.length >= 500 && visible.length >= 500 && !files.length
    ? links.map(link => { try { return new URL(link).origin === 'null' ? link : new URL(link).origin } catch { return link } })
    : links
  return createHash('sha256').update(JSON.stringify([
    namespace, mode, mail.sender.email, [...(mail.recipients || [])].sort(), mail.subject,
    mail.inReplyTo || '', mail.references || [], body, visible, destinations, files
  ])).digest('hex')
}

async function recentCopy(q, key, receivedAt, now) {
  const cutoff = new Date(Date.parse(now) - WINDOW).toISOString()
  await q('DELETE FROM pignus_ticket_recent_mail WHERE processed_at < ?', [cutoff])
  const [row] = await q('SELECT ticket_id,entry_id,received_at FROM pignus_ticket_recent_mail WHERE fingerprint=?', [key])
  if (row && Math.abs(Date.parse(receivedAt || now) - Date.parse(row.received_at)) <= WINDOW) return row
}
async function preserveCopy(q, copy, mail) {
  if (!mail.formattedBody) return true
  const [row] = await q('SELECT data FROM pignus_ticket_entries WHERE id=?', [copy.entry_id])
  if (!row) return false
  const entry = JSON.parse(row.data)
  const variants = entry.formattedCopies || []
  if (entry.formattedBody === mail.formattedBody || variants.includes(mail.formattedBody)) return true
  if (!mail.receivedAt || copy.received_at !== mail.receivedAt || variants.length >= 3) return false
  entry.formattedCopies = [...variants, mail.formattedBody]
  await q('UPDATE pignus_ticket_entries SET data=? WHERE id=?', [JSON.stringify(entry), entry.id])
  return true
}

async function remember(q, key, entry, receivedAt, now) {
  await q('INSERT INTO pignus_ticket_recent_mail (fingerprint,ticket_id,entry_id,received_at,processed_at) VALUES (?,?,?,?,?) ON CONFLICT(fingerprint) DO UPDATE SET ticket_id=excluded.ticket_id, entry_id=excluded.entry_id, received_at=excluded.received_at, processed_at=excluded.processed_at',
    [key, entry.ticketId, entry.id, receivedAt || now, now])
}

const replyPrefix = /^(?:(?:re|res|aw|sv)\s*:\s*)+/i
const subjectKey = text => String(text || '').trim().replace(replyPrefix, '').replace(/\s+/g, ' ').toLowerCase()

// Only a real reply prefix, never a forward or a subject-only match from a
// different participant. Explicit references are handled by the caller first.
async function findOpenThread(q, pg, mail, namespace, mode, now) {
  const subject = subjectKey(mail.subject)
  if (!replyPrefix.test(mail.subject) || subject.length < 10 || subject.length >= 160 ||
      mail.headerTicketNumbers?.length || mail.mailReviewRequired || mail.reviewRequired ||
      /^(?:fw|fwd|rv)\s*:/.test(subject) || subject === '(sin asunto)') return
  const since = new Date(Date.parse(now) - 14 * 86400000).toISOString()
  const field = key => pg ? "data::jsonb->>'" + key + "'" : "json_extract(data,'$." + key + "')"
  const rows = await q("SELECT data FROM pignus_tickets WHERE status IN ('Nuevo','En gestión','En espera','Resuelto') AND updated_at>=? AND " +
    field('mailboxKey') + '=? AND ' + field('mailMode') + '=? AND ' + field('requesterEmail') + '=? LIMIT 51',
    [since, namespace, mode, mail.sender.email])
  if (rows.length > 50) return
  const matches = rows.map(row => JSON.parse(row.data)).filter(t => !t.registrationForm && !t.mailReviewRequired &&
    t.origin === 'email' && subjectKey(t.title) === subject && ticketParticipantEmails(t).includes(mail.sender.email))
  if (matches.length === 1 && matches[0].status !== 'Resuelto') return matches[0]
}

module.exports = { fingerprint, recentCopy, preserveCopy, remember, findOpenThread }
