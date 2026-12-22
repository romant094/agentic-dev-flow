// Covers apply.mjs and converge.mjs through the deps.mjs commands.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { bisect } from '../lib/deps/apply.mjs'
import { lockText, managerStub } from './deps-locks.mjs'
import { commitIn, git, host } from './git-host.mjs'

const write = (path, text) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, text))
const NAMES = ['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d']
const pkgOf = (names) => JSON.stringify({ name: 'h', dependencies: Object.fromEntries(names.map((n) => [n, '^1.0.0'])) }, null, 2) + '\n'
const entry = (name, over = {}) => ({
  key: `${name}@1.0.0`, keys: [`${name}@1.0.0`], package: name, version: '1.0.0', target: '1.0.1', kind: 'bump', direct: true, class: 'runtime-high', gate: true, ...over
})
const finding = (name) => ({ key: `${name}@1.0.0`, ids: [`GHSA-${name}`], gate: true })

const lockOf = (manager, names) => lockText(manager, Object.fromEntries(names.map((n) => [n, '1.0.0'])))

function setup({ manager = 'npm', names = NAMES, settings = {}, entries, pkg = pkgOf(names), lockText: text = lockOf(manager, names) } = {}) {
  const h = host()
  const lock = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' }[manager]
  commitIn(h.change, 'package.json', pkg, 'pkg')
  commitIn(h.change, lock, text, 'lock')
  commitIn(h.change, 'adf/settings.json', JSON.stringify({ wholeSuiteCommand: 'npm test', deps: { buildCommand: 'npm run build', packageManager: manager, ...settings } }), 'settings')
  write(join(h.change, '.superpowers/sdd/add-x/deps/isolated.json'), '{}')
  const deps = join(h.change, 'adf/changes/add-x/deps')
  const list = entries ?? names.map((n) => entry(n))
  write(join(deps, 'plan-r1.json'), JSON.stringify({ round: 1, entries: list, loop: list, residual: [] }))
  write(join(deps, 'scan-r1.json'), JSON.stringify({ round: 1, findings: names.map(finding) }))
  git(h.change, 'add', 'adf/changes/add-x/deps')
  git(h.change, 'commit', '-qm', 'records')
  return { ...h, lock }
}

// Simulates the manager over a lock file (deps-locks.mjs managerStub); the suite fails while a
// package of `failing` is at its new version.
function stub({ failing = [], buildFails = false, manager = 'npm', names = [...NAMES, 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'qs'], ...rest } = {}) {
  const fails = (command, pkg) => (command === 'npm run build' && buildFails) || (command === 'npm test' && failing.some((n) => pkg.dependencies?.[n] === '^1.0.1'))
  return managerStub({ manager, names, fails, ...rest })
}

describe('bisect', () => {
  it('isolates the one entry that fails in at most 2n tries', () => {
    const entries = ['a', 'b', 'x', 'd', 'e']
    let tries = 0
    const out = bisect(entries, (list) => (tries += 1, !list.includes('x')))
    assert.deepEqual(out, { good: ['a', 'b', 'd', 'e'], bad: ['x'] })
    assert.ok(tries <= 2 * entries.length)
  })
})

