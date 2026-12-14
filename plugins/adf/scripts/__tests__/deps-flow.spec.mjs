// The whole dependency audit loop through deps.mjs on a fixture project: check, isolate, baseline,
// two rounds of scan, plan, apply and converge, status at two points, and the residual input.
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { EPSS_URL, KEV_URL } from '../lib/deps/enrich.mjs'
import { commitIn, git, host } from './git-host.mjs'

const fixture = (name) => readFileSync(join(import.meta.dirname, 'fixtures', 'deps', name), 'utf8')
const TODAY = '2026-12-14'
const CHANGE = 'add-x'

const fetcher = async (url) => {
  if (url === KEV_URL) return { ok: true, json: async () => JSON.parse(fixture('kev.json')) }
  if (url === `${EPSS_URL}CVE-2021-44906`) return { ok: true, json: async () => JSON.parse(fixture('epss.json')) }
  throw new Error(`unexpected ${url}`)
}

// osv-scanner answers osv-r1, osv-r2, osv-r3 in call order. A package manager command edits
// package.json and the lock file as the real one would; every install, build and suite passes.
function stub() {
  const calls = []
  let scans = 0
  const runner = (command, { cwd }) => {
    calls.push(command)
    if (command.startsWith('osv-scanner')) {
      scans += 1
      return { status: 1, stdout: fixture(`osv-r${scans}.json`), stderr: '' }
    }
    const lock = join(cwd, 'package-lock.json')
    const set = /^npm install (\S+)@\^(\S+)$/.exec(command)
    if (set) {
      const pkgPath = join(cwd, 'package.json')
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
      pkg.dependencies[set[1]] = `^${set[2]}`
      writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
    }
    if (set || /^npm (update|install$)/.test(command)) writeFileSync(lock, `${readFileSync(lock, 'utf8')}${command}\n`)
    return { status: 0, stdout: '', stderr: '' }
  }
  return { runner, calls, scans: () => scans }
}

const cli = (root, runner) => (...argv) => run([...argv.slice(0, 1), ...(argv[0] === 'check' ? [] : ['--change', CHANGE]), ...argv.slice(1), '--root', root], { runner, fetcher, today: TODAY, delayMs: 0, which: () => '/usr/bin/osv-scanner' })

describe('the dependency audit loop', () => {
  it('the loop closes what scripts can and hands the rest to the residual', async () => {
    const { change } = host()
    commitIn(change, 'package.json', `${JSON.stringify({ name: 'h', dependencies: { minimist: '^1.2.0' } }, null, 2)}\n`, 'pkg')
    commitIn(change, 'package-lock.json', 'lock0\n', 'lock')
    commitIn(change, 'adf/settings.json', JSON.stringify({ wholeSuiteCommand: 'npm test', deps: { buildCommand: 'npm run build', packageManager: 'npm', maxRounds: 2 } }), 'settings')
    mkdirSync(join(change, 'src'), { recursive: true })
    commitIn(change, 'src/use.js', "import m from 'pkg-m'\nexport default m\n", 'use')
    const { runner, scans } = stub()
    const d = cli(change, runner)
    const base = git(change, 'rev-parse', 'HEAD')

    assert.equal((await d('check')).ok, true)
    assert.equal((await d('status')).step, 'isolate')
    assert.equal((await d('isolate')).ok, true)
    assert.equal((await d('baseline')).ok, true)
    assert.deepEqual(await d('status'), { ok: true, step: 'scan', round: 1, scanRound: 1 })

    // Round 1
    const s1 = await d('scan', '--round', '1')
    assert.equal(s1.ok, true)
    assert.deepEqual(s1.findings.map((f) => [f.package, f.class, f.gate]), [['minimist', 'kev', true], ['pkg-m', 'runtime-high', true], ['pkg-t', 'runtime-high', true]])
    const p1 = await d('plan', '--round', '1')
    const kinds = (p) => Object.fromEntries(p.entries.map((e) => [e.key, e.kind]))
    assert.deepEqual(kinds(p1), { 'minimist@1.2.0': 'bump', 'pkg-m@1.0.0': 'major', 'pkg-t@1.0.0': 'refresh' })
    assert.deepEqual(p1.residual.map((e) => e.key), ['pkg-m@1.0.0'])
    const a1 = await d('apply', '--round', '1')
    assert.deepEqual([a1.ok, a1.good, a1.bad], [true, ['minimist@1.2.0', 'pkg-t@1.0.0'], []])
    await d('scan', '--round', '2')
    const c1 = await d('converge', '--round', '1')
    assert.deepEqual(c1, { ok: true, next: 'round', open: ['pkg-m@1.0.0#GHSA-mmmm-mmmm-mmmm', 'pkg-t@1.0.0#GHSA-tttt-tttt-tttt'], closed: ['minimist@1.2.0#GHSA-xvch-5gv4-984h'], introduced: [] })
    assert.deepEqual(await d('status'), { ok: true, step: 'plan', round: 2, scanRound: 3 })

    // Round 2: refresh did not close pkg-t, so it becomes an override.
    const p2 = await d('plan', '--round', '2')
    assert.deepEqual(kinds(p2), { 'pkg-m@1.0.0': 'major', 'pkg-t@1.0.0': 'override' })
    const a2 = await d('apply', '--round', '2')
    assert.deepEqual([a2.ok, a2.good], [true, ['pkg-t@1.0.0']])
    await d('scan', '--round', '3')
    assert.equal(scans(), 3)
    const c2 = await d('converge', '--round', '2')
    assert.equal(c2.next, 'residual')
    assert.deepEqual(c2.closed, ['pkg-t@1.0.0#GHSA-tttt-tttt-tttt'])
    assert.deepEqual(await d('status'), { ok: true, step: 'residual', round: null, scanRound: 4 })

    const input = await d('residual-input')
    assert.equal(input.ok, true)
    assert.equal(input.items, 1)
    const listed = readFileSync(input.file, 'utf8')
    assert.match(listed, /"key": "pkg-m@1\.0\.0"/)
    assert.doesNotMatch(listed, /pkg-t@1\.0\.0|minimist@1\.2\.0/)
    assert.match(listed, /"file": "src\/use\.js"/)

    const subjects = git(change, 'log', '--format=%s', `${base}..HEAD`).split('\n')
    assert.deepEqual(subjects, ['fix(deps): update 1 package for GHSA-tttt-tttt-tttt', 'fix(deps): update 2 packages for GHSA-tttt-tttt-tttt, GHSA-xvch-5gv4-984h'])
    const pkg = JSON.parse(readFileSync(join(change, 'package.json'), 'utf8'))
    assert.deepEqual(pkg.overrides, { 'pkg-t': '1.0.5' })
    assert.equal(pkg.dependencies.minimist, '^1.2.6')
  })
})
