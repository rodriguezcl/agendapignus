import React, { useEffect, useRef, useState } from 'react'
import DOMPurify from 'dompurify'

const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp'])
const isPhoto = file => file?.id && imageTypes.has(file.mimeType || file.mime)
const imageUrl = (ticketId, file) => `/api/tickets/attachments?${new URLSearchParams({ id: ticketId, attachmentId: file.id, preview: '1' })}`
const emailStyles = `
  :host { display:block; overflow:auto; max-height:70vh; color:#20242a; background:white; padding:12px; border-radius:4px; overflow-wrap:anywhere; }
  img { max-width:100% !important; height:auto !important; }
  table { max-width:100%; }
  pre { white-space:pre-wrap; }
  a { color:#1854a1; }
`

function FormattedMail({ message, ticketId }) {
  const host = useRef(null)
  const [showRemote, setShowRemote] = useState(false)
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
      else if (showRemote && /^https:\/\//i.test(image.dataset.remoteImage || '')) image.src = image.dataset.remoteImage
      else image.replaceWith(image.alt || '')
    }
    const style = document.createElement('style')
    style.textContent = emailStyles
    root.replaceChildren(style, fragment)
  }, [message.formattedBody, message.attachments, ticketId, showRemote])
  return <>
    {!showRemote && message.formattedBody.includes('data-remote-image="') && <button type="button" className="secondary" onClick={() => setShowRemote(true)}>Mostrar imágenes externas</button>}
    <div ref={host} />
  </>
}

export default function TicketMessageBody({ message, ticketId }) {
  const incoming = message.channel === 'email' && message.byId === 'email' && message.kind !== 'event'
  if (incoming && message.formattedBody) return <FormattedMail key={message.id} message={message} ticketId={ticketId} />
  const text = message.body || message.note || message.text
  return <>
    {text && <p className="tickets-text">{text}</p>}
    {incoming && message.attachments?.filter(isPhoto).map(file => <img key={file.id} className="tickets-mail-preview" src={imageUrl(ticketId, file)} loading="lazy" alt={file.fileName || file.name || 'Imagen adjunta'} />)}
  </>
}
