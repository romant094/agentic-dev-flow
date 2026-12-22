// Covers plan.mjs: planFindings and the deps.mjs plan command.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { installedTop, installedVersions, planFindings } from '../lib/deps/plan.mjs'
import { BERRY_LOCK } from './git-host.mjs'

const fixedIn = (fixed) => [{ id: 'GHSA-x', ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed }] }] }]
const finding = (over = {}) => ({
  key: 'lodash@4.17.0', package: 'lodash', version: '4.17.0', ids: ['GHSA-x'], class: 'runtime-high', gate: true,
  affected: fixedIn('4.17.21'), ...over
})
const scanOf = (...findings) => ({ round: 1, findings })
const pkg = { dependencies: { lodash: '^4.17.0' } }
// The lock file installs lodash 4.17.0 at the top level.
const top = new Map([['lodash', '4.17.0']])

describe('planFindings', () => {
  it('a direct same-major fix is a bump', () => {
    const [e] = planFindings(scanOf(finding()), { pkg, top })
    assert.deepEqual(e, { key: 'lodash@4.17.0', package: 'lodash', version: '4.17.0', target: '4.17.21', kind: 'bump', direct: true, keys: ['lodash@4.17.0'], class: 'runtime-high', gate: true })
  })

  it('a transitive fix is refresh first and override in the next round', () => {
    const f = finding({ package: 'qs', key: 'qs@6.0.0', version: '6.0.0', affected: fixedIn('6.0.4') })
    const first = planFindings(scanOf(f), { pkg, top })
    assert.equal(first[0].kind, 'refresh')
    assert.equal(first[0].direct, false)
    const second = planFindings(scanOf(f), { pkg, top, previous: { round: 1, entries: first } })
    assert.equal(second[0].kind, 'override')
  })

  it('a higher major is major and goes to the residual', () => {
    const [e] = planFindings(scanOf(finding({ affected: fixedIn('5.0.0') })), { pkg, top })
    assert.equal(e.kind, 'major')
  })

  it('no fixed version is none', () => {
    const [e] = planFindings(scanOf(finding({ affected: [{ id: 'GHSA-x', ranges: [] }] })), { pkg, top })
    assert.equal(e.kind, 'none')
    assert.equal(e.target, null)
  })

  it('a version or target that is not semver is none and does not throw', () => {
    const [a] = planFindings(scanOf(finding({ version: 'abc' })), { pkg, top })
    assert.equal(a.kind, 'none')
    const [b] = planFindings(scanOf(finding({ affected: fixedIn('latest') })), { pkg, top })
    assert.equal(b.kind, 'none')
  })

  it('hold caps the major', () => {
    const f = finding({ package: 'minimist', key: 'minimist@1.0.0', version: '1.0.0', affected: fixedIn('2.0.0') })
    const [e] = planFindings(scanOf(f), { pkg, top, hold: [{ package: 'minimist', maxMajor: 1, reason: 'API break' }] })
    assert.equal(e.kind, 'major')
    assert.equal(e.held, 'API break')
  })

  it('an excluded finding is not planned', () => {
    const rule = { kind: 'exclude', reason: 'r', until: '2027-01-01' }
    assert.deepEqual(planFindings(scanOf(finding({ rule })), { pkg, top }), [])
  })

  it('two advisories of one package plan the higher target', () => {
    const a = finding()
    const b = finding({ key: 'lodash@4.17.0#2', ids: ['GHSA-y'], affected: fixedIn('4.17.30') })
    const entries = planFindings(scanOf(a, b), { pkg, top })
    assert.equal(entries.length, 1)
    assert.equal(entries[0].target, '4.17.30')
  })

  it('a dev Medium with a patch fix is planned, with no patch fix it is not', () => {
    const dev = { gate: false, class: 'dev' }
    assert.equal(planFindings(scanOf(finding({ ...dev })), { pkg, top }).length, 1)
    assert.deepEqual(planFindings(scanOf(finding({ ...dev, affected: fixedIn('5.0.0') })), { pkg, top }), [])
    assert.deepEqual(planFindings(scanOf(finding({ ...dev, affected: [{ id: 'x', ranges: [] }] })), { pkg, top }), [])
  })
})

