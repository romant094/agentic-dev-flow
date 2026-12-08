// lib/retro.mjs: the retro agent's input from a sidecar over a real git repository (records,
// attempts logs, ledgers and review records read from the ref's tree, the signals, the keys, the
// plugins in force), the checks of a reply through the lib/reply.mjs role table, what is computed
// from an accepted one, and the retry rule in the retrospective's own log.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setBranches } from '../lib/branches.mjs'
import { DispatchError, retroInputFile } from '../lib/dispatch.mjs'
import { fromV1, PLUGIN_ROOT, validateRecord } from '../lib/metrics.mjs'
import { initRegistry } from '../lib/registry.mjs'
import { checkReply } from '../lib/reply.mjs'
import { cyclesOf, input, lateCaught, PREMATURE_FINAL_ONLY, prematureDone, RE_DERIVATION_REASON, recordRetroDispatch, recordRetroReply } from '../lib/retro.mjs'
import { buildSidecar } from '../lib/window.mjs'
import { prompt, response, writeAgents } from './agent-transcripts.mjs'

const ARCHIVE = 'adf/changes/archive'
const DATE = '2026-10-19'
const ID = `${DATE}-window`
const AS_OF = '2026-10-19T12:00:00.000Z'
const CORE_VERSION = JSON.parse(readFileSync(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8')).version

function g(cwd, args, at) {
  const env = at ? { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } : process.env
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

// A schemaVersion 2 record with the groups the input reads: findings with a review stage, the
// review's dispositions, verify's checks and warnings, the ledger's deviations and rulings.
function record(change, { aiReview = 0, verifyChecks = { 'out-of-plan': 'pass' }, tokens = 100 } = {}) {
  const r = fromV1({
    schemaVersion: 1,
    change,
    branch: `feat/${change}`,
    generatedAt: '2026-10-10T10:00:00.000Z',
    sessions: [{ id: 's1', resolved: true, source: 'transcript', scope: 'branch', window: '2026-10-01T10:00:00.000Z/2026-10-01T11:00:00.000Z' }],
    cost: { total: { input: tokens, output: 0, thinking: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, turns: 1 }, byActor: {}, byPhase: {}, byModel: {} },
    findings: { review: { dispatches: 1, findings: 1 } }
  })
  const { convertedFrom: _c, ...sources } = r.sources
  const out = {
    ...r,
    generator: { plugin: 'adf', version: '0.11.0', plugins: {} },
    findings: { review: { dispatches: 1, findings: 1, native: null, mapped: null }, 'ai-review': { dispatches: 1, findings: aiReview, native: null, mapped: null } },
    review: { verdict: 'APPROVE', rounds: 1, dispositions: { fixed: aiReview, recorded: 1, accepted: 1 }, stopped: false },
    verify: { verdict: 'pass', checks: verifyChecks, warnings: [{ check: 'tests', summary: 'a slow test' }], filesOutsidePlan: null },
    ledger: { counts: { deviation: 1 }, unresolvedDebt: [], deviations: [{ id: 'D1', rule: 'one commit per task', reason: 'a shared fixture' }], handoffs: 0, rulings: 2, sessions: [] },
    sources: { ...sources, coverage: { ...sources.coverage, generator: 'record', findings: 'record', review: 'record', verify: 'record', ledger: 'record' } }
  }
  assert.deepEqual(validateRecord(JSON.parse(JSON.stringify(out))), [], 'the record fixture validates')
  return out
}

const jsonl = (events) => `${events.map((e) => JSON.stringify(e)).join('\n')}\n`
const ev = (name, event, result, at) => ({ name, at, event, ...(result ? { result } : {}) })

// Change `one`: T1's impl reported DONE, its review sent it back, its fix round came clean; T2
// was clean at once. Every task review passed in the end, so the review stage's two findings and
// the failed verify check are late-caught.
const REFUSAL_PROSE = { turns: 120, maxTurns: 120, atCeiling: true, stopReason: 'tool_use', tail: 'out of turns', truncated: false }
const REFUSAL_NONE = { none: 'no session id: CLAUDE_CODE_SESSION_ID is not set' }
const ONE_ATTEMPTS = [
  ev('T1 impl', 'dispatch', null, '2026-10-01T10:00:00Z'),
  ev('T1 impl', 'valid', { status: 'DONE' }, '2026-10-01T10:10:00Z'),
  ev('T1 review', 'valid', { result: 'fix' }, '2026-10-01T10:20:00Z'),
  ev('T1 fix r1', 'valid', { status: 'DONE' }, '2026-10-01T10:30:00Z'),
  ev('T1 re-review r1', 'dispatch', null, '2026-10-01T10:35:00Z'),
  ev('T1 re-review r1', 'valid', { result: 'clean' }, '2026-10-01T10:40:00Z'),
  { name: 'T2 impl', at: '2026-10-01T10:50:00Z', event: 'invalid', file: 'r.json', errors: ['no reply file'], mode: 'resume', next: 'fix', prose: REFUSAL_PROSE },
  { name: 'T2 impl', at: '2026-10-01T10:52:00Z', event: 'invalid', file: 'r.json', errors: ['no reply file'], mode: 'resume', next: 'fix', prose: REFUSAL_NONE },
  { name: 'T2 impl', at: '2026-10-01T10:54:00Z', event: 'invalid', file: 'r.json', errors: ['bad'], mode: 'resume', next: 'fix' },
  ev('T2 impl', 'valid', { status: 'DONE' }, '2026-10-01T11:00:00Z'),
  ev('T2 review', 'valid', { result: 'clean' }, '2026-10-01T11:10:00Z')
]

// A host on develop with two archived changes merged: `one` with its record and attempts log,
// `two` with a record and no log. A fake Claude Code home records one installed plugin. `one`
// adds files to change `one`'s merge, keyed by path.
function host({ one = {} } = {}) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'adf-retro-')))
  const root = join(tmp, 'host')
  execFileSync('git', ['init', '-q', '-b', 'develop', root])
  g(root, ['config', 'user.email', 't@example.com'])
  g(root, ['config', 'user.name', 'T'])
  initRegistry(root, '1.4')
  setBranches(root, { integration: 'develop', protected: [] })
  write(root, { 'src/a.txt': 'a\n' })
  g(root, ['add', '.'])
  g(root, ['commit', '-q', '-m', 'init'], '2026-09-01T10:00:00Z')
  const merge = (branch, files, at) => {
    g(root, ['checkout', '-q', '-b', branch, 'develop'])
    write(root, files)
    g(root, ['add', '.'])
    g(root, ['commit', '-q', '-m', 'work'], at)
    g(root, ['checkout', '-q', 'develop'])
    g(root, ['merge', '-q', '--no-ff', '-m', `Merge branch '${branch}' into 'develop'`, branch], at)
  }
  merge(
    'feat/one',
    {
      [`${ARCHIVE}/2026-10-01-one/tasks.md`]: '- [x] 1.1 a\n- [x] 1.2 b\n',
      [`${ARCHIVE}/2026-10-01-one/metrics.json`]: `${JSON.stringify(record('one', { aiReview: 2, verifyChecks: { 'out-of-plan': 'pass', tests: 'fail' }, tokens: 300 }))}\n`,
      [`${ARCHIVE}/2026-10-01-one/attempts.jsonl`]: jsonl(ONE_ATTEMPTS),
      'src/one.txt': 'one\n',
      ...one
    },
    '2026-10-02T10:00:00Z'
  )
  merge('feat/two', { [`${ARCHIVE}/2026-10-05-two/tasks.md`]: '- [x] 1.1 a\n', [`${ARCHIVE}/2026-10-05-two/metrics.json`]: `${JSON.stringify({ ...record('two'), cycle: 'quick' })}\n`, 'src/two.txt': 'two\n' }, '2026-10-06T10:00:00Z')

  const home = join(tmp, 'home')
  const gitlab = join(tmp, 'cache', 'gitlab')
  write(gitlab, { '.claude-plugin/plugin.json': JSON.stringify({ name: 'adf-gitlab', version: '0.3.0' }) })
  write(home, { 'plugins/installed_plugins.json': JSON.stringify({ version: 2, plugins: { 'adf-gitlab@adf': [{ scope: 'user', installPath: gitlab }] } }) })
  return { root, home }
}

