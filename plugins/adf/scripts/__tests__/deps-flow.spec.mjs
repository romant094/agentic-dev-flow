// The whole dependency audit loop through deps.mjs on a fixture project: check, isolate, baseline,
// two rounds of scan, plan, apply and converge, status at two points, and the residual input.
// Also covers sites.mjs: the sites that need a ruling when the loop ends.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run as archive } from '../archive.mjs'
import { main, run } from '../deps.mjs'
import { run as review } from '../review.mjs'
import { brief } from '../lib/deps/brief.mjs'
import { EPSS_URL, KEV_URL } from '../lib/deps/enrich.mjs'
import { OSV_QUERY_URL } from '../lib/deps/plan.mjs'
import { setDebtRoot } from '../lib/registry.mjs'
import { commitIn, git, host } from './git-host.mjs'

const fixture = (name) => readFileSync(join(import.meta.dirname, 'fixtures', 'deps', name), 'utf8')
const TODAY = '2026-12-14'
const CHANGE = 'add-x'

const fetcher = async (url) => {
  // The OSV query of the plan: no advisory beyond the scan's.
  if (url === OSV_QUERY_URL) return { ok: true, status: 200, text: async () => '{}' }
  if (url === KEV_URL) return { ok: true, json: async () => JSON.parse(fixture('kev.json')) }
  if (url === `${EPSS_URL}CVE-2021-44906`) return { ok: true, json: async () => JSON.parse(fixture('epss.json')) }
  throw new Error(`unexpected ${url}`)
}

