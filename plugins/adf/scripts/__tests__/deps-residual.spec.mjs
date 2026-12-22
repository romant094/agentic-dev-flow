// Covers lib/deps/residual.mjs through the deps.mjs commands: residual-input, residual-check,
// decide and apply --rulings.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { main, run } from '../deps.mjs'
import { rulingSites } from '../lib/deps/sites.mjs'
import { lockText, managerStub } from './deps-locks.mjs'
import { BERRY_LOCK, commitIn, git, host } from './git-host.mjs'

const write = (path, text) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, text))
const entry = (name, over = {}) => ({
  key: `${name}@1.0.0`, keys: [`${name}@1.0.0#GHSA-${name}`], package: name, version: '1.0.0', target: '2.0.0', kind: 'major', direct: true, class: 'runtime-high', gate: true, ...over
})
const finding = (name) => ({ key: `${name}@1.0.0#GHSA-${name}`, package: name, version: '1.0.0', ids: [`GHSA-${name}`], class: 'runtime-high', gate: true, advisory: name === 'minimist' ? 'Prototype pollution\n\nDetails.' : null })

function setup({ residual = [entry('minimist'), entry('lodash', { kind: 'none', target: null }), entry('pkg-c', { kind: 'bump', target: '1.0.1', broke: 'adf/changes/add-x/deps/logs/r1-bisect-1-tests.log' })] } = {}) {
  const h = host()
  commitIn(h.change, 'package.json', JSON.stringify({ name: 'h', dependencies: { minimist: '^1.0.0', lodash: '^1.0.0', 'pkg-c': '^1.0.0' } }, null, 2) + '\n', 'pkg')
  commitIn(h.change, 'package-lock.json', lockText('npm', { minimist: '1.0.0', lodash: '1.0.0', 'pkg-c': '1.0.0', qs: '1.0.0' }), 'lock')
  commitIn(h.change, 'src/a.js', "import m from 'minimist'\nconst l = require('lodash/fp')\n", 'src')
  commitIn(h.change, 'adf/settings.json', JSON.stringify({ wholeSuiteCommand: 'npm test', deps: { buildCommand: 'npm run build', packageManager: 'npm' } }), 'settings')
  write(join(h.change, '.superpowers/sdd/add-x/deps/isolated.json'), '{}')
  const deps = join(h.change, 'adf/changes/add-x/deps')
  write(join(deps, 'plan-r1.json'), JSON.stringify({ round: 1, entries: residual, loop: [], residual }))
  write(join(deps, 'scan-r1.json'), JSON.stringify({ round: 1, findings: residual.map((e) => finding(e.package)) }))
  git(h.change, 'add', 'adf/changes/add-x/deps')
  git(h.change, 'commit', '-qm', 'records')
  return h
}

const option = (kind, effort = 'small') => ({ kind, what: `do ${kind}`, effort })
const judged = (key, over = {}) => ({ key, reachable: 'yes', reachableWhy: 'imported', breaking: [], edits: false, options: [option('major'), option('debt')], recommend: 'major', ...over })
const reply = (root, items) => {
  const file = join(mkdtempSync(join(tmpdir(), 'adf-reply-')), 'reply.json')
  writeFileSync(file, JSON.stringify({ items }))
  return file
}
const KEYS = ['minimist@1.0.0', 'lodash@1.0.0', 'pkg-c@1.0.0']
const NAMES = ['minimist', 'lodash', 'pkg-c', 'qs']
const allJudged = (over = {}) => KEYS.map((k) => judged(k, over[k] ?? {}))
const go = (change, ...args) => run([...args, '--change', 'add-x', '--root', change], { runtime: 'claude-code' })

