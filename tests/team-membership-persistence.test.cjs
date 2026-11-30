const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture, admin, day } = require('./helpers/planning-click-fixture.cjs')
const { preparePlanningClick } = require('../api/_lib/planning-click-operation.cjs')
const { prepareNormalizedStateWrite } = require('../api/_lib/normalized-state-repository.cjs')
const { membershipAgendaPatch } = require('../api/_lib/membership-agenda-patch.cjs')
const { fingerprint, stateFingerprint } = require('../api/_lib/normalization-analysis.cjs')

async function assign(base, ids) {
  const { weeklyTeamMemberOperations } = await import('../src/features/state/application/weekly-team-members-save.mjs')
  const team = base.agenda.weekly[day].teams[0]
  const operations = weeklyTeamMemberOperations(base, {
    day, teamId: team.teamId, teamIndex: 0, baseMemberIds: team.memberIds,
    baseMembers: team.members, memberIds: ids, members: ids.map(id => id + ' Técnico')
  })
  const click = preparePlanningClick(base, operations, admin, { canonical: true })
  assert.equal(click.kind, 'team_membership')
  return { ...click.state, revision: base.revision + 1 }
}

test('membership writes match a full comparison across assignments, review cases, unrelated dates and retries', async () => {
  const base = fixture(), other = '2099-01-06'
  base.agenda.weekly._monthlyTeams = { '2099-01': { teams: [] } }
  base.agenda.weekly[other] = { teams: [] }
  base.history.unshift({ ...base.history[0], id: 'another', date: other, sourceTaskId: 'foreign' })
  base.history.push({ ...base.history[1], id: 'finished', status: 'Completado', sourceTaskId: 'old', completedAt: day + 'T12:00:00Z' })
  let before = base, cached
  for (const ids of [['two'], [], ['one']]) {
    const after = await assign(before, ids)
    const complete = prepareNormalizedStateWrite(before, after)
    const scoped = prepareNormalizedStateWrite(before, after, cached, day)
    assert.equal(scoped.next.membershipDay, day)
    assert.deepEqual(scoped.next.analysis, complete.next.analysis)
    assert.deepEqual(scoped.changes, complete.changes)
    assert.equal(scoped.changes.find(change => change.table === 'history_evidence').changed[0].source_position, 1)
    const patch = membershipAgendaPatch(before.agenda, after.agenda, day)
    assert.deepEqual(Object.keys(patch.weekly), [day])
    assert.deepEqual({ ...before.agenda, ...patch.mirror, weekly: { ...before.agenda.weekly, ...patch.weekly } }, after.agenda)
    cached = scoped.next
    before = after
  }
  // A subsequent unrelated mutation must never treat a day-only candidate as a full projection.
  const after = { ...before, revision: before.revision + 1, history: before.history.map(job => job.date === other ? { ...job, detail: 'Corrección' } : job) }
  assert.deepEqual(prepareNormalizedStateWrite(before, after, cached, day), prepareNormalizedStateWrite(before, after))
})

test('an unexpected change to another day or the monthly plan uses the full agenda write', async () => {
  const base = fixture()
  const after = await assign(base, ['two'])
  for (const key of ['_monthlyTeams', '2099-01-06']) {
    const agenda = { ...after.agenda, weekly: { ...after.agenda.weekly, [key]: { teams: [] } } }
    assert.equal(membershipAgendaPatch(base.agenda, agenda, day), null)
    const full = { ...after, agenda }
    assert.deepEqual(prepareNormalizedStateWrite(base, full, null, day), prepareNormalizedStateWrite(base, full))
  }
})

test('the global digest remains byte-compatible for imported JSON, optional fields, arrays and credentials', () => {
  const crypto = require('node:crypto')
  const original = value => Array.isArray(value) ? value.map(original) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, original(value[key])])) : value
  const oldHash = value => crypto.createHash('sha256').update(JSON.stringify(original(value))).digest('hex')
  const imported = JSON.parse('{"__proto__":{"nested":true},"10":10,"2":2,"z":null,"09":"09","a":false}')
  const inputs = [imported, [imported, , undefined, null], { '-1': -1, ignored: undefined, list: [null, '', -0, 2.5] }]
  for (const input of inputs) assert.equal(fingerprint(input), oldHash(input))
  const previous = { revision: 5, employees: [{ id: 'e', password: 'omit', passwordHash: 'omit too' }], history: inputs }
  const next = { ...previous, revision: 6, history: [...inputs, { note: 'ñ' }] }
  const memo = new WeakMap()
  for (const state of [previous, next]) assert.equal(stateFingerprint(state, memo), oldHash({ ...state, employees: [{ id: 'e' }] }))
  imported.z = 'changed'
  assert.equal(stateFingerprint(next), oldHash({ ...next, employees: [{ id: 'e' }] }))
})