let cached
function fixture() {
  if (cached) return cached
  const { root, home } = host()
  const sidecar = buildSidecar(root, { ref: 'develop', date: DATE, asOf: AS_OF })
  cached = { root, home, sidecar, input: input(sidecar, { root, home }) }
  return cached
}

// A reply that passes every check: one late-caught finding on `one`, every waiting item decided,
// a computed-or-listed removal candidate, and three improvements given in no particular order.
function validReply(inp) {
  return {
    role: 'retro',
    nothingFound: false,
    findings: [
      {
        id: 'R1',
        title: 'The review stage found what the task reviews passed',
        class: 'late-caught',
        changes: ['one'],
        evidence: ['changes.one.signals.lateCaught', 'changes.one.verify.checks.tests'],
        cost: 'changes.one.values.cost.tokens',
        caughtWhere: 'the task review',
        plugin: 'adf-gitlab',
        body: 'Two findings and a failed test check came after every task review was clean.'
      }
    ],
    decisions: inp.waiting.map((w) => ({ item: w.id, decision: 'wait', basis: [`aggregates.${w.metrics[0]}.n`], reason: 'Two changes cannot tell a trend from noise.' })),
    removalCandidate: { name: 'sweep', reason: 'It last prevented nothing in this window.', basis: ['coverage.records'] },
    improvements: [
      { what: 'Small', file: 'a.md', expectedEffect: 'a little', saving: 'coverage.changes' },
      { what: 'Large', file: 'b.md', expectedEffect: 'much', saving: 'changes.one.values.cost.tokens' },
      { what: 'Middle', file: 'c.md', expectedEffect: 'some', saving: 'aggregates.quick.cost.tokens.mean' }
    ]
  }
}