describe('deps.mjs residual-input', () => {
  it('lists the major, the none and the broken items with their import sites', async () => {
    const { change } = setup()
    const out = await go(change, 'residual-input')
    assert.equal(out.ok, true)
    assert.equal(out.name, 'deps-residual')
    assert.equal(out.items, 3)
    assert.match(out.file, /\.superpowers\/sdd\/add-x\/deps\/residual-input\.md$/)
    const text = readFileSync(out.file, 'utf8')
    const items = JSON.parse(/## Items\n\n```json\n([\s\S]*?)\n```/.exec(text)[1])
    assert.deepEqual(items.map((i) => [i.key, i.why]), [['minimist@1.0.0', 'major'], ['lodash@1.0.0', 'none'], ['pkg-c@1.0.0', 'broke-tests']])
    assert.deepEqual(items[0].imports, [{ file: 'src/a.js', line: 1 }])
    assert.deepEqual(items[1].imports, [{ file: 'src/a.js', line: 2 }])
    assert.equal(items[2].log, 'adf/changes/add-x/deps/logs/r1-bisect-1-tests.log')
    assert.deepEqual(items[0].ids, ['GHSA-minimist'])
    assert.deepEqual(items[0].advisories, [{ id: 'GHSA-minimist', text: 'Prototype pollution\n\nDetails.' }])
    assert.deepEqual(items[1].advisories, [])
    assert.equal('advisory' in items[0], false)
    assert.match(text, /## Reply schema/)
    // P17: the reply file is the one file the agent writes, and it gets no dispatch rule.
    assert.match(text.replace(/\s+/g, ' '), /Edit no file of the project, commit nothing, and dispatch no agent\. The one file you write is the reply file/)
    assert.doesNotMatch(text, /This dispatch is read-only/)
    assert.doesNotMatch(text, /Dispatch every agent in the foreground/)
    assert.match(text, /## Tools/)
    // N2: the prompt names the worktree root the paths are relative to, and does not call itself
    // "the input file".
    assert.match(text.replace(/\s+/g, ' '), new RegExp(`The project's worktree root is \`${change.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\`; every path in \`imports\`, \`files\` and \`log\` is relative to it`))
    assert.doesNotMatch(text, /The input file/)
    // N1: the reply says per item whether the update needs code edits.
    assert.match(text, /`edits`/)
  })

  // Wave 3b (pilot 4, A1): a site with three advisories gave the agent the text of one only.
  it('an item carries the text of every advisory of its site, each cut at 2000 characters and marked so', async () => {
    const { change } = setup({ residual: [entry('jwt', { keys: ['jwt@1.0.0#GHSA-a', 'jwt@1.0.0#GHSA-b', 'jwt@1.0.0#GHSA-c'] })] })
    const scan = join(change, 'adf/changes/add-x/deps/scan-r1.json')
    const f = (id, advisory) => ({ key: `jwt@1.0.0#${id}`, package: 'jwt', version: '1.0.0', ids: [id], class: 'runtime-high', gate: true, advisory })
    write(scan, JSON.stringify({ round: 1, findings: [f('GHSA-a', 'Key types.'), f('GHSA-b', 'x'.repeat(2500)), f('GHSA-c', null)] }))
    const out = await go(change, 'residual-input')
    const items = JSON.parse(/## Items\n\n```json\n([\s\S]*?)\n```/.exec(readFileSync(out.file, 'utf8'))[1])
    assert.deepEqual(items[0].advisories, [{ id: 'GHSA-a', text: 'Key types.' }, { id: 'GHSA-b', text: 'x'.repeat(2000), cut: true }])
    assert.match(readFileSync(out.file, 'utf8').replace(/\s+/g, ' '), /`advisories` lists the text of each advisory of the item/)
  })

  it('no residual answers empty and names the next step', async () => {
    const { change } = setup({ residual: [] })
    assert.deepEqual(await go(change, 'residual-input'), { ok: true, empty: true, items: 0, next: 'nothing to judge: run deps.mjs status --change add-x and resume at its step' })
  })
})

describe('deps.mjs residual-check', () => {
  const check = (change, items) => run(['residual-check', '--change', 'add-x', '--file', reply(change, items), '--root', change])

  it('accepts a full reply and writes residual.json', async () => {
    const { change } = setup()
    const out = await check(change, allJudged())
    assert.equal(out.ok, true)
    assert.equal(JSON.parse(readFileSync(join(change, 'adf/changes/add-x/deps/residual.json'), 'utf8')).items.length, 3)
  })

  it('refuses a recommend that is not an option', async () => {
    const { change } = setup()
    const out = await check(change, allJudged({ 'lodash@1.0.0': { recommend: 'fork' } }))
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /lodash@1\.0\.0 recommends fork, which is not one of its options/)
    assert.match(out.next, /retry once/)
  })

  it('refuses a large major as the recommendation', async () => {
    const { change } = setup()
    const out = await check(change, allJudged({ 'minimist@1.0.0': { options: [option('major', 'large'), option('debt')] } }))
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /large major update/)
  })

  it('refuses not_affected without a justification', async () => {
    const { change } = setup()
    const bad = { options: [option('not_affected'), option('debt')], recommend: 'not_affected' }
    assert.equal((await check(change, allJudged({ 'pkg-c@1.0.0': bad }))).ok, false)
    // Ru12 (P9): a not_affected option that is not the recommendation needs no justification.
    const alt = { options: [option('not_affected'), option('debt')], recommend: 'debt' }
    assert.equal((await check(change, allJudged({ 'pkg-c@1.0.0': alt }))).ok, true)
    const ok = await check(change, allJudged({ 'pkg-c@1.0.0': { ...bad, justification: 'vulnerable_code_not_in_execute_path' } }))
    assert.equal(ok.ok, true)
  })

  it('refuses an item with no edits judgement (N1)', async () => {
    const { change } = setup()
    const items = allJudged()
    delete items[0].edits
    const out = await check(change, items)
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /edits/)
  })

  it('refuses a missing key and a foreign key', async () => {
    const { change } = setup()
    const out = await check(change, [judged('minimist@1.0.0'), judged('other@1.0.0')])
    assert.match(out.errors.join('\n'), /other@1\.0\.0 is not an item/)
    assert.match(out.errors.join('\n'), /item lodash@1\.0\.0 is not judged/)
  })
})

describe('deps.mjs decide', () => {
  const decide = (change, rulings) => {
    const file = join(mkdtempSync(join(tmpdir(), 'adf-rulings-')), 'rulings.json')
    writeFileSync(file, JSON.stringify({ rulings }))
    return run(['decide', '--change', 'add-x', '--file', file, '--root', change])
  }
  const full = [{ key: 'minimist@1.0.0', kind: 'major', note: 'go' }, { key: 'lodash@1.0.0', kind: 'debt', note: 'later' }, { key: 'pkg-c@1.0.0', kind: 'not_affected', note: 'dev only' }]

  it('refuses a missing key and records every ruling', async () => {
    const { change } = setup()
    const bad = await decide(change, full.slice(0, 2))
    assert.equal(bad.ok, false)
    assert.match(bad.errors.join('\n'), /pkg-c@1\.0\.0 has no ruling/)
    const out = await decide(change, full)
    assert.equal(out.ok, true)
    assert.deepEqual(JSON.parse(readFileSync(join(change, 'adf/changes/add-x/deps/decisions.json'), 'utf8')).rulings, full.map((r) => ({ ...r, run: 0 })))
    assert.equal(out.next, 'deps.mjs apply --rulings --change add-x')
  })

  it('a major ruling whose item needs code edits sends to stage; one that needs none to apply --rulings (N1)', async () => {
    const { change } = setup()
    await run(['residual-check', '--change', 'add-x', '--file', reply(change, allJudged({ 'minimist@1.0.0': { edits: true, breaking: [{ change: 'new API', files: ['src/a.js'] }] } })), '--root', change])
    const ruled = full.map((r) => (r.key === 'minimist@1.0.0' ? r : { ...r, kind: 'debt' }))
    assert.equal((await decide(change, ruled)).next, 'deps.mjs stage --change add-x (the update of minimist@1.0.0 needs code edits), then deps.mjs apply --rulings --change add-x')
    const other = setup()
    // Files under breaking alone do not mean edits: the agent's judgement does.
    await run(['residual-check', '--change', 'add-x', '--file', reply(other.change, allJudged({ 'minimist@1.0.0': { edits: false, breaking: [{ change: 'Node 12+', files: ['package.json'] }] } })), '--root', other.change])
    assert.equal((await decide(other.change, ruled)).next, 'deps.mjs apply --rulings --change add-x')
  })

  it('rulings that carry nothing out do not send to apply --rulings (Ru6, P13)', async () => {
    const { change } = setup()
    const out = await decide(change, full.map((r) => ({ ...r, kind: 'debt' })))
    assert.equal(out.ok, true)
    assert.doesNotMatch(out.next, /apply --rulings/)
    assert.match(out.next, /deps\.mjs status/)
  })

  it('refuses a kind that is not an option of the judged item', async () => {
    const { change } = setup()
    await run(['residual-check', '--change', 'add-x', '--file', reply(change, allJudged()), '--root', change])
    const out = await decide(change, full.map((r) => (r.key === 'lodash@1.0.0' ? { ...r, kind: 'fork' } : r)))
    assert.match(out.errors.join('\n'), /lodash@1\.0\.0: kind fork is not one of major, debt/)
  })
})

describe('deps.mjs apply --rulings', () => {
  it('updates a major ruling and commits', async () => {
    const { change } = setup()
    const { calls, runner } = managerStub({ names: NAMES })
    const file = join(mkdtempSync(join(tmpdir(), 'adf-rulings-')), 'rulings.json')
    writeFileSync(file, JSON.stringify({ rulings: [{ key: 'minimist@1.0.0', kind: 'major', note: 'go' }, { key: 'lodash@1.0.0', kind: 'debt', note: 'later' }, { key: 'pkg-c@1.0.0', kind: 'not_affected', note: 'n' }] }))
    assert.equal((await run(['decide', '--change', 'add-x', '--file', file, '--root', change])).ok, true)
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, true)
    assert.deepEqual(out.good, ['minimist@1.0.0'])
    assert.ok(calls.includes('npm install minimist@2.0.0'))
    assert.ok(calls.includes('npm test'))
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'fix(deps): apply the rulings for GHSA-minimist')
    assert.equal(git(change, 'rev-parse', 'HEAD'), out.commit)
    assert.equal(JSON.parse(git(change, 'show', 'HEAD:package.json')).dependencies.minimist, '^2.0.0')
    assert.match(git(change, 'show', 'HEAD', '--name-only', '--format='), /apply-rulings-1\.json/)
    assert.equal(out.rescanRound, 2)
    assert.equal(JSON.parse(git(change, 'show', 'HEAD:adf/changes/add-x/deps/apply-rulings-1.json')).rescanRound, 2)
    // The run records the kind it carried out (review 3).
    assert.deepEqual(JSON.parse(git(change, 'show', 'HEAD:adf/changes/add-x/deps/apply-rulings-1.json')).kinds, { 'minimist@1.0.0': 'major' })
    assert.equal(git(change, 'status', '--porcelain'), '')
  })

  it('commits what passes and records what fails', async () => {
    const { change } = setup()
    const { runner } = managerStub({ names: NAMES, fails: (command, pkg) => command === 'npm test' && pkg.dependencies['pkg-c'] === '^1.0.1' })
    const file = join(mkdtempSync(join(tmpdir(), 'adf-rulings-')), 'rulings.json')
    writeFileSync(file, JSON.stringify({ rulings: [{ key: 'minimist@1.0.0', kind: 'major', note: 'go' }, { key: 'lodash@1.0.0', kind: 'debt', note: 'later' }, { key: 'pkg-c@1.0.0', kind: 'major', note: 'try' }] }))
    await run(['decide', '--change', 'add-x', '--file', file, '--root', change])
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, false)
    assert.deepEqual(out.good, ['minimist@1.0.0'])
    assert.equal(out.bad[0].key, 'pkg-c@1.0.0')
    assert.match(out.refusal, /the rulings failed: pkg-c@1\.0\.0 \(log /)
    assert.equal(git(change, 'rev-parse', 'HEAD'), out.commit)
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'fix(deps): apply the rulings for GHSA-minimist')
    const committed = JSON.parse(git(change, 'show', 'HEAD:package.json')).dependencies
    assert.deepEqual([committed.minimist, committed['pkg-c']], ['^2.0.0', '^1.0.0'])
    assert.equal(JSON.parse(git(change, 'show', 'HEAD:adf/changes/add-x/deps/apply-rulings-1.json')).bad[0].key, 'pkg-c@1.0.0')
    assert.equal(git(change, 'status', '--porcelain'), '')
  })

  it('a failing build at HEAD refuses and applies no update', async () => {
    const { change } = setup()
    const calls = []
    const runner = (command) => (calls.push(command), { status: command === 'npm run build' ? 1 : 0, stdout: '', stderr: 'broke\n' })
    const file = join(mkdtempSync(join(tmpdir(), 'adf-rulings-')), 'rulings.json')
    writeFileSync(file, JSON.stringify({ rulings: [{ key: 'minimist@1.0.0', kind: 'major', note: 'go' }, { key: 'lodash@1.0.0', kind: 'debt', note: 'later' }, { key: 'pkg-c@1.0.0', kind: 'debt', note: 'n' }] }))
    await run(['decide', '--change', 'add-x', '--file', file, '--root', change])
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /rulings-build\.log/)
    assert.equal(calls.some((c) => c.startsWith('npm install')), false)
  })

  it('refuses without decisions', async () => {
    const { change } = setup()
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: () => ({ status: 0 }) })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /decide/)
  })
})