// osv-scanner answers the texts of `osv` in call order. A package manager command edits
// package.json and the lock file as the real one would: a set installs the target, the install
// after an override moves the top-level copy, a refresh changes nothing; every install, build and
// suite passes.
function stub(osv = ['osv-r1.json', 'osv-r2.json', 'osv-r3.json'].map(fixture)) {
  const calls = []
  let scans = 0
  const runner = (command, { cwd }) => {
    calls.push(command)
    if (command.startsWith('osv-scanner')) {
      scans += 1
      return { status: 1, stdout: osv[scans - 1], stderr: '' }
    }
    const lockPath = join(cwd, 'package-lock.json')
    const pkgPath = join(cwd, 'package.json')
    const set = /^npm install(?: --save-exact| --save-prefix=~)? (\S+)@(\d\S*)$/.exec(command)
    if (set || /^npm (update|install$)/.test(command)) {
      const lock = JSON.parse(readFileSync(lockPath, 'utf8'))
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
      if (set) {
        pkg.dependencies[set[1]] = `^${set[2]}`
        writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
        lock.packages[`node_modules/${set[1]}`] = { version: set[2] }
      }
      if (command === 'npm install') {
        for (const [key, target] of Object.entries(pkg.overrides ?? {})) {
          const at = `node_modules/${/^(@?[^@]+)/.exec(key)[1]}`
          if (typeof target === 'string' && lock.packages[at]) lock.packages[at].version = target
        }
      }
      lock.log.push(command)
      writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`)
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  return { runner, calls, scans: () => scans }
}

// An osv-scanner JSON text: one High finding per [name, version, fixed].
const osvOf = (...found) =>
  JSON.stringify({
    results: [{
      source: { path: '/p/package-lock.json', type: 'lockfile' },
      packages: found.map(([name, version, fixed]) => ({
        package: { name, version, ecosystem: 'npm' },
        vulnerabilities: [{ id: `GHSA-${name}`, aliases: [], affected: [{ package: { name, ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed }] }] }] }],
        groups: [{ ids: [`GHSA-${name}`], max_severity: '7.5' }]
      }))
    }]
  })

// A host project whose lock file installs `top` at the top level.
function project({ dependencies = {}, top = {}, deps = {}, files = {} } = {}) {
  const { change } = host(files)
  commitIn(change, 'package.json', `${JSON.stringify({ name: 'h', dependencies }, null, 2)}\n`, 'pkg')
  const packages = { '': { name: 'h', dependencies }, ...Object.fromEntries(Object.entries(top).map(([n, v]) => [`node_modules/${n}`, { version: v }])) }
  commitIn(change, 'package-lock.json', `${JSON.stringify({ lockfileVersion: 3, packages, log: [] }, null, 2)}\n`, 'lock')
  commitIn(change, 'adf/settings.json', JSON.stringify({ wholeSuiteCommand: 'npm test', deps: { buildCommand: 'npm run build', packageManager: 'npm', ...deps } }), 'settings')
  // The debt store the report writes to (N12).
  setDebtRoot(change, 'docs/tech-debt')
  git(change, 'commit', '-qam', 'debt root')
  return change
}

const cli = (root, runner) => (...argv) => run([...argv.slice(0, 1), ...(argv[0] === 'check' ? [] : ['--change', CHANGE]), ...argv.slice(1), '--root', root], { runner, fetcher, today: TODAY, delayMs: 0, which: () => '/usr/bin/osv-scanner' })
// The same calls through the CLI's output: what deps.mjs prints.
const printed = (root, runner) => (...argv) => main([...argv.slice(0, 1), ...(argv[0] === 'check' ? [] : ['--change', CHANGE]), ...argv.slice(1), '--root', root], { runner, fetcher, today: TODAY, delayMs: 0, which: () => '/usr/bin/osv-scanner' })
const rulingsFile = (rulings) => {
  const file = join(mkdtempSync(join(tmpdir(), 'adf-rulings-')), 'rulings.json')
  writeFileSync(file, JSON.stringify({ rulings }))
  return file
}

describe('the dependency audit loop', () => {
  it('the loop closes what scripts can and hands the rest to the residual', async () => {
    const change = project({ dependencies: { minimist: '^1.2.0' }, top: { minimist: '1.2.0', 'pkg-t': '1.0.0', 'pkg-m': '1.0.0' } })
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
    // The refresh leaves the lock as it was, so its entry is bad (Ru2) and the next round goes on.
    const a1 = await d('apply', '--round', '1')
    assert.deepEqual([a1.ok, a1.good, a1.bad], [true, ['minimist@1.2.0'], [{ key: 'pkg-t@1.0.0', why: 'lock unchanged' }]])
    await d('scan', '--round', '2')
    const c1 = await d('converge', '--round', '1')
    assert.deepEqual(c1, { ok: true, next: 'round', open: ['pkg-m@1.0.0#GHSA-mmmm-mmmm-mmmm', 'pkg-t@1.0.0#GHSA-tttt-tttt-tttt'], closed: ['minimist@1.2.0#GHSA-xvch-5gv4-984h'], introduced: [], untried: [], recheck: [] })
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
    assert.deepEqual(subjects, ['fix(deps): update 1 package for GHSA-tttt-tttt-tttt', 'fix(deps): update 1 package for GHSA-xvch-5gv4-984h'])
    const pkg = JSON.parse(readFileSync(join(change, 'package.json'), 'utf8'))
    assert.deepEqual(pkg.overrides, { 'pkg-t': '1.0.5' })
    assert.equal(pkg.dependencies.minimist, '^1.2.6')
  })

  it('a transitive finding that refresh cannot close gets the override round and ends done', async () => {
    const change = project({ top: { 'pkg-t': '1.0.0' } })
    const open = osvOf(['pkg-t', '1.0.0', '1.0.5'])
    const { runner } = stub([open, open, osvOf()])
    const d = cli(change, runner)
    await d('isolate')
    await d('baseline')
    await d('scan', '--round', '1')
    assert.deepEqual((await d('plan', '--round', '1')).loop.map((e) => e.kind), ['refresh'])
    await d('apply', '--round', '1')
    await d('scan', '--round', '2')
    const c1 = await d('converge', '--round', '1')
    assert.deepEqual([c1.next, c1.closed], ['round', []])
    assert.deepEqual((await d('plan', '--round', '2')).loop.map((e) => e.kind), ['override'])
    await d('apply', '--round', '2')
    await d('scan', '--round', '3')
    assert.equal((await d('converge', '--round', '2')).next, 'done')
    assert.equal((await d('status')).step, 'review')
  })

  it('a loop entry still open at the round limit is a residual item, ruled and reported', async () => {
    const change = project({ top: { 'pkg-t': '1.0.0' }, deps: { maxRounds: 1 } })
    const open = osvOf(['pkg-t', '1.0.0', '1.0.5'])
    const { runner } = stub([open, open, open])
    const d = cli(change, runner)
    await d('isolate')
    await d('baseline')
    await d('scan', '--round', '1')
    await d('plan', '--round', '1')
    await d('apply', '--round', '1')
    await d('scan', '--round', '2')
    assert.equal((await d('converge', '--round', '1')).next, 'residual')
    assert.equal((await d('status')).step, 'residual')

    const input = await d('residual-input')
    assert.equal(input.items, 1)
    const items = JSON.parse(/## Items\n\n```json\n([\s\S]*?)\n```/.exec(readFileSync(input.file, 'utf8'))[1])
    assert.deepEqual(items.map((i) => [i.key, i.why, i.target]), [['pkg-t@1.0.0', 'lock-unchanged', '1.0.5']])

    const decided = await d('decide', '--file', rulingsFile([{ key: 'pkg-t@1.0.0', kind: 'debt', note: 'later' }]))
    assert.equal(decided.ok, true, JSON.stringify(decided))
    assert.equal((await d('apply', '--rulings')).ok, true)
    await d('scan', '--round', '3')
    assert.equal((await d('status')).step, 'review')
    const reported = await d('report')
    assert.equal(reported.ok, true, reported.refusal)
    assert.equal(reported.gate, 'Gate: clean; 1 gate finding ruled debt or not_affected')
  })

  it('a gate finding that the last scan brought in is a residual item', async () => {
    const change = project({ top: { 'pkg-t': '1.0.0' }, deps: { maxRounds: 1 } })
    const { runner } = stub([osvOf(['pkg-t', '1.0.0', '1.0.5']), osvOf(['pkg-n', '1.0.0', '2.0.0'])])
    const d = cli(change, runner)
    await d('isolate')
    await d('baseline')
    await d('scan', '--round', '1')
    await d('plan', '--round', '1')
    await d('apply', '--round', '1')
    await d('scan', '--round', '2')
    assert.equal((await d('converge', '--round', '1')).next, 'residual')
    const input = await d('residual-input')
    const items = JSON.parse(/## Items\n\n```json\n([\s\S]*?)\n```/.exec(readFileSync(input.file, 'utf8'))[1])
    assert.deepEqual(items.map((i) => [i.key, i.why, i.kind, i.target, i.direct]), [['pkg-n@1.0.0', 'introduced', 'major', '2.0.0', false]])
    assert.equal((await d('decide', '--file', rulingsFile([{ key: 'pkg-n@1.0.0', kind: 'debt', note: 'later' }]))).ok, true)
  })

  // Ru8 (P7, P15): the skill's step order from check to the archive check. The report and the
  // records are committed before the review, so after the reviewed commit only review.md is
  // committed, and archive check passes.
  it('the step order of the skill ends in an archive check that passes', async () => {
    const change = project({
      dependencies: { 'pkg-a': '1.0.0', 'pkg-m': '1.0.0' },
      top: { 'pkg-a': '1.0.0', 'pkg-m': '1.0.0' },
      files: { '.adf.json': '{"base":"develop","schema":"deps"}\n', 'deps.md': '# deps\n\n## Goal\n\nClose the known vulnerabilities of the dependencies.\n' }
    })
    const { runner } = stub([osvOf(['pkg-a', '1.0.0', '1.0.5'], ['pkg-m', '1.0.0', '2.0.0']), osvOf(['pkg-m', '1.0.0', '2.0.0']), osvOf()])
    const d = cli(change, runner)
    const R = (...args) => review([...args, '--change', CHANGE, '--root', change], { cwd: change })

    // Steps 1 to 6: check, isolate, baseline and the loop.
    assert.equal((await d('check')).ok, true)
    await d('isolate')
    assert.equal((await d('baseline')).ok, true)
    await d('scan', '--round', '1')
    assert.deepEqual((await d('plan', '--round', '1')).residual.map((e) => [e.key, e.kind]), [['pkg-m@1.0.0', 'major']])
    assert.deepEqual((await d('apply', '--round', '1')).good, ['pkg-a@1.0.0'])
    await d('scan', '--round', '2')
    assert.equal((await d('converge', '--round', '1')).next, 'residual')

    // Steps 7 to 9: the residual, the ruling and its run.
    const input = await d('residual-input')
    const reply = { items: [{ key: 'pkg-m@1.0.0', reachable: 'yes', reachableWhy: 'imported', breaking: [], edits: false, options: [{ kind: 'major', what: 'update to 2.0.0', effort: 'small' }, { kind: 'debt', what: 'record it', effort: 'small' }], recommend: 'major' }] }
    writeFileSync(input.replyFile, JSON.stringify(reply))
    assert.equal((await d('residual-check', '--file', input.replyFile)).ok, true)
    const decided = await d('decide', '--file', rulingsFile([{ key: 'pkg-m@1.0.0', kind: 'major', note: 'no code edit' }]))
    assert.match(decided.next, /apply --rulings/)
    const ruled = await d('apply', '--rulings')
    assert.deepEqual([ruled.ok, ruled.good], [true, ['pkg-m@1.0.0']], ruled.refusal)
    await d('scan', '--round', String(ruled.rescanRound))
    assert.equal((await d('status')).step, 'review')

    // Step 10: the report and the records first, then the tests, the context and the review.
    assert.equal((await d('report')).gate, 'Gate: clean')
    assert.notEqual((await d('commit')).commit, null)
    assert.equal((await d('tests')).ok, true)
    assert.equal((await d('review-context')).ok, true)
    assert.equal(git(change, 'status', '--porcelain'), '')
    const prompt = join(mkdtempSync(join(tmpdir(), 'adf-review-prompt-')), 'prompt.md')
    writeFileSync(prompt, 'Look for bugs.\n')
    assert.equal(R('start').ok, true)
    assert.equal(R('round').round, 1)
    assert.equal(R('input', '--round', '1', '--prompt', prompt).ok, true)
    const replyFile = join(change, '.superpowers', 'sdd', CHANGE, 'replies', 'ai-review-r1.json')
    mkdirSync(join(replyFile, '..'), { recursive: true })
    writeFileSync(replyFile, JSON.stringify({ summary: 'Reviewed.', findings: [] }))
    assert.equal(R('response', '--round', '1', '--file', replyFile).complete, true)
    const assembled = R('assemble', '--commit')
    assert.deepEqual([assembled.ok, assembled.verdict], [true, 'PASS'], assembled.error)

    // Step 11: only the archive; nothing but review.md after the reviewed commit.
    const reviewed = /\*\*Reviewed commit\*\*: `([0-9a-f]+)`/.exec(readFileSync(join(change, 'adf', 'changes', CHANGE, 'review.md'), 'utf8'))[1]
    assert.equal(git(change, 'diff', '--name-only', `${reviewed}..HEAD`), `adf/changes/${CHANGE}/review.md`)
    const checked = archive(['check', '--change', CHANGE, '--root', change], { deps: { now: () => new Date('2026-12-14T10:00:00Z'), knowledge: () => ({ state: 'none', point: 'knowledge' }), forge: () => ({ state: 'none', point: 'forge' }) } })
    assert.equal(checked.state, 'done', checked.refusal)
  })

  it('every command prints a short object with its report and the record path, never the record (Ru11)', async () => {
    // The pilot's size: twelve findings, each with an advisory text of about 1.5 KB.
    const names = ['lodash', 'minimist', 'jsonwebtoken', 'node-fetch']
    const found = names.flatMap((name) => [1, 2, 3].map((i) => [name, i]))
    const big = JSON.stringify({
      results: [{
        source: { path: '/p/package-lock.json', type: 'lockfile' },
        packages: names.map((name) => ({
          package: { name, version: '1.0.0', ecosystem: 'npm' },
          vulnerabilities: found.filter(([n]) => n === name).map(([, i]) => ({ id: `GHSA-${name}-${i}`, summary: `${name} issue ${i}`, details: 'x'.repeat(1500), aliases: [], affected: [{ package: { name, ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.0.5' }] }] }] })),
          groups: [1, 2, 3].map((i) => ({ ids: [`GHSA-${name}-${i}`], max_severity: '7.5' }))
        }))
      }]
    })
    const change = project({ dependencies: Object.fromEntries(names.map((n) => [n, '1.0.0'])), top: Object.fromEntries(names.map((n) => [n, '1.0.0'])) })
    const { runner } = stub([big, osvOf()])
    const p = printed(change, runner)
    const shown = []
    const call = async (...argv) => {
      const out = await p(...argv)
      shown.push([argv[0], out])
      return out
    }
    await call('check')
    await call('isolate')
    await call('baseline')
    const scan = await call('scan', '--round', '1')
    const record = readFileSync(join(change, scan.file), 'utf8')
    assert.ok(record.length > 15000, `the scan record is ${record.length} bytes, not the pilot's size`)
    const text = JSON.stringify(scan, null, 2)
    assert.ok(text.length < 1500, `scan printed ${text.length} bytes`)
    assert.equal(scan.file, 'adf/changes/add-x/deps/scan-r1.json')
    // Every count names its unit, and the fields hold the same numbers (N5).
    assert.match(scan.report, /^Scan round 1: 12 finding\(s\) at 4 site\(s\); in the gate 12 finding\(s\) at 4 site\(s\);/)
    assert.deepEqual([scan.findings, scan.sites, scan.gateFindings, scan.gateSites], [12, 4, 12, 4])
    const plan = await call('plan', '--round', '1')
    assert.equal(plan.entries, undefined)
    assert.match(plan.report, /- lodash@1\.0\.0: bump 1\.0\.5/)
    const applied = await call('apply', '--round', '1')
    assert.equal(applied.steps, undefined)
    await call('scan', '--round', '2')
    const converged = await call('converge', '--round', '1')
    assert.equal(converged.next, 'done')
    await call('status')
    await call('report')
    await call('commit')
    for (const [command, out] of shown) {
      assert.equal(typeof out.report, 'string', `${command} prints no report`)
      assert.ok(JSON.stringify(out).length < 1500, `${command} printed ${JSON.stringify(out).length} bytes`)
    }
  })
})