const checked = (reply, inp) => checkReply('retro', JSON.stringify(reply), { input: inp })

// ---------------------------------------------------------------- input

test('retro groups quick records apart', () => {
  const { input: inp, sidecar } = fixture()
  // `one` has no cycle in its record: it reads as full. `two` names the quick cycle.
  assert.deepEqual(sidecar.changes.map((c) => c.cycle), ['full', 'quick'])
  assert.deepEqual(inp.changes.map((c) => c.cycle), ['full', 'quick'])
  assert.deepEqual(Object.keys(inp.cycles), ['full', 'quick'])
  assert.deepEqual(inp.cycles.full, [{ change: 'one', activeMinutes: null, turns: 1, tokens: 300, usd: null }])
  assert.deepEqual(inp.cycles.quick.map((c) => [c.change, c.tokens]), [['two', 100]])
  assert.deepEqual(cyclesOf([{ change: 'x', figures: { tokens: 1 } }]), { full: [{ change: 'x', tokens: 1 }] })
})

test("the input lists each change's refusals with their prose and counts them; a change with no log has neither key", () => {
  const { input: inp } = fixture()
  const [one, two] = inp.changes
  assert.deepEqual(one.refusals, [
    { name: 'T2 impl', at: '2026-10-01T10:50:00Z', ...REFUSAL_PROSE },
    { name: 'T2 impl', at: '2026-10-01T10:52:00Z', ...REFUSAL_NONE }
  ])
  assert.equal(inp.values['changes.one.refusals.prose'], 2)
  assert.equal(inp.values['changes.one.refusals.atCeiling'], 1)
  assert.deepEqual(two.refusals, { none: 'no attempts.jsonl in the archive directory' })
  assert.ok(!('changes.two.refusals.prose' in inp.values) && !('changes.two.refusals.atCeiling' in inp.values))
})

test('a refusal for no reply file logged before the prose field counts in refusals.prose, never in atCeiling; atCeiling counts only a measured true', () => {
  // The error as adf 0.22.0 wrote it, with no `prose`; then one at its ceiling not reached, and a
  // refusal of a reply that has a file, which is no prose refusal.
  const old = 'no reply file ./.superpowers/sdd/one/replies/T1 impl.json: a reply that is prose and no file is a refusal'
  const below = { turns: 7, maxTurns: 120, atCeiling: false, stopReason: 'end_turn', tail: 'done', truncated: false }
  const inp = inputWith({
    'attempts.jsonl': jsonl([
      { name: 'T1 impl', at: '2026-10-01T10:00:00Z', event: 'invalid', file: 'r.json', errors: [old], mode: 'resume', next: 'retry' },
      { name: 'T1 impl', at: '2026-10-01T10:05:00Z', event: 'invalid', file: 'r.json', errors: [old], mode: null, next: 'stop', prose: below },
      { name: 'T2 impl', at: '2026-10-01T10:10:00Z', event: 'invalid', file: 'r.json', errors: ['$.role: required'], mode: 'resume', next: 'retry' }
    ])
  })
  const [one] = inp.changes
  assert.deepEqual(one.refusals, [
    { name: 'T1 impl', at: '2026-10-01T10:00:00Z', none: 'not recorded: the refusal predates the prose field' },
    { name: 'T1 impl', at: '2026-10-01T10:05:00Z', ...below }
  ])
  assert.equal(inp.values['changes.one.refusals.prose'], 2)
  assert.equal(inp.values['changes.one.refusals.atCeiling'], 0)
})