const rulingsOf = (rulings) => {
  const file = join(mkdtempSync(join(tmpdir(), 'adf-rulings-')), 'rulings.json')
  writeFileSync(file, JSON.stringify({ rulings }))
  return file
}
const decideIn = (change, rulings) => run(['decide', '--change', 'add-x', '--file', rulingsOf(rulings), '--root', change])
const MAJOR = [{ key: 'minimist@1.0.0', kind: 'major', note: 'go' }, { key: 'lodash@1.0.0', kind: 'debt', note: 'later' }, { key: 'pkg-c@1.0.0', kind: 'not_affected', note: 'n' }]
// A manager stub over the lock file (deps-locks.mjs); `fails` names the commands that exit 1.
const manager = (calls, fails = []) => {
  const stub = managerStub({ names: NAMES, fails: (command) => fails.includes(command) })
  return (command, opts) => (calls.push(command), stub.runner(command, opts))
}

describe('a transitive item and a direct item', () => {
  const both = () => setup({ residual: [entry('qs', { direct: false }), entry('minimist')] }).change
  const check = (change, items) => run(['residual-check', '--change', 'add-x', '--file', reply(change, items), '--root', change])

  it('residual-check refuses a major option for a transitive item', async () => {
    const out = await check(both(), [judged('qs@1.0.0'), judged('minimist@1.0.0')])
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /qs@1\.0\.0 is transitive/)
  })

  it('residual-check refuses an override option for a direct item', async () => {
    const override = { options: [option('override'), option('debt')], recommend: 'debt' }
    const out = await check(both(), [judged('qs@1.0.0', override), judged('minimist@1.0.0', override)])
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /minimist@1\.0\.0 is a direct dependency/)
    assert.doesNotMatch(out.errors.join('\n'), /qs@1\.0\.0/)
  })

  it('decide refuses a major ruling on a transitive item', async () => {
    const out = await decideIn(both(), [{ key: 'qs@1.0.0', kind: 'major', note: '' }, { key: 'minimist@1.0.0', kind: 'debt', note: '' }])
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /qs@1\.0\.0 is transitive/)
  })
})

