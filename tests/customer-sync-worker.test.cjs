const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const path = require('node:path')
test('el conector conserva resultados ante cortes y no repite importaciones', async () => {
  const files = new Map(), calls = []
  let rejection, executions = 0, failFinish = true, unauthorized = false, modified = 0
  const home = path.join('test-home', 'AgentecSoftguard')
  const fakeFs = {
    stat: async () => ({ mtimeMs: modified }),
    readFile: async file => { if (!files.has(file)) throw Object.assign(Error(), { code: 'ENOENT' }); return files.get(file) },
    writeFile: async (file, value) => files.set(file, value),
    rename: async (from, to) => { files.set(to, files.get(from)); files.delete(from) },
    unlink: async file => files.delete(file)
  }
  const sandbox = { module: { exports: {} }, __dirname: 'test-package', process: { env: { LOCALAPPDATA: 'test-home' }, execPath: 'node' }, console: { log() {}, error() {} }, setInterval, clearInterval, AbortSignal,
    fetch: async (_, options) => {
      const body = JSON.parse(options.body); calls.push(body)
      if (rejection) return {ok:false,status:rejection.status,json:async()=>({code:rejection.code})}
      if (unauthorized) return { ok: false, status: 401 }
      if (body.action === 'finish' && failFinish) throw Error('network unavailable')
      return { ok: true, json: async () => body.action === 'poll' ? { job: { id: '00000000-0000-0000-0000-000000000001' } } : { ok: true } }
    },
    require: name => {
      if (name === 'node:fs/promises') return fakeFs
      if (name === './auth.cjs') return { credentials: async () => ({ password: 'synthetic' }) }
      if (name === './lock.cjs') return { acquireLock: async () => async () => {} }
      if (name === 'node:child_process') return { execFile: (_, args, options, cb) => {
        executions++
        files.set(path.join(home, 'last-result.json'), JSON.stringify({ status: 'imported', count: 1064, at: new Date(Date.now() + 2).toISOString() }))
        cb(null, '', '')
      } }
      return require(name)
    }
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../integrations/softguard-windows/worker.cjs'), 'utf8'), sandbox)
  await assert.rejects(sandbox.module.exports.main(), /network/)
  assert.equal(executions, 1)
  assert.ok(files.has(path.join(home, 'remote-job.json')))
  unauthorized = true
  await assert.rejects(sandbox.module.exports.main(), {status:401})
  const total = calls.length
  await assert.rejects(sandbox.module.exports.main(), {status:401})
  assert.equal(calls.length,total)
  assert.ok(files.has(path.join(home,'remote-job.json')))
  modified = Date.now()+1000
  unauthorized = false
  failFinish = false
  await sandbox.module.exports.main()
  assert.equal(executions, 1)
  assert.equal(calls.filter(call => call.action === 'poll').length, 1)
  assert.equal(files.has(path.join(home,'remote-job.json')), false)
  const journal = path.join(home,'remote-job.json')
  const saved = JSON.stringify({id:'00000000-0000-0000-0000-000000000001',result:{status:'imported',count:2}})
  for (const [status, code] of [[409,'REPORT_DROP'], [400,'INVALID_REPORT'], [409,undefined]]) {
    files.set(journal,saved)
    rejection={status,code}
    await assert.rejects(sandbox.module.exports.main(),{status})
    assert.equal(files.has(journal),false)
    assert.equal(files.get(path.join(home,'review-00000000-0000-0000-0000-000000000001-'+(code||'UNCONFIRMED')+'.json')),saved)
  }
  files.set(journal,saved)
  rejection={status:409,code:'ALREADY_RECORDED'}
  await sandbox.module.exports.main()
  assert.equal(files.has(journal),false)
  assert.equal(executions,1)
})