test('the input carries each change, its signals and every citable key with its value', () => {
  const { input: inp } = fixture()
  assert.deepEqual(
    inp.changes.map((c) => c.change),
    ['one', 'two']
  )
  const [one, two] = inp.changes
  assert.deepEqual(one.ledger.deviations.map((d) => d.id), ['D1'])
  assert.equal(one.ledger.rulings, 2)
  assert.deepEqual([one.review.recorded, one.review.accepted], [1, 1])
  assert.deepEqual(one.verify.warnings, [{ check: 'tests', summary: 'a slow test' }])

  assert.equal(one.signals.lateCaught.value, 3, 'two review-stage findings and one failed verify check')
  assert.deepEqual(one.signals.lateCaught.caught, [{ stage: 'review', findings: 2 }, { stage: 'verify', check: 'tests', verdict: 'fail' }])
  assert.equal(one.signals.prematureDone.value, 1)
  assert.deepEqual(one.signals.prematureDone.cases[0], { task: 1, done: 'T1 impl', at: '2026-10-01T10:10:00Z', by: 'T1 review', how: 'failing review' })
  assert.deepEqual(one.signals.reDerivation, { value: null, reason: RE_DERIVATION_REASON })
  assert.match(two.signals.lateCaught.reason, /no attempts\.jsonl/)
  assert.equal(two.signals.prematureDone.value, null)

  assert.equal(inp.values['changes.one.signals.lateCaught'], 3)
  assert.equal(inp.values['changes.one.values.cost.tokens'], 300)
  assert.equal(inp.values['changes.one.verify.checks.tests'], 'fail')
  assert.equal(inp.values['changes.one.ledger.deviations'], 1)
  assert.equal(inp.values['changes.one.review.dispositions.fixed'], 2)
  assert.equal(inp.values['aggregates.cost.tokens.mean'], 300, 'the plain aggregates are over the full changes')
  assert.equal(inp.values['aggregates.quick.cost.tokens.mean'], 100)
  assert.equal(inp.values['coverage.changes'], 2)
  assert.ok(!('changes.two.signals.lateCaught' in inp.values), 'an unmeasured signal has no key')
  assert.deepEqual(inp.keys, Object.keys(inp.values))

  assert.deepEqual(inp.waiting.map((w) => w.id), ['fix-round-2-level-up', 'lite-path', 'recite-before-solving'])
  assert.ok(inp.waiting.find((w) => w.id === 'lite-path').keys.includes('aggregates.cost.tokens.mean'))
  assert.deepEqual(inp.removable.rules, inp.waiting.map((w) => w.id))
  assert.deepEqual(inp.removable.checks, ['out-of-plan', 'tests'])
  assert.ok(inp.removable.layers.includes('sweep'))
  assert.deepEqual(inp.plugins, [
    { name: 'adf', version: CORE_VERSION, source: 'core' },
    { name: 'adf-gitlab', version: '0.3.0', source: 'installed', id: 'adf-gitlab@adf' }
  ])
})

test('the input shows the ADF debt not yet filed, so a finding can relate to it; none when the window holds none', () => {
  const { root, home, sidecar, input: inp } = fixture()
  assert.deepEqual(inp.adfDebt, [])
  const adfDebt = [{ id: 'adf-01', title: 'The hook misses a staged rename', plugin: 'adf', pluginVersion: '0.11.0', change: 'one', class: 'defect', source: 'one', body: 'A rename staged before the commit is not checked.' }]
  assert.deepEqual(input({ ...sidecar, adfDebt }, { root, home }).adfDebt, adfDebt)
})

test("the input carries the shared files in force and each change's fix links", () => {
  const { root, home, sidecar, input: cachedInput } = fixture()
  assert.deepEqual(cachedInput.sharedFiles, [])
  const fixLinks = [{ sha: 'abc1234', files: ['src/one.txt'] }]
  const changes = sidecar.changes.map((c) => (c.change === 'one' ? { ...c, git: { ...c.git, fixLinks, sharedOnly: [] } } : c))
  const inp = input({ ...sidecar, sharedFiles: ['i18n/locales/*.json'], changes }, { root, home })
  assert.deepEqual(inp.sharedFiles, ['i18n/locales/*.json'])
  const one = inp.changes.find((c) => c.change === 'one')
  assert.deepEqual(one.fixLinks, fixLinks)
  assert.deepEqual(one.sharedOnly, [])
  // A sidecar written before the key has neither field: both read as empty.
  const { sharedFiles: _s, ...older } = sidecar
  const bare = input({ ...older, changes: sidecar.changes.map((c) => ({ ...c, git: { diffLines: c.git.diffLines } })) }, { root, home })
  assert.deepEqual(bare.sharedFiles, [])
  assert.deepEqual(bare.changes.map((c) => [c.fixLinks, c.sharedOnly]), [[[], []], [[], []]])
})