describe('deps.mjs apply', () => {
  it('bisect commits the good updates and sends the bad one to the residual', async () => {
    const { change } = setup()
    const { runner } = stub({ failing: ['pkg-c'] })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.equal(out.ok, true)
    assert.deepEqual(out.good, ['pkg-a@1.0.0', 'pkg-b@1.0.0', 'pkg-d@1.0.0'])
    assert.equal(out.bad.length, 1)
    assert.equal(out.bad[0].key, 'pkg-c@1.0.0')
    assert.match(out.bad[0].log, /^adf\/changes\/add-x\/deps\/logs\/r1-bisect-\d+-tests\.log$/)
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'fix(deps): update 3 packages for GHSA-pkg-a, GHSA-pkg-b, GHSA-pkg-d')
    assert.equal(git(change, 'rev-parse', 'HEAD'), out.commit)
    const committed = JSON.parse(git(change, 'show', 'HEAD:package.json')).dependencies
    assert.deepEqual(committed, { 'pkg-a': '^1.0.1', 'pkg-b': '^1.0.1', 'pkg-c': '^1.0.0', 'pkg-d': '^1.0.1' })
    assert.equal(git(change, 'status', '--porcelain'), '')
    assert.match(git(change, 'show', 'HEAD', '--name-only', '--format='), /apply-r1\.json/)
  })

  it('a failing batch restores package.json and the lock file', async () => {
    const { change, lock } = setup({ names: ['pkg-a', 'pkg-b'] })
    const pkgBefore = readFileSync(join(change, 'package.json'), 'utf8')
    const head = git(change, 'rev-parse', 'HEAD')
    const { runner, calls } = stub({ failing: ['pkg-a', 'pkg-b'] })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, [])
    assert.deepEqual(out.bad.map((b) => b.key), ['pkg-a@1.0.0', 'pkg-b@1.0.0'])
    assert.equal(out.commit, null)
    assert.equal(git(change, 'rev-parse', 'HEAD'), head)
    assert.equal(readFileSync(join(change, 'package.json'), 'utf8'), pkgBefore)
    assert.equal(readFileSync(join(change, lock), 'utf8'), lockOf('npm', ['pkg-a', 'pkg-b']))
    assert.ok(calls.includes('npm ci'))
  })

  it('a try restores to the state before that try, not the start of the round', async () => {
    const { change } = setup({ names: ['pkg-a', 'pkg-b'] })
    const { runner } = stub({ failing: ['pkg-b'] })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, ['pkg-a@1.0.0'])
    assert.deepEqual(JSON.parse(readFileSync(join(change, 'package.json'), 'utf8')).dependencies, { 'pkg-a': '^1.0.1', 'pkg-b': '^1.0.0' })
  })

  it('a failing build skips the suite and sends the entry to the residual', async () => {
    const { change } = setup({ names: ['pkg-a'] })
    const { runner, calls } = stub({ buildFails: true })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.bad.map((b) => b.key), ['pkg-a@1.0.0'])
    assert.match(out.bad[0].log, /r1-build\.log$/)
    assert.equal(calls.includes('npm test'), false)
  })

  it('apply refuses without isolated.json', async () => {
    const { change } = setup()
    git(change, 'clean', '-fdxq', '.superpowers')
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner: stub().runner })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /not isolated/)
  })

  it('names one package in the singular', async () => {
    const { change } = setup({ names: ['pkg-a'] })
    await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner: stub().runner })
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'fix(deps): update 1 package for GHSA-pkg-a')
  })

  it('cuts the ids at 5 and counts the rest', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const { change } = setup({ names })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner: stub().runner })
    assert.equal(out.good.length, 7)
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'fix(deps): update 7 packages for GHSA-a, GHSA-b, GHSA-c, GHSA-d, GHSA-e and 2 more')
  })

  for (const [manager, path] of [['npm', ['overrides']], ['pnpm', ['pnpm', 'overrides']], ['yarn', ['resolutions']]]) {
    it(`an override writes the field of the manager: ${manager}`, async () => {
      const { change } = setup({ manager, names: ['qs'], entries: [entry('qs', { kind: 'override', target: '6.0.4', direct: false })] })
      const { runner, calls } = stub({ manager })
      const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
      assert.deepEqual(out.good, ['qs@1.0.0'])
      let node = JSON.parse(git(change, 'show', 'HEAD:package.json'))
      for (const part of path) node = node[part]
      // One installed copy: the bare name; pnpm keeps the version key, which moves its lock (Ru1).
      assert.deepEqual(node, manager === 'pnpm' ? { 'qs@1.0.0': '6.0.4' } : { qs: '6.0.4' })
      const install = { npm: 'npm install', pnpm: 'pnpm install', yarn: 'yarn install' }[manager]
      assert.ok(calls.includes(install))
    })
  }
})

describe('deps.mjs apply, two sites of one package', () => {
  it('two npm overrides of one package take the key of each parent', async () => {
    const lock = { name: 'h', lockfileVersion: 3, packages: {
      '': { dependencies: { a: '^1.0.0', b: '^1.0.0' } },
      'node_modules/a': { version: '1.0.0', dependencies: { qs: '1.0.0' } },
      'node_modules/qs': { version: '1.0.0' },
      'node_modules/b': { version: '1.0.0', dependencies: { qs: '^2.0.0' } },
      'node_modules/b/node_modules/qs': { version: '2.0.0' }
    } }
    const two = [entry('qs', { kind: 'override', target: '1.0.4', direct: false }), entry('qs', { key: 'qs@2.0.0', keys: ['qs@2.0.0'], version: '2.0.0', kind: 'override', target: '2.0.1', direct: false })]
    const { change } = setup({ names: ['qs'], entries: two, pkg: pkgOf(['a', 'b']), lockText: `${JSON.stringify(lock, null, 2)}\n` })
    // npm 10.9.8 moves each copy under its parent key (a real run); the stub writes that lock.
    const moved = structuredClone(lock)
    moved.packages['node_modules/qs'].version = '1.0.4'
    moved.packages['node_modules/b/node_modules/qs'].version = '2.0.1'
    const runner = (command, { cwd }) => {
      if (command === 'npm install') writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify(moved))
      return { status: 0, stdout: '', stderr: '' }
    }
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, ['qs@1.0.0', 'qs@2.0.0'])
    assert.deepEqual(JSON.parse(git(change, 'show', 'HEAD:package.json')).overrides, { 'a@1.0.0': { qs: '1.0.4' }, 'b@1.0.0': { qs: '2.0.1' } })
  })
})