describe('deps.mjs stage, apply --rulings and unstage', () => {
  it('decide refuses while an update is staged, and a pending ruling no run carried out is carried out next (review 1)', async () => {
    const { change } = setup()
    const deps = join(change, 'adf/changes/add-x/deps')
    // pkg-c is ruled debt first; minimist major is staged.
    await decideIn(change, [MAJOR[0], MAJOR[1], { key: 'pkg-c@1.0.0', kind: 'debt', note: '' }])
    const calls = []
    assert.equal((await run(['stage', '--change', 'add-x', '--root', change], { runner: manager(calls) })).ok, true)
    const refused = await decideIn(change, [{ key: 'pkg-c@1.0.0', kind: 'major', note: 'now' }])
    assert.equal(refused.ok, false)
    assert.match(refused.errors.join('\n'), /an update is staged; run apply --rulings or unstage first/)
    const staged = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    assert.equal(staged.ok, true, staged.refusal)
    // A ruling that the staged run did not carry out (an older decide) stays pending, and the next
    // run carries it out: status and apply --rulings read one definition, so no loop.
    const decisions = JSON.parse(readFileSync(join(deps, 'decisions.json'), 'utf8'))
    writeFileSync(join(deps, 'decisions.json'), JSON.stringify({ rulings: decisions.rulings.map((r) => (r.key === 'pkg-c@1.0.0' ? { ...r, kind: 'major', run: 0 } : r)) }))
    write(join(deps, 'scan-r2.json'), JSON.stringify({ round: 2, findings: ['lodash', 'pkg-c'].map(finding) }))
    write(join(deps, 'converge-r1.json'), JSON.stringify({ round: 1, next: 'residual', open: [], closed: [], introduced: [] }))
    write(join(change, 'adf/changes/add-x/deps/baseline.json'), JSON.stringify({ build: { status: 0 }, tests: { status: 0 } }))
    assert.equal((await run(['status', '--change', 'add-x', '--root', change])).step, 'rulings')
    calls.length = 0
    const next = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    assert.equal(next.ok, true, next.refusal)
    assert.deepEqual(next.good, ['pkg-c@1.0.0'])
    assert.ok(calls.includes('npm install pkg-c@1.0.1'), calls.join('\n'))
    write(join(deps, 'scan-r3.json'), JSON.stringify({ round: 3, findings: ['lodash'].map(finding) }))
    assert.equal((await run(['status', '--change', 'add-x', '--root', change])).step, 'review')
  })

  it('stage updates without a build, the session edits, and apply --rulings commits it all', async () => {
    const { change } = setup()
    const calls = []
    assert.equal((await decideIn(change, MAJOR)).ok, true)
    const head = git(change, 'rev-parse', 'HEAD')
    const staged = await run(['stage', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    assert.equal(staged.ok, true, staged.refusal)
    assert.deepEqual(staged.keys, ['minimist@1.0.0'])
    assert.deepEqual(calls, ['npm install minimist@2.0.0'])
    assert.equal(git(change, 'rev-parse', 'HEAD'), head)
    assert.equal(existsSync(join(change, '.superpowers/sdd/add-x/deps/staged.json')), true)
    assert.equal((await run(['status', '--change', 'add-x', '--root', change])).step, 'staged')

    writeFileSync(join(change, 'src/a.js'), "import m from 'minimist'\nexport default m\n")
    writeFileSync(join(change, 'src/b.js'), 'export const b = 1\n')
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    assert.equal(out.ok, true, out.refusal)
    assert.deepEqual(out.steps.map((s) => s.name), ['staged-build', 'staged-tests'])
    assert.deepEqual(out.good, ['minimist@1.0.0'])
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'fix(deps): apply the rulings for GHSA-minimist')
    const files = git(change, 'show', 'HEAD', '--name-only', '--format=').split('\n')
    for (const f of ['package.json', 'package-lock.json', 'src/a.js', 'src/b.js', 'adf/changes/add-x/deps/apply-rulings-1.json', 'adf/changes/add-x/deps/decisions.json']) assert.ok(files.includes(f), f)
    assert.deepEqual(JSON.parse(git(change, 'show', 'HEAD:adf/changes/add-x/deps/apply-rulings-1.json')).kinds, { 'minimist@1.0.0': 'major' })
    assert.equal(git(change, 'status', '--porcelain'), '')
    assert.equal(existsSync(join(change, '.superpowers/sdd/add-x/deps/staged.json')), false)
  })

  it('a failing suite after stage leaves the tree for the session to fix', async () => {
    const { change } = setup()
    await decideIn(change, MAJOR)
    const calls = []
    await run(['stage', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    const head = git(change, 'rev-parse', 'HEAD')
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: manager(calls, ['npm test']) })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /staged-tests\.log/)
    assert.equal(git(change, 'rev-parse', 'HEAD'), head)
    assert.equal(JSON.parse(readFileSync(join(change, 'package.json'), 'utf8')).dependencies.minimist, '^2.0.0')
    assert.equal(existsSync(join(change, '.superpowers/sdd/add-x/deps/staged.json')), true)
    // Review 1: the CLI prints the refusal with its log, and names no record (this run wrote none).
    const printed = await main(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: manager(calls, ['npm test']) })
    assert.equal(printed.ok, false)
    assert.match(printed.report, /staged-tests failed: exit 1, log adf\/changes\/add-x\/deps\/logs\/staged-tests\.log/)
    assert.equal(printed.refusal, printed.report)
    assert.equal(printed.file, undefined)
  })

  it('unstage restores package.json and the lock file and installs them', async () => {
    const { change } = setup()
    await decideIn(change, MAJOR)
    const calls = []
    await run(['stage', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    const out = await run(['unstage', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    assert.equal(out.ok, true, out.refusal)
    assert.equal(calls.at(-1), 'npm ci')
    assert.equal(git(change, 'status', '--porcelain', '--', 'package.json', 'package-lock.json'), '')
    assert.equal(existsSync(join(change, '.superpowers/sdd/add-x/deps/staged.json')), false)
  })
})

describe('deps.mjs apply --rulings, the failures', () => {
  it('rulings that all fail give a refusal that names the logs', async () => {
    const { change } = setup()
    await decideIn(change, MAJOR)
    const calls = []
    const fails = (command, opts) => manager(calls, JSON.parse(readFileSync(join(opts.cwd, 'package.json'), 'utf8')).dependencies.minimist === '^2.0.0' ? ['npm test'] : [])(command, opts)
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: fails })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /the rulings failed: minimist@1\.0\.0 \(log adf\/changes\/add-x\/deps\/logs\/rulings-apply-tests\.log\)/)
    assert.match(out.refusal, /deps\.mjs decide/)
  })

  it('a second decide merges by key, and each run keeps its own record (Ru5, P5, P6, R2)', async () => {
    const { change } = setup()
    const deps = join(change, 'adf/changes/add-x/deps')
    assert.equal((await decideIn(change, MAJOR)).ok, true)
    const calls = []
    const fails = (command, opts) => manager(calls, JSON.parse(readFileSync(join(opts.cwd, 'package.json'), 'utf8')).dependencies.minimist === '^2.0.0' ? ['npm test'] : [])(command, opts)
    const first = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: fails })
    assert.deepEqual(first.bad.map((b) => b.key), ['minimist@1.0.0'])
    // The rescan still has every site; only the failed one is open.
    write(join(deps, 'scan-r2.json'), JSON.stringify({ round: 2, findings: ['minimist', 'lodash', 'pkg-c'].map(finding) }))
    const missing = await decideIn(change, [])
    assert.deepEqual(missing.errors, ['minimist@1.0.0 has no ruling'])
    assert.equal((await decideIn(change, [{ key: 'minimist@1.0.0', kind: 'major', note: 'again' }])).ok, true)
    const rulings = JSON.parse(readFileSync(join(deps, 'decisions.json'), 'utf8')).rulings
    assert.deepEqual(rulings, [{ key: 'minimist@1.0.0', kind: 'major', note: 'again', run: 1 }, { ...MAJOR[1], run: 0 }, { ...MAJOR[2], run: 0 }])
    assert.equal(existsSync(join(deps, 'apply-rulings-1.json')), true)
    const second = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    assert.equal(second.ok, true, second.refusal)
    assert.deepEqual(second.good, ['minimist@1.0.0'])
    assert.equal(second.rescanRound, 3)
    const files = git(change, 'show', 'HEAD', '--name-only', '--format=').split('\n')
    assert.ok(files.includes('adf/changes/add-x/deps/apply-rulings-2.json'))
    assert.equal(JSON.parse(git(change, 'show', 'HEAD:adf/changes/add-x/deps/apply-rulings-1.json')).bad[0].key, 'minimist@1.0.0')
  })

  it('a run carries out only the rulings no earlier run carried out', async () => {
    const { change } = setup()
    const deps = join(change, 'adf/changes/add-x/deps')
    await decideIn(change, [MAJOR[0], { key: 'lodash@1.0.0', kind: 'debt', note: '' }, { key: 'pkg-c@1.0.0', kind: 'major', note: '' }])
    const calls = []
    const failPkgC = (command, opts) => manager(calls, JSON.parse(readFileSync(join(opts.cwd, 'package.json'), 'utf8')).dependencies['pkg-c'] === '^1.0.1' ? ['npm test'] : [])(command, opts)
    const first = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: failPkgC })
    assert.deepEqual([first.good, first.bad.map((b) => b.key)], [['minimist@1.0.0'], ['pkg-c@1.0.0']])
    // A second run before any new ruling has nothing to carry out.
    calls.length = 0
    const again = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    assert.deepEqual([again.ok, again.commit, calls], [true, null, []])
    assert.equal(existsSync(join(deps, 'apply-rulings-2.json')), false)
    write(join(deps, 'scan-r2.json'), JSON.stringify({ round: 2, findings: ['lodash', 'pkg-c'].map(finding) }))
    await decideIn(change, [{ key: 'pkg-c@1.0.0', kind: 'major', note: 'again' }])
    const second = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: manager(calls) })
    assert.equal(second.ok, true, second.refusal)
    assert.deepEqual(second.good, ['pkg-c@1.0.0'])
    assert.equal(calls.some((c) => c.includes('minimist')), false)
    assert.equal(existsSync(join(deps, 'apply-rulings-2.json')), true)
  })

  it('with no ruling to carry out, apply --rulings writes no record and commits nothing', async () => {
    const { change } = setup()
    await decideIn(change, MAJOR.map((r) => ({ ...r, kind: 'debt' })))
    const head = git(change, 'rev-parse', 'HEAD')
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: manager([]) })
    assert.equal(out.ok, true)
    assert.equal(out.commit, null)
    assert.equal(existsSync(join(change, 'adf/changes/add-x/deps/apply-rulings-1.json')), false)
    assert.equal(git(change, 'rev-parse', 'HEAD'), head)
  })
})