// Fixture rows: an `apply-round` ledger record, as `plan.mjs reopen` writes it, and a findings
// row of `checkRecord(...).dispositions`.
const apply = (round, checks, task) => ({ kind: 'apply-round', round: String(round), checks, task, group: 'none', base: 'b0', verify: 'v0', frozen: 'none', at: '2026-10-01T12:00:00Z' })
const row = (id, round, where, kind) => ({ id, round, where, kind })

// The input over a host whose change `one` holds `files` beside its record and attempts log.
function inputWith(files) {
  const { root, home } = host({ one: Object.fromEntries(Object.entries(files).map(([name, text]) => [`${ARCHIVE}/2026-10-01-one/${name}`, text])) })
  return input(buildSidecar(root, { ref: 'develop', date: DATE, asOf: AS_OF }), { root, home })
}

const REVIEW_MD = [
  '# AI Code Review Record',
  '',
  '**Change**: `one`',
  '**Reviewed commit**: `6bc8b234687da861a3690611cad0cf5d0309e13c`',
  '**Verdict**: PASS',
  '',
  '**Rounds**: `2`',
  '',
  '**Counts**: CRITICAL `0` | HIGH `2` | MEDIUM `0` | LOW `0`',
  '',
  '## Findings',
  '',
  '| # | Round | Severity | Where | Title | Disposition |',
  '|---|---|---|---|---|---|',
  '| F1 | 1 | HIGH | `src/one.txt:1` | a title | fixed in `abc1234` |',
  '| F2 | 2 | HIGH | `src/one.txt:3` | a title | fixed in `def5678` |',
  ''
].join('\n')

test('the input reads ledger.jsonl and review.md from the archive directory', () => {
  const inp = inputWith({ 'ledger.jsonl': jsonl([apply(1, 'tests', '3.1')]), 'review.md': REVIEW_MD })
  const [one] = inp.changes
  assert.equal(one.signals.lateCaught.value, 4, 'two review-stage findings, one failed verify check and one apply round')
  assert.deepEqual(one.signals.lateCaught.caught.at(-1), { stage: 'apply-round', round: 1, task: '3.1', checks: ['tests'] })
  assert.equal(one.signals.lateCaught.ledger, undefined)
  assert.equal(one.signals.prematureDone.value, 2)
  assert.deepEqual(one.signals.prematureDone.cases.at(-1), { how: 'review round', round: 2, after: 1, pairs: [{ finding: 'F2', fixed: 'F1', file: 'src/one.txt' }] })
  assert.deepEqual(one.signals.prematureDone.gaps, [])
  assert.equal(inp.values['changes.one.signals.lateCaught'], 4)
  assert.equal(inp.values['changes.one.signals.prematureDone'], 2)
})

test('the input names a ledger.jsonl that does not parse as a gap', () => {
  const [one] = inputWith({ 'ledger.jsonl': '{"kind":"apply-round",' }).changes
  assert.match(one.signals.prematureDone.gaps[0], /^ledger\.jsonl does not parse: /)
  assert.match(one.signals.lateCaught.ledger.none, /^ledger\.jsonl does not parse: /)
  assert.equal(one.signals.lateCaught.value, 3, 'the other sources still count')
})

test('signals: a task review left open counts nothing late; a DONE impl followed by a re-review round is premature', () => {
  const open = [ev('T1 review', 'valid', { result: 'clean' }), ev('T2 review', 'valid', { result: 'fix' })]
  assert.deepEqual(lateCaught({ findings: { 'ai-review': { findings: 4 } } }, open), { value: 0, taskReviewsPassed: false, notClean: [2], caught: [] })
  assert.match(lateCaught(null, []).reason, /no accepted task review/)
  // A review whose findings went to the developer's rulings, accepted, passed: the task was done.
  const ruled = [ev('T1 review', 'valid', { result: 'rule' }), ev('T2 review', 'valid', { result: 'fix' }), ev('T2 re-review r1', 'valid', { result: 'clean' })]
  assert.deepEqual(lateCaught({ findings: { 'ai-review': { findings: 1 } }, verify: { checks: { tests: 'pass' } } }, ruled, { ledger: [] }), { value: 1, taskReviewsPassed: true, ruled: [1], caught: [{ stage: 'review', findings: 1 }] })
  const ruledThenFixed = [ev('T1 review', 'valid', { result: 'rule' }), ev('T1 re-review r1', 'valid', { result: 'fix' })]
  assert.deepEqual(lateCaught({}, ruledThenFixed), { value: 0, taskReviewsPassed: false, notClean: [1], caught: [] }, 'the last accepted review decides')
  const round = [ev('T3 impl', 'valid', { status: 'DONE' }), ev('T3 review', 'valid'), ev('T3 re-review r1', 'dispatch')]
  assert.equal(prematureDone(round).cases[0].how, 're-review round')
  const concerns = [ev('T4 impl', 'valid', { status: 'DONE_WITH_CONCERNS' }), ev('T4 review', 'valid', { result: 'fix' })]
  assert.equal(prematureDone(concerns).value, 0, 'only a reply computed DONE claims done')
})