describe('deps.mjs converge', () => {
  const scanOf = (round, ...keys) => ({ round, findings: keys.map((key) => ({ key, gate: true })) })
  function records({ before, after, plans = [] }) {
    const { change } = host()
    const deps = join(change, 'adf/changes/add-x/deps')
    write(join(deps, 'scan-r1.json'), JSON.stringify(scanOf(1, ...before)))
    write(join(deps, 'scan-r2.json'), JSON.stringify(scanOf(2, ...after)))
    plans.forEach((p, i) => write(join(deps, `plan-r${i + 1}.json`), JSON.stringify({ round: i + 1, entries: [], loop: [], residual: p })))
    return change
  }
  const go = (change, round = 1) => run(['converge', '--change', 'add-x', '--round', String(round), '--root', change])

  it('a gate finding open and one closed starts another round', async () => {
    const out = await go(records({ before: ['a@1', 'b@1'], after: ['b@1'] }))
    assert.deepEqual(out, { ok: true, next: 'round', open: ['b@1'], closed: ['a@1'], introduced: [], untried: [], recheck: [] })
  })

  it('writes the decision to converge-r<n>.json', async () => {
    const change = records({ before: ['a@1', 'b@1'], after: ['b@1'] })
    await go(change)
    const saved = JSON.parse(readFileSync(join(change, 'adf/changes/add-x/deps/converge-r1.json'), 'utf8'))
    assert.deepEqual(saved, { round: 1, next: 'round', open: ['b@1'], closed: ['a@1'], introduced: [], untried: [], recheck: [] })
  })

  it('nothing closed goes to the residual', async () => {
    assert.equal((await go(records({ before: ['a@1'], after: ['a@1'] }))).next, 'residual')
  })

  it('open empty and no residual is done', async () => {
    assert.equal((await go(records({ before: ['a@1'], after: [], plans: [[]] }))).next, 'done')
  })

  it('a clean gate with a residual left goes to the residual even when something closed', async () => {
    assert.equal((await go(records({ before: ['a@1'], after: [], plans: [[{ key: 'x' }]] }))).next, 'residual')
  })

  it('a failed update of a non-gate finding that is still open is a residual', async () => {
    const change = records({ before: [], after: [], plans: [[]] })
    const deps = join(change, 'adf/changes/add-x/deps')
    write(join(deps, 'scan-r1.json'), JSON.stringify({ round: 1, findings: [{ key: 'n@1', gate: false }] }))
    write(join(deps, 'scan-r2.json'), JSON.stringify({ round: 2, findings: [{ key: 'n@1', gate: false }] }))
    write(join(deps, 'plan-r1.json'), JSON.stringify({ round: 1, entries: [{ key: 'n@1', keys: ['n@1'] }], loop: [], residual: [] }))
    write(join(deps, 'apply-r1.json'), JSON.stringify({ round: 1, good: [], bad: [{ key: 'n@1', log: 'l' }] }))
    assert.equal((await go(change)).next, 'residual')
  })

  it('a failed update whose finding is gone is not a residual', async () => {
    const change = records({ before: [], after: [], plans: [[]] })
    const deps = join(change, 'adf/changes/add-x/deps')
    write(join(deps, 'plan-r1.json'), JSON.stringify({ round: 1, entries: [{ key: 'n@1', keys: ['n@1'] }], loop: [], residual: [] }))
    write(join(deps, 'apply-r1.json'), JSON.stringify({ round: 1, good: [], bad: [{ key: 'n@1', log: 'l' }] }))
    assert.equal((await go(change)).next, 'done')
  })

  it('only open findings that the plan put in the residual go to the residual under the cap', async () => {
    const plan = (kind, residual) => ({ round: 1, entries: [{ key: 'b@1', keys: ['b@1'], kind }], loop: residual ? [] : [{ key: 'b@1' }], residual: residual ? [{ key: 'b@1', keys: ['b@1'], kind }] : [] })
    for (const [kind, residual, next] of [['major', true, 'residual'], ['none', true, 'residual'], ['refresh', false, 'round']]) {
      const change = records({ before: ['a@1', 'b@1'], after: ['b@1'] })
      write(join(change, 'adf/changes/add-x/deps/plan-r1.json'), JSON.stringify(plan(kind, residual)))
      assert.equal((await go(change)).next, next, kind)
    }
  })

  it('an open refresh entry starts the override round even when nothing closed', async () => {
    const change = records({ before: ['t@1'], after: ['t@1'] })
    const refresh = { key: 't', keys: ['t@1'], kind: 'refresh' }
    write(join(change, 'adf/changes/add-x/deps/plan-r1.json'), JSON.stringify({ round: 1, entries: [refresh], loop: [refresh], residual: [] }))
    assert.equal((await go(change)).next, 'round')
  })

  it('an open refresh entry that broke the tests is no reason for another round', async () => {
    const change = records({ before: ['t@1'], after: ['t@1'] })
    const refresh = { key: 't', keys: ['t@1'], kind: 'refresh' }
    write(join(change, 'adf/changes/add-x/deps/plan-r1.json'), JSON.stringify({ round: 1, entries: [refresh], loop: [refresh], residual: [] }))
    write(join(change, 'adf/changes/add-x/deps/apply-r1.json'), JSON.stringify({ round: 1, good: [], bad: [{ key: 't', log: 'l' }] }))
    assert.equal((await go(change)).next, 'residual')
  })

  it('an open refresh or parent entry whose lock did not change starts the next kind round (Ru2, Ru3)', async () => {
    for (const kind of ['refresh', 'parent']) {
      const change = records({ before: ['t@1'], after: ['t@1'] })
      const e = { key: 't', keys: ['t@1'], kind }
      write(join(change, 'adf/changes/add-x/deps/plan-r1.json'), JSON.stringify({ round: 1, entries: [e], loop: [e], residual: [] }))
      write(join(change, 'adf/changes/add-x/deps/apply-r1.json'), JSON.stringify({ round: 1, good: [], bad: [{ key: 't', why: 'lock unchanged' }] }))
      assert.equal((await go(change)).next, 'round', kind)
    }
  })

  it('a site whose registry check failed starts another round, to try parent again (finding 2)', async () => {
    const change = records({ before: ['t@1'], after: ['t@1'] })
    const e = { key: 't', keys: ['t@1'], kind: 'major', parentCheck: 'failed' }
    write(join(change, 'adf/changes/add-x/deps/plan-r1.json'), JSON.stringify({ round: 1, entries: [e], loop: [], residual: [e] }))
    assert.equal((await go(change)).next, 'round')
  })

  // N2: the policy closes a Medium or Low finding when a patch or minor update exists, so a site of
  // any class with such a fix that no plan tried keeps the loop going, within maxRounds.
  it('an open finding of any class with an untried patch or minor fix starts another round; introduced names new sites of every class', async () => {
    const fixed = (fix) => [{ ranges: [{ type: 'SEMVER', events: [{ introduced: '4.17.23' }, { fixed: fix }] }] }]
    const jwt = { key: 'jsonwebtoken@8.5.1#G1', package: 'jsonwebtoken', version: '8.5.1', class: 'runtime-high', gate: true, affected: [{ ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '9.0.0' }] }] }] }
    const lodash = { key: 'lodash@4.18.0#GHSA-f23m', package: 'lodash', version: '4.18.0', class: 'runtime-medium', gate: false, affected: fixed('4.18.1') }
    const setup = (after, entries) => {
      const { change } = host()
      const deps = join(change, 'adf/changes/add-x/deps')
      write(join(deps, 'scan-r1.json'), JSON.stringify({ round: 1, findings: [jwt, { key: 'lodash@4.17.15#A', package: 'lodash', version: '4.17.15', class: 'runtime-high', gate: true }] }))
      write(join(deps, 'scan-r2.json'), JSON.stringify({ round: 2, findings: after }))
      const plan = entries.map((key) => ({ key, keys: key.startsWith('jsonwebtoken') ? [jwt.key] : [`${key}#x`], kind: key.startsWith('jsonwebtoken') ? 'major' : 'bump' }))
      write(join(deps, 'plan-r1.json'), JSON.stringify({ round: 1, entries: plan, loop: plan.filter((e) => e.kind === 'bump'), residual: plan.filter((e) => e.kind === 'major') }))
      return change
    }
    const out = await go(setup([jwt, lodash], ['lodash@4.17.15', 'jsonwebtoken@8.5.1']))
    assert.deepEqual(out, { ok: true, next: 'round', open: ['jsonwebtoken@8.5.1#G1'], closed: ['lodash@4.17.15#A'], introduced: ['lodash@4.18.0'], untried: ['lodash@4.18.0'], recheck: [] })
    // The same site after a plan tried it, a major-only fix and no fix are no reason for a round.
    const tried = setup([jwt, lodash], ['lodash@4.17.15', 'jsonwebtoken@8.5.1', 'lodash@4.18.0'])
    assert.deepEqual([(await go(tried)).next, (await go(tried)).untried], ['residual', []])
    const majorOnly = await go(setup([jwt, { ...lodash, affected: fixed('5.0.0') }], ['lodash@4.17.15', 'jsonwebtoken@8.5.1']))
    assert.deepEqual([majorOnly.next, majorOnly.untried], ['residual', []])
    const noFix = await go(setup([jwt, { ...lodash, affected: [{ ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }] }] }] }], ['lodash@4.17.15', 'jsonwebtoken@8.5.1']))
    assert.deepEqual([noFix.next, noFix.untried], ['residual', []])
    // A clean gate with such a site is not done yet; an excluded finding is no reason.
    assert.equal((await go(setup([lodash], ['lodash@4.17.15', 'jsonwebtoken@8.5.1']))).next, 'round')
    assert.equal((await go(setup([{ ...lodash, rule: { kind: 'accept' } }], ['lodash@4.17.15']))).next, 'done')
    // At the cap the loop stops.
    const capped = setup([jwt, lodash], ['lodash@4.17.15', 'jsonwebtoken@8.5.1'])
    write(join(capped, 'adf/settings.json'), JSON.stringify({ deps: { maxRounds: 1 } }))
    assert.equal((await go(capped)).next, 'residual')
  })

  // F1: the reviewer's probe. A non-gate site whose lowest fix is a patch step, but whose only
  // safe version is in a higher major, is planned `major` and gets no loop or residual entry. The
  // plan still records it as judged, so it is no untried fix and the loop stops at once.
  it('a non-gate site that the plan judged major only is no untried fix: the rounds stop at once (F1)', async () => {
    const { change } = host()
    write(join(change, 'package.json'), JSON.stringify({ dependencies: { lib: '1.2.0' } }))
    write(join(change, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/lib': { version: '1.2.0' } } }))
    const deps = join(change, 'adf/changes/add-x/deps')
    const f = { key: 'lib@1.2.0#G1', package: 'lib', version: '1.2.0', ids: ['G1'], class: 'runtime-medium', gate: false, affected: [{ id: 'G1', ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '1.2.1' }] }] }] }
    const scan = (round) => JSON.stringify({ round, manager: 'npm', findings: [f], stale: [], notes: [], expired: [], enrichment: { kev: 'ok', epss: 'ok' } })
    // Every 1.x release from 1.2.1 up is inside another advisory: the safe version is 2.0.0.
    const runner = () => ({ status: 0, stdout: '["1.2.0","1.2.1","1.3.0","2.0.0"]', stderr: '' })
    const other = { id: 'G2', affected: [{ package: { name: 'lib', ecosystem: 'npm' }, ranges: [{ type: 'SEMVER', events: [{ introduced: '1.2.1' }, { fixed: '2.0.0' }] }] }] }
    const fetcher = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ vulns: [other] }) })
    write(join(deps, 'scan-r1.json'), scan(1))
    write(join(deps, 'scan-r2.json'), scan(2))
    const plan = await run(['plan', '--change', 'add-x', '--round', '1', '--root', change], { runner, fetcher })
    assert.deepEqual([plan.entries, plan.loop, plan.residual], [[], [], []])
    assert.deepEqual(plan.skipped.map((e) => [e.key, e.kind, e.target]), [['lib@1.2.0', 'major', '2.0.0']])
    const out = await go(change)
    assert.deepEqual([out.next, out.untried], ['done', []])
  })

  // Wave 3b, finding 1: a judged site whose registry check failed is asked again while rounds
  // remain, a skipped one too; a target with no safe version is no check failure.
  it('a site whose registry check failed keeps the loop going while rounds remain, skipped or not (wave 3b)', async () => {
    const site = { key: 'x@1.0.0#G', package: 'x', version: '1.0.0', class: 'runtime-medium', gate: false }
    const setup = (over) => {
      const { change } = host()
      const deps = join(change, 'adf/changes/add-x/deps')
      write(join(deps, 'scan-r1.json'), JSON.stringify({ round: 1, findings: [site] }))
      write(join(deps, 'scan-r2.json'), JSON.stringify({ round: 2, findings: [site] }))
      const e = { key: 'x@1.0.0', keys: [site.key], package: 'x', version: '1.0.0', target: '2.0.0', kind: 'major', direct: false, class: 'runtime-medium', gate: false, ...over }
      write(join(deps, 'plan-r1.json'), JSON.stringify({ round: 1, entries: [], loop: [], residual: [], skipped: [e] }))
      return change
    }
    const parent = await go(setup({ parentCheck: 'failed', parentCheckReason: 'npm view p versions --json: exit 1, log l' }))
    assert.deepEqual([parent.next, parent.recheck, parent.untried], ['round', ['x@1.0.0'], []])
    const target = await go(setup({ targetCheck: 'failed', targetCheckReason: 'OSV down' }))
    assert.deepEqual([target.next, target.recheck], ['round', ['x@1.0.0']])
    const unsafe = await go(setup({ targetCheck: 'unsafe', targetCheckReason: 'no published version of x from 2.0.0 up is outside every known advisory' }))
    assert.deepEqual([unsafe.next, unsafe.recheck], ['done', []])
    const capped = setup({ parentCheck: 'failed', parentCheckReason: 'r' })
    write(join(capped, 'adf/settings.json'), JSON.stringify({ deps: { maxRounds: 1 } }))
    assert.equal((await go(capped)).next, 'done')
  })

  it('an override whose lock did not change is no reason for another round', async () => {
    const change = records({ before: ['t@1'], after: ['t@1'] })
    const e = { key: 't', keys: ['t@1'], kind: 'override' }
    write(join(change, 'adf/changes/add-x/deps/plan-r1.json'), JSON.stringify({ round: 1, entries: [e], loop: [e], residual: [] }))
    write(join(change, 'adf/changes/add-x/deps/apply-r1.json'), JSON.stringify({ round: 1, good: [], bad: [{ key: 't', why: 'lock unchanged' }] }))
    assert.equal((await go(change)).next, 'residual')
  })

  it('the round limit wins over an open refresh entry', async () => {
    const change = host().change
    const deps = join(change, 'adf/changes/add-x/deps')
    const refresh = { key: 't', keys: ['t@1'], kind: 'refresh' }
    write(join(deps, 'scan-r5.json'), JSON.stringify(scanOf(5, 't@1')))
    write(join(deps, 'scan-r6.json'), JSON.stringify(scanOf(6, 't@1')))
    write(join(deps, 'plan-r5.json'), JSON.stringify({ round: 5, entries: [refresh], loop: [refresh], residual: [] }))
    assert.equal((await go(change, 5)).next, 'residual')
  })

  it('round 5 of 5 (the default limit) goes to the residual', async () => {
    const change = host().change
    const deps = join(change, 'adf/changes/add-x/deps')
    write(join(deps, 'scan-r5.json'), JSON.stringify(scanOf(5, 'a@1', 'b@1')))
    write(join(deps, 'scan-r6.json'), JSON.stringify(scanOf(6, 'b@1')))
    assert.equal((await go(change, 5)).next, 'residual')
  })

  it('a new finding from an update enters the next round', async () => {
    const out = await go(records({ before: ['a@1'], after: ['n@1'] }))
    assert.deepEqual(out.introduced, ['n@1'])
    assert.equal(out.next, 'round')
  })
})

