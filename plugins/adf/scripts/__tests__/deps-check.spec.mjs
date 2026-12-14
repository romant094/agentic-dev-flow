// lib/deps/check.mjs and deps.mjs: the preconditions of an audit and the settings command.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check } from '../lib/deps/check.mjs'
import { DEFAULTS, depsOf, readSettings, setSetting } from '../lib/settings.mjs'
import { run } from '../deps.mjs'
import { git, host } from './git-host.mjs'

function project(pkg = { scripts: {} }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'adf-deps-check-')))
  writeFileSync(join(root, 'package-lock.json'), '{}')
  writeFileSync(join(root, 'package.json'), JSON.stringify(pkg))
  return root
}
const found = () => '/usr/bin/osv-scanner'

test('a missing osv-scanner is a refusal that names both installs', () => {
  const r = check(project(), { settings: DEFAULTS, which: () => null })
  assert.equal(r.ok, false)
  assert.match(r.refusal, /go install github\.com\/google\/osv-scanner\/v2\/cmd\/osv-scanner@latest/)
  assert.match(r.refusal, /brew install osv-scanner/)
})

test('a missing whole suite command and build command come with a proposal', () => {
  const root = project({ scripts: { test: 'vitest run', build: 'vite build' } })
  const r = check(root, { settings: DEFAULTS, which: found })
  assert.equal(r.ok, true)
  assert.equal(r.manager, 'npm')
  assert.deepEqual(r.missing, [{ key: 'wholeSuiteCommand', proposal: 'npm test' }, { key: 'deps.buildCommand', proposal: 'npm run build' }])
})

test('recorded commands are not missing', () => {
  const root = project({ scripts: { test: 'x', build: 'y' } })
  const settings = { ...DEFAULTS, wholeSuiteCommand: 'npm test', deps: { buildCommand: 'npm run build' } }
  assert.deepEqual(check(root, { settings, which: found }).missing, [])
})

test('an expired accept or exclude entry is listed', () => {
  const settings = { ...DEFAULTS, deps: { accept: [{ id: 'GHSA-1', reason: 'r', until: '2026-01-01' }], exclude: [{ package: 'pkg-a', reason: 'r', until: '2027-01-01' }] } }
  const r = check(project(), { settings, which: found, today: '2026-12-14' })
  assert.deepEqual(r.expired, [{ kind: 'accept', key: 'GHSA-1', until: '2026-01-01' }])
})

test('two lock files and no choice make ok false with the question', () => {
  const root = project()
  writeFileSync(join(root, 'yarn.lock'), '')
  const r = check(root, { settings: DEFAULTS, which: found })
  assert.equal(r.ok, false)
  assert.deepEqual(r.ask.options, ['npm', 'yarn'])
})

test('settings --set merges the patch and keeps the other fields', async () => {
  const root = project()
  execFileSync('git', ['init', '-q', '-b', 'develop'], { cwd: root })
  setSetting(root, 'deps', { buildCommand: 'npm run build' })
  const r = await run(['settings', '--set', '{"maxRounds":2}', '--root', root])
  assert.equal(r.ok, true)
  const deps = depsOf(readSettings(root))
  assert.equal(deps.maxRounds, 2)
  assert.equal(deps.buildCommand, 'npm run build')
  assert.equal(JSON.parse(readFileSync(join(root, 'adf', 'settings.json'), 'utf8')).deps.maxRounds, 2)
})

test('settings --set --commit commits the settings file alone', async () => {
  const { change } = host()
  const r = await run(['settings', '--set', '{"maxRounds":2}', '--commit', '--root', change])
  assert.equal(r.commit, git(change, 'rev-parse', 'HEAD'))
  assert.equal(git(change, 'log', '-1', '--format=%s'), 'docs(adf): record deps in the settings')
  assert.equal(git(change, 'show', '--name-only', '--format=', 'HEAD'), 'adf/settings.json')
})

test('usage errors', async () => {
  await assert.rejects(run(['nope']), /usage/)
  await assert.rejects(run(['check', '--set', '{}']), /takes no --set/)
  await assert.rejects(run(['settings']), /needs --set/)
  await assert.rejects(run(['settings', '--set', '[]']), /JSON object/)
})