test('signals: two apply rounds after clean task reviews are two late-caught entries; a task review left at fix gives 0', () => {
  const ledger = [apply(1, 'c4', '7.1'), apply(2, 'tests', '8.1')]
  const clean = lateCaught({}, [ev('T1 review', 'valid', { result: 'clean' })], { ledger })
  assert.equal(clean.value, 2)
  assert.deepEqual(clean.caught, [
    { stage: 'apply-round', round: 1, task: '7.1', checks: ['c4'] },
    { stage: 'apply-round', round: 2, task: '8.1', checks: ['tests'] }
  ])
  assert.equal(lateCaught({}, [ev('T1 review', 'valid', { result: 'fix' })], { ledger }).value, 0)
  assert.deepEqual(lateCaught({}, [ev('T1 review', 'valid', { result: 'clean' })]).ledger, { none: 'no ledger.jsonl in the archive directory' })
})

test("signals in review mode final-only: the final loop's last result gates lateCaught; prematureDone has no value", () => {
  const finalOnly = { reviewMode: 'final-only', findings: { 'ai-review': { findings: 2 } } }
  const impl = ev('T1 impl', 'valid', { status: 'DONE' })
  const passed = lateCaught(finalOnly, [impl, ev('final-review', 'valid', { result: 'fix' }), ev('re-review r1', 'valid', { result: 'clean' })], { ledger: [] })
  assert.deepEqual(passed, { value: 2, reviewMode: 'final-only', finalReviewPassed: true, finalResult: 'clean', caught: [{ stage: 'review', findings: 2 }] })
  const open = lateCaught(finalOnly, [impl, ev('final-review', 'valid', { result: 'fix' }), ev('re-review r1', 'valid', { result: 'fix' })], { ledger: [] })
  assert.deepEqual(open, { value: 0, reviewMode: 'final-only', finalReviewPassed: false, finalResult: 'fix', caught: [] })
  // Only the final loop gates: a later task, group or sweep re-review is not its result.
  const others = [ev('T1 re-review r1', 'valid', { result: 'clean' }), ev('re-review A r1', 'valid', { result: 'clean' }), ev('re-review sweep r1', 'valid', { result: 'clean' })]
  assert.equal(lateCaught(finalOnly, [impl, ev('final-review', 'valid', { result: 'fix' }), ...others], { ledger: [] }).finalResult, 'fix')
  assert.match(lateCaught(finalOnly, [impl], { ledger: [] }).reason, /no accepted final review with a result/)
  assert.equal(lateCaught(finalOnly, [impl, ev('final-review', 'valid', { result: 'clean' })]).ledger.none, 'no ledger.jsonl in the archive directory', 'the ledger gap once the gate passes')

  // In the input: a final-only change has no prematureDone value and no key; the mode is named,
  // `per-task` for a full change with none, null for a quick one.
  const inp = inputWith({ 'metrics.json': `${JSON.stringify({ ...record('one', { aiReview: 2 }), reviewMode: 'final-only' })}\n` })
  const [one] = inp.changes
  assert.equal(one.reviewMode, 'final-only')
  assert.deepEqual(one.signals.prematureDone, { value: null, reason: PREMATURE_FINAL_ONLY })
  assert.ok(!('changes.one.signals.prematureDone' in inp.values))
  assert.match(one.signals.lateCaught.reason, /no accepted final review/)
  assert.deepEqual(fixture().input.changes.map((c) => c.reviewMode), ['per-task', null])
})

test('signals: an apply round 2 that names a check of round 1 is premature; one on another check is not', () => {
  const rounds = (...ledger) => prematureDone([], { ledger, review: [] }).cases
  assert.deepEqual(rounds(apply(1, 'c4,tests', '7.1'), apply(1, 'c4,tests', '7.2'), apply(2, 'c4', '8.1')), [{ how: 'apply round', round: 2, after: 1, checks: ['c4'] }])
  assert.deepEqual(rounds(apply(1, 'c4', '7.1'), apply(2, 'c8', '8.1')), [])
  assert.deepEqual(rounds(apply(1, 'none', '7.1'), apply(2, 'none', '8.1')), [])
})