// lib/deps/brief.mjs: what the CLI prints for the results the flow test does not reach.
describe('brief.mjs', () => {
  const values = { change: 'c' }
  it('a refusal prints its text as the report', () => {
    assert.deepEqual(brief('scan', { ...values, round: '1' }, '/r', { ok: false, refusal: 'osv-scanner exit 2' }), { ok: false, report: 'osv-scanner exit 2', refusal: 'osv-scanner exit 2' })
  })

  it('residual-check prints the questions of step 8, the recommendation first and marked', () => {
    const item = {
      key: 'jsonwebtoken@8.5.1',
      reachable: 'yes',
      reachableWhy: 'src/index.js signs tokens',
      breaking: [{ change: 'verify() rejects unsigned tokens', files: ['src/index.js'] }],
      edits: true,
      options: [{ kind: 'debt', what: 'record it', effort: 'small' }, { kind: 'major', what: 'update to 9.0.0', effort: 'small' }],
      recommend: 'major'
    }
    const out = brief('residual-check', values, '/r', { ok: true, items: [item], next: 'n' })
    assert.equal(out.report, ['jsonwebtoken@8.5.1: reachable yes - src/index.js signs tokens', '  breaking: verify() rejects unsigned tokens (src/index.js)', '  code edits: yes', '  * major (small): update to 9.0.0', '  debt (small): record it'].join('\n'))
    assert.deepEqual([out.items, out.file], [1, 'adf/changes/c/deps/residual.json'])
    const refused = brief('residual-check', values, '/r', { ok: false, errors: ['a', 'b'], next: 'retry' })
    assert.deepEqual(refused, { ok: false, report: 'a\nb', errors: ['a', 'b'], next: 'retry' })
  })

  it('apply --rulings with nothing to carry out prints what comes next and names no record', () => {
    const out = brief('apply', { ...values, rulings: true }, '/r', { ok: true, steps: [], good: [], bad: [], commit: null, next: 'no ruling to carry out: run deps.mjs status --change c' })
    assert.deepEqual(out, { ok: true, report: 'no ruling to carry out: run deps.mjs status --change c', commit: null, next: 'no ruling to carry out: run deps.mjs status --change c' })
  })

  it('plan names the parents\' moves for a parent bump, and the evidence of a raised target (N4, N1, F7)', () => {
    const e = { key: 'minimist@0.0.8', keys: ['k'], package: 'minimist', version: '0.0.8', target: '0.2.4', kind: 'parent', parents: [{ package: 'mkdirp', version: '0.5.1', target: '0.5.6' }] }
    const b = { key: 'lodash@4.17.15', keys: ['k'], package: 'lodash', version: '4.17.15', target: '4.18.1', lowestFix: { version: '4.18.0', advisory: 'GHSA-x5rq-j2xg-h7qm' }, unsafeBy: ['GHSA-f23m-r3pf-42rh'], kind: 'bump' }
    const out = brief('plan', { ...values, round: '1' }, '/r', { ok: true, round: 1, entries: [e, b], loop: [e, b], residual: [] })
    assert.equal(out.report, ['Plan round 1: 2 site(s) in the loop, 0 to the residual.', '- minimist@0.0.8: parent (mkdirp 0.5.1 -> 0.5.6)', '- lodash@4.17.15: bump 4.18.1 (the lowest fix 4.18.0, set by GHSA-x5rq-j2xg-h7qm, is held by GHSA-f23m-r3pf-42rh)'].join('\n'))
  })

  it('converge names the sites whose registry check failed (wave 3b)', () => {
    const out = brief('converge', { ...values, round: '1' }, '/r', { ok: true, next: 'round', open: [], closed: [], introduced: [], untried: [], recheck: ['x@1.0.0'] })
    assert.equal(out.report, 'Round 1: next round; open in the gate none; closed 0 finding(s); new sites none; the registry check failed at x@1.0.0, asked again.')
  })

  it('scan states its counts with their units, as its fields hold them (N5)', () => {
    const f = (name, gate) => ({ key: `${name}@1.0.0#${gate}`, package: name, version: '1.0.0', gate })
    const out = brief('scan', { ...values, round: '2' }, '/r', { ok: true, round: 2, enrichment: { kev: 'ok', epss: 'ok' }, notes: [], expired: [], stale: [], findings: [f('a', true), { ...f('a', true), key: 'a2' }, f('b', false), f('c', true)] })
    assert.equal(out.report.split('\n')[0], 'Scan round 2: 4 finding(s) at 3 site(s); in the gate 3 finding(s) at 2 site(s); enrichment KEV ok, EPSS ok.')
    assert.deepEqual([out.findings, out.sites, out.gateFindings, out.gateSites], [4, 3, 3, 2])
  })

  it('check names the unpushed integration branch', () => {
    const out = brief('check', {}, '/r', { ok: true, manager: 'npm', source: 'lockfile', stale: [], tools: { osvScanner: '/bin/osv' }, missing: [{ key: 'debt.root', proposal: 'docs/tech-debt' }], expired: [], integration: 'main', unpushed: true })
    assert.match(out.report, /Missing: debt\.root\./)
    assert.match(out.report, /The integration branch main has commits that origin\/main does not/)
    assert.deepEqual([out.unpushed, out.missing], [true, [{ key: 'debt.root', proposal: 'docs/tech-debt' }]])
  })

  // Review 1: every ok: false shape each command returns prints its refusal, its errors or its
  // report, never a crash. The shapes are those of lib/deps and deps.mjs.
  it('every ok: false shape of every command prints a report', () => {
    const step = { name: 'x-tests', command: 'npm test', status: 1, log: 'adf/changes/c/deps/logs/x-tests.log', tail: ['boom'] }
    const thrown = { ok: false, refusal: 'refused, log adf/changes/c/deps/logs/r1-scan.log' }
    const shapes = [
      ['check', {}, { ok: false, manager: null, source: null, stale: [], tools: { osvScanner: null }, missing: [], expired: [], integration: null, unpushed: false, refusal: 'osv-scanner is not on the PATH' }, /osv-scanner is not on the PATH/],
      ['check', {}, { ok: false, manager: null, source: null, stale: [], tools: { osvScanner: '/b' }, missing: [], expired: [], integration: null, unpushed: false, ask: { question: 'npm or yarn?', options: ['npm', 'yarn'] } }, /npm or yarn\?/],
      ['isolate', {}, { ok: false, removed: [], report: 'two lock files' }, /two lock files/],
      ['isolate', {}, { ok: false, removed: ['node_modules'], install: step, report: 'the clean install failed: exit 1, log l' }, /clean install failed/],
      ['baseline', {}, { ok: false, commit: 'abc', build: null, tests: step, report: 'the project fails before any update: x-tests exit 1' }, /fails before any update/],
      ['tests', {}, { ok: false, command: 'npm test', commit: 'abcdef0', status: 1, output: 'boom' }, /exit 1\.\nboom/],
      ['apply', { round: '1' }, { ok: false, round: 1, steps: [step], good: [], bad: [{ key: 'a@1.0.0', log: step.log }], commit: null }, /bad a@1\.0\.0 \(log adf\/changes\/c\/deps\/logs\/x-tests\.log\)/],
      ['apply', { rulings: true }, { ok: false, steps: [step], refusal: 'staged-tests failed: exit 1, log l' }, /staged-tests failed/],
      ['apply', { rulings: true }, { ok: false, steps: [step], good: [], bad: [{ key: 'a@1.0.0', why: 'lock unchanged' }], commit: null, refusal: 'the rulings failed' }, /a@1\.0\.0 \(lock unchanged\)[\s\S]*the rulings failed/],
      ['apply', { rulings: true }, { ok: false, round: 1, rescanRound: 3, steps: [step], good: [], code: [], bad: [{ key: 'a@1.0.0', log: 'l' }], kinds: {}, commit: null, refusal: 'x-tests failed: log l' }, /x-tests failed: log l/],
      ['stage', {}, { ok: false, steps: [step], refusal: 'stage-update-1 failed: exit 1, log l; package.json and the lock file are restored' }, /restored/],
      ['residual-check', {}, { ok: false, errors: ['e1'], next: 'retry once' }, /e1/],
      ['decide', {}, { ok: false, errors: ['a@1.0.0 has no ruling'] }, /has no ruling/],
      ...['scan', 'plan', 'apply', 'stage', 'unstage', 'residual-input', 'residual-check', 'decide', 'converge', 'report', 'isolate', 'baseline', 'tests'].map((c) => [c, { round: '1' }, thrown, /refused, log adf\/changes\/c\/deps\/logs\/r1-scan\.log/])
    ]
    for (const [command, extra, result, shown] of shapes) {
      const out = brief(command, { ...values, ...extra }, '/r', result)
      assert.equal(out.ok, false, command)
      assert.match(out.report, shown, `${command}: ${out.report}`)
    }
  })

})

