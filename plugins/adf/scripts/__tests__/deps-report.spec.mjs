// Covers lib/deps/report.mjs through the deps.mjs report command: the summary, the VEX and the debt.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { listRecords } from '../lib/ledger.mjs'
import { lockText } from './deps-locks.mjs'
import { commitIn, git, host } from './git-host.mjs'

const write = (path, value) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)))
const finding = (name, over = {}) => ({
  key: `${name}@1.0.0#GHSA-${name}`, package: name, version: '1.0.0', ids: [`GHSA-${name}`], cves: [`CVE-${name}`], class: 'runtime-high', gate: true, ...over
})
const scan = (round, findings, over = {}) => ({ round, manager: 'npm', enrichment: { kev: 'ok', epss: 'missing' }, notes: [], expired: [], stale: [], findings, ...over })
const DEPS_MD = '# add-x\n\n## Goal\n\nAudit the lock file.\n\n## Policy\n\n<!-- later -->\n\n## Summary\n\n<!-- later -->\n'
const TODAY = '2026-12-14'

function setup({ first, last, rulings = [], residual = [], extra = {}, lock = { fixed: '1.0.1' } }) {
  const h = host()
  if (lock !== null) write(join(h.change, 'package-lock.json'), lockText('npm', lock))
  const dir = join(h.change, 'adf/changes/add-x')
  write(join(dir, 'deps.md'), DEPS_MD)
  write(join(dir, 'deps/scan-r1.json'), scan(1, first))
  write(join(dir, 'deps/scan-r2.json'), scan(2, last, { stale: ['yarn.lock'], notes: ['scope: yarn reads every package as runtime'], expired: [{ kind: 'accept', key: 'GHSA-old', until: '2026-01-01' }] }))
  write(join(dir, 'deps/plan-r1.json'), { round: 1, entries: [{ key: 'fixed@1.0.0', keys: ['fixed@1.0.0#GHSA-fixed'], package: 'fixed', version: '1.0.0', target: '1.0.1', kind: 'bump' }] })
  write(join(dir, 'deps/apply-r1.json'), { good: ['fixed@1.0.0'], bad: [] })
  for (const [name, value] of Object.entries(extra)) write(join(dir, 'deps', name), value)
  if (rulings.length > 0) write(join(dir, 'deps/decisions.json'), { rulings })
  if (residual.length > 0) write(join(dir, 'deps/residual.json'), { items: residual })
  git(h.change, 'add', '.')
  git(h.change, 'commit', '-qm', 'records')
  return { ...h, dir }
}
const report = (h) => run(['report', '--change', 'add-x', '--root', h.change], { cwd: h.change, today: TODAY, env: { CLAUDE_CODE_SESSION_ID: 'sess-1' } })