test('signals: a review round 2 finding on the file of a fixed round 1 finding is premature; one on another file is not', () => {
  const review = [row('F1', 1, 'src/a.ts:4-9', 'fixed'), row('F2', 1, 'src/b.ts', 'dismissed'), row('F3', 2, 'src/a.ts:12', 'fixed'), row('F4', 2, 'src/b.ts:1', 'fixed')]
  const out = prematureDone([], { ledger: [], review })
  assert.deepEqual(out.cases, [{ how: 'review round', round: 2, after: 1, pairs: [{ finding: 'F3', fixed: 'F1', file: 'src/a.ts' }] }])
  assert.equal(out.value, 1)
  assert.deepEqual(out.gaps, [])
})

test('signals: a review.md with no Round column or no ledger names the gap and counts what was read', () => {
  const sentBack = [ev('T1 impl', 'valid', { status: 'DONE' }), ev('T1 review', 'valid', { result: 'fix' })]
  const out = prematureDone(sentBack, { review: [row('F1', null, 'src/a.ts:4', 'fixed'), row('F2', null, 'src/a.ts:9', 'fixed')] })
  assert.equal(out.value, 1)
  assert.deepEqual(out.gaps, ['no ledger.jsonl in the archive directory', 'review.md has no Round column'])
  assert.deepEqual(prematureDone(sentBack).gaps, ['no ledger.jsonl in the archive directory', 'no review.md in the archive directory'])
})

// ---------------------------------------------------------------- check and compute

test('a valid reply is accepted: every key resolved, the plugin version filled, improvements ordered by saving', () => {
  const { input: inp } = fixture()
  const out = checked(validReply(inp), inp)
  assert.deepEqual(out.errors, [])
  assert.equal(out.valid, true)
  const r = out.result
  assert.deepEqual(
    r.improvements.map((m) => [m.what, m.saving.value]),
    [
      ['Large', 300],
      ['Middle', 100],
      ['Small', 2]
    ]
  )
  assert.equal(r.findings[0].version, '0.3.0')
  assert.deepEqual(r.findings[0].evidence, [
    { key: 'changes.one.signals.lateCaught', value: 3 },
    { key: 'changes.one.verify.checks.tests', value: 'fail' }
  ])
  assert.deepEqual(r.findings[0].cost, { key: 'changes.one.values.cost.tokens', value: 300 })
  assert.deepEqual(r.removalCandidate.kind, 'layer')
  assert.deepEqual(r.decisions.map((d) => d.item), inp.waiting.map((w) => w.id))
})

test('nothing found is said plainly, and a none candidate needs only its reason', () => {
  const { input: inp } = fixture()
  const reply = { ...validReply(inp), nothingFound: true, findings: [], improvements: [], removalCandidate: { name: 'none', reason: 'Every layer fired in this window.', basis: [] } }
  const out = checked(reply, inp)
  assert.deepEqual(out.errors, [])
  assert.equal(out.result.removalCandidate.kind, 'none')
})

test('each rule the schema cannot state refuses the reply', () => {
  const { input: inp } = fixture()
  const refused = (mutate, pattern) => {
    const reply = validReply(inp)
    mutate(reply)
    const out = checked(reply, inp)
    assert.equal(out.valid, false, String(pattern))
    assert.ok(out.errors.some((e) => pattern.test(e)), `${pattern}: ${out.errors.join(' | ')}`)
  }
  refused((r) => r.findings[0].evidence.push('aggregates.cost.tokens.p99'), /evidence\[2\]: aggregates\.cost\.tokens\.p99 is not a key/)
  refused((r) => (r.findings[0].cost = 'cost.tokens'), /cost: cost\.tokens is not a key/)
  refused((r) => (r.improvements[0].saving = 'changes.one.verify.checks.tests'), /holds no number to order by/)
  refused((r) => (r.improvements[1].saving = 'tokens saved'), /saving: tokens saved is not a key/)
  refused((r) => r.decisions.pop(), /the waiting item recite-before-solving is not answered/)
  refused((r) => r.decisions.push({ ...r.decisions[0] }), /fix-round-2-level-up is answered twice/)
  refused((r) => r.decisions.push({ ...r.decisions[0], item: 'my-own-rule' }), /my-own-rule is not an item waiting for data/)
  refused((r) => (r.decisions[0].basis = ['the numbers']), /decisions\[0\]\.basis\[0\]/)
  refused((r) => (r.removalCandidate.name = 'the planning guide'), /removalCandidate\.name: the planning guide is no computed candidate/)
  refused((r) => (r.removalCandidate.basis = []), /a named candidate cites at least one key/)
  refused((r) => (r.findings[0].plugin = 'jira'), /plugin: jira is neither enabled nor installed; known: adf, adf-gitlab/)
  refused((r) => (r.nothingFound = true), /nothingFound: true, yet the reply has 1 finding/)
  refused((r) => (r.findings = []), /nothingFound: false, yet the reply has no finding/)
  refused((r) => r.findings.push({ ...r.findings[0] }), /id: R1 is used twice/)
  refused((r) => (r.findings[0].changes = ['three']), /three is not a change of this retrospective/)
  refused((r) => (r.findings[0].class = 'slow'), /class: must be one of/)
  refused((r) => (r.findings[0].id = 'F1'), /does not match/)
  refused((r) => delete r.removalCandidate, /removalCandidate is required/)
  refused((r) => (r.role = 'investigate'), /role/)
})

