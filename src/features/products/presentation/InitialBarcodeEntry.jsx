import React, { useMemo, useRef, useState } from 'react'
import catalog from '../../../../shared/product-catalog.cjs'
import EditorModal from '../../../components/ui/EditorModal.jsx'
import { productSearchWords } from '../domain/product-search.mjs'
import ProductBarcodeInput from './ProductBarcodeInput.jsx'

const pageSize = 20

export default function InitialBarcodeEntry({ index, catalogError, refresh, linkBarcode, onClose }) {
  const [code, setCode] = useState('')
  const [manual, setManual] = useState('')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const [selectedId, setSelectedId] = useState('')
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [error, setError] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const available = useMemo(() => index.filter(({ product }) => product.active && !product.barcode), [index])
  const choices = useMemo(() => {
    const words = productSearchWords(query)
    return available.filter(({ searchable }) => words.every(word => searchable.includes(word)))
  }, [available, query])
  const selected = choices.find(({ product }) => product.id === selectedId)?.product

  function capture(value) {
    const barcode = value.trim()
    if (!barcode || barcode.length > catalog.MAX_BARCODE_LENGTH) {
      return { error: 'Ingresá un código de entre 1 y ' + catalog.MAX_BARCODE_LENGTH + ' caracteres.' }
    }
    const owner = index.find(({ product }) => product.barcode === barcode)
    if (owner) return { error: 'El código ' + barcode + ' ya está vinculado a ' + owner.name + ' (' + owner.product.model + ').' }
    setCode(barcode)
    setManual('')
    setError('')
    return { message: 'Código leído.' }
  }
  function nextScan() {
    setCode('')
    setQuery('')
    setLimit(pageSize)
    setSelectedId('')
    setError('')
  }
  async function save() {
    if (saving.current || !code || !selected) return
    saving.current = true
    setBusy(true)
    setError('')
    try {
      await linkBarcode({ id: selected.id, expectedVersion: selected.version, barcode: code })
      setConfirmation('Código ' + code + ' vinculado a ' + selected.brand + ' ' + selected.model + '.')
      nextScan()
    } catch (cause) {
      setError(cause.message || 'No se pudo confirmar el vínculo. Volvé a intentarlo.')
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  return <EditorModal active title="Carga inicial de códigos" eyebrow="INVENTARIO" dirty={Boolean(code || manual)} busy={busy} onClose={onClose}>
    <div className="initial-barcode-entry">
      {confirmation && <p className="products-notice" role="status">{confirmation}</p>}
      {catalogError ? <div className="products-feedback"><p role="alert">{catalogError.message || String(catalogError)}</p>
        <button title="Volvé a cargar el catálogo de productos." type="button" className="secondary" onClick={refresh}>Volver a cargar el catálogo</button></div>
      : code ? <>
        <p className="initial-barcode-value">Código leído <strong>{code}</strong></p>
        <label className="initial-barcode-search">Buscar producto
          <input autoFocus type="search" placeholder="Nombre, marca o modelo" value={query} disabled={busy}
            onChange={event => { setQuery(event.target.value); setSelectedId(''); setLimit(pageSize) }} />
        </label>
        <fieldset className="initial-barcode-choices" disabled={busy}>
          <legend>Elegí el producto que corresponde a la etiqueta</legend>
          {choices.length ? <div className="initial-barcode-results">
            {choices.slice(0, limit).map(({ name, product }) => <label className="initial-barcode-choice" key={product.id}>
              <input type="radio" name="initial-barcode-product" checked={selectedId === product.id} onChange={() => setSelectedId(product.id)} />
              <span><strong>{name}</strong><small>{product.model}</small></span>
            </label>)}
            {choices.length > limit && <button title="Mostrá más productos para vincular con este código." type="button" className="secondary" onClick={() => setLimit(limit + pageSize)}>Ver más productos</button>}
          </div> : <p role="status">No se encontraron productos activos sin código con esa búsqueda.</p>}
        </fieldset>
        <div className="products-form-actions">
          <button title="Iniciá la lectura de otro código de barras." type="button" className="secondary" disabled={busy} onClick={nextScan}>Escanear otro código</button>
          <button title="Vinculá el código al producto y continuá con el siguiente." type="button" className="primary" disabled={busy || !selected} onClick={save}>{busy ? 'Vinculando…' : 'Vincular y continuar'}</button>
        </div>
      </> : available.length ? <>
        <p>Escaneá la etiqueta del producto para vincularla con un artículo del catálogo.</p>
        <ProductBarcodeInput initiallyOpen single onScan={capture} />
        <details className="initial-barcode-manual">
          <summary>Ingresar código manualmente</summary>
          <form onSubmit={event => { event.preventDefault(); setError(capture(manual).error || '') }}>
            <label className="initial-barcode-search">Código de barras
              <input type="text" autoComplete="off" value={manual} onChange={event => setManual(event.target.value)} />
            </label>
            <button title="Usá este código para buscar el producto correspondiente." type="submit" className="secondary" disabled={!manual.trim()}>Usar código</button>
          </form>
        </details>
      </> : <p role="status">No hay productos activos pendientes de vincular.</p>}
      {error && <p className="products-error" role="alert">{error}</p>}
    </div>
  </EditorModal>
}