describe('residual-input and residual-check after a run (Ru5, Ru6)', () => {
  it('list only the sites that need a new ruling, and residual.json keeps the earlier judgments', async () => {
    const { change } = setup()
    const deps = join(change, 'adf/changes/add-x/deps')
    assert.equal((await run(['residual-check', '--change', 'add-x', '--file', reply(change, allJudged()), '--root', change])).ok, true)
    assert.equal((await decideIn(change, MAJOR.map((r) => (r.kind === 'not_affected' ? { ...r, kind: 'debt' } : r)))).ok, true)
    const calls = []
    const fails = (command, opts) => manager(calls, JSON.parse(readFileSync(join(opts.cwd, 'package.json'), 'utf8')).dependencies.minimist === '^2.0.0' ? ['npm test'] : [])(command, opts)
    await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: fails })
    write(join(deps, 'scan-r2.json'), JSON.stringify({ round: 2, findings: ['minimist', 'lodash', 'pkg-c'].map(finding) }))
    const input = await go(change, 'residual-input')
    assert.equal(input.items, 1)
    const again = judged('minimist@1.0.0', { options: [option('major'), option('debt')], recommend: 'debt' })
    assert.equal((await run(['residual-check', '--change', 'add-x', '--file', reply(change, [again]), '--root', change])).ok, true)
    const items = JSON.parse(readFileSync(join(deps, 'residual.json'), 'utf8')).items
    assert.deepEqual(items.map((i) => [i.key, i.recommend]), [['minimist@1.0.0', 'debt'], ['lodash@1.0.0', 'major'], ['pkg-c@1.0.0', 'major']])
  })
})