// ---------------------------------------------------------------- attempts

test('a refused reply is retried once, the second stops the retro, and a stopped retro records nothing', () => {
  const { root, input: inp } = fixture()
  mkdirSync(dirname(retroInputFile(root, ID)), { recursive: true })
  writeFileSync(retroInputFile(root, ID), JSON.stringify(inp))
  assert.equal(recordRetroDispatch(root, ID).next, 'dispatch')
  const bad = join(root, 'bad.json')
  writeFileSync(bad, JSON.stringify({ ...validReply(inp), decisions: [] }))

  const first = recordRetroReply(root, ID, { file: bad })
  assert.deepEqual([first.name, first.valid, first.next, first.mode], [`retro ${ID}`, false, 'retry', 'resume'])
  assert.ok(first.errors.some((e) => /fix-round-2-level-up is not answered/.test(e)))
  assert.equal(recordRetroDispatch(root, ID).next, 'retry')
  const second = recordRetroReply(root, ID, { file: join(root, 'missing.json'), resume: false })
  assert.deepEqual([second.valid, second.next, second.mode], [false, 'stop', null])
  assert.match(second.errors[0], /no reply file/)
  const good = join(root, 'good.json')
  writeFileSync(good, JSON.stringify(validReply(inp)))
  assert.throws(() => recordRetroReply(root, ID, { file: good }), DispatchError)
})

test('a valid reply proceeds and its computed result is recorded in the retro log', () => {
  const { root, input: inp } = fixture()
  const date = '2026-10-20-window'
  mkdirSync(dirname(retroInputFile(root, date)), { recursive: true })
  writeFileSync(retroInputFile(root, date), JSON.stringify(inp))
  const good = join(root, 'good-2.json')
  writeFileSync(good, JSON.stringify(validReply(inp)))
  const out = recordRetroReply(root, date, { file: good })
  assert.deepEqual([out.valid, out.next], [true, 'proceed'])
  assert.equal(out.result.improvements[0].what, 'Large')
  const events = readFileSync(out.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(events.map((e) => e.event), ['valid'])
  assert.equal(events[0].result.findings[0].version, '0.3.0')
})

test('a retro reply with no input file is refused by the context, not checked against nothing', () => {
  const { root, input: inp } = fixture()
  const good = join(root, 'good-3.json')
  writeFileSync(good, JSON.stringify(validReply(inp)))
  assert.throws(() => recordRetroReply(root, '2026-10-21-window', { file: good }), /input\.json does not exist/)
})

test('a missing retro reply file records prose from the retro agent\'s transcript', () => {
  const { root } = fixture()
  // A retro id of its own: the cached fixture's other logs stay as they are.
  const id = '2026-10-22-window'
  const records = [prompt('2026-10-22T10:00:00.000Z', 'Run the retrospective.'), response('m1', '2026-10-22T10:00:10.000Z'), response('m2', '2026-10-22T10:00:20.000Z', { text: 'The findings follow.', stopReason: 'end_turn' })]
  const projectsDir = writeAgents({ repoPath: root, agents: [{ id: 'r1', description: `retro ${id}`, agentType: 'adf:architecture', records }] })
  const out = recordRetroReply(root, id, { file: join(root, 'absent.json'), transcripts: { env: { CLAUDE_CODE_SESSION_ID: 'S1' }, projectsDir } })
  assert.deepEqual([out.valid, out.next], [false, 'retry'])
  const last = readFileSync(join(root, '.superpowers', 'retro', id, 'attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1)
  assert.deepEqual([last.prose.turns, last.prose.maxTurns], [2, 300])
})
