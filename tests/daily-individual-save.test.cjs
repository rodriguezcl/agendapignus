const { frontendSource } = require('./helpers/frontend-source.cjs')
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const source = frontendSource()
const daily = source.slice(source.indexOf('function AgendaWorkspaceForm('), source.indexOf('function WeeklyPlanner('))

test('editable daily view renders the pending-services dialog with all three choices', () => {
  assert.match(daily, /return <>\{dailyLeaveModal\}<div className="module-intro"><ModuleIntroduction><p className="eyebrow">PLANIFICACIÓN DIARIA<\/p><h1>Organizá/)
  assert.match(daily, /onClick=\{cancelDailyAndContinue\}><Icon name="close" size=\{16\} \/>Cancelar carga/)
  assert.match(daily, /onClick=\{saveDailyAndContinue\}><Icon name="check" size=\{16\} \/>Guardar y continuar/)
  assert.match(daily, /onClick=\{continueDailyEditing\}><Icon name="edit" size=\{16\} \/>Seguir editando/)
})
test('saving from dialog marks the target card and cancellation preserves saved services', () => {
  assert.match(daily, /pignus:validate-required/)
  assert.match(daily, /if \(task.taskId !== first.task.taskId\) return task/)
  assert.match(daily, /saved \? restoreSavedService\(task, saved\)/)
  assert.match(daily, /\{ \.\.\.blankTask\(\), taskId: task.taskId, time: task.time \}/)
})

test('daily individual save selects one task and persists history and planning together', () => {
  assert.match(daily, /const changed = agendaTeams\.flatMap\(team => team\.tasks\)\.filter\(task => !controlPause\.isVehicleControl\(task\) && \(!onlyTaskId \|\| task\.taskId === onlyTaskId\) && !dailyCompleted\(task\) && \(!isGranular\(authUser\) \|\| dailyServiceHasChanges\(task\)\)\)/)
  assert.match(daily, /team\.tasks\.filter\(task => changed\.includes\(task\)\)/)
  assert.match(daily, /await persistWeeklyService\(\{ dailyDraft: true, day: date, team, task:/)
  assert.match(daily, /record.team = `Equipo \$\{teams.indexOf\(team\) \+ 1\}`/)
  assert.match(daily, /validateAgenda\(agendaTeams, onlyTaskId\)/)
  assert.match(daily, /if \(!team\?\.members\?\.length/)
})
test('save is above copy and hidden after history confirms the service', () => {
  const actions = daily.slice(daily.indexOf('<div className="daily-task-actions">'))
  assert.ok(actions.indexOf('daily-save-button') < actions.indexOf('daily-copy-button'))
  assert.match(actions, /dailyServiceHasChanges\(task\) && <button/)
  assert.match(daily, /const dailyServiceHasChanges = task => \{\s+if \(!taskHasContent\(task\)\) return false/)
  assert.match(daily, /if \(singleSaveRef.current\) return false/)
})
test('module navigation waits for successful saves and excludes empty cards', () => {
  assert.match(daily, /taskHasContent\(task\) && dailyServiceHasChanges\(task\)/)
  assert.match(daily, /if \(await saveDailyService\(first.task.taskId\)\) setDailyResume\(request\)/)
  for (const component of ['AgendaLayout', 'AgendaWorkspace', 'AgendaWorkspaceForm']) {
    assert.ok(source.includes(`<${component} navigationGuardRef={navigationGuardRef}`))
  }
})
