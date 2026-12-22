import { collapseHtmlQuotes, splitQuotation } from './ticket-conversation.mjs'
import React, { useEffect, useRef } from 'react'
import DOMPurify from 'dompurify'

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
const isPhoto = file => file?.id && imageTypes.has(file.mimeType || file.mime)
const imageUrl = (ticketId, file) => `/api/tickets/attachments?${new URLSearchParams({ id: ticketId, attachmentId: file.id, preview: '1' })}`
const emailStyles = `
  :host { display:block; overflow:auto; max-height:70vh; color:#20242a; background:white; padding:12px; border-radius:4px; overflow-wrap:anywhere; }
  summary { cursor:pointer; color:#1854a1; margin:6px 0; }
  img { max-width:100% !important; height:auto !important; }
  table { max-width:100%; }
  pre { white-space:pre-wrap; }
  a { color:#1854a1; }
`

function FormattedMail({ message, ticketId }) {
  const host = useRef(null)
  useEffect(() => {
    const root = host.current.shadowRoot || host.current.attachShadow({ mode: 'open' })
    const fragment = DOMPurify.sanitize(message.formattedBody, {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: ['p','div','span','br','b','strong','i','em','u','s','a','img','table','thead','tbody','tfoot','tr','td','th','hr','ul','ol','li','font','h1','h2','h3','h4','h5','h6','blockquote','pre','code','caption','sub','sup'],
      ALLOWED_ATTR: ['style','title','alt','href','width','height','colspan','rowspan','cellpadding','cellspacing','border','align','valign','color','face','size','data-inline-image','data-remote-image'],
      ALLOW_DATA_ATTR: false
    })
    for (const link of fragment.querySelectorAll('a[href]')) {
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
    }
    for (const image of fragment.querySelectorAll('img')) {
      const file = message.attachments?.[image.dataset.inlineImage]
      image.loading = 'lazy'
      image.referrerPolicy = 'no-referrer'
      if (isPhoto(file)) image.src = imageUrl(ticketId, file)
      else if (/^https:\/\//i.test(image.dataset.remoteImage || '')) image.src = image.dataset.remoteImage
      else image.replaceWith(image.alt || '')
    }
    collapseHtmlQuotes(fragment)
    const style = document.createElement('style')
    style.textContent = emailStyles
    root.replaceChildren(style, fragment)
  }, [message.formattedBody, message.attachments, ticketId])
  return <div ref={host} />
}

export default function TicketMessageBody({ message, ticketId }) {
  const incoming = message.channel === 'email' && message.byId === 'email' && message.kind !== 'event'
  if (incoming && message.formattedBody) return <>
    <FormattedMail key={message.id} message={message} ticketId={ticketId} />
    {message.formattedCopies?.map((formattedBody, index) => <details key={index} className="tickets-quoted">
      <summary>Ver otra versión del correo recibido</summary>
      <FormattedMail message={{ ...message, formattedBody }} ticketId={ticketId} />
    </details>)}
  </>
  const body = message.body || message.note || message.text
  const { text, quote } = incoming ? splitQuotation(body) : { text: body }
  return <>
    {text && <p className="tickets-text">{text}</p>}
    {quote && <details className="tickets-quoted"><summary>Ver texto citado</summary><p className="tickets-text">{quote}</p></details>}
    {incoming && message.attachments?.filter(isPhoto).map(file => <img key={file.id} className="tickets-mail-preview" src={imageUrl(ticketId, file)} loading="lazy" alt={file.fileName || file.name || 'Imagen adjunta'} />)}
  </>
}
