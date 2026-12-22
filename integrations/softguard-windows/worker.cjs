'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { credentials } = require('./auth.cjs')
const { acquireLock } = require('./lock.cjs')
const home = path.join(process.env.LOCALAPPDATA, 'AgentecSoftguard')
const journal = path.join(home, 'remote-job.json')
const rejection = path.join(home, 'authorization-retry.json')
const authDelay = 15 * 60 * 1000
const execute = promisify(execFile)
async function read(file) { try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch (e) { if (e.code === 'ENOENT') return null; throw e } }
async function save(value) { await fs.writeFile(journal + '.tmp', JSON.stringify(value)); await fs.rename(journal + '.tmp', journal) }
async function main() {
  const release = await acquireLock(path.join(home, 'queue.guard'))
  let secret
  try {
    const blocked = await read(rejection).catch(() => null)
    if (blocked && blocked.retryAt > Date.now() && blocked.retryAt <= Date.now() + authDelay) {
      const changed = await fs.stat(path.join(home, 'connector.credential.xml')).then(s => s.mtimeMs > blocked.at, () => false)
      if (!changed) throw Object.assign(new Error('Conector pendiente de vinculación.'), { status: 401 })
    }
    secret = await credentials('connector')
    const request = async body => {
      const response = await fetch('https://agenda.pignusarg.com/api/customers/sync/worker', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret.password}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000), redirect: 'error' })
      // Leave the delivery journal intact, including a pending finish.
      if (response.status === 401) {
        const at = Date.now()
        await fs.writeFile(rejection, JSON.stringify({ at, retryAt: at + authDelay }))
      }
      if (!response.ok) {
        const detail = [400, 409].includes(response.status) ? await response.json().catch(() => ({})) : {}
        throw Object.assign(new Error('No se pudo comunicar el conector con Agentec.'), { status: response.status, code: detail?.code })
      }
      if (blocked) await fs.unlink(rejection).catch(() => {})
      return response.json()
    }
    const finish = async record => {
      try {
        const receipt = await request({ action: 'finish', jobId: record.id, ...record.result })
        // Older servers return { ok: true } without a job identifier.
        if (receipt?.ok !== true || (receipt.jobId && receipt.jobId !== record.id)) throw Error('Cierre sin confirmar.')
      } catch (e) {
        if (e.status !== 409 || e.code !== 'ALREADY_RECORDED') {
          if ([400, 409].includes(e.status) && /^[a-f0-9-]{36}$/.test(record.id)) {
            // Keep the exact delivery for investigation, without blocking future polls.
            const reason = ['REPORT_DROP', 'INVALID_REPORT', 'JOB_INACTIVE', 'RECEIPT_MISSING'].includes(e.code) ? e.code : 'UNCONFIRMED'
            await fs.rename(journal, path.join(home, 'review-' + record.id + '-' + reason + '.json'))
            console.error('Resultado conservado para revisión: ' + reason)
          }
          throw e
        }
      }
      await fs.unlink(journal)
    }
    const pending = await read(journal)
    if (pending) {
      // A process interrupted before persisting its result must never repeat the import.
      await finish({ ...pending, result: pending.result || { status: 'error', code: 'WORKER_INTERRUPTED' } })
      console.log('Resultado pendiente comunicado.'); return
    }
    const { job } = await request({ action: 'poll', protocol: 2 })
    if (!job) { console.log('PC conectada. Sin solicitudes pendientes.'); return }
    if (!/^[a-f0-9-]{36}$/.test(job.id)) throw Error('Identificador de solicitud invalido.')
    const started = Date.now()
    const record = { id: job.id, started, operationId: job.operationId }
    await save(record)
    let heartbeatBusy = false
    const heartbeat = setInterval(async () => {
      if (heartbeatBusy) return
      heartbeatBusy = true
      try { await request({ action: 'heartbeat', jobId: job.id }) } catch {} finally { heartbeatBusy = false }
    }, 30000)
    let exitOk = true
    try { await execute(process.execPath, [path.join(__dirname, 'run.cjs')], { windowsHide: true, timeout: 14 * 60000, maxBuffer: 64000,
      env: { ...process.env, AGENTEC_SYNC_OPERATION: job.operationId || '' } }) }
    catch { exitOk = false }
    finally { clearInterval(heartbeat) }
    const result = await read(path.join(home, 'last-result.json'))
    record.result = result && Date.parse(result.at) >= started && (exitOk || result.status === 'error')
      ? { status: ['imported','unchanged'].includes(result.status) ? result.status : 'error', count: result.count, report: result.report, code: result.status === 'preview-ok' ? 'IMPORT_NOT_ENABLED' : result.code || 'WORKER_ERROR' }
      : { status: 'error', code: 'WORKER_FAILED' }
    await save(record)
    await finish(record)
    console.log('Resultado comunicado a Agentec.')
  } finally { if (secret) secret.password = ''; await release() }
}
if (require.main === module) main().catch(error => {
  console.error(error.status === 401
    ? 'Conector no autorizado. Revisá la clave con Conectar.ps1. Se reintentará en 15 minutos o al actualizar la clave.'
    : 'No se completo la consulta del conector. Se reintentara en la proxima ejecucion.')
  process.exitCode = 1
})
module.exports = { main }