describe('planFindings, direct and transitive (I5)', () => {
  it('a nested old copy of a root dependency is not a bump', () => {
    const [e] = planFindings(scanOf(finding()), { pkg, top: new Map([['lodash', '4.17.21']]) })
    assert.deepEqual([e.kind, e.direct], ['refresh', false])
  })

  it('yarn: a root dependency with one installed version is direct, with two it is not', () => {
    assert.equal(planFindings(scanOf(finding()), { pkg, manager: 'yarn' })[0].kind, 'bump')
    const two = planFindings(scanOf(finding(), finding({ key: 'lodash@3.0.0', version: '3.0.0', affected: fixedIn('3.0.1') })), { pkg, manager: 'yarn' })
    assert.deepEqual(two.map((e) => [e.key, e.direct]), [['lodash@4.17.0', false], ['lodash@3.0.0', false]])
  })
})

describe('installedTop', () => {
  const dir = (files) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'adf-top-')))
    for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text)
    return root
  }

  it('npm reads the top-level node_modules entries of package-lock.json', () => {
    const lock = { lockfileVersion: 3, packages: { '': {}, 'node_modules/lodash': { version: '4.17.21' }, 'node_modules/x/node_modules/lodash': { version: '4.17.0' }, 'node_modules/@s/p': { version: '1.0.0' } } }
    assert.deepEqual([...installedTop(dir({ 'package-lock.json': JSON.stringify(lock) }), 'npm')], [['lodash', '4.17.21'], ['@s/p', '1.0.0']])
  })

  it('pnpm reads the versions of the root importer, with the peer suffix cut', () => {
    const yaml = [
      "lockfileVersion: '9.0'",
      '',
      'importers:',
      '',
      '  .:',
      '    dependencies:',
      '      lodash:',
      '        specifier: ^4.17.0',
      '        version: 4.17.21',
      "      '@s/p':",
      '        specifier: ^1.0.0',
      '        version: 1.0.0(react@18.0.0)',
      '    devDependencies:',
      '      minimist:',
      '        specifier: ^1.2.0',
      '        version: 1.2.6',
      '',
      '  packages/w:',
      '    dependencies:',
      '      lodash:',
      '        specifier: ^4.17.0',
      '        version: 4.17.0',
      '',
      'packages:',
      '',
      '  lodash@4.17.0:',
      '    resolution: {integrity: x}',
      ''
    ].join('\n')
    assert.deepEqual([...installedTop(dir({ 'pnpm-lock.yaml': yaml }), 'pnpm')], [['lodash', '4.17.21'], ['@s/p', '1.0.0'], ['minimist', '1.2.6']])
  })

  it('pnpm reads a single-project lock file with no importers', () => {
    const yaml = ["lockfileVersion: '6.0'", '', 'dependencies:', '  lodash:', '    specifier: ^4.17.0', '    version: 4.17.21', '', 'packages:', ''].join('\n')
    assert.deepEqual([...installedTop(dir({ 'pnpm-lock.yaml': yaml }), 'pnpm')], [['lodash', '4.17.21']])
  })

  it('pnpm reads a lockfile v5 version, with the `_` peer suffix cut', () => {
    const yaml = [
      'lockfileVersion: 5.4',
      '',
      'importers:',
      '',
      '  .:',
      '    specifiers:',
      '      lodash: ^4.17.0',
      '      react-dom: ^18.0.0',
      '      other: ^1.0.0',
      '    dependencies:',
      '      lodash: 4.17.21',
      '      react-dom: 18.0.0_react@18.0.0',
      '      other: 1.2.3_react-dom@18.0.0+react@18.0.0',
      '',
      'packages:',
      '',
      '  /lodash/4.17.21:',
      '    resolution: {integrity: x}',
      ''
    ].join('\n')
    assert.deepEqual([...installedTop(dir({ 'pnpm-lock.yaml': yaml }), 'pnpm')], [['lodash', '4.17.21'], ['react-dom', '18.0.0'], ['other', '1.2.3']])
    const single = ['lockfileVersion: 5.3', '', 'specifiers:', '  react-dom: ^18.0.0', '', 'dependencies:', '  react-dom: 18.0.0_react@18.0.0', ''].join('\n')
    assert.deepEqual([...installedTop(dir({ 'pnpm-lock.yaml': single }), 'pnpm')], [['react-dom', '18.0.0']])
  })

  it('yarn has no top-level listing', () => {
    assert.equal(installedTop(dir({ 'yarn.lock': '' }), 'yarn'), null)
  })
})

