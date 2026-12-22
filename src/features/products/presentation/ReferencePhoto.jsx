import React, { useState } from 'react'

export function ReferencePhoto({ image, model, caption, large = false }) {
  const [failed, setFailed] = useState('')
  return <span className={large ? 'products-photo products-photo-large' : 'products-photo'}>
    {image && failed !== image
      ? <img src={image} loading={large ? 'eager' : 'lazy'} decoding="async" referrerPolicy="no-referrer"
        alt={`${caption || 'Foto de referencia'} de ${model || 'producto'}`} onError={() => setFailed(image)} />
      : <span>{large ? 'Imagen no disponible' : 'Sin foto'}</span>}
  </span>
}