describe('deps.mjs commit', () => {
  it('commits the records and deps.md, not the logs, and nothing when nothing changed', async () => {
    const { change } = setup({ names: ['pkg-a'] })
    write(join(change, 'adf/changes/add-x/deps/scan-r2.json'), '{}\n')
    write(join(change, 'adf/changes/add-x/deps/logs/r2-scan.log'), 'log\n')
    write(join(change, 'adf/changes/add-x/deps.md'), '# deps\n')
    const out = await run(['commit', '--change', 'add-x', '--root', change])
    assert.equal(out.ok, true)
    assert.equal(git(change, 'rev-parse', 'HEAD'), out.commit)
    assert.equal(git(change, 'log', '-1', '--format=%s'), 'docs(adf): record the dependency audit of add-x')
    assert.deepEqual(git(change, 'show', 'HEAD', '--name-only', '--format=').split('\n').sort(), ['adf/changes/add-x/deps.md', 'adf/changes/add-x/deps/scan-r2.json'])
    assert.equal(git(change, 'status', '--porcelain'), '')
    assert.deepEqual(await run(['commit', '--change', 'add-x', '--root', change]), { ok: true, commit: null })
  })
})

describe('deps.mjs apply, yarn Plug\'n\'Play files', () => {
  it('commits .pnp.cjs and the .yarn/cache files that the update changed', async () => {
    const { change } = setup({ manager: 'yarn', names: ['pkg-a'] })
    commitIn(change, '.pnp.cjs', 'pnp0\n', 'pnp')
    commitIn(change, '.yarn/cache/pkg-a-1.0.0.zip', 'zip0\n', 'cache')
    const { runner } = stub({ manager: 'yarn' })
    const yarn = (command, opts) => {
      if (command.startsWith('yarn add')) {
        writeFileSync(join(opts.cwd, '.pnp.cjs'), 'pnp1\n')
        writeFileSync(join(opts.cwd, '.yarn/cache/pkg-a-1.0.1.zip'), 'zip1\n')
      }
      return runner(command, opts)
    }
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner: yarn })
    assert.deepEqual(out.good, ['pkg-a@1.0.0'])
    const files = git(change, 'show', 'HEAD', '--name-only', '--format=').split('\n')
    assert.ok(files.includes('.pnp.cjs'))
    assert.ok(files.includes('.yarn/cache/pkg-a-1.0.1.zip'))
    assert.equal(git(change, 'status', '--porcelain'), '')
  })
})