describe('planFindings, yarn overrides (I6)', () => {
  const qs = (version, fixed) => finding({ package: 'qs', key: `qs@${version}`, version, affected: fixedIn(fixed) })
  const previous = (...versions) => ({ entries: versions.map((v) => ({ key: `qs@${v}`, kind: 'refresh' })) })

  it('two installed versions of one package make a yarn override ambiguous', () => {
    const entries = planFindings(scanOf(qs('6.0.0', '6.0.4'), qs('5.0.0', '5.0.2')), { pkg, manager: 'yarn', previous: previous('6.0.0', '5.0.0') })
    assert.deepEqual(entries.map((e) => [e.key, e.kind, e.why]), [['qs@6.0.0', 'override', 'override-ambiguous'], ['qs@5.0.0', 'override', 'override-ambiguous']])
  })

  it('one installed version makes a plain yarn override, and npm is never ambiguous', () => {
    assert.equal(planFindings(scanOf(qs('6.0.0', '6.0.4')), { pkg, manager: 'yarn', previous: previous('6.0.0') })[0].why, undefined)
    const npm = planFindings(scanOf(qs('6.0.0', '6.0.4'), qs('5.0.0', '5.0.2')), { pkg, previous: previous('6.0.0', '5.0.0') })
    assert.deepEqual(npm.map((e) => e.why), [undefined, undefined])
  })
})

describe('installedVersions', () => {
  it('yarn lists every version of a package that the lock file holds', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'adf-iv-')))
    writeFileSync(join(root, 'yarn.lock'), BERRY_LOCK)
    const got = installedVersions(root, 'yarn')
    assert.deepEqual([...got.get('qs')].sort(), ['5.2.0', '6.0.0'])
    assert.deepEqual([...got.get('resolve')], ['1.22.0'])
    assert.ok(got.has('@s/a'))
  })

  it('npm and pnpm have no such listing', () => {
    assert.equal(installedVersions('/nowhere', 'npm'), null)
    assert.equal(installedVersions('/nowhere', 'pnpm'), null)
  })
})

describe('planFindings, a yarn resolution and a copy that is not vulnerable', () => {
  it('a second installed version that no finding names still makes the override ambiguous', () => {
    const qs = finding({ package: 'qs', key: 'qs@6.0.0', version: '6.0.0', affected: fixedIn('6.0.4') })
    const previous = { entries: [{ key: 'qs@6.0.0', kind: 'refresh' }] }
    const installed = new Map([['qs', new Set(['6.0.0', '5.2.0'])]])
    assert.equal(planFindings(scanOf(qs), { pkg, manager: 'yarn', previous, installed })[0].why, 'override-ambiguous')
    assert.equal(planFindings(scanOf(qs), { pkg, manager: 'yarn', previous, installed: new Map([['qs', new Set(['6.0.0'])]]) })[0].why, undefined)
  })
})

