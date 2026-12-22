// Covers apply.mjs and converge.mjs through the deps.mjs commands.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { bisect } from '../lib/deps/apply.mjs'
import { BERRY_LOCK, commitIn, git, host } from './git-host.mjs'

const write = (path, text) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, text))
const NAMES = ['pkg-a', 'pkg-b', 'pkg-c', 'pkg-d']
const pkgOf = (names) => JSON.stringify({ name: 'h', dependencies: Object.fromEntries(names.map((n) => [n, '^1.0.0'])) }, null, 2) + '\n'
const entry = (name, over = {}) => ({
  key: `${name}@1.0.0`, keys: [`${name}@1.0.0`], package: name, version: '1.0.0', target: '1.0.1', kind: 'bump', direct: true, class: 'runtime-high', gate: true, ...over
})
const finding = (name) => ({ key: `${name}@1.0.0`, ids: [`GHSA-${name}`], gate: true })

function setup({ manager = 'npm', names = NAMES, settings = {}, entries } = {}) {
  const h = host()
  const lock = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' }[manager]
  commitIn(h.change, 'package.json', pkgOf(names), 'pkg')
  commitIn(h.change, lock, 'lock0\n', 'lock')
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

// Simulates the manager: a set command edits package.json and the lock file; the suite fails
// while a package of `failing` is at its new version.
function stub({ failing = [], buildFails = false } = {}) {
  const calls = []
  const runner = (command, { cwd }) => {
    calls.push(command)
    const pkgPath = join(cwd, 'package.json')
    const set = /^(?:npm install|pnpm add(?: -w)?|yarn add) (\S+)@\^(\S+)$/.exec(command)
    if (set) {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
      pkg.dependencies[set[1]] = `^${set[2]}`
      writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
      const lock = join(cwd, 'package-lock.json')
      if (existsSync(lock)) writeFileSync(lock, `${readFileSync(lock, 'utf8')}${set[1]}\n`)
    }
    if (command === 'npm run build') return { status: buildFails ? 1 : 0, stdout: '', stderr: buildFails ? 'build broke\n' : '' }
    if (command === 'npm test') {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
      const broken = failing.filter((n) => pkg.dependencies[n] === '^1.0.1')
      return { status: broken.length > 0 ? 1 : 0, stdout: broken.length > 0 ? `FAIL ${broken}\n` : 'ok\n', stderr: '' }
    }
    return { status: 0, stdout: '', stderr: '' }
  }
  return { calls, runner }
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
    assert.equal(readFileSync(join(change, lock), 'utf8'), 'lock0\n')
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
      const { runner, calls } = stub()
      const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
      assert.deepEqual(out.good, ['qs@1.0.0'])
      let node = JSON.parse(git(change, 'show', 'HEAD:package.json'))
      for (const part of path) node = node[part]
      assert.deepEqual(node, manager === 'yarn' ? { qs: '6.0.4' } : { 'qs@1.0.0': '6.0.4' })
      const install = { npm: 'npm install', pnpm: 'pnpm install', yarn: 'yarn install' }[manager]
      assert.ok(calls.includes(install))
    })
  }
})

describe('deps.mjs apply, two sites of one package', () => {
  it('two npm overrides of one package keep both keys', async () => {
    const two = [entry('qs', { kind: 'override', target: '1.0.4', direct: false }), entry('qs', { key: 'qs@2.0.0', keys: ['qs@2.0.0'], version: '2.0.0', kind: 'override', target: '2.0.1', direct: false })]
    const { change } = setup({ names: ['qs'], entries: two })
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner: stub().runner })
    assert.deepEqual(out.good, ['qs@1.0.0', 'qs@2.0.0'])
    assert.deepEqual(JSON.parse(git(change, 'show', 'HEAD:package.json')).overrides, { 'qs@1.0.0': '1.0.4', 'qs@2.0.0': '2.0.1' })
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
    assert.deepEqual(out, { ok: true, next: 'round', open: ['b@1'], closed: ['a@1'], introduced: [] })
  })

  it('writes the decision to converge-r<n>.json', async () => {
    const change = records({ before: ['a@1', 'b@1'], after: ['b@1'] })
    await go(change)
    const saved = JSON.parse(readFileSync(join(change, 'adf/changes/add-x/deps/converge-r1.json'), 'utf8'))
    assert.deepEqual(saved, { round: 1, next: 'round', open: ['b@1'], closed: ['a@1'], introduced: [] })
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

  it('the round limit wins over an open refresh entry', async () => {
    const change = host().change
    const deps = join(change, 'adf/changes/add-x/deps')
    const refresh = { key: 't', keys: ['t@1'], kind: 'refresh' }
    write(join(deps, 'scan-r3.json'), JSON.stringify(scanOf(3, 't@1')))
    write(join(deps, 'scan-r4.json'), JSON.stringify(scanOf(4, 't@1')))
    write(join(deps, 'plan-r3.json'), JSON.stringify({ round: 3, entries: [refresh], loop: [refresh], residual: [] }))
    assert.equal((await go(change, 3)).next, 'residual')
  })

  it('round 3 of 3 goes to the residual', async () => {
    const change = host().change
    const deps = join(change, 'adf/changes/add-x/deps')
    write(join(deps, 'scan-r3.json'), JSON.stringify(scanOf(3, 'a@1', 'b@1')))
    write(join(deps, 'scan-r4.json'), JSON.stringify(scanOf(4, 'b@1')))
    assert.equal((await go(change, 3)).next, 'residual')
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
    const { runner } = stub()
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
    const { runner, calls } = stub()
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.deepEqual(out.good, ['pkg-a@1.0.0'])
    assert.ok(calls.includes('pnpm add -w pkg-a@^1.0.1'))
  })

  it('a direct bump of a single pnpm package runs `pnpm add` with no -w', async () => {
    const { change } = setup({ manager: 'pnpm', names: ['pkg-a'] })
    const { runner, calls } = stub()
    await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.ok(calls.includes('pnpm add pkg-a@^1.0.1'))
  })
})

describe('deps.mjs apply, a yarn resolution that would move a copy that is not vulnerable', () => {
  it('refuses an override of a package that yarn.lock holds in two versions, and changes nothing', async () => {
    const { change } = setup({ manager: 'yarn', names: ['qs'], entries: [entry('qs', { version: '6.0.0', key: 'qs@6.0.0', keys: ['qs@6.0.0'], kind: 'override', target: '6.0.4', direct: false })] })
    commitIn(change, 'yarn.lock', BERRY_LOCK, 'lock2')
    const pkgBefore = readFileSync(join(change, 'package.json'), 'utf8')
    const { runner, calls } = stub()
    const out = await run(['apply', '--change', 'add-x', '--round', '1', '--root', change], { runner })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /qs@6\.0\.0: yarn\.lock holds 2 versions of qs/)
    assert.equal(readFileSync(join(change, 'package.json'), 'utf8'), pkgBefore)
    assert.deepEqual(calls, [])
  })
})
