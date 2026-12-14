// Covers plan.mjs: planFindings and the deps.mjs plan command.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { planFindings } from '../lib/deps/plan.mjs'

const fixedIn = (fixed) => [{ id: 'GHSA-x', ranges: [{ type: 'SEMVER', events: [{ introduced: '0' }, { fixed }] }] }]
const finding = (over = {}) => ({
  key: 'lodash@4.17.0', package: 'lodash', version: '4.17.0', ids: ['GHSA-x'], class: 'runtime-high', gate: true,
  affected: fixedIn('4.17.21'), ...over
})
const scanOf = (...findings) => ({ round: 1, findings })
const pkg = { dependencies: { lodash: '^4.17.0' } }

describe('planFindings', () => {
  it('a direct same-major fix is a bump', () => {
    const [e] = planFindings(scanOf(finding()), { pkg })
    assert.deepEqual(e, { key: 'lodash@4.17.0', package: 'lodash', version: '4.17.0', target: '4.17.21', kind: 'bump', direct: true, keys: ['lodash@4.17.0'], class: 'runtime-high', gate: true })
  })

  it('a transitive fix is refresh first and override in the next round', () => {
    const f = finding({ package: 'qs', key: 'qs@6.0.0', version: '6.0.0', affected: fixedIn('6.0.4') })
    const first = planFindings(scanOf(f), { pkg })
    assert.equal(first[0].kind, 'refresh')
    assert.equal(first[0].direct, false)
    const second = planFindings(scanOf(f), { pkg, previous: { round: 1, entries: first } })
    assert.equal(second[0].kind, 'override')
  })

  it('a higher major is major and goes to the residual', () => {
    const [e] = planFindings(scanOf(finding({ affected: fixedIn('5.0.0') })), { pkg })
    assert.equal(e.kind, 'major')
  })

  it('no fixed version is none', () => {
    const [e] = planFindings(scanOf(finding({ affected: [{ id: 'GHSA-x', ranges: [] }] })), { pkg })
    assert.equal(e.kind, 'none')
    assert.equal(e.target, null)
  })

  it('a version or target that is not semver is none and does not throw', () => {
    const [a] = planFindings(scanOf(finding({ version: 'abc' })), { pkg })
    assert.equal(a.kind, 'none')
    const [b] = planFindings(scanOf(finding({ affected: fixedIn('latest') })), { pkg })
    assert.equal(b.kind, 'none')
  })

  it('hold caps the major', () => {
    const f = finding({ package: 'minimist', key: 'minimist@1.0.0', version: '1.0.0', affected: fixedIn('2.0.0') })
    const [e] = planFindings(scanOf(f), { pkg, hold: [{ package: 'minimist', maxMajor: 1, reason: 'API break' }] })
    assert.equal(e.kind, 'major')
    assert.equal(e.held, 'API break')
  })

  it('an excluded finding is not planned', () => {
    const rule = { kind: 'exclude', reason: 'r', until: '2027-01-01' }
    assert.deepEqual(planFindings(scanOf(finding({ rule })), { pkg }), [])
  })

  it('two advisories of one package plan the higher target', () => {
    const a = finding()
    const b = finding({ key: 'lodash@4.17.0#2', ids: ['GHSA-y'], affected: fixedIn('4.17.30') })
    const entries = planFindings(scanOf(a, b), { pkg })
    assert.equal(entries.length, 1)
    assert.equal(entries[0].target, '4.17.30')
  })

  it('a dev Medium with a patch fix is planned, with no patch fix it is not', () => {
    const dev = { gate: false, class: 'dev' }
    assert.equal(planFindings(scanOf(finding({ ...dev })), { pkg }).length, 1)
    assert.deepEqual(planFindings(scanOf(finding({ ...dev, affected: fixedIn('5.0.0') })), { pkg }), [])
    assert.deepEqual(planFindings(scanOf(finding({ ...dev, affected: [{ id: 'x', ranges: [] }] })), { pkg }), [])
  })
})

describe('planFindings install sites', () => {
  it('two versions of one package give two entries with their own targets and kinds', () => {
    const a = finding({ package: 'pkg', key: 'pkg@1.2.0', version: '1.2.0', affected: fixedIn('1.2.5') })
    const b = finding({ package: 'pkg', key: 'pkg@0.9.0', version: '0.9.0', affected: fixedIn('0.9.5') })
    const entries = planFindings(scanOf(a, b), { pkg })
    assert.deepEqual(entries.map((e) => [e.key, e.target, e.kind]), [['pkg@1.2.0', '1.2.5', 'refresh'], ['pkg@0.9.0', '0.9.5', 'refresh']])
  })

  it('two advisory findings of one site give one entry with both keys and the worst class', () => {
    const a = finding({ key: 'z-key', class: 'runtime-low', gate: false })
    const b = finding({ key: 'a-key', class: 'kev', gate: true, affected: fixedIn('4.17.30') })
    const entries = planFindings(scanOf(a, b), { pkg })
    assert.equal(entries.length, 1)
    assert.deepEqual(entries[0].keys, ['a-key', 'z-key'])
    assert.equal(entries[0].key, 'lodash@4.17.0')
    assert.equal(entries[0].class, 'kev')
    assert.equal(entries[0].gate, true)
  })

  it('the site key is the same whichever finding comes first', () => {
    const a = finding({ key: 'k1' })
    const b = finding({ key: 'k2', class: 'dev', gate: false })
    assert.deepEqual(planFindings(scanOf(a, b), { pkg }), planFindings(scanOf(b, a), { pkg }))
  })

  it('a site that was refresh in round 1 and override in round 2 stays override in round 3', () => {
    const f = finding({ package: 'qs', key: 'qs@6.0.0', version: '6.0.0', affected: fixedIn('6.0.4') })
    const r1 = planFindings(scanOf(f), { pkg })
    const r2 = planFindings(scanOf(f), { pkg, previous: { entries: r1 } })
    const r3 = planFindings(scanOf(f), { pkg, previous: { entries: r2 } })
    assert.deepEqual([r1[0].kind, r2[0].kind, r3[0].kind], ['refresh', 'override', 'override'])
  })
})

describe('deps.mjs plan', () => {
  const setup = () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'adf-plan-')))
    writeFileSync(join(root, 'package.json'), JSON.stringify(pkg))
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

  it('refuses without a scan record', async () => {
    const out = await run(['plan', '--change', 'c', '--round', '1', '--root', setup()])
    assert.equal(out.ok, false)
    assert.match(out.refusal, /scan-r1\.json/)
  })
})
