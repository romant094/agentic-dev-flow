// Covers plan.mjs: planFindings and the deps.mjs plan command.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { readSchema, validateJson } from '../lib/json-schema.mjs'
import { parseLock } from '../lib/deps/lock.mjs'
import { affectedBy, installedTop, OSV_PAGES, OSV_QUERY_URL, osvFetcher, osvRequest, planFindings, safeVersion } from '../lib/deps/plan.mjs'
import { NPM_LOCK, YARN_LOCK } from './deps-locks.mjs'

const fixedIn = (fixed) => [{ id: 'GHSA-x', ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed }] }] }]
const finding = (over = {}) => ({
  key: 'lodash@4.17.0', package: 'lodash', version: '4.17.0', ids: ['GHSA-x'], class: 'runtime-high', gate: true,
  affected: fixedIn('4.17.21'), ...over
})
const scanOf = (...findings) => ({ round: 1, findings })
const pkg = { dependencies: { lodash: '^4.17.0' } }
// The lock file installs lodash 4.17.0 at the top level.
const top = new Map([['lodash', '4.17.0']])
// The OSV answer for lodash, trimmed from a real query (2026-12-22), and its published versions.
const LODASH_OSV = readFileSync(join(import.meta.dirname, 'fixtures', 'deps', 'osv-query-lodash.json'), 'utf8')
const LODASH_VERSIONS = '["4.17.15","4.17.19","4.17.20","4.17.21","4.17.23","4.18.0","4.18.1"]'
// A runner for the plan's registry calls: `answers` maps a command to its stdout; any other
// command answers an empty list (no versions).
const stubRunner = (answers = {}, calls = []) => (command) => {
  calls.push(command)
  return { status: 0, stdout: answers[command] ?? '[]', stderr: '' }
}
// A fetcher for the plan's OSV queries: `pages` maps a package name to its answer texts, one per
// page, the page token being the page's index; any other package answers no advisory. `requests`
// gets each URL and request body.
const osvStub = (pages = {}, requests = []) => async (url, init) => {
  const body = JSON.parse(init.body)
  requests.push({ url, method: init.method, body })
  const texts = pages[body.package.name] ?? ['{}']
  return { ok: true, status: 200, text: async () => texts[Number(body.page_token ?? 0)] }
}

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

describe('planFindings, override keys (Ru1)', () => {
  const qs = (version, fixed) => finding({ package: 'qs', key: `qs@${version}`, version, affected: fixedIn(fixed) })
  const previous = (...versions) => ({ entries: versions.map((v) => ({ key: `qs@${v}`, kind: 'refresh' })) })
  const mm = finding({ package: 'minimist', key: 'minimist@1.2.8', version: '1.2.8', affected: fixedIn('1.2.9') })
  const mmPrev = { entries: [{ key: 'minimist@1.2.8', kind: 'refresh' }] }

  it('two installed versions: a yarn override takes the lock descriptor and is not parked', () => {
    const lock = parseLock('yarn', YARN_LOCK)
    const entries = planFindings(scanOf(mm), { pkg, manager: 'yarn', previous: mmPrev, lock })
    assert.deepEqual(entries.map((e) => [e.key, e.kind, e.why]), [['minimist@1.2.8', 'override', undefined]])
  })

  it('two installed versions: an npm override takes the parent key and is not parked', () => {
    const entries = planFindings(scanOf(mm), { pkg, previous: mmPrev, lock: parseLock('npm', NPM_LOCK) })
    assert.deepEqual(entries.map((e) => [e.kind, e.why]), [['override', undefined]])
  })

  it('no key moves the copy alone: the override is ambiguous and goes to the residual', () => {
    // The root and rc both resolve the top-level copy 1.2.8; mkdirp keeps its own 0.0.8.
    const rootToo = JSON.parse(NPM_LOCK)
    rootToo.packages[''].dependencies.minimist = '^1.2.0'
    rootToo.packages['node_modules/minimist'] = { version: '1.2.8' }
    delete rootToo.packages['node_modules/rc/node_modules/minimist']
    rootToo.packages['node_modules/mkdirp/node_modules/minimist'] = { version: '0.0.8' }
    const entries = planFindings(scanOf(mm), { pkg, previous: mmPrev, lock: parseLock('npm', JSON.stringify(rootToo)) })
    assert.deepEqual(entries.map((e) => [e.kind, e.why]), [['override', 'override-ambiguous']])
  })

  it('one installed version is never ambiguous', () => {
    assert.equal(planFindings(scanOf(qs('6.0.0', '6.0.4')), { pkg, manager: 'yarn', previous: previous('6.0.0') })[0].why, undefined)
  })
})