describe('deps.mjs apply, pnpm workspaces', () => {
  // pnpm 8.15.8 refuses `pnpm add` at a workspace root without -w (ERR_PNPM_ADDING_TO_ROOT), and
  // refuses -w outside a workspace (--workspace-root may only be used inside a workspace).
  it('a direct bump at a pnpm workspace root runs `pnpm add -w`', async () => {
    const { change } = setup({ manager: 'pnpm', names: ['pkg-a'] })
    writeFileSync(join(change, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n')
    const { runner, calls } = stub({ manager: 'pnpm' })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, ['pkg-a@1.0.0'])
    assert.ok(calls.includes('pnpm add -w pkg-a@1.0.1'))
  })

  it('a direct bump of a single pnpm package runs `pnpm add` with no -w', async () => {
    const { change } = setup({ manager: 'pnpm', names: ['pkg-a'] })
    const { runner, calls } = stub({ manager: 'pnpm' })
    await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.ok(calls.includes('pnpm add pkg-a@1.0.1'))
  })
})

describe('deps.mjs apply, proof of closure (Ru2)', () => {
  it('an override that leaves the lock as it was is bad, lock unchanged, and the tree is restored', async () => {
    const { change } = setup({ names: ['qs'], entries: [entry('qs', { kind: 'override', target: '1.0.4', direct: false })] })
    const head = git(change, 'rev-parse', 'HEAD')
    const { runner } = stub({ stays: ['qs'] })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.equal(out.ok, true)
    assert.deepEqual(out.good, [])
    assert.deepEqual(out.bad, [{ key: 'qs@1.0.0', why: 'lock unchanged' }])
    assert.equal(out.commit, null)
    assert.equal(git(change, 'rev-parse', 'HEAD'), head)
    assert.equal(git(change, 'status', '--porcelain', '--', 'package.json', 'package-lock.json'), '')
    const saved = JSON.parse(readFileSync(join(change, 'adf/changes/add-x/deps/apply-r1.json'), 'utf8'))
    assert.deepEqual(saved.bad, [{ key: 'qs@1.0.0', why: 'lock unchanged' }])
  })

  it('a refresh below the target is bad; the closed entries are committed', async () => {
    const list = [entry('pkg-a'), entry('qs', { kind: 'refresh', target: '1.0.4', direct: false })]
    const { change } = setup({ names: ['pkg-a', 'qs'], entries: list })
    const { runner } = stub({ refreshTo: { qs: '1.0.2' } })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, ['pkg-a@1.0.0'])
    assert.deepEqual(out.bad, [{ key: 'qs@1.0.0', why: 'lock unchanged' }])
    assert.equal(git(change, 'rev-parse', 'HEAD'), out.commit)
    // The refresh's lock change is not committed: only the closed bump is.
    assert.equal(git(change, 'show', 'HEAD:package-lock.json'), lockText('npm', { 'pkg-a': '1.0.1', qs: '1.0.0' }).trim())
    assert.equal(git(change, 'status', '--porcelain', '--', 'package.json', 'package-lock.json'), '')
  })

  it('an override that did not close next to a closed bump leaves no change in the commit', async () => {
    const list = [entry('pkg-a'), entry('qs', { kind: 'override', target: '1.0.4', direct: false })]
    const { change } = setup({ names: ['pkg-a', 'qs'], entries: list })
    const { runner, calls } = stub({ stays: ['qs'] })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, ['pkg-a@1.0.0'])
    assert.deepEqual(out.bad, [{ key: 'qs@1.0.0', why: 'lock unchanged' }])
    const saved = JSON.parse(git(change, 'show', 'HEAD:package.json'))
    assert.equal(saved.overrides, undefined)
    assert.equal(saved.dependencies['pkg-a'], '^1.0.1')
    assert.equal(git(change, 'show', 'HEAD:package-lock.json'), lockText('npm', { 'pkg-a': '1.0.1', qs: '1.0.0' }).trim())
    // The batch runs again with the closed entry alone, after a clean install of the start.
    assert.deepEqual(calls.filter((c) => c === 'npm install pkg-a@1.0.1').length, 2)
    assert.ok(calls.includes('npm ci'))
    assert.equal(git(change, 'status', '--porcelain', '--', 'package.json', 'package-lock.json'), '')
  })
})

