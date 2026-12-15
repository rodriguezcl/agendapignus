import React, { useLayoutEffect, useRef, useState } from 'react'
import Icon from './ui/Icon.jsx'

export default function AttachmentPhotoViewer({ photos, photoId, photoUrl, onSelect, onClose }) {
  const dialog = useRef(null)
  const index = photos.findIndex(photo => photo.id === photoId)
  const photo = photos[index]
  const [failedPhoto, setFailedPhoto] = useState(null)
  const count = photos.length

  useLayoutEffect(() => {
    const node = dialog.current
    node.showModal()
    return () => node.close()
  }, [])

  const move = offset => {
    setFailedPhoto(null)
    onSelect(photos[(index + offset + count) % count].id)
  }
  return <dialog ref={dialog} className="attachment-photo-viewer" aria-label="Fotos adjuntas"
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}
    onKeyDown={event => {
      if (count < 2 || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
      event.preventDefault()
      move(event.key === 'ArrowLeft' ? -1 : 1)
    }}>
    <div className="attachment-photo-content">
      <header>
        <p aria-live="polite"><strong>{index + 1} de {count}</strong><span>{photo.name}</span></p>
        <button title="Cerrá el visor y volvé a los adjuntos." autoFocus type="button" className="secondary" onClick={onClose} aria-label="Cerrar visor"><Icon name="close" size={18} /></button>
      </header>
      <div className="attachment-photo-image">
        {failedPhoto === photo.id ? <p role="status">No se pudo cargar la foto.</p> :
          <img key={photo.id} src={photoUrl(photo)} alt={photo.name} onError={() => setFailedPhoto(photo.id)} />}
      </div>
      <footer>
        {count > 1 && <button title="Mostrá la foto anterior sin cerrar el visor." type="button" className="secondary" onClick={() => move(-1)}>← Anterior</button>}
        <a href={photoUrl(photo)} target="_blank" rel="noreferrer">Abrir original</a>
        {count > 1 && <button title="Mostrá la foto siguiente sin cerrar el visor." type="button" className="secondary" onClick={() => move(1)}>Siguiente →</button>}
      </footer>
    </div>
  </dialog>
}