describe('planFindings, parent bump (Ru3)', () => {
  const mm = (fixed) => finding({ package: 'minimist', key: 'minimist@1.2.0', version: '1.2.0', affected: fixedIn(fixed) })
  const mkdirp = [{ package: 'mkdirp', version: '0.5.1', target: '0.5.6' }]
  const prev = (...kinds) => ({ entries: kinds.map((kind) => ({ key: 'minimist@1.2.0', kind })) })

  it('a transitive in-range fix goes refresh, then parent, then override', () => {
    const parentsOf = () => mkdirp
    const r1 = planFindings(scanOf(mm('1.2.6')), { pkg, parentsOf })
    const r2 = planFindings(scanOf(mm('1.2.6')), { pkg, parentsOf, previous: prev('refresh') })
    const r3 = planFindings(scanOf(mm('1.2.6')), { pkg, parentsOf, previous: prev('refresh', 'parent') })
    assert.deepEqual([r1[0].kind, r2[0].kind, r3[0].kind], ['refresh', 'parent', 'override'])
    assert.deepEqual(r2[0].parents, mkdirp)
  })

  it('a transitive fix in a higher major goes parent first, then major', () => {
    const parentsOf = () => mkdirp
    const [first] = planFindings(scanOf(mm('2.0.0')), { pkg, parentsOf })
    assert.deepEqual([first.kind, first.target, first.direct, first.parents], ['parent', '2.0.0', false, mkdirp])
    assert.equal(planFindings(scanOf(mm('2.0.0')), { pkg, parentsOf, previous: prev('parent') })[0].kind, 'major')
  })

  it('no ancestor with a newer version in its major skips the parent kind', () => {
    assert.equal(planFindings(scanOf(mm('1.2.6')), { pkg, previous: prev('refresh') })[0].kind, 'override')
    assert.equal(planFindings(scanOf(mm('2.0.0')), { pkg })[0].kind, 'major')
  })

  it('a direct site and a held major never take the parent kind', () => {
    const parentsOf = () => mkdirp
    assert.equal(planFindings(scanOf(finding()), { pkg, top, parentsOf })[0].kind, 'bump')
    const held = planFindings(scanOf(mm('2.0.0')), { pkg, parentsOf, hold: [{ package: 'minimist', maxMajor: 1, reason: 'r' }] })
    assert.equal(held[0].kind, 'major')
  })

  it('a failed registry check is recorded in the entry, and the next round tries parent again before override (finding 2)', () => {
    const offline = () => ({ parents: [], failed: 'npm view mkdirp versions --json: exit 1, log adf/changes/c/deps/logs/r2-versions-mkdirp.log' })
    const [e] = planFindings(scanOf(mm('1.2.6')), { pkg, parentsOf: offline, previous: prev('refresh') })
    assert.deepEqual([e.kind, e.parentCheck, e.parentCheckReason], ['override', 'failed', 'npm view mkdirp versions --json: exit 1, log adf/changes/c/deps/logs/r2-versions-mkdirp.log'])
    const retry = { entries: [{ key: 'minimist@1.2.0', kind: 'refresh' }, { key: 'minimist@1.2.0', kind: 'override', parentCheck: 'failed' }] }
    const [next] = planFindings(scanOf(mm('1.2.6')), { pkg, parentsOf: () => mkdirp, previous: retry })
    assert.deepEqual([next.kind, next.parents, next.parentCheck], ['parent', mkdirp, undefined])
    const [major] = planFindings(scanOf(mm('2.0.0')), { pkg, parentsOf: offline })
    assert.deepEqual([major.kind, major.parentCheck], ['major', 'failed'])
  })

  it('an update whose lock did not change parks the same kind again as lock-unchanged', () => {
    const f = finding({ package: 'qs', key: 'qs@6.0.0', version: '6.0.0', affected: fixedIn('6.0.4') })
    const previous = { entries: [{ key: 'qs@6.0.0', kind: 'override' }] }
    const [e] = planFindings(scanOf(f), { pkg, previous, unchanged: new Map([['qs@6.0.0', 'override']]) })
    assert.deepEqual([e.kind, e.why], ['override', 'lock-unchanged'])
  })
})