describe('deps.mjs apply, range style (Ru4)', () => {
  it('an exact pin stays exact at the target, a caret stays caret, a tilde stays tilde', async () => {
    const pkg = `${JSON.stringify({ name: 'h', dependencies: { 'pkg-a': '1.0.0', 'pkg-b': '^1.0.0' }, devDependencies: { 'pkg-c': '~1.0.0' } }, null, 2)}\n`
    const { change } = setup({ names: ['pkg-a', 'pkg-b', 'pkg-c'], pkg })
    const { runner, calls } = stub()
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, ['pkg-a@1.0.0', 'pkg-b@1.0.0', 'pkg-c@1.0.0'])
    assert.deepEqual(calls.slice(0, 3), ['npm install --save-exact pkg-a@1.0.1', 'npm install pkg-b@1.0.1', 'npm install --save-prefix=~ pkg-c@1.0.1'])
    const saved = JSON.parse(git(change, 'show', 'HEAD:package.json'))
    assert.deepEqual([saved.dependencies, saved.devDependencies], [{ 'pkg-a': '1.0.1', 'pkg-b': '^1.0.1' }, { 'pkg-c': '~1.0.1' }])
  })
})

describe('deps.mjs apply, another range (finding 8)', () => {
  // npm 10.9.8 and pnpm 8.15.8 (real runs): after `npm install name@target` the range goes back
  // into package.json, and `npm install` keeps the target in the lock under that range.
  it('a range the target satisfies stays as it is, and the lock gets the target', async () => {
    const pkg = `${JSON.stringify({ name: 'h', dependencies: { 'pkg-a': '>=1.0.0', 'pkg-b': '<1.0.1' } }, null, 2)}\n`
    const { change } = setup({ names: ['pkg-a', 'pkg-b'], pkg })
    const { runner, calls } = stub()
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, ['pkg-a@1.0.0', 'pkg-b@1.0.0'])
    assert.deepEqual(calls.slice(0, 3), ['npm install pkg-a@1.0.1', 'npm install', 'npm install pkg-b@1.0.1'])
    const saved = JSON.parse(git(change, 'show', 'HEAD:package.json'))
    assert.deepEqual(saved.dependencies, { 'pkg-a': '>=1.0.0', 'pkg-b': '^1.0.1' })
  })
})

