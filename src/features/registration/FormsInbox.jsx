import { affectsRegistration } from '../../../shared/registration/notifications.mjs'
import AlphabeticalSelect from '../../presentation/components/forms/AlphabeticalSelect.jsx'
import React, { useEffect, useRef, useState } from 'react'
import { requestJson, readList } from '../../infrastructure/http/json-request.mjs'
import { usePermissions } from '../../presentation/contexts/permissions-context.jsx'
import ModuleIntroduction from '../../components/ModuleIntroduction.jsx'
import EditorModal from '../../components/ui/EditorModal.jsx'
import RegistrationForms from './RegistrationForms.jsx'
import LegacyRegistration from './LegacyRegistration.jsx'
import { TITLES } from '../../../shared/registration/schema.mjs'
import './forms-inbox.css'

const states = { submitted: 'Recibidos · gestión pendiente', reviewed: 'Gestionados en SoftGuard', open: 'Por completar', correction: 'En corrección', cancelled: 'Cancelados' }
export default function FormsInbox({ onOpenService, onOpenTicket, openRequest, onOpenRequestHandled }) {
  const { can } = usePermissions()
  const [search,setSearch]=useState(''),[kind,setKind]=useState(''),[status,setStatus]=useState(''),[page,setPage]=useState(1),[retry,setRetry]=useState(0)
  const [data,setData]=useState(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[selected,setSelected]=useState(null),[busy,setBusy]=useState(false)
  const [openError,setOpenError]=useState(''),[openRetry,setOpenRetry]=useState(0)
  const lastSearch=useRef(search)
  const pauseList=Boolean(openRequest||selected)
  useEffect(()=>{
    if(pauseList)return
    const controller=new AbortController()
    const {signal}=controller
    setLoading(true);setError('')
    const timer=setTimeout(()=>{
      lastSearch.current=search
      readList('/api/registration/forms?'+new URLSearchParams({list:'1',search,kind,status,page:String(page)}),'items',{signal})
        .then(result=>{if(!signal.aborted)setData(result)})
        .catch(e=>{
          if(signal.aborted)return
          if([401,403].includes(e.status))setData(null)
          setError(e.message)
        })
        .finally(()=>{if(!signal.aborted)setLoading(false)})
    },search && search!==lastSearch.current ? 120 : 0)
    return()=>{clearTimeout(timer);controller.abort()}
  },[pauseList,search,kind,status,page,retry])
  useEffect(()=>{const changed=event=>{ if (affectsRegistration(event)) setRetry(n=>n+1) };window.addEventListener('registration-changed',changed);window.addEventListener('tickets-changed',changed);return()=>{window.removeEventListener('registration-changed',changed);window.removeEventListener('tickets-changed',changed)}},[])
  useEffect(()=>{
    if(!openRequest)return
    const {id,serviceId}=openRequest
    setError('');setOpenError('');setSelected(null)
    if(!String(id).startsWith('legacy:')){
      setSelected({id,serviceId});onOpenRequestHandled?.();return
    }
    if(openRequest.detail?.id===id){
      setSelected(openRequest.detail);onOpenRequestHandled?.();return
    }
    const controller=new AbortController()
    const {signal}=controller
    requestJson('/api/registration/forms?'+new URLSearchParams({legacyId:id}),{signal})
      .then(result=>{
        if(signal.aborted)return
        setSelected(result.item)
        onOpenRequestHandled?.()
      })
      .catch(e=>{if(!signal.aborted)setOpenError(e.message)})
    return()=>controller.abort()
  },[openRequest,openRetry])
  async function refreshSelected(){
    // A successful link replaces the temporary ticket key with a service key.
    if(selected?.match==='unlinked'){setSelected(null);return}
    setRetry(n=>n+1)
    if(selected?.source==='google')try{const result=await requestJson('/api/registration/forms?'+new URLSearchParams({legacyId:selected.id}));setSelected(current=>current?.id===result.item.id?result.item:current)}catch(e){setError(e.message);setSelected(null)}
  }
  if(!can('forms.view'))return null
  return <section className="forms-inbox">
    <ModuleIntroduction><p>Compartí enlaces y revisá respuestas, correcciones y cargas pendientes en SoftGuard.</p></ModuleIntroduction>
    <div className="forms-inbox-filters panel">
      <label>Buscar cliente, cuenta o correo<input type="search" value={search} maxLength={160} placeholder="Nombre, PIG / CLI, correo o ticket" onChange={e=>{setSearch(e.target.value);setPage(1)}} /></label>
      <label>Tipo de formulario<AlphabeticalSelect value={kind} onChange={e=>{setKind(e.target.value);setPage(1)}}><option value="">Todos los tipos</option>{Object.entries(TITLES).map(([key,label])=><option key={key} value={key}>{label}</option>)}</AlphabeticalSelect></label>
      <label>Estado<AlphabeticalSelect value={status} onChange={e=>{setStatus(e.target.value);setPage(1)}}><option value="">Todos los estados</option>{Object.entries(states).map(([key,label])=><option key={key} value={key}>{label}</option>)}</AlphabeticalSelect></label>
      <button title="Volvé a cargar los formularios recibidos." type="button" className="secondary" disabled={loading} onClick={()=>setRetry(n=>n+1)}>Actualizar</button>
    </div>
    {error&&<p role="alert">{error} <button title="Reintentá la consulta de formularios recibidos." className="secondary" onClick={()=>setRetry(n=>n+1)}>Reintentar</button></p>}
    {openRequest&&<div className="forms-inbox-actions">
      {openError?<><span role="alert">{openError}</span><button title="Volvé a consultar el formulario recibido." type="button" className="secondary" onClick={()=>setOpenRetry(n=>n+1)}>Reintentar</button></>:<span role="status">Abriendo el formulario del aviso…</span>}
      <button title="Volvé al listado de formularios disponibles." type="button" className="secondary" onClick={onOpenRequestHandled}>Ver bandeja</button>
    </div>}
    {!pauseList&&loading&&<p role="status">Consultando formularios…</p>}
    {!openRequest&&!error&&data&&<>
      <div className="forms-inbox-counts" aria-label="Estados de los formularios">{Object.entries(states).map(([key,label])=><button title="Filtrá los formularios por este estado." type="button" key={key} aria-pressed={status===key} onClick={()=>{setStatus(status===key?'':key);setPage(1)}}><strong>{data.counts[key]||0}</strong><span>{label}</span></button>)}</div>
      <p>{data.total} formulario(s){search||kind?' con los filtros actuales':''}.</p>
      {!data.total?<div className="panel forms-inbox-empty"><p>No hay formularios para esta búsqueda.</p><small>Los enlaces se generan desde el servicio en Agenda semanal o al crear una reserva de instalación.</small></div>:<div className="panel forms-inbox-table" aria-busy={loading}><table><thead><tr><th>Cliente / cuenta</th><th>Visita</th><th>Formulario</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>{data.items.map(item=><tr key={item.id}><td data-label="Cliente / cuenta"><strong>{item.client}</strong>{item.account&&<small>{item.account}</small>}</td><td data-label="Visita">{item.date?String(item.date).split('-').reverse().join('/'):'Sin servicio vinculado'}{item.time&&<small>{item.time} hs</small>}</td><td data-label="Formulario">{TITLES[item.kind]||'Tipo por identificar'}<small>{item.source==='google'?'Google / registro anterior':'Formulario propio'}</small></td><td data-label="Estado"><span className={`forms-inbox-status status-${item.status}`}>{states[item.status]}</span>{item.version>0&&<small>Respuesta {item.version}</small>}</td><td data-label="Acciones"><div className="forms-inbox-actions"><button title="Consultá los datos del formulario recibido." type="button" className="secondary" disabled={loading} onClick={()=>setSelected(item)}>Ver formulario</button>{onOpenService&&item.serviceId&&<button title="Abrí el servicio vinculado a este formulario." type="button" className="secondary" disabled={loading} onClick={()=>onOpenService(item.serviceId)}>Ver servicio</button>}</div></td></tr>)}</tbody></table></div>}
      <nav className="forms-inbox-pages" aria-label="Páginas de formularios"><button title="Mostrá la página anterior de formularios." className="secondary" disabled={loading||data.page<=1} onClick={()=>setPage(data.page-1)}>Anterior</button><span>Página {data.page} de {data.pages}</span><button title="Mostrá la página siguiente de formularios." className="secondary" disabled={loading||data.page>=data.pages} onClick={()=>setPage(data.page+1)}>Siguiente</button></nav>
    </>}
    {selected&&<EditorModal active title="Formulario de alta" eyebrow={selected.source==='google'?'GOOGLE / REGISTRO ANTERIOR':TITLES[selected.kind]||'FORMULARIO PROPIO'} busy={busy} onClose={()=>setSelected(null)}>{selected.source==='google'?<LegacyRegistration key={selected.id} item={selected} onBusyChange={setBusy} onChanged={refreshSelected} onOpenService={onOpenService} onOpenTicket={onOpenTicket}/>:<><RegistrationForms hideHeading key={selected.id} id={selected.id} onBusyChange={setBusy}/>{selected.serviceId&&onOpenService&&<button title="Consultá el servicio asociado al formulario abierto." type="button" className="secondary" disabled={busy} onClick={()=>onOpenService(selected.serviceId)}>Ver servicio / vincular PIG</button>}</>}</EditorModal>}
  </section>
}