describe('deps.mjs report', () => {
  it('report writes the summary, the VEX of a not_affected ruling and a due-dated debt per open Medium', async () => {
    const h = setup({
      first: [finding('fixed'), finding('na'), finding('med', { class: 'runtime-medium', gate: false }), finding('low', { class: 'runtime-low', gate: false }), finding('rule', { class: 'runtime-medium', gate: false, rule: { kind: 'accept' } }), finding('@s/pkg', { class: 'dev', gate: false })],
      last: [finding('na'), finding('med', { class: 'runtime-medium', gate: false }), finding('low', { class: 'runtime-low', gate: false }), finding('rule', { class: 'runtime-medium', gate: false, rule: { kind: 'accept' } }), finding('dbt')],
      rulings: [{ key: 'na@1.0.0', kind: 'not_affected', note: 'never called' }, { key: 'dbt@1.0.0', kind: 'debt', note: 'no fix yet' }],
      residual: [{ key: 'na@1.0.0', ids: ['GHSA-na'], justification: 'vulnerable_code_not_in_execute_path' }]
    })
    const out = await report(h)
    assert.equal(out.ok, true, out.refusal)
    assert.equal(out.gate, 'Gate: clean; 2 gate findings ruled debt or not_affected')
    const md = readFileSync(join(h.dir, 'deps.md'), 'utf8')
    assert.match(md, /## Goal\n\nAudit the lock file\./)
    assert.match(md, /## Policy\n\nIn KEV or a malicious package/)
    assert.match(md, /Runtime scope: dependencies\.\nPackage manager: npm\./)
    assert.match(md, /Gate: clean; 2 gate findings ruled debt or not_affected\n\nBefore \(round 1\): kev 0, malicious 0, runtime-high 2, runtime-medium 2, runtime-low 1, dev 1\./)
    assert.match(md, /After \(round 2\): kev 0, malicious 0, runtime-high 2, runtime-medium 2, runtime-low 1, dev 0\./)
    assert.match(md, /- fixed@1\.0\.0#GHSA-fixed: fixed 1\.0\.0 -> 1\.0\.1 \(bump\)/)
    assert.match(md, /- na@1\.0\.0: not_affected - never called/)
    assert.match(md, /Stale lock files: yarn\.lock\./)
    assert.match(md, /Enrichment: KEV ok, EPSS missing\./)
    assert.match(md, /- scope: yarn reads every package as runtime/)
    assert.match(md, /- accept GHSA-old \(until 2026-01-01\)/)
    const vex = JSON.parse(readFileSync(out.vex, 'utf8'))
    assert.deepEqual(vex, {
      '@context': 'https://openvex.dev/ns/v0.2.0',
      '@id': 'urn:adf:deps:add-x',
      author: 'adf',
      timestamp: '2026-12-14T00:00:00.000Z',
      version: 1,
      statements: [{ vulnerability: { name: 'CVE-na', aliases: ['GHSA-na'] }, products: [{ '@id': 'pkg:npm/na@1.0.0' }], status: 'not_affected', justification: 'vulnerable_code_not_in_execute_path' }]
    })
    const debts = listRecords(h.change, 'add-x').filter((r) => r.kind === 'debt')
    assert.deepEqual(debts.map((d) => d.what), [
      'dbt@1.0.0 GHSA-dbt (due 2027-01-13)',
      'med@1.0.0 GHSA-med (due 2027-03-14)',
      'low@1.0.0 GHSA-low (due 2027-06-12)'
    ])
    assert.equal(debts[0].reason, 'runtime-high: no fix yet')
    assert.match(debts[1].reason, /^runtime-medium: /)
    assert.deepEqual(out.debts.length, 3)
  })

  it('names every site whose update broke, gate or not, with what broke', async () => {
    const dev = finding('devp', { class: 'dev', gate: false })
    const h = setup({
      first: [finding('fixed'), dev, finding('later')],
      last: [dev],
      extra: {
        'plan-r2.json': { round: 2, entries: [{ key: 'devp@1.0.0', keys: [dev.key], package: 'devp', version: '1.0.0', target: '1.2.0', kind: 'bump' }] },
        'apply-r2.json': { good: [], bad: [{ key: 'devp@1.0.0', log: 'adf/changes/add-x/deps/logs/r2-bisect-1-tests.log' }, { key: 'later@1.0.0', log: 'adf/changes/add-x/deps/logs/r2-build.log' }] },
        'apply-rulings-1.json': { good: [], bad: [{ key: 'devp@1.0.0', log: 'adf/changes/add-x/deps/logs/rulings-apply-tests.log' }] }
      }
    })
    const out = await report(h)
    assert.equal(out.ok, true, out.refusal)
    const md = readFileSync(join(h.dir, 'deps.md'), 'utf8')
    assert.match(md, /Broken updates:\n- devp@1\.0\.0 \(update to 1\.2\.0\): the tests broke, log adf\/changes\/add-x\/deps\/logs\/r2-bisect-1-tests\.log; still open\n- later@1\.0\.0: the build broke, log adf\/changes\/add-x\/deps\/logs\/r2-build\.log; closed by a later step\n\nRulings:/)
    assert.match(out.summary, /Broken updates:/)
  })

  it('names an update that left the lock as it was (Ru2)', async () => {
    const dev = finding('devp', { class: 'dev', gate: false })
    const h = setup({ first: [dev], last: [dev], extra: { 'apply-r1.json': { good: [], bad: [{ key: 'devp@1.0.0', why: 'lock unchanged' }] } } })
    const out = await report(h)
    assert.equal(out.ok, true, out.refusal)
    assert.match(out.summary, /- devp@1\.0\.0: lock unchanged; still open/)
  })

  it('reads every apply --rulings run: a ruling that broke in run 1 and closed in run 2 (Ru5, R2, P5)', async () => {
    const h = setup({
      first: [finding('fixed'), finding('jw'), finding('mm')],
      last: [finding('mm')],
      rulings: [{ key: 'jw@1.0.0', kind: 'major', note: 'go', run: 1 }, { key: 'mm@1.0.0', kind: 'debt', note: 'later', run: 1 }],
      extra: {
        'plan-r1.json': { round: 1, entries: [
          { key: 'fixed@1.0.0', keys: ['fixed@1.0.0#GHSA-fixed'], package: 'fixed', version: '1.0.0', target: '1.0.1', kind: 'bump' },
          { key: 'jw@1.0.0', keys: ['jw@1.0.0#GHSA-jw'], package: 'jw', version: '1.0.0', target: '2.0.0', kind: 'major' }
        ] },
        'apply-rulings-1.json': { rescanRound: 2, good: [], bad: [{ key: 'jw@1.0.0', log: 'adf/changes/add-x/deps/logs/rulings-apply-tests.log' }] },
        'apply-rulings-2.json': { rescanRound: 2, good: ['jw@1.0.0'], bad: [] }
      },
      lock: { fixed: '1.0.1', jw: '2.0.0' }
    })
    const out = await report(h)
    assert.equal(out.ok, true, out.refusal)
    assert.match(out.summary, /- jw@1\.0\.0#GHSA-jw: jw 1\.0\.0 -> 2\.0\.0 \(major\)/)
    assert.doesNotMatch(out.summary, /closed outside the plan/)
    assert.match(out.summary, /Broken updates:\n- jw@1\.0\.0 \(update to 2\.0\.0\): the tests broke, log adf\/changes\/add-x\/deps\/logs\/rulings-apply-tests\.log; closed by a later step/)
  })

  it('names the installed version from the lock, and the planned target when it differs (Ru7, P11)', async () => {
    const out = await report(setup({ first: [finding('fixed')], last: [], lock: { fixed: '1.0.2' } }))
    assert.equal(out.ok, true, out.refusal)
    assert.match(out.summary, /- fixed@1\.0\.0#GHSA-fixed: fixed 1\.0\.0 -> 1\.0\.2 \(bump; planned 1\.0\.1\)/)
    const none = await report(setup({ first: [finding('fixed')], last: [], lock: null }))
    assert.match(none.summary, /- fixed@1\.0\.0#GHSA-fixed: fixed 1\.0\.0 -> 1\.0\.1 \(bump; planned, no lock file read\)/)
  })

  it('refuses a fix ruling that no run carried out yet, and names apply --rulings (Ru6)', async () => {
    const h = setup({ first: [finding('mj')], last: [finding('mj')], rulings: [{ key: 'mj@1.0.0', kind: 'major', note: 'update', run: 0 }] })
    const out = await report(h)
    assert.equal(out.ok, false)
    assert.match(out.refusal, /mj@1\.0\.0 \(major\).*apply --rulings/)
  })

  it('one debt per site, at the worst class of its findings (Ru6, P10)', async () => {
    const med = (name) => finding(name, { key: `${name}@1.0.0#GHSA-${name}-m`, ids: [`GHSA-${name}-m`], class: 'runtime-medium', gate: false })
    const low = (name) => finding(name, { key: `${name}@1.0.0#GHSA-${name}-l`, ids: [`GHSA-${name}-l`], class: 'runtime-low', gate: false })
    const h = setup({ first: [finding('mm'), med('mm'), med('two'), low('two')], last: [finding('mm'), med('mm'), med('two'), low('two')], rulings: [{ key: 'mm@1.0.0', kind: 'debt', note: 'no fix' }] })
    const out = await report(h)
    assert.equal(out.ok, true, out.refusal)
    const debts = listRecords(h.change, 'add-x').filter((r) => r.kind === 'debt')
    assert.deepEqual(debts.map((d) => d.what), ['mm@1.0.0 GHSA-mm,GHSA-mm-m (due 2027-01-13)', 'two@1.0.0 GHSA-two-l,GHSA-two-m (due 2027-03-14)'])
    assert.match(debts[0].reason, /^runtime-high: no fix/)
  })

  it('a site closed by a code ruling or an introduced site is named with its fix (review 2)', async () => {
    const h = setup({
      first: [finding('fixed'), finding('pp'), finding('intro')],
      last: [],
      rulings: [{ key: 'pp@1.0.0', kind: 'patch', note: '', run: 0 }, { key: 'intro@1.0.0', kind: 'override', note: '', run: 0 }],
      extra: { 'apply-rulings-1.json': { rescanRound: 2, good: ['intro@1.0.0'], code: ['pp@1.0.0'], kinds: { 'intro@1.0.0': 'override', 'pp@1.0.0': 'patch' }, bad: [] } },
      lock: { fixed: '1.0.1', pp: '1.0.0', intro: '1.0.3' }
    })
    const out = await report(h)
    assert.equal(out.ok, true, out.refusal)
    assert.doesNotMatch(out.summary, /closed outside the plan/)
    assert.match(out.summary, /- pp@1\.0\.0#GHSA-pp: pp 1\.0\.0 -> still at 1\.0\.0 \(patch\)/)
    assert.match(out.summary, /- intro@1\.0\.0#GHSA-intro: intro 1\.0\.0 -> 1\.0\.3 \(override\)/)
  })

  it('a not_affected site gets no debt for the ids its VEX lists (review 5)', async () => {
    const med = finding('na', { key: 'na@1.0.0#GHSA-na-m', ids: ['GHSA-na-m'], class: 'runtime-medium', gate: false })
    const h = setup({ first: [finding('na'), med], last: [finding('na'), med], rulings: [{ key: 'na@1.0.0', kind: 'not_affected', note: 'never called' }] })
    const out = await report(h)
    assert.equal(out.ok, true, out.refusal)
    assert.ok(JSON.parse(readFileSync(out.vex, 'utf8')).statements[0].vulnerability.aliases.includes('GHSA-na-m'))
    assert.deepEqual(listRecords(h.change, 'add-x').filter((r) => r.kind === 'debt'), [])
  })

  it('a later, worse debt of a site supersedes the earlier entry: one open entry, the earliest due date (review 6)', async () => {
    const med = finding('mm', { key: 'mm@1.0.0#GHSA-mm-m', ids: ['GHSA-mm-m'], class: 'runtime-medium', gate: false })
    const h = setup({ first: [med], last: [med] })
    assert.equal((await report(h)).debts.length, 1)
    // A later rescan finds a gate finding at the site, and the developer rules it debt.
    write(join(h.dir, 'deps/scan-r3.json'), scan(3, [finding('mm'), med]))
    write(join(h.dir, 'deps/decisions.json'), { rulings: [{ key: 'mm@1.0.0', kind: 'debt', note: 'no fix', run: 0 }] })
    const again = await report(h)
    assert.equal(again.ok, true, again.refusal)
    const open = listRecords(h.change, 'add-x', { unresolvedOnly: true }).filter((r) => r.kind === 'debt')
    assert.deepEqual(open.map((d) => d.what), ['mm@1.0.0 GHSA-mm,GHSA-mm-m (due 2027-01-13)'])
    assert.match(open[0].reason, /^runtime-high: no fix/)
    // A third report adds nothing: the open entry is due as early as a new one.
    assert.deepEqual((await report(h)).debts, [])
  })

  it('a report with no broken update has no such section', async () => {
    const out = await report(setup({ first: [finding('fixed')], last: [] }))
    assert.doesNotMatch(out.summary, /Broken updates/)
  })

  it('report refuses an open gate finding with no ruling', async () => {
    const h = setup({ first: [finding('na')], last: [finding('na')], rulings: [{ key: 'other@1.0.0', kind: 'debt', note: 'x' }] })
    const out = await report(h)
    assert.equal(out.ok, false)
    assert.match(out.refusal, /gate findings with no ruling: na@1\.0\.0/)
    assert.equal(readFileSync(join(h.dir, 'deps.md'), 'utf8'), DEPS_MD)
  })

  it('a not_affected ruling with free text writes impact_statement, and with nothing refuses', async () => {
    const h = setup({ first: [finding('na')], last: [finding('na')], rulings: [{ key: 'na@1.0.0', kind: 'not_affected', note: 'never called' }], residual: [{ key: 'na@1.0.0', ids: ['GHSA-na'], justification: 'it is dead code' }] })
    const out = await report(h)
    const [st] = JSON.parse(readFileSync(out.vex, 'utf8')).statements
    assert.equal('justification' in st, false)
    assert.equal(st.impact_statement, 'never called')
    const none = setup({ first: [finding('na')], last: [finding('na')], rulings: [{ key: 'na@1.0.0', kind: 'not_affected', note: '' }] })
    const refused = await report(none)
    assert.equal(refused.ok, false)
    assert.match(refused.refusal, /na@1\.0\.0.*not_affected.*justification or a note/)
  })

  it('report refuses a ruled gate finding that a fix kind did not close', async () => {
    const h = setup({ first: [finding('mj')], last: [finding('mj')], rulings: [{ key: 'mj@1.0.0', kind: 'major', note: 'update', run: 0 }], extra: { 'apply-rulings-1.json': { rescanRound: 2, good: ['mj@1.0.0'], bad: [] } } })
    const out = await report(h)
    assert.equal(out.ok, false)
    assert.match(out.refusal, /mj@1\.0\.0.*major.*did not close/)
    assert.match(out.refusal, /deps\.mjs decide/)
  })

  it('a ruled debt is dated by the class of the finding', async () => {
    const h = setup({ first: [finding('m', { class: 'runtime-medium', gate: false })], last: [finding('m', { class: 'runtime-medium', gate: false })], rulings: [{ key: 'm@1.0.0', kind: 'debt', note: 'later' }] })
    const out = await report(h)
    assert.equal(listRecords(h.change, 'add-x').find((r) => r.kind === 'debt').what, 'm@1.0.0 GHSA-m (due 2027-03-14)')
    assert.equal(listRecords(h.change, 'add-x').find((r) => r.kind === 'debt').reason, 'runtime-medium: later')
    assert.equal(out.debts.length, 1)
  })

  it('a clean last scan reports Gate: clean and writes no VEX', async () => {
    const h = setup({ first: [finding('fixed')], last: [] })
    const out = await report(h)
    assert.equal(out.gate, 'Gate: clean')
    assert.equal(out.vex, null)
    assert.equal(existsSync(join(h.dir, 'deps/vex.json')), false)
    assert.deepEqual(out.debts, [])
  })

  it('a second report adds no second debt', async () => {
    const h = setup({ first: [finding('med', { class: 'runtime-medium', gate: false })], last: [finding('med', { class: 'runtime-medium', gate: false })] })
    assert.equal((await report(h)).debts.length, 1)
    const again = await run(['report', '--change', 'add-x', '--root', h.change], { cwd: h.change, today: '2026-12-20', env: {} })
    assert.deepEqual(again.debts, [])
    assert.equal(listRecords(h.change, 'add-x').filter((r) => r.kind === 'debt').length, 1)
  })

  it('report needs --change and a scan record', async () => {
    const h = host()
    await assert.rejects(run(['report', '--root', h.change], { cwd: h.change }), /report needs --change/)
    assert.match((await run(['report', '--change', 'add-x', '--root', h.change], { cwd: h.change })).refusal, /no scan record/)
  })
})