describe('deps.mjs apply, parent bump (Ru3)', () => {
  it('bumps each root ancestor to its planned target in its range style, and closes the site', async () => {
    const pkg = `${JSON.stringify({ name: 'h', dependencies: { mkdirp: '0.5.1' } }, null, 2)}\n`
    const lock = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { mkdirp: '0.5.1' } }, 'node_modules/mkdirp': { version: '0.5.1', dependencies: { minimist: '0.0.8' } }, 'node_modules/minimist': { version: '0.0.8' } } })
    const parent = entry('minimist', { key: 'minimist@0.0.8', keys: ['minimist@0.0.8'], version: '0.0.8', target: '0.2.4', kind: 'parent', direct: false, parents: [{ package: 'mkdirp', version: '0.5.1', target: '0.5.6' }] })
    const { change } = setup({ names: ['minimist'], entries: [parent], pkg, lockText: lock })
    // mkdirp 0.5.6 depends on minimist ^1.2.6 (npm view).
    const after = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { mkdirp: '0.5.6' } }, 'node_modules/mkdirp': { version: '0.5.6', dependencies: { minimist: '^1.2.6' } }, 'node_modules/minimist': { version: '1.2.8' } } })
    const calls = []
    const runner = (command, { cwd }) => {
      calls.push(command)
      if (command === 'npm install --save-exact mkdirp@0.5.6') {
        writeFileSync(join(cwd, 'package.json'), `${JSON.stringify({ name: 'h', dependencies: { mkdirp: '0.5.6' } }, null, 2)}\n`)
        writeFileSync(join(cwd, 'package-lock.json'), after)
      }
      return { status: 0, stdout: '', stderr: '' }
    }
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, ['minimist@0.0.8'])
    assert.equal(calls[0], 'npm install --save-exact mkdirp@0.5.6')
    assert.match(out.steps[0].log, /r1-update-1\.log$/)
  })
})