// Review 6 and 9: the skill records a setting only after the provision, on every path, because a
// commit runs the format command, which may need the provisioned node_modules; and every script
// it runs from the main checkout gets --root <main>.
describe('deps-audit SKILL.md', () => {
  const text = readFileSync(join(import.meta.dirname, '..', '..', 'skills', 'deps-audit', 'SKILL.md'), 'utf8')
  const step = (n) => text.slice(text.indexOf(`\n${n}. **`), text.indexOf(`\n${n + 1}. **`))
  it('records the settings only after the provision', () => {
    const records = /settings(?:\.mjs" set| --set| --debt-root)/
    assert.doesNotMatch(step(1), records)
    assert.doesNotMatch(step(2), records)
    const three = step(3)
    assert.ok(three.search(records) > three.indexOf('workspace.mjs" provision'), 'step 3 records a setting before the provision')
    // A resume at isolate goes back to step 3; a later resume point has run the provision.
    assert.match(step(2).replace(/\s+/g, ' '), /\| `isolate` \| step 3, at the provision, the settings and the isolation \|/)
  })

  // N10, N11, N12, N13 of the second pilot.
  it('names each call once and in the order it runs, writes no debt by hand, and names land only when the report does', () => {
    const eight = step(8)
    assert.equal(eight.match(/deps-decide/g).length, 2, 'step 8 names the phase once in its text and once in its block')
    assert.ok(eight.indexOf('record the phase `deps-decide`') > eight.indexOf('deps-rulings.json`'), 'step 8 records the phase after the rulings file is written')
    const ten = step(10)
    const context = ten.indexOf('deps.mjs" review-context')
    assert.ok(context > ten.indexOf('deps.mjs" tests'), 'review-context runs after tests')
    assert.match(ten.slice(0, context).replace(/\s+/g, ' '), /after `review\.mjs round` and right before `review\.mjs input`, write the dependency context of the reviewer: ```bash node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\/$/)
    assert.doesNotMatch(text, /debt\.mjs" add|debt\.mjs add/)
    assert.match(step(11).replace(/\s+/g, ' '), /Name `\/adf:land <name>` only when the report names it \(`land` is not null\)/)
  })

  it('passes --root to every script it runs', () => {
    const calls = text.split('\n').filter((l) => /^\s*node "\$\{CLAUDE_PLUGIN_ROOT\}\/scripts\//.test(l))
    assert.ok(calls.length > 10)
    assert.deepEqual(calls.filter((l) => !/--root </.test(l)), [])
  })
})