describe('rulingSites, an override that no key scopes to one copy', () => {
  const qs = { key: 'qs@6.0.0#GHSA-q', package: 'qs', version: '6.0.0', ids: ['GHSA-q'], class: 'runtime-high', gate: true, affected: [{ id: 'GHSA-q', ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '6.0.4' }] }] }] }

  it('an npm workspace member that depends on the copy makes it override-ambiguous, introduced or not', () => {
    const { change } = host()
    commitIn(change, 'package.json', JSON.stringify({ name: 'h', dependencies: { other: '^1.0.0' } }), 'pkg')
    const lock = { lockfileVersion: 3, packages: {
      '': { dependencies: { other: '^1.0.0' } },
      'packages/w': { name: 'w', version: '1.0.0', dependencies: { qs: '6.0.0' } },
      'node_modules/w': { resolved: 'packages/w', link: true },
      'node_modules/qs': { version: '6.0.0' },
      'node_modules/other': { version: '1.0.0', dependencies: { qs: '^5.0.0' } },
      'node_modules/other/node_modules/qs': { version: '5.2.0' }
    } }
    commitIn(change, 'package-lock.json', JSON.stringify(lock), 'lock')
    write(join(change, 'adf/changes/add-x/deps/scan-r1.json'), JSON.stringify({ round: 1, manager: 'npm', findings: [qs] }))
    assert.deepEqual(rulingSites(change, 'add-x').map((i) => [i.key, i.kind, i.why]), [['qs@6.0.0', 'override', 'override-ambiguous']])
  })

  it('decide refuses an override of an ambiguous site with the reason after Ru1 (finding 4)', async () => {
    const { change } = host()
    commitIn(change, 'package.json', JSON.stringify({ name: 'h', dependencies: { other: '^1.0.0' } }), 'pkg')
    commitIn(change, 'package-lock.json', JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { other: '^1.0.0', qs: '6.0.0' } }, 'node_modules/qs': { version: '6.0.0' }, 'node_modules/other': { version: '1.0.0', dependencies: { qs: '^5.0.0' } }, 'node_modules/other/node_modules/qs': { version: '5.2.0' } } }), 'lock')
    write(join(change, 'adf/changes/add-x/deps/scan-r1.json'), JSON.stringify({ round: 1, manager: 'npm', findings: [qs] }))
    const out = await decideIn(change, [{ key: 'qs@6.0.0', kind: 'override', note: '' }])
    assert.equal(out.ok, false)
    assert.match(out.errors.join('\n'), /qs@6\.0\.0: no override key pins this copy of qs alone/)
    assert.doesNotMatch(out.errors.join('\n'), /yarn/)
  })

  it('a yarn lock with a second copy takes the descriptor of the site, so the override is not ambiguous (Ru1)', () => {
    const { change } = host()
    commitIn(change, 'package.json', JSON.stringify({ name: 'h', dependencies: { other: '^1.0.0' } }), 'pkg')
    commitIn(change, 'yarn.lock', BERRY_LOCK, 'lock')
    write(join(change, 'adf/changes/add-x/deps/scan-r1.json'), JSON.stringify({ round: 1, manager: 'yarn', findings: [qs] }))
    assert.deepEqual(rulingSites(change, 'add-x').map((i) => [i.key, i.kind, i.why]), [['qs@6.0.0', 'override', 'introduced']])
  })
})

