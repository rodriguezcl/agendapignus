const { sqlParameters } = require('./ticket-mail-store.cjs')
const { completionInvitations, sameJourneyReview } = require('./installation-experience.cjs')
const { contactPhone } = require('./appointment-notice.cjs')
const delivery = require('./appointment-delivery.cjs')
const TABLE = 'pignus_installation_experience_mail'
const SCHEMA = `CREATE TABLE IF NOT EXISTS ${TABLE} (id TEXT PRIMARY KEY, service_id TEXT NOT NULL, customer_id TEXT NOT NULL, status TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, next_attempt_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, started_at TEXT, sent_at TEXT, sender TEXT, last_error TEXT, history TEXT NOT NULL)`
function createExperienceStore({sql,db,env=process.env}) {
  const query = (text,params=[]) => sql ? sql.unsafe(sqlParameters(text),params) : Promise.resolve(/^(SELECT|UPDATE[\s\S]+RETURNING)/i.test(text) ? db.prepare(text).all(...params) : (db.prepare(text).run(...params),[]))
  const parse = row => row ? {...row,payload:JSON.parse(row.payload),history:JSON.parse(row.history),last_error:row.last_error ? JSON.parse(row.last_error):null} : null
  async function ensure() {
    const index = `CREATE INDEX IF NOT EXISTS installation_experience_pending ON ${TABLE} (status,next_attempt_at)`
    if (!sql) {
      await query(SCHEMA)
      await query(index)
      return
    }
    // Check the committed schema on every connection. Established queues do
    // not need an exclusive DDL lock every time a service is scheduled.
    await query(`DO $$ BEGIN
      IF EXISTS (
        SELECT 1 FROM pg_class t
        WHERE t.oid = to_regclass('${TABLE}') AND t.relrowsecurity
          AND EXISTS (SELECT 1 FROM pg_index WHERE indrelid = t.oid AND indexrelid = to_regclass('installation_experience_pending') AND indisvalid)
          AND NOT EXISTS (SELECT 1 FROM aclexplode(coalesce(t.relacl, acldefault('r',t.relowner))) a
            WHERE a.grantee = 0 OR a.grantee IN (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated')))
      ) THEN RETURN; END IF;
      ${SCHEMA};
      ${index};
      ALTER TABLE ${TABLE} ENABLE ROW LEVEL SECURITY;
      REVOKE ALL ON TABLE ${TABLE} FROM PUBLIC;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON TABLE ${TABLE} FROM anon; END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON TABLE ${TABLE} FROM authenticated; END IF;
    END $$`)
  }
  return {ensure,query,
    async enqueue(previous,next,now=new Date().toISOString(),queueSchema) {
      let emailReady = sql && queueSchema?.email
      // Same transaction as the service save; a rollback also removes its WhatsApp.
      const whatsapp=require('./appointment-whatsapp.cjs')
      const whatsappStore=whatsapp.createStore({sql,db,env})
      const invitations=completionInvitations(previous,next)
      const multiDay=invitations.filter(item=>item.journeyId)
      let existing
      const whatsappOwned=new Set()
      if(multiDay.length) {
        // Keep the original channel on retries. New jobs prefer a configured
        // WhatsApp destination, using email when no phone is available.
        await whatsappStore.ensure()
        if (!emailReady) await ensure()
        emailReady = true
        existing=await this.list()
        const previousWhatsApp=await whatsappStore.list()
        for(const item of multiDay) {
          if(existing.some(row=>row.status!=='cancelled' && sameJourneyReview(row,item.journeyId,next.history,'email'))) continue
          const alreadyQueued=previousWhatsApp.some(row=>row.status!=='cancelled' && sameJourneyReview(row,item.journeyId,next.history,'whatsapp'))
          const record=next.history.find(visit=>String(visit.id)===item.serviceId)
          const available=whatsapp.configuration(env,'experience',item.installationType).enabled && (contactPhone(record,next) || !item.recipient)
          if(alreadyQueued || available) whatsappOwned.add(item.journeyId)
        }
      }
      await whatsappStore.enqueue(previous,next,now,{schemaReady: Boolean(sql && queueSchema?.whatsapp), allowExperience:item=>!item.journeyId || whatsappOwned.has(item.journeyId)})
      const registrations=require('./registration-confirmation.cjs').confirmations(previous,next)
      // Preserve receipts already queued by the previous ticket workflow.
      const tickets=registrations.length ? (await query('SELECT data FROM pignus_tickets WHERE data LIKE ?', ['%"receiptSentAt"%'])).map(row=>JSON.parse(row.data)) : []
      if (!emailReady) await ensure()
      existing??=await this.list()
      const cancelled=delivery.cancellations(previous,next,existing,now,'email')
      const items=[...require('./appointment-confirmation.cjs').confirmations(previous,next),...invitations.filter(item=>!whatsappOwned.has(item.journeyId)),...registrations.filter(item=>!tickets.some(ticket=>ticket.registrationForm?.receiptSentAt && (item.serviceIds.includes(String(ticket.registrationForm.serviceId)) || (ticket.serviceIds||[]).some(id=>item.serviceIds.includes(String(id)))))),...cancelled.map(item=>item.payload)]
      for(const original of items) {
        const item=delivery.revision(original,existing,now)
        if(item.kind==='appointment' && !item.cancelledNotice) {
          // Old releases used a journey-only key. Preserve their successful receipts.
          const legacyId=require('./appointment-notice.cjs').hash(`appointment:${next.history.find(r=>String(r.id)===item.serviceId)?.serviceJourney?.id || item.serviceId}`)
          const legacy=await this.get(legacyId)
          if(legacy && legacy.payload.date===item.date && legacy.payload.time===item.time) {
            if(['sent','verified','sending','uncertain'].includes(legacy.status))continue
            if(['queued','retry','needs_email'].includes(legacy.status)) await query(`UPDATE ${TABLE} SET status='cancelled',updated_at=? WHERE id=? AND status IN ('queued','retry','needs_email')`,[now,legacyId])
          }
        }
        const planned=item.kind==='appointment' ? cancelled.find(row=>row.payload.id===item.id) || delivery.plan(item,existing,now,'email') : {payload:item,status:item.recipient?'queued':'needs_email',nextAt:now}
        if(item.kind==='appointment') await query(`UPDATE ${TABLE} SET service_id=?,customer_id=?,status=?,payload=?,updated_at=?,next_attempt_at=?,last_error=NULL WHERE id=? AND status IN ('cancelled','queued','needs_email','skipped') AND attempts=0`,[item.serviceId,item.customerId,planned.status,JSON.stringify(planned.payload),now,planned.nextAt,item.id])
        if(item.journeyId) await query(`UPDATE ${TABLE} SET service_id=?,customer_id=?,status=?,payload=?,updated_at=?,next_attempt_at=?,last_error=NULL WHERE id=? AND status='cancelled'`,[item.serviceId,item.customerId,planned.status,JSON.stringify(planned.payload),now,planned.nextAt,item.id])
        await query(`INSERT INTO ${TABLE} (id,service_id,customer_id,status,payload,created_at,updated_at,next_attempt_at,history) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,[item.id,item.serviceId,item.customerId,planned.status,JSON.stringify(planned.payload),now,now,planned.nextAt,JSON.stringify([{at:now,action:planned.status==='skipped'?'skipped':'created'}])])
      }
      await this.reconcile(next,now,items.length ? undefined : existing)
    },
    async reconcile(state,at,snapshot) {
      await delivery.reconcile({rows:snapshot ? snapshot.map(row => typeof row.payload === 'string' ? parse(row) : row) : await this.list(),state,at,channel:'email',save:async(row,planned)=>{
        await query(`UPDATE ${TABLE} SET status=?,payload=?,updated_at=?,next_attempt_at=?,last_error=NULL WHERE id=? AND status IN ('queued','retry','needs_email','skipped','needs_action')`,[planned.status,JSON.stringify(planned.payload),at,planned.nextAt,row.id])
      }})
    },
    async list({ notices = false } = {}) {
      const where = notices ? " WHERE status IN ('needs_email','needs_phone','failed','uncertain','draft','needs_action','queued','retry')" : ''
      return (await query(`SELECT * FROM ${TABLE}${where} ORDER BY created_at DESC`)).map(parse)
    },
    async get(id) {return parse((await query(`SELECT * FROM ${TABLE} WHERE id=?`,[id]))[0])},
    async claim(now=new Date().toISOString()) {return parse((await query(`UPDATE ${TABLE} SET status='sending',attempts=attempts+1,started_at=?,updated_at=? WHERE id=(SELECT id FROM ${TABLE} WHERE status IN ('queued','retry') AND next_attempt_at<=? ORDER BY created_at,id LIMIT 1) AND status IN ('queued','retry') RETURNING *`,[now,now,now]))[0])},
    async finish(row,status,error,now=new Date().toISOString(),sender='') {
      const next=new Date(Date.parse(now)+Math.min(900000,30000*2**Math.min(5,row.attempts))).toISOString()
      await query(`UPDATE ${TABLE} SET status=?,updated_at=?,next_attempt_at=?,sent_at=?,sender=?,last_error=?,history=? WHERE id=? AND status='sending' AND attempts=?`,[status,now,next,status==='sent'?now:null,sender,error?JSON.stringify(error):null,JSON.stringify([...row.history,{at:now,action:status,attempt:row.attempts}]),row.id,row.attempts])
    },
    async recover(now=new Date().toISOString()) {
      const cutoff=new Date(Date.parse(now)-10*60000).toISOString()
      for(const row of (await query(`SELECT * FROM ${TABLE} WHERE status='sending' AND started_at<?`,[cutoff])).map(parse)) {
        await query(`UPDATE ${TABLE} SET status='uncertain',updated_at=?,last_error=?,history=? WHERE id=? AND status='sending' AND attempts=?`,[now,JSON.stringify({message:'El envío quedó sin confirmación. Revisá el buzón antes de volver a contactar al cliente.'}),JSON.stringify([...row.history,{at:now,action:'uncertain',attempt:row.attempts}]),row.id,row.attempts])
      }
    },
    async recipient(row,email,user,now=new Date().toISOString()) {
      if(row.payload.kind==='appointment'&&!row.payload.cancelledNotice)throw Object.assign(new Error('Corregí el correo desde el servicio para respetar su programación y evitar avisos desactualizados.'),{statusCode:409})
      const payload={...row.payload,recipient:email}
      const changed=await query(`UPDATE ${TABLE} SET status='queued',payload=?,updated_at=?,next_attempt_at=?,attempts=0,last_error=NULL,history=? WHERE id=? AND status IN ('needs_email','failed') AND updated_at=? RETURNING id`,[JSON.stringify(payload),now,now,JSON.stringify([...row.history,{at:now,action:'recipient',byId:user.id,byName:user.name||user.email,previous:row.payload.recipient,recipient:email}]),row.id,row.updated_at])
      if(!changed.length)throw Object.assign(new Error('El envío cambió. Actualizá la ficha antes de continuar.'),{statusCode:409})
      return this.get(row.id)
    },
    async confirmContact(row,user,contactChannel,now=new Date().toISOString()) {
      if(!row.payload.manualContact || !['phone','whatsapp'].includes(contactChannel))throw Object.assign(new Error('Indicá si contactaste al cliente por teléfono o WhatsApp.'),{statusCode:400})
      const history=[...row.history,{at:now,action:'customer_contacted',contactChannel,byId:user.id,byName:user.name||user.email}]
      const changed=await query(`UPDATE ${TABLE} SET status='reviewed',updated_at=?,history=? WHERE id=? AND status='needs_action' AND updated_at=? RETURNING id`,[now,JSON.stringify(history),row.id,row.updated_at])
      if(!changed.length)throw Object.assign(new Error('La gestión cambió. Actualizá la ficha.'),{statusCode:409})
      return this.get(row.id)
    },
    async confirmSent(row,user,now=new Date().toISOString()) {
      const changed=await query(`UPDATE ${TABLE} SET status='verified',updated_at=?,last_error=NULL,history=? WHERE id=? AND status='uncertain' AND updated_at=? RETURNING id`,[now,JSON.stringify([...row.history,{at:now,action:'verified',byId:user.id,byName:user.name||user.email}]),row.id,row.updated_at])
      if(!changed.length)throw Object.assign(new Error('El envío cambió. Actualizá la ficha.'),{statusCode:409})
      return this.get(row.id)
    }
  }
}
module.exports={createExperienceStore,SCHEMA,TABLE}