describe('planFindings install sites', () => {
  it('two versions of one package give two entries with their own targets and kinds', () => {
    const a = finding({ package: 'pkg', key: 'pkg@1.2.0', version: '1.2.0', affected: fixedIn('1.2.5') })
    const b = finding({ package: 'pkg', key: 'pkg@0.9.0', version: '0.9.0', affected: fixedIn('0.9.5') })
    const entries = planFindings(scanOf(a, b), { pkg, top })
    assert.deepEqual(entries.map((e) => [e.key, e.target, e.kind]), [['pkg@1.2.0', '1.2.5', 'refresh'], ['pkg@0.9.0', '0.9.5', 'refresh']])
  })

  it('two advisory findings of one site give one entry with both keys and the worst class', () => {
    const a = finding({ key: 'z-key', class: 'runtime-low', gate: false })
    const b = finding({ key: 'a-key', class: 'kev', gate: true, affected: fixedIn('4.17.30') })
    const entries = planFindings(scanOf(a, b), { pkg, top })
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0].keys, ['a-key', 'z-key'])
    assert.equal(entries[0].key, 'lodash@4.17.0')
    assert.equal(entries[0].class, 'kev')
    assert.equal(entries[0].gate, true)
  })

  it('the site key is the same whichever finding comes first', () => {
    const a = finding({ key: 'k1' })
    const b = finding({ key: 'k2', class: 'dev', gate: false })
    assert.deepEqual(planFindings(scanOf(a, b), { pkg, top }), planFindings(scanOf(b, a), { pkg, top }))
  })

  it('a site that was refresh in round 1 and override in round 2 stays override in round 3', () => {
    const f = finding({ package: 'qs', key: 'qs@6.0.0', version: '6.0.0', affected: fixedIn('6.0.4') })
    const r1 = planFindings(scanOf(f), { pkg, top })
    const r2 = planFindings(scanOf(f), { pkg, top, previous: { entries: r1 } })
    const r3 = planFindings(scanOf(f), { pkg, top, previous: { entries: r2 } })
    assert.deepEqual([r1[0].kind, r2[0].kind, r3[0].kind], ['refresh', 'override', 'override'])
  })
})

describe('deps.mjs plan', () => {
  const setup = () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'adf-plan-')))
    writeFileSync(join(root, 'package.json'), JSON.stringify(pkg))
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/lodash': { version: '4.17.0' } } }))
    return root
  }
  const scanRecord = (round) => ({ round, findings: [finding()] })
  const writeScan = (root, round) => {
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `scan-r${round}.json`), JSON.stringify(scanRecord(round)))
  }

  it('writes plan-r<n>.json with the loop and the residual', async () => {
    const root = setup()
    writeScan(root, 1)
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', root])
    assert.equal(out.ok, true)
    assert.equal(out.loop.length, 1)
    assert.deepEqual(out.residual, [])
    const written = JSON.parse(readFileSync(join(root, 'adf', 'changes', 'c', 'deps', 'plan-r1.json'), 'utf8'))
    assert.equal(written.entries[0].kind, 'bump')
  })

  it('an entry that broke an earlier apply goes to the residual with its log', async () => {
    const root = setup()
    writeScan(root, 1)
    writeScan(root, 2)
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    writeFileSync(join(dir, 'apply-r1.json'), JSON.stringify({ round: 1, steps: [], good: [], bad: [{ key: 'lodash@4.17.0', log: 'adf/changes/c/deps/logs/r1-tests.log' }], commit: null }))
    const out = await run(['plan', '--change', 'c', '--round', '2', '--root', root])
    assert.equal(out.ok, true)
    assert.deepEqual(out.loop, [])
    assert.equal(out.residual.length, 1)
    assert.equal(out.residual[0].broke, 'adf/changes/c/deps/logs/r1-tests.log')
  })

  it('a yarn override that is ambiguous goes to the residual', async () => {
    const root = setup()
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    mkdirSync(dir, { recursive: true })
    const qs = (version, fixed) => finding({ package: 'qs', key: `qs@${version}#G`, version, affected: fixedIn(fixed) })
    writeFileSync(join(dir, 'scan-r2.json'), JSON.stringify({ round: 2, manager: 'yarn', findings: [qs('6.0.0', '6.0.4'), qs('5.0.0', '5.0.2')] }))
    const refresh = (v) => ({ key: `qs@${v}`, keys: [`qs@${v}#G`], package: 'qs', version: v, target: null, kind: 'refresh', direct: false, class: 'runtime-high', gate: true })
    writeFileSync(join(dir, 'plan-r1.json'), JSON.stringify({ round: 1, entries: [refresh('6.0.0'), refresh('5.0.0')], loop: [], residual: [] }))
    const out = await run(['plan', '--change', 'c', '--round', '2', '--root', root])
    assert.equal(out.ok, true, out.refusal)
    assert.deepEqual(out.loop, [])
    assert.deepEqual(out.residual.map((e) => [e.key, e.why]), [['qs@6.0.0', 'override-ambiguous'], ['qs@5.0.0', 'override-ambiguous']])
  })

  it('refuses without a scan record', async () => {
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', setup()])
    assert.equal(out.ok, false)
    assert.match(out.refusal, /scan-r1\.json/)
  })
})