describe('deps.mjs apply --rulings, proof of closure (Ru2)', () => {
  const overrideQs = () => {
    const { change } = setup({ residual: [entry('qs', { kind: 'major', target: '2.0.0', direct: false })] })
    return change
  }

  it('an override ruling that leaves the lock as it was is bad, lock unchanged, and nothing is committed', async () => {
    const change = overrideQs()
    assert.equal((await decideIn(change, [{ key: 'qs@1.0.0', kind: 'override', note: 'go' }])).ok, true)
    const head = git(change, 'rev-parse', 'HEAD')
    const { runner } = managerStub({ names: NAMES, stays: ['qs'] })
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, false)
    assert.deepEqual(out.good, [])
    assert.deepEqual(out.bad, [{ key: 'qs@1.0.0', why: 'lock unchanged' }])
    assert.match(out.refusal, /the rulings failed: qs@1\.0\.0 \(lock unchanged\)/)
    assert.equal(git(change, 'rev-parse', 'HEAD'), head)
    assert.equal(git(change, 'status', '--porcelain', '--', 'package.json', 'package-lock.json'), '')
  })

  it('an override ruling that moves the lock is good, with the bare name for one copy (Ru1)', async () => {
    const change = overrideQs()
    await decideIn(change, [{ key: 'qs@1.0.0', kind: 'override', note: 'go' }])
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: managerStub({ names: NAMES }).runner })
    assert.equal(out.ok, true, out.refusal)
    assert.deepEqual(out.good, ['qs@1.0.0'])
    assert.deepEqual(JSON.parse(git(change, 'show', 'HEAD:package.json')).overrides, { qs: '2.0.0' })
  })

  it('a staged update that left the lock as it was is bad at apply --rulings', async () => {
    const change = overrideQs()
    await decideIn(change, [{ key: 'qs@1.0.0', kind: 'override', note: 'go' }])
    const stub = managerStub({ names: NAMES, stays: ['qs'] })
    assert.equal((await run(['stage', '--change', 'add-x', '--root', change], { runner: stub.runner })).ok, true)
    writeFileSync(join(change, 'src/b.js'), 'export const b = 1\n')
    const head = git(change, 'rev-parse', 'HEAD')
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: stub.runner })
    assert.equal(out.ok, false)
    assert.deepEqual(out.good, [])
    assert.deepEqual(out.bad, [{ key: 'qs@1.0.0', why: 'lock unchanged' }])
    assert.match(out.refusal, /qs@1\.0\.0 \(lock unchanged\)/)
    assert.match(out.refusal, /unstage/)
    // Nothing is committed; the edits and the staged update stay for the developer.
    assert.equal(git(change, 'rev-parse', 'HEAD'), head)
    assert.equal(readFileSync(join(change, 'src/b.js'), 'utf8'), 'export const b = 1\n')
    assert.deepEqual(JSON.parse(readFileSync(join(change, 'package.json'), 'utf8')).overrides, { qs: '2.0.0' })
    assert.equal(existsSync(join(change, '.superpowers/sdd/add-x/deps/staged.json')), true)
    // The refusal is a record too (finding 6): the run is in the history, with no rescan.
    const saved = JSON.parse(readFileSync(join(change, 'adf/changes/add-x/deps/apply-rulings-1.json'), 'utf8'))
    assert.deepEqual([saved.good, saved.bad, saved.commit, saved.rescanRound], [[], [{ key: 'qs@1.0.0', why: 'lock unchanged' }], null, null])
  })

  it('a staged key that no residual item holds any more is checked for closure too (finding 6)', async () => {
    const change = overrideQs()
    await decideIn(change, [{ key: 'qs@1.0.0', kind: 'override', note: 'go' }])
    const stub = managerStub({ names: NAMES, stays: ['qs'] })
    assert.equal((await run(['stage', '--change', 'add-x', '--root', change], { runner: stub.runner })).ok, true)
    const scan = join(change, 'adf/changes/add-x/deps/scan-r1.json')
    writeFileSync(scan, JSON.stringify({ ...JSON.parse(readFileSync(scan, 'utf8')), findings: [] }))
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: stub.runner })
    assert.equal(out.ok, false)
    assert.deepEqual(out.bad, [{ key: 'qs@1.0.0', why: 'lock unchanged' }])
  })

  it('a ruling whose findings carry no advisory id names the keys in the commit subject', async () => {
    const change = overrideQs()
    const scan = join(change, 'adf/changes/add-x/deps/scan-r1.json')
    writeFileSync(scan, JSON.stringify({ ...JSON.parse(readFileSync(scan, 'utf8')), findings: [{ ...finding('qs'), ids: [] }] }))
    await decideIn(change, [{ key: 'qs@1.0.0', kind: 'override', note: 'go' }])
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner: managerStub({ names: NAMES }).runner })
    assert.equal(out.ok, true, out.refusal)
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'fix(deps): apply the rulings for qs@1.0.0')
  })
})