describe('the safe target (N1)', () => {
  const vulns = JSON.parse(LODASH_OSV).vulns
  const versions = JSON.parse(LODASH_VERSIONS)

  it('the lowest published version at or above the lowest fix that no known advisory holds', () => {
    assert.equal(affectedBy(vulns, 'lodash', '4.18.0'), true)
    assert.equal(affectedBy(vulns, 'lodash', '4.18.1'), false)
    assert.deepEqual(safeVersion('lodash', '4.18.0', { versions, vulns }), { target: '4.18.1', failed: null, unsafeBy: ['GHSA-f23m-r3pf-42rh'] })
    // Every lodash release below 4.18.1 is inside some advisory; with only GHSA-f23m, 4.17.21 is safe.
    assert.equal(safeVersion('lodash', '4.17.10', { versions, vulns }).target, '4.18.1')
    assert.deepEqual(safeVersion('lodash', '4.17.21', { versions, vulns: vulns.filter((v) => v.id === 'GHSA-f23m-r3pf-42rh') }), { target: '4.17.21', failed: null, unsafeBy: [] })
    assert.deepEqual(safeVersion('lodash', '4.18.0', { versions: [...versions, '4.18.2-rc.1'], vulns }), { target: '4.18.1', failed: null, unsafeBy: ['GHSA-f23m-r3pf-42rh'] })
    const none = safeVersion('lodash', '4.18.0', { versions: ['4.18.0'], vulns })
    // No safe version is no failed query: the check says `unsafe`, and no round asks again.
    assert.deepEqual(none, { target: '4.18.0', failed: 'no published version of lodash from 4.18.0 up is outside every known advisory', unsafeBy: [], check: 'unsafe' })
    const [e] = planFindings(scanOf(finding({ affected: fixedIn('4.17.21') })), { pkg, top, safeTarget: () => none })
    assert.deepEqual([e.target, e.targetCheck], ['4.18.0', 'unsafe'])
    assert.equal(affectedBy([{ ...vulns[0], withdrawn: '2026-01-01T00:00:00Z' }], 'lodash', '4.17.0'), false)
    assert.equal(affectedBy(vulns, 'other', '4.18.0'), false)
  })

  it('the plan raises the target to the safe version and keeps the lowest fix with its evidence (F7); a safe version in a higher major makes it major', () => {
    const f = finding({ key: 'lodash@4.17.15#A', version: '4.17.15', affected: [...fixedIn('4.17.21'), { id: 'GHSA-y', ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed: '4.18.0' }] }] }] })
    const [e] = planFindings(scanOf(f), { pkg, top: new Map([['lodash', '4.17.15']]), safeTarget: () => ({ target: '4.18.1', failed: null, unsafeBy: ['GHSA-f23m-r3pf-42rh'] }) })
    assert.deepEqual([e.kind, e.target, e.lowestFix, e.unsafeBy, e.targetCheck], ['bump', '4.18.1', { version: '4.18.0', advisory: 'GHSA-y' }, ['GHSA-f23m-r3pf-42rh'], undefined])
    const schema = readSchema(join(import.meta.dirname, '..', '..', 'schema', 'deps', 'plan.schema.json'))
    assert.deepEqual(validateJson(schema, { round: 1, entries: [e], loop: [e], residual: [] }), [])
    const [same] = planFindings(scanOf(f), { pkg, top: new Map([['lodash', '4.17.15']]), safeTarget: (name, lowest) => ({ target: lowest, failed: null }) })
    assert.equal('lowestFix' in same, false)
    const [major] = planFindings(scanOf(f), { pkg, top: new Map([['lodash', '4.17.15']]), safeTarget: () => ({ target: '5.0.1', failed: null }) })
    assert.deepEqual([major.kind, major.target], ['major', '5.0.1'])
  })

  it('a failed check keeps the lowest fix and records why', () => {
    const f = finding({ affected: fixedIn('4.17.21') })
    const [e] = planFindings(scanOf(f), { pkg, top, safeTarget: (name, lowest) => ({ target: lowest, failed: 'the OSV query for lodash: exit 6' }) })
    assert.deepEqual([e.kind, e.target, e.targetCheck, e.targetCheckReason], ['bump', '4.17.21', 'failed', 'the OSV query for lodash: exit 6'])
  })

  it('the OSV query is one POST of the package and its ecosystem, and a next page sends its token', () => {
    assert.equal(OSV_QUERY_URL, 'https://api.osv.dev/v1/query')
    assert.deepEqual(osvRequest("it's"), { package: { name: "it's", ecosystem: 'npm' } })
    assert.deepEqual(osvRequest('lodash', 't2'), { package: { name: 'lodash', ecosystem: 'npm' }, page_token: 't2' })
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
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner: stubRunner(), fetcher: osvStub() })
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
    const out = await run(['plan', '--change', 'c', '--round', '2', '--root', root], { runner: stubRunner(), fetcher: osvStub() })
    assert.equal(out.ok, true)
    assert.deepEqual(out.loop, [])
    assert.equal(out.residual.length, 1)
    assert.equal(out.residual[0].broke, 'adf/changes/c/deps/logs/r1-tests.log')
  })

  it('a transitive site with an older root ancestor plans a parent bump to the newest version in its major', async () => {
    const root = setup()
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { mkdirp: '0.5.1', rc: '1.2.8' } }))
    writeFileSync(join(root, 'package-lock.json'), NPM_LOCK)
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    mkdirSync(dir, { recursive: true })
    const mm = finding({ package: 'minimist', key: 'minimist@0.0.8#G', version: '0.0.8', affected: fixedIn('0.2.4') })
    writeFileSync(join(dir, 'scan-r1.json'), JSON.stringify({ round: 1, manager: 'npm', findings: [mm] }))
    const calls = []
    const runner = stubRunner({ 'npm view mkdirp versions --json': '["0.5.0","0.5.1","0.5.6","1.0.0-beta","1.0.4"]', 'npm view minimist versions --json': '["0.0.8","0.2.4","1.2.8"]' }, calls)
    const requests = []
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner, fetcher: osvStub({}, requests) })
    assert.equal(out.ok, true, out.refusal)
    assert.deepEqual(calls, ['npm view minimist versions --json', 'npm view mkdirp versions --json'])
    assert.deepEqual(requests.map((r) => r.body.package.name), ['minimist'])
    assert.deepEqual(out.loop.map((e) => [e.key, e.kind, e.target, e.parents]), [['minimist@0.0.8', 'parent', '0.2.4', [{ package: 'mkdirp', version: '0.5.1', target: '0.5.6' }]]])
  })

  it('a direct bump goes to the lowest safe version, from the registry and OSV, each asked once and logged (N1)', async () => {
    const root = setup()
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { lodash: '4.17.15' } }))
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/lodash': { version: '4.17.15' } } }))
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    mkdirSync(dir, { recursive: true })
    const a = finding({ key: 'lodash@4.17.15#A', version: '4.17.15', affected: fixedIn('4.17.21') })
    const b = finding({ key: 'lodash@4.17.15#B', version: '4.17.15', affected: fixedIn('4.18.0') })
    writeFileSync(join(dir, 'scan-r1.json'), JSON.stringify({ round: 1, manager: 'npm', findings: [a, b] }))
    const calls = []
    const requests = []
    const runner = stubRunner({ 'npm view lodash versions --json': LODASH_VERSIONS }, calls)
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner, fetcher: osvStub({ lodash: [LODASH_OSV] }, requests) })
    assert.equal(out.ok, true, out.refusal)
    assert.deepEqual(calls, ['npm view lodash versions --json'])
    assert.deepEqual(requests, [{ url: OSV_QUERY_URL, method: 'POST', body: { package: { name: 'lodash', ecosystem: 'npm' } } }])
    assert.deepEqual(out.loop.map((e) => [e.key, e.kind, e.target, e.lowestFix, e.unsafeBy]), [['lodash@4.17.15', 'bump', '4.18.1', { version: '4.18.0', advisory: 'GHSA-x' }, ['GHSA-f23m-r3pf-42rh']]])
    // The log holds the request and the answer, like a step's output.
    const log = readFileSync(join(dir, 'logs', 'r1-osv-lodash.log'), 'utf8')
    assert.equal(log, `POST ${OSV_QUERY_URL}\n{"package":{"name":"lodash","ecosystem":"npm"}}\nHTTP 200\n${LODASH_OSV}\n`)
    // OSV down or slow: the target stays the lowest fix, and the entry says why.
    const down = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner, fetcher: async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }) } })
    assert.deepEqual([down.entries[0].target, down.entries[0].targetCheck, down.entries[0].targetCheckReason], ['4.18.0', 'failed', 'the OSV query for lodash (https://api.osv.dev/v1/query): TimeoutError: The operation was aborted due to timeout, log adf/changes/c/deps/logs/r1-osv-lodash.log'])
    const refused = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner, fetcher: async () => ({ ok: false, status: 503, text: async () => 'busy' }) })
    assert.deepEqual([refused.entries[0].target, refused.entries[0].targetCheckReason], ['4.18.0', 'the OSV query for lodash (https://api.osv.dev/v1/query): HTTP 503, log adf/changes/c/deps/logs/r1-osv-lodash.log'])
  })

  it('the default OSV fetcher stops the request after 30 s (wave 3b)', async () => {
    const limits = []
    const seen = []
    const { fetch: realFetch } = globalThis
    const realTimeout = AbortSignal.timeout
    AbortSignal.timeout = (ms) => (limits.push(ms), realTimeout.call(AbortSignal, ms))
    globalThis.fetch = async (url, init) => (seen.push([url, init.method, init.signal instanceof AbortSignal]), { ok: true, status: 200, text: async () => '{}' })
    try {
      await osvFetcher(OSV_QUERY_URL, { method: 'POST', body: '{}' })
    } finally {
      globalThis.fetch = realFetch
      AbortSignal.timeout = realTimeout
    }
    assert.deepEqual(limits, [30000])
    assert.deepEqual(seen, [[OSV_QUERY_URL, 'POST', true]])
  })

  it('the plan follows the OSV pages, and more than OSV_PAGES pages is a recorded failure (F8)', async () => {
    const root = setup()
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { lodash: '4.17.15' } }))
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/lodash': { version: '4.17.15' } } }))
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'scan-r1.json'), JSON.stringify({ round: 1, manager: 'npm', findings: [finding({ key: 'lodash@4.17.15#A', version: '4.17.15', affected: fixedIn('4.18.0') })] }))
    const runner = stubRunner({ 'npm view lodash versions --json': LODASH_VERSIONS })
    // Page 1 holds no advisory and points at page 2, which holds them all.
    const requests = []
    const paged = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner, fetcher: osvStub({ lodash: ['{"vulns":[],"next_page_token":"1"}', LODASH_OSV] }, requests) })
    assert.deepEqual(requests.map((r) => r.body.page_token), [undefined, '1'])
    assert.deepEqual([paged.entries[0].target, paged.entries[0].targetCheck], ['4.18.1', undefined])
    // Every page points at the next: the plan stops after OSV_PAGES requests.
    const endless = Array.from({ length: OSV_PAGES + 1 }, (_, i) => `{"vulns":[],"next_page_token":"${i + 1}"}`)
    const asked = []
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner, fetcher: osvStub({ lodash: endless }, asked) })
    assert.equal(asked.length, OSV_PAGES)
    assert.deepEqual([out.entries[0].target, out.entries[0].targetCheck, out.entries[0].targetCheckReason], ['4.18.0', 'failed', `OSV gave more than ${OSV_PAGES} pages for lodash, log adf/changes/c/deps/logs/r1-osv-lodash.log`])
  })

  it('a registry call that times out is a recorded failure (F2)', async () => {
    const root = setup()
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { mkdirp: '0.5.1', rc: '1.2.8' } }))
    writeFileSync(join(root, 'package-lock.json'), NPM_LOCK)
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    mkdirSync(dir, { recursive: true })
    const mm = finding({ package: 'minimist', key: 'minimist@0.0.8#G', version: '0.0.8', affected: fixedIn('0.2.4') })
    writeFileSync(join(dir, 'scan-r1.json'), JSON.stringify({ round: 1, manager: 'npm', findings: [mm] }))
    const limits = []
    const runner = (command, options) => {
      limits.push(options.timeout)
      return { status: null, signal: 'SIGTERM', stdout: '', stderr: '', error: Object.assign(new Error('spawnSync /bin/sh ETIMEDOUT'), { code: 'ETIMEDOUT' }) }
    }
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner, fetcher: osvStub() })
    assert.deepEqual([...new Set(limits)], [30000])
    const [e] = out.entries
    assert.deepEqual([e.targetCheck, e.targetCheckReason], ['failed', 'npm view minimist versions --json: timed out after 30 s, log adf/changes/c/deps/logs/r1-versions-minimist.log'])
    assert.deepEqual([e.parentCheck, e.parentCheckReason], ['failed', 'npm view mkdirp versions --json: timed out after 30 s, log adf/changes/c/deps/logs/r1-versions-mkdirp.log'])
  })

  it('offline, the plan records the failed registry check in the entry and its log (finding 2)', async () => {
    const root = setup()
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { mkdirp: '0.5.1', rc: '1.2.8' } }))
    writeFileSync(join(root, 'package-lock.json'), NPM_LOCK)
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    mkdirSync(dir, { recursive: true })
    const mm = finding({ package: 'minimist', key: 'minimist@0.0.8#G', version: '0.0.8', affected: fixedIn('0.2.4') })
    writeFileSync(join(dir, 'scan-r1.json'), JSON.stringify({ round: 1, manager: 'npm', findings: [mm] }))
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner: () => ({ status: 1, stdout: '', stderr: 'ENOTFOUND registry.npmjs.org' }), fetcher: osvStub() })
    assert.equal(out.ok, true, out.refusal)
    const [e] = out.entries
    assert.deepEqual([e.kind, e.parentCheck], ['major', 'failed'])
    assert.equal(e.parentCheckReason, 'npm view mkdirp versions --json: exit 1, log adf/changes/c/deps/logs/r1-versions-mkdirp.log')
  })

  it('an override whose lock did not change goes to the residual as lock-unchanged; a refresh goes on', async () => {
    const root = setup()
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    mkdirSync(dir, { recursive: true })
    const site = (name) => finding({ package: name, key: `${name}@1.0.0#G`, version: '1.0.0', affected: fixedIn('1.0.4') })
    writeFileSync(join(dir, 'scan-r2.json'), JSON.stringify({ round: 2, manager: 'npm', findings: [site('qs'), site('ms')] }))
    const e = (name, kind) => ({ key: `${name}@1.0.0`, keys: [`${name}@1.0.0#G`], package: name, version: '1.0.0', target: '1.0.4', kind, direct: false, class: 'runtime-high', gate: true })
    writeFileSync(join(dir, 'plan-r1.json'), JSON.stringify({ round: 1, entries: [e('qs', 'override'), e('ms', 'refresh')], loop: [e('qs', 'override'), e('ms', 'refresh')], residual: [] }))
    writeFileSync(join(dir, 'apply-r1.json'), JSON.stringify({ round: 1, steps: [], good: [], bad: [{ key: 'qs@1.0.0', why: 'lock unchanged' }, { key: 'ms@1.0.0', why: 'lock unchanged' }], commit: null }))
    const out = await run(['plan', '--change', 'c', '--round', '2', '--root', root], { runner: () => ({ status: 1, stdout: '', stderr: 'offline' }), fetcher: osvStub() })
    assert.equal(out.ok, true, out.refusal)
    assert.deepEqual(out.residual.map((x) => [x.key, x.kind, x.why, x.broke]), [['qs@1.0.0', 'override', 'lock-unchanged', undefined]])
    assert.deepEqual(out.loop.map((x) => [x.key, x.kind]), [['ms@1.0.0', 'override']])
  })

  // Ru13 (R3): only the root manifest makes a dependency direct. A dependency that only a
  // workspace member declares is transitive: refresh, then parent, then override; never a bump or
  // a major. The lock is the one npm 10.9.8 wrote for such a workspace.
  it('a dependency that only a workspace member declares is planned as transitive', async () => {
    const root = setup()
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'root', private: true, workspaces: ['packages/a'] }))
    mkdirSync(join(root, 'packages', 'a'), { recursive: true })
    writeFileSync(join(root, 'packages', 'a', 'package.json'), JSON.stringify({ name: 'a', version: '1.0.0', dependencies: { 'kind-of': '6.0.0' } }))
    writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
      name: 'root',
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'root', workspaces: ['packages/a'] },
        'node_modules/a': { resolved: 'packages/a', link: true },
        'node_modules/kind-of': { version: '6.0.0' },
        'packages/a': { version: '1.0.0', dependencies: { 'kind-of': '6.0.0' } }
      }
    }))
    const dir = join(root, 'adf', 'changes', 'c', 'deps')
    mkdirSync(dir, { recursive: true })
    const site = finding({ package: 'kind-of', key: 'kind-of@6.0.0#G', version: '6.0.0', affected: fixedIn('6.0.3') })
    for (const round of [1, 2]) writeFileSync(join(dir, `scan-r${round}.json`), JSON.stringify({ round, manager: 'npm', findings: [site] }))
    const calls = []
    const runner = stubRunner({}, calls)
    const r1 = await run(['plan', '--change', 'c', '--round', '1', '--root', root], { runner, fetcher: osvStub() })
    assert.deepEqual(r1.entries.map((e) => [e.key, e.kind, e.direct]), [['kind-of@6.0.0', 'refresh', false]])
    writeFileSync(join(dir, 'apply-r1.json'), JSON.stringify({ round: 1, steps: [], good: [], bad: [{ key: 'kind-of@6.0.0', why: 'lock unchanged' }], commit: null }))
    const r2 = await run(['plan', '--change', 'c', '--round', '2', '--root', root], { runner, fetcher: osvStub() })
    assert.deepEqual(r2.entries.map((e) => [e.key, e.kind, e.direct]), [['kind-of@6.0.0', 'override', false]])
    // The workspace member is no package of the registry: no parent bump asks for it.
    assert.deepEqual(calls.filter((c) => /npm view a /.test(c)), [])
  })

  it('the plan schema needs a non-empty parents list for kind parent (finding 5)', () => {
    const schema = readSchema(join(import.meta.dirname, '..', '..', 'schema', 'deps', 'plan.schema.json'))
    const e = { key: 'm@1.0.0', keys: ['m@1.0.0'], package: 'm', version: '1.0.0', target: '2.0.0', kind: 'parent', direct: false, class: 'runtime-high', gate: true }
    const record = (entry) => ({ round: 1, entries: [entry], loop: [entry], residual: [] })
    assert.notDeepEqual(validateJson(schema, record(e)), [])
    assert.notDeepEqual(validateJson(schema, record({ ...e, parents: [] })), [])
    assert.deepEqual(validateJson(schema, record({ ...e, parents: [{ package: 'p', version: '1.0.0', target: '1.0.1' }] })), [])
  })

  it('refuses without a scan record', async () => {
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', setup()])
    assert.equal(out.ok, false)
    assert.match(out.refusal, /scan-r1\.json/)
  })
})
