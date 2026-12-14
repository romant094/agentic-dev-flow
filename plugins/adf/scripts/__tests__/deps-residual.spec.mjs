// Covers lib/deps/residual.mjs through the deps.mjs commands: residual-input, residual-check,
// decide and apply --rulings.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { commitIn, git, host } from './git-host.mjs'

const write = (path, text) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, text))
const entry = (name, over = {}) => ({
  key: `${name}@1.0.0`, keys: [`${name}@1.0.0#GHSA-${name}`], package: name, version: '1.0.0', target: '2.0.0', kind: 'major', direct: true, class: 'runtime-high', gate: true, ...over
})
const finding = (name) => ({ key: `${name}@1.0.0#GHSA-${name}`, package: name, version: '1.0.0', ids: [`GHSA-${name}`], class: 'runtime-high', gate: true, advisory: name === 'minimist' ? 'Prototype pollution\n\nDetails.' : null })

function setup({ residual = [entry('minimist'), entry('lodash', { kind: 'none', target: null }), entry('pkg-c', { kind: 'bump', target: '1.0.1', broke: 'adf/changes/add-x/deps/logs/r1-bisect-1-tests.log' })] } = {}) {
  const h = host()
  commitIn(h.change, 'package.json', JSON.stringify({ name: 'h', dependencies: { minimist: '^1.0.0', lodash: '^1.0.0', 'pkg-c': '^1.0.0' } }, null, 2) + '\n', 'pkg')
  commitIn(h.change, 'package-lock.json', 'lock0\n', 'lock')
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
const judged = (key, over = {}) => ({ key, reachable: 'yes', reachableWhy: 'imported', breaking: [], options: [option('major'), option('debt')], recommend: 'major', ...over })
const reply = (root, items) => {
  const file = join(mkdtempSync(join(tmpdir(), 'adf-reply-')), 'reply.json')
  writeFileSync(file, JSON.stringify({ items }))
  return file
}
const KEYS = ['minimist@1.0.0', 'lodash@1.0.0', 'pkg-c@1.0.0']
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
    assert.equal(items[0].advisory, 'Prototype pollution\n\nDetails.')
    assert.equal(items[1].advisory, null)
    assert.match(text, /## Reply schema/)
  })

  it('no residual answers empty and names the next step', async () => {
    const { change } = setup({ residual: [] })
    assert.deepEqual(await go(change, 'residual-input'), { ok: true, empty: true, items: 0, next: 'review-context' })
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
    const alt = { options: [option('not_affected'), option('debt')], recommend: 'debt' }
    assert.match((await check(change, allJudged({ 'pkg-c@1.0.0': alt }))).errors.join('\n'), /no justification/)
    const ok = await check(change, allJudged({ 'pkg-c@1.0.0': { ...bad, justification: 'vulnerable_code_not_in_execute_path' } }))
    assert.equal(ok.ok, true)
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
    assert.deepEqual(JSON.parse(readFileSync(join(change, 'adf/changes/add-x/deps/decisions.json'), 'utf8')).rulings, full)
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
    const calls = []
    const runner = (command, { cwd }) => {
      calls.push(command)
      const set = /^npm install (\S+)@\^(\S+)$/.exec(command)
      if (set) {
        const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
        pkg.dependencies[set[1]] = `^${set[2]}`
        writeFileSync(join(cwd, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`)
        writeFileSync(join(cwd, 'package-lock.json'), 'lock1\n')
      }
      return { status: 0, stdout: '', stderr: '' }
    }
    const file = join(mkdtempSync(join(tmpdir(), 'adf-rulings-')), 'rulings.json')
    writeFileSync(file, JSON.stringify({ rulings: [{ key: 'minimist@1.0.0', kind: 'major', note: 'go' }, { key: 'lodash@1.0.0', kind: 'debt', note: 'later' }, { key: 'pkg-c@1.0.0', kind: 'not_affected', note: 'n' }] }))
    assert.equal((await run(['decide', '--change', 'add-x', '--file', file, '--root', change])).ok, true)
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, true)
    assert.deepEqual(out.good, ['minimist@1.0.0'])
    assert.ok(calls.includes('npm install minimist@^2.0.0'))
    assert.ok(calls.includes('npm test'))
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'fix(deps): apply the rulings for GHSA-minimist')
    assert.equal(git(change, 'rev-parse', 'HEAD'), out.commit)
    assert.equal(JSON.parse(git(change, 'show', 'HEAD:package.json')).dependencies.minimist, '^2.0.0')
    assert.match(git(change, 'show', 'HEAD', '--name-only', '--format='), /apply-rulings\.json/)
    assert.equal(out.rescanRound, 2)
    assert.equal(JSON.parse(git(change, 'show', 'HEAD:adf/changes/add-x/deps/apply-rulings.json')).rescanRound, 2)
    assert.equal(git(change, 'status', '--porcelain'), '')
  })

  it('commits what passes and records what fails', async () => {
    const { change } = setup()
    const runner = (command, { cwd }) => {
      const set = /^npm install (\S+)@\^(\S+)$/.exec(command)
      if (set) {
        const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
        pkg.dependencies[set[1]] = `^${set[2]}`
        writeFileSync(join(cwd, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`)
        writeFileSync(join(cwd, 'package-lock.json'), `lock-${set[1]}\n`)
      }
      const broken = command === 'npm test' && JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).dependencies['pkg-c'] === '^1.0.1'
      return { status: broken ? 1 : 0, stdout: '', stderr: '' }
    }
    const file = join(mkdtempSync(join(tmpdir(), 'adf-rulings-')), 'rulings.json')
    writeFileSync(file, JSON.stringify({ rulings: [{ key: 'minimist@1.0.0', kind: 'major', note: 'go' }, { key: 'lodash@1.0.0', kind: 'debt', note: 'later' }, { key: 'pkg-c@1.0.0', kind: 'major', note: 'try' }] }))
    await run(['decide', '--change', 'add-x', '--file', file, '--root', change])
    const out = await run(['apply', '--rulings', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, false)
    assert.deepEqual(out.good, ['minimist@1.0.0'])
    assert.equal(out.bad[0].key, 'pkg-c@1.0.0')
    assert.equal(git(change, 'rev-parse', 'HEAD'), out.commit)
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'fix(deps): apply the rulings for GHSA-minimist')
    const committed = JSON.parse(git(change, 'show', 'HEAD:package.json')).dependencies
    assert.deepEqual([committed.minimist, committed['pkg-c']], ['^2.0.0', '^1.0.0'])
    assert.equal(JSON.parse(git(change, 'show', 'HEAD:adf/changes/add-x/deps/apply-rulings.json')).bad[0].key, 'pkg-c@1.0.0')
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