describe('deps.mjs apply, a parent entry with no parents (finding 5)', () => {
  it('refuses before any step, with no TypeError', async () => {
    const bad = entry('qs', { kind: 'parent', direct: false })
    const { change } = setup({ names: ['qs'], entries: [bad] })
    const { runner, calls } = stub()
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /qs@1\.0\.0: a parent entry names no parents/)
    assert.deepEqual(calls, [])
  })
})

describe('deps.mjs apply, the override guard per entry (Ru14)', () => {
  it('an override that an earlier entry made ambiguous is bad and restored in the bisect, with no throw', async () => {
    // pkg-a's update brings a second qs copy that the root depends on: no override key can then
    // move qs 1.0.0 alone.
    const list = [entry('pkg-a'), entry('qs', { kind: 'override', target: '1.0.4', direct: false })]
    const { change } = setup({ names: ['pkg-a', 'qs'], entries: list })
    const ambiguous = JSON.stringify({ lockfileVersion: 3, packages: { '': { dependencies: { 'pkg-a': '^1.0.1', qs: '^1.0.0' } }, 'node_modules/pkg-a': { version: '1.0.1', dependencies: { qs: '^2.0.0' } }, 'node_modules/pkg-a/node_modules/qs': { version: '2.0.0' }, 'node_modules/qs': { version: '1.0.0' } } })
    const { runner } = stub()
    const wrapped = (command, opts) => {
      const out = runner(command, opts)
      if (command === 'npm install pkg-a@1.0.1') writeFileSync(join(opts.cwd, 'package-lock.json'), ambiguous)
      return out
    }
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner: wrapped })
    assert.equal(out.ok, true, out.refusal)
    assert.deepEqual(out.good, ['pkg-a@1.0.0'])
    assert.equal(out.bad.length, 1)
    assert.equal(out.bad[0].key, 'qs@1.0.0')
    assert.match(out.bad[0].log, /r1-bisect-\d+-guard-1\.log$/)
    assert.match(readFileSync(join(change, out.bad[0].log), 'utf8'), /no override key moves qs 1\.0\.0 alone/)
    assert.equal(JSON.parse(git(change, 'show', 'HEAD:package.json')).overrides, undefined)
    assert.equal(git(change, 'status', '--porcelain', '--', 'package.json', 'package-lock.json'), '')
  })
})
