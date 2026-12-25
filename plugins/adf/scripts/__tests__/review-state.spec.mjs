// lib/review-state.mjs and the review.mjs subcommands over a change's review state: start,
// round, input, response, fixplan, fix, disposition, assemble and check, with the suite run of
// suite.mjs --section review and the developer's ledger rulings, against real git repositories.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { appendRecord } from '../lib/ledger.mjs'
import { readRegistry, writeRegistry } from '../lib/registry.mjs'
import { checkRecord, isTestOf, liveState, mapLine, markerCheck, previousFindings, reviewDir } from '../lib/review-state.mjs'
import { isTestFile } from '../lib/tdd-proof.mjs'
import { run as dispatch } from '../dispatch.mjs'
import { run as review } from '../review.mjs'
import { run as suite } from '../suite.mjs'
import { commitIn, host } from './git-host.mjs'

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
const PROMPT = join(realpathSync(mkdtempSync(join(tmpdir(), 'adf-review-prompt-'))), 'prompt.md')
writeFileSync(PROMPT, 'Look for bugs.\n')

function write(root, file, text) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

function commitAll(root, files, message = 'work') {
  for (const [file, text] of Object.entries(files)) write(root, file, text)
  git(root, 'add', '--', ...Object.keys(files))
  git(root, 'commit', '-q', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

// A change with code to review and a whole-suite command.
function setup({ files = { 'src/a.ts': 'line1\nline2\nline3\n' }, command = 'true', review: settings = null } = {}) {
  const { change } = host()
  if (settings) {
    writeRegistry(change, { ...readRegistry(change), review: settings })
    git(change, 'add', '.claude')
  }
  commitAll(change, { 'adf/settings.json': JSON.stringify({ wholeSuiteCommand: command }), ...files })
  return change
}

const R = (change, ...args) => review([...args, '--root', change], { cwd: change })
const sdd = (change, file) => join(change, '.superpowers', 'sdd', 'add-x', file)
function reply(change, name, value) {
  const file = sdd(change, `replies/${name}.json`)
  write(change, `.superpowers/sdd/add-x/replies/${name}.json`, typeof value === 'string' ? value : JSON.stringify(value))
  return file
}
const finding = (id, severity, extra = {}) => ({ id, severity, category: 'Bugs', file: 'src/a.ts', line: 2, title: `title ${id}`, body: `body ${id}`, ...extra })
const findings = (...list) => ({ summary: 'Reviewed.', findings: list })
const rule = (change, fields) => appendRecord(change, 'add-x', 'ruling', fields, { env: {} }).record

// start, round 1, its input and the stored reply.
function reviewed(change, ...list) {
  assert.equal(R(change, 'start', '--change', 'add-x').ok, true)
  assert.equal(R(change, 'round', '--change', 'add-x').round, 1)
  assert.equal(R(change, 'input', '--round', '1', '--change', 'add-x', '--prompt', PROMPT).ok, true)
  const out = R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'ai-review-r1', findings(...list)))
  assert.equal(out.complete, true, out.error)
  return out
}

function fix(change, round, id, files, failureMode = 'a null input crashed the page', instances = [{ file: 'src/a.ts', line: 2, state: 'fixed' }], defectClass = 'a null input crashes the page') {
  for (const [file, text] of Object.entries(files)) write(change, file, text)
  git(change, 'add', '--', ...Object.keys(files))
  git(change, 'commit', '-q', '-m', `fix: ${id}`)
  const sha = git(change, 'rev-parse', 'HEAD')
  return { sha, out: R(change, 'fix', '--change', 'add-x', '--round', String(round), '--finding', id, '--file', reply(change, `ai-fix-${id}-r${round}`, { finding: id, outcome: 'fixed', sha, failureMode, defectClass, instances })) }
}

const runSuite = (change) => suite(['run', '--change', 'add-x', '--section', 'review', '--root', change])

// ---------------------------------------------------------------- the whole run

test('a run: start, round, input, response, fixplan, fix, recorded, a second round on the fix range, the suite and the committed record', () => {
  const change = setup()
  const start = R(change, 'start', '--change', 'add-x')
  assert.deepEqual([start.ok, start.counts.kept, start.empty], [true, 1, false])
  assert.equal(R(change, 'round', '--change', 'add-x').round, 1)
  assert.deepEqual(R(change, 'round', '--change', 'add-x'), { ok: true, round: 1, already: true, since: null, ruling: null, cap: 3 })
  const input = R(change, 'input', '--round', '1', '--change', 'add-x', '--prompt', PROMPT)
  assert.equal(input.file, join(reviewDir(change, 'add-x'), 'input-r1.md'))
  assert.match(readFileSync(input.file, 'utf8'), /\+line2/)

  const bad = R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'ai-review-r1', 'The code looks fine.'))
  assert.deepEqual([bad.ok, bad.retry, bad.invalid, bad.next, bad.mode, bad.name], [false, true, 1, 'retry', 'resume', 'ai-review r1'])
  const stored = R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'ai-review-r1-2', findings(finding('F1', 'HIGH'), finding('F2', 'MEDIUM', { line: 3 }))))
  assert.deepEqual([stored.ok, stored.complete, stored.ids, stored.verdict, stored.blocking], [true, true, ['F1', 'F2'], 'BLOCKED', ['F1']])
  const plan = R(change, 'fixplan', '--change', 'add-x', '--round', '1')
  const f1 = { finding: 'F1', severity: 'HIGH', file: 'src/a.ts', line: 2, title: 'title F1', name: 'ai-fix F1 r1', level: 'integration' }
  assert.deepEqual([plan.next, plan.fixes, plan.awaitingDeveloper], [f1, [f1], []])

  const { sha, out } = fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 fixed\nline3\n' })
  assert.deepEqual([out.ok, out.sha, out.tests], [true, sha, []])
  write(change, '.superpowers/sdd/add-x/why-F2.txt', 'The naming is consistent with the module; a rename belongs to its own change.\n')
  const recorded = R(change, 'disposition', '--change', 'add-x', '--finding', 'F2', '--as', 'recorded', '--body-file', sdd(change, 'why-F2.txt'))
  assert.deepEqual([recorded.ok, recorded.disposition], [true, 'recorded, non-blocking'])
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /a fix landed and the suite has not run after it/)

  const round2 = R(change, 'round', '--change', 'add-x')
  assert.deepEqual([round2.round, round2.since], [2, git(change, 'rev-parse', 'HEAD~1')])
  const in2 = R(change, 'input', '--round', '2', '--change', 'add-x', '--prompt', PROMPT)
  const text = readFileSync(in2.file, 'utf8')
  assert.match(text, /This is review round 2/)
  assert.match(text, /## Round 1 findings[\s\S]*### F1 \(HIGH\): title F1[\s\S]*State: fixed in `[0-9a-f]{7}`[\s\S]*Failure mode: a null input crashed the page/)
  assert.doesNotMatch(text, /### F2/, 'a recorded non-blocking finding the fixes did not target is left out')
  assert.match(text, /\+line2 fixed/)
  assert.equal(in2.range.base, round2.since)
  const r2 = R(change, 'response', '--change', 'add-x', '--round', '2', '--file', reply(change, 'ai-review-r2', findings()))
  assert.deepEqual([r2.ok, r2.ids, r2.verdict], [true, [], 'PASS'])
  assert.match(R(change, 'round', '--change', 'add-x').error, /left nothing to re-review/)

  assert.equal(runSuite(change).ok, true)
  const reviewedAt = git(change, 'rev-parse', 'HEAD')
  const record = R(change, 'assemble', '--change', 'add-x', '--commit')
  assert.deepEqual([record.ok, record.verdict, record.rounds], [true, 'PASS', 2], record.error)
  assert.equal(git(change, 'show', '--name-only', '--format=%s', 'HEAD'), 'docs(adf): review add-x\n\nadf/changes/add-x/review.md')
  assert.match(record.report, /Next step: \/adf:archive/)
  const md = readFileSync(join(change, record.file), 'utf8')
  assert.match(md, new RegExp(`\\*\\*Reviewed commit\\*\\*: \`${reviewedAt}\``))
  assert.match(md, /^\*\*Verdict\*\*: PASS$/m)
  assert.match(md, /\*\*Counts\*\*: CRITICAL `0` \| HIGH `1` \| MEDIUM `1` \| LOW `0`/)
  assert.match(md, /\*\*Excluded files\*\*: `\d+`/)
  assert.match(md, /\| F1 \| 1 \| HIGH \| `src\/a\.ts:2` \| title F1 \| fixed in `[0-9a-f]{7}` \|/)
  assert.match(md, /## Recorded findings\n\n### F2\. `src\/a\.ts:3` — recorded, non-blocking\n\nMEDIUM, Bugs: title F2\n\nbody F2\n\nWhy it was left: The naming is consistent/)
  assert.match(md, /## Suite after the fixes\n\n- command: `true`/)
  assert.doesNotMatch(md, /## Outstanding|## Not reviewed/)
  const check = R(change, 'check', '--file', record.file)
  assert.deepEqual([check.ok, check.verdict, check.commit, check.rounds, check.counts], [true, 'PASS', reviewedAt, 2, { CRITICAL: 0, HIGH: 1, MEDIUM: 1, LOW: 0 }])
  assert.deepEqual(check.dispositions.map((d) => [d.id, d.kind]), [['F1', 'fixed'], ['F2', 'recorded']])
  assert.deepEqual(check.warnings, [])
})

test('a second invalid reply stops the stage until start --fresh', () => {
  const change = setup()
  R(change, 'start', '--change', 'add-x')
  R(change, 'round', '--change', 'add-x')
  R(change, 'input', '--round', '1', '--change', 'add-x', '--prompt', PROMPT)
  R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'a', '{}'))
  const second = R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'b', '{"summary": "x"}'))
  assert.deepEqual([second.ok, second.stopped, second.errors], [false, true, ['$: findings is required']])
  assert.match(second.error, /stops the stage: no record, no fix dispatch, no second reviewer/)
  assert.match(R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'c', findings())).error, /stopped/)
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /stopped/)
  assert.match(R(change, 'start', '--change', 'add-x').error, /under way \(stopped\); pass --fresh/)
  assert.equal(R(change, 'start', '--change', 'add-x', '--fresh').ok, true)
  assert.equal(existsSync(join(reviewDir(change, 'add-x'), 'stopped.json')), false)
  assert.equal(R(change, 'round', '--change', 'add-x').round, 1)
  assert.match(R(change, 'start', '--change', 'add-x').error, /under way \(round 1-1\)/)
  // The fresh run counts its own events only: the earlier run's two invalid replies are history.
  R(change, 'input', '--round', '1', '--change', 'add-x', '--prompt', PROMPT)
  const again = R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'd', '{}'), '--resume', 'no')
  assert.deepEqual([again.retry, again.invalid, again.mode], [true, 1, 'fresh'])
  assert.match(again.error, /afresh with the errors as its question/)
  const events = readFileSync(sdd(change, 'attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.deepEqual(events.map((e) => [e.name, e.event, e.next]), [['ai-review r1', 'invalid', 'retry'], ['ai-review r1', 'invalid', 'stop'], ['ai-review r1', 'invalid', 'retry']])
  assert.equal(existsSync(join(reviewDir(change, 'add-x'), 'attempts.json')), false, 'the review stage keeps no counter of its own')
})

test('each fixer counts its own invalid replies, keyed by its dispatch name; the second of one name stops the stage', () => {
  const change = setup({ files: { 'src/a.ts': 'a1\na2\n', 'src/b.ts': 'b1\n' } })
  reviewed(change, finding('F1', 'HIGH', { line: 1 }), finding('F2', 'HIGH', { file: 'src/b.ts', line: 1 }))
  const fixFile = (id, name, value) => R(change, 'fix', '--change', 'add-x', '--round', '1', '--finding', id, '--file', reply(change, name, value))
  // Two fixers whose replies carry no valid finding: before, both were keyed `ai-fix F? r1`.
  const first = fixFile('F1', 'f1a', '{}')
  assert.deepEqual([first.retry, first.name, first.invalid], [true, 'ai-fix F1 r1', 1])
  const second = fixFile('F2', 'f2a', { outcome: 'fixed' })
  assert.deepEqual([second.retry, second.stopped, second.name, second.invalid], [true, undefined, 'ai-fix F2 r1', 1])
  // A reply naming another finding than the command's is invalid, and counts for the command's.
  const other = fixFile('F2', 'f2b', { finding: 'F1', outcome: 'false-positive', failureMode: 'm', argument: 'a' })
  assert.deepEqual([other.stopped, other.name, other.errors], [true, 'ai-fix F2 r1', ['$.finding: F1 is not F2, the finding this dispatch was sent to fix']])
  assert.match(other.error, /a second invalid reply from ai-fix F2 r1 stops the stage/)
  assert.match(R(change, 'fixplan', '--change', 'add-x', '--round', '1').error, /stopped: a second invalid reply from ai-fix F2 r1/)
  assert.match(fixFile('F1', 'f1b', { finding: 'F1', outcome: 'false-positive', failureMode: 'm', argument: 'a' }).error, /stopped/)
})

test('a stop that dispatch.mjs reply records in the shared log stops the review stage too', () => {
  const change = setup()
  R(change, 'start', '--change', 'add-x')
  R(change, 'round', '--change', 'add-x')
  R(change, 'input', '--round', '1', '--change', 'add-x', '--prompt', PROMPT)
  assert.equal(R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'a', '{}')).retry, true)
  const out = dispatch(['reply', '--change', 'add-x', '--name', 'ai-review r1', '--file', reply(change, 'b', '{}'), '--root', change], { cwd: change, main: change })
  assert.deepEqual([out.ok, out.next], [false, 'stop'])
  assert.match(R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'c', findings())).error, /stopped: a second invalid reply from ai-review r1/)
})

// ---------------------------------------------------------------- fixes

test('a fix is one commit in the fix range touching its finding file and tests only; a false-positive claim waits for the developer', () => {
  const change = setup({ files: { 'src/a.ts': 'a1\na2\n', 'src/b.ts': 'b1\n' } })
  reviewed(change, finding('F1', 'HIGH', { line: 1 }), finding('F2', 'HIGH', { file: 'src/b.ts', line: 1 }), finding('F3', 'CRITICAL'))
  const plan = R(change, 'fixplan', '--change', 'add-x', '--round', '1')
  // One fixer at a time, in one worktree: same-file findings adjacent, the first file first.
  assert.deepEqual([plan.next.name, plan.fixes.map((e) => e.name)], ['ai-fix F1 r1', ['ai-fix F1 r1', 'ai-fix F3 r1', 'ai-fix F2 r1']])
  const fixFile = (name, value, id = value.finding) => R(change, 'fix', '--change', 'add-x', '--round', '1', '--finding', id, '--file', reply(change, name, value))
  const old = git(change, 'rev-parse', 'HEAD~1')
  const cls = { defectClass: 'a line is read before its check', instances: [{ file: 'src/a.ts', line: 1, state: 'fixed' }] }
  const outOfRange = fixFile('x1', { finding: 'F1', outcome: 'fixed', sha: old, failureMode: 'm', ...cls })
  assert.deepEqual([outOfRange.ok, outOfRange.retry, outOfRange.next], [false, true, 'retry'])
  assert.match(outOfRange.errors[0], /is not in round 1's fix range/)
  const unknown = fixFile('x2', { finding: 'F9', outcome: 'fixed', sha: old, failureMode: 'm', ...cls })
  assert.deepEqual([unknown.retry, unknown.next], [false, 'stop'])
  assert.match(unknown.error, /F9 is not a finding of round 1/)
  const good = fix(change, 1, 'F1', { 'src/a.ts': 'a1 fixed again\na2\n', 'src/a.test.ts': 'test\n' })
  assert.deepEqual([good.out.ok, good.out.tests], [true, ['src/a.test.ts']])
  const reused = fixFile('x3', { finding: 'F3', outcome: 'fixed', sha: good.sha, failureMode: 'm', ...cls })
  assert.deepEqual([reused.retry, reused.next], [true, 'retry'])
  assert.match(reused.errors[0], /already the fix of F1/)
  const closed = fixFile('x4', { finding: 'F1', outcome: 'fixed', sha: good.sha, failureMode: 'm', ...cls })
  assert.deepEqual([closed.retry, closed.next], [false, 'stop'])
  assert.match(closed.error, /F1 is already fixed in/)
  const claim = fixFile('x5', { finding: 'F2', outcome: 'false-positive', failureMode: 'b1 is never null', argument: 'src/b.ts:1 is a constant' })
  assert.deepEqual([claim.ok, claim.awaiting], [true, 'developer'])
  assert.match(claim.next, /ruling --change add-x --finding F2 --as dismissed/)
  const again = R(change, 'fixplan', '--change', 'add-x', '--round', '1')
  assert.deepEqual([again.next.finding, again.fixes.map((e) => e.finding), again.awaitingDeveloper], ['F3', ['F3'], [{ finding: 'F2', argument: 'src/b.ts:1 is a constant' }]])
  const second = fixFile('x6', '{"finding": "F3"}', 'F3')
  assert.deepEqual([second.stopped, second.next], [true, 'stop'])
  assert.match(second.error, /a second invalid reply from ai-fix F3 r1 stops the stage/)
  assert.equal(isTestFile('apps/x/__tests__/a.spec.mjs') && isTestFile('pkg/a_test.go') && !isTestFile('src/latest.ts'), true)
})

test('a fix commit touches the finding file, its tests or both; another source file or an unrelated test is refused with a retry, then a stop', () => {
  const change = setup({ files: { 'src/a.ts': 'a1\na2\n', 'src/b.ts': 'b1\n' } })
  reviewed(change, finding('F1', 'HIGH', { line: 1, title: 'line 1 has no test' }), finding('F2', 'HIGH'), finding('F3', 'HIGH', { line: 1 }))
  // A missing test is fixed by a commit that touches only the tests of the named file.
  const tested = fix(change, 1, 'F1', { 'src/__tests__/a.spec.ts': 'test a1\n', 'src/a.variant.spec.ts': 'test a1 variant\n', 'tests/test_a.py': 'test a1\n' })
  const testPaths = ['src/__tests__/a.spec.ts', 'src/a.variant.spec.ts', 'tests/test_a.py']
  assert.deepEqual([tested.out.ok, tested.out.files, tested.out.tests], [true, testPaths, testPaths])
  // Another source file, alone or beside the named one, is refused; the finding keeps its one retry.
  const source = fix(change, 1, 'F2', { 'src/a.ts': 'a1\na2 fixed\n', 'src/b.ts': 'b1 too\n' })
  assert.deepEqual([source.out.ok, source.out.retry, source.out.next, source.out.name], [false, true, 'retry', 'ai-fix F2 r1'])
  assert.match(source.out.errors[0], /touches src\/b\.ts, which is neither src\/a\.ts, nor the file of a fixed instance, nor a test of either; a fix commit touches its finding's file, the files of its fixed instances and their tests only/)
  // A test-only commit whose tests are another file's is refused too.
  const unrelated = fix(change, 1, 'F3', { 'src/b.test.ts': 'test b1\n' })
  assert.deepEqual([unrelated.out.ok, unrelated.out.retry, unrelated.out.next], [false, true, 'retry'])
  assert.match(unrelated.out.errors[0], /touches src\/b\.test\.ts, which is neither src\/a\.ts, nor the file of a fixed instance, nor a test of either/)
  // The second refused commit of one finding stops the stage.
  const stop = fix(change, 1, 'F3', { 'src/b.ts': 'b1 changed\n' })
  assert.deepEqual([stop.out.ok, stop.out.retry, stop.out.stopped, stop.out.next], [false, undefined, true, 'stop'])
  assert.match(stop.out.error, /a second invalid reply from ai-fix F3 r1 stops the stage/)
  const stopped = fix(change, 1, 'F2', { 'src/a.ts': 'a1\na2 fixed again\n' })
  assert.deepEqual([stopped.out.ok, stopped.out.stopped, stopped.out.next], [false, true, 'stop'])
  assert.match(stopped.out.error, /the review stage of add-x stopped/)
})

test('a fix commit may touch the files of its fixed instances; a fixed instance outside the commit, or a left one in a file of the range, is refused', () => {
  const change = setup({ files: { 'src/a.ts': 'a1\na2\n', 'src/b.ts': 'b1\nb2\n' } })
  reviewed(change, finding('F1', 'HIGH'), finding('F2', 'HIGH'), finding('F3', 'HIGH'))
  const defectClass = 'a null input crashes the page'
  // One commit fixes the finding's place and another instance of its class in another file.
  const instances = [
    { file: 'src/a.ts', line: 2, state: 'fixed' },
    { file: 'src/b.ts', line: 2, state: 'fixed' },
    { file: 'a.txt', line: 1, state: 'left', reason: 'code from before the change' }
  ]
  const both = fix(change, 1, 'F1', { 'src/a.ts': 'a1\na2 fixed\n', 'src/b.ts': 'b1\nb2 fixed\n' }, 'a null input crashed the page', instances, defectClass)
  assert.deepEqual([both.out.ok, both.out.files, both.out.tests], [true, ['src/a.ts', 'src/b.ts'], []], both.out.error)
  const previous = previousFindings(change, 'add-x', liveState(change, 'add-x'), 2)[0]
  assert.deepEqual([previous.id, previous.defectClass, previous.instances], ['F1', defectClass, instances])
  // A commit over an instance file only leaves the finding's own place: refused, with a retry.
  const elsewhere = fix(change, 1, 'F3', { 'src/b.ts': 'b1 fixed\nb2 fixed\n' }, 'm', [{ file: 'src/b.ts', line: 1, state: 'fixed' }])
  assert.deepEqual([elsewhere.out.ok, elsewhere.out.next], [false, 'retry'])
  assert.match(elsewhere.out.errors[0], /^\$\.sha: [0-9a-f]{7} touches neither src\/a\.ts, the file F3 names, nor a test of it; a fix commit fixes its finding's own place$/)
  // A fixed instance whose file the commit does not touch is refused, with the finding's retry.
  const own = { file: 'src/a.ts', line: 2, state: 'fixed' }
  const missed = fix(change, 1, 'F2', { 'src/a.ts': 'a1\na2 fixed again\n' }, 'm', [own, { file: 'src/b.ts', line: 1, state: 'fixed' }])
  assert.deepEqual([missed.out.ok, missed.out.next], [false, 'retry'])
  assert.match(missed.out.errors[0], /^\$\.instances\[1\]: src\/b\.ts is a fixed instance, but [0-9a-f]{7} touches neither it nor a test of it$/)
  // A left instance in a file the review range changed is refused: it is the change's own code.
  const left = fix(change, 1, 'F2', { 'src/a.ts': 'a1\na2 fixed twice\n' }, 'm', [own, { file: 'src/b.ts', line: 1, state: 'left', reason: 'another module' }])
  assert.deepEqual([left.out.ok, left.out.next], [false, 'stop'])
  assert.match(left.out.errors[0], /src\/b\.ts is changed by the review range .*; an instance there is fixed, never left/)
})

test("a fix's instance paths are read as repository paths; one outside the repository, or a left file that does not exist, is refused", () => {
  const change = setup({ files: { 'src/a.ts': 'a1\na2\n', 'src/b.ts': 'b1\nb2\n' } })
  reviewed(change, finding('F1', 'HIGH'))
  const own = { file: './src/a.ts', line: 2, state: 'fixed' }
  const left = (file) => ({ file, line: 1, state: 'left', reason: 'older code' })
  // `src//b.ts` is src/b.ts, a file of the range; the other two name no file of the repository.
  const bad = fix(change, 1, 'F1', { 'src/a.ts': 'a1\na2 fixed\n' }, 'm', [own, left('src//b.ts'), left('../outside.ts'), left('src/gone.ts')])
  assert.deepEqual([bad.out.ok, bad.out.next], [false, 'retry'])
  assert.equal(bad.out.errors.length, 3, bad.out.errors.join('\n'))
  assert.match(bad.out.errors[0], /^\$\.instances\[1\]: src\/\/b\.ts is changed by the review range .*; an instance there is fixed, never left$/)
  assert.equal(bad.out.errors[1], '$.instances[2]: ../outside.ts is not a path inside the repository')
  assert.equal(bad.out.errors[2], `$.instances[3]: src/gone.ts does not exist in ${change}`)
  // `./` is dropped before the paths are compared: the fixed instance is the commit's file.
  const good = fix(change, 1, 'F1', { 'src/a.ts': 'a1\na2 fixed again\n' }, 'm', [own, left('./a.txt')])
  assert.deepEqual([good.out.ok, good.out.files], [true, ['src/a.ts']], good.out.error)
})

test('a test of a file is a test file named after it', () => {
  assert.equal(isTestOf('src/__tests__/review-state.spec.mjs', 'src/lib/review-state.mjs'), true)
  assert.equal(isTestOf('src/a.test.ts', 'src/a.ts'), true)
  assert.equal(isTestOf('pkg/a_test.go', 'pkg/a.go'), true)
  assert.equal(isTestOf('tests/test_a.py', 'a.py'), true)
  assert.equal(isTestOf('src/a.service.spec.ts', 'src/a.service.ts'), true)
  assert.equal(isTestOf('src/b.test.ts', 'src/a.ts'), false)
  assert.equal(isTestOf('src/a.ts', 'src/a.ts'), false)
  assert.equal(isTestOf('src/a-helper.ts', 'src/a.ts'), false)
  for (const [test, file] of [['src/Name.variant.spec.tsx', 'src/Name.tsx'], ['src/Name.a.b-c.test.ts', 'src/Name.ts'], ['src/a.service.spec.ts', 'src/a.ts'], ['app/[id].spec.tsx', 'app/[id].tsx'], ['app/[id].variant.spec.tsx', 'app/[id].tsx'], ['src/a+b.spec.ts', 'src/a+b.ts']]) {
    assert.equal(isTestOf(test, file), true, test)
  }
  for (const [test, file] of [['src/a-b.spec.ts', 'src/a.ts'], ['src/Name.variant.tsx', 'src/Name.tsx'], ['app/x.spec.tsx', 'app/[x].tsx'], ['src/aab.spec.ts', 'src/a+b.ts']]) {
    assert.equal(isTestOf(test, file), false, test)
  }
})

test('a false-positive claim the developer rejects is listed again as a fix, with the argument and the decision; --also is kept', () => {
  const change = setup({ files: { 'src/a.ts': 'a1\na2\n', 'src/b.ts': 'b1\n' } })
  reviewed(change, finding('F1', 'HIGH', { file: 'src/b.ts', line: 1 }), finding('F2', 'LOW', { line: 1 }))
  assert.deepEqual(R(change, 'fixplan', '--change', 'add-x', '--round', '1', '--also', 'F2').fixes.map((e) => e.finding), ['F1', 'F2'])
  const claim = { finding: 'F1', outcome: 'false-positive', failureMode: 'b1 is never null', argument: 'src/b.ts:1 is a constant' }
  R(change, 'fix', '--change', 'add-x', '--round', '1', '--finding', 'F1', '--file', reply(change, 'fp1', claim))
  const waiting = R(change, 'fixplan', '--change', 'add-x', '--round', '1')
  assert.deepEqual([waiting.next.finding, waiting.awaitingDeveloper.map((c) => c.finding)], ['F2', ['F1']])
  const ruling = rule(change, { finding: 'F1', as: 'fix', decision: 'b1 is read from the request' })
  const listed = R(change, 'fixplan', '--change', 'add-x', '--round', '1')
  assert.deepEqual([listed.next.finding, listed.awaitingDeveloper], ['F1', []])
  assert.deepEqual(listed.next.rejected, { argument: 'src/b.ts:1 is a constant', decision: 'b1 is read from the request', ruling: ruling.id })
  assert.match(R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'dismissed').error, /ruled F1 fix .*, not dismissed/)
  // A second claim after the ruling waits for the developer again. The claim's time is strictly
  // later than the ruling's, never the same millisecond.
  while (new Date().toISOString() <= ruling.at);
  R(change, 'fix', '--change', 'add-x', '--round', '1', '--finding', 'F1', '--file', reply(change, 'fp2', claim))
  assert.deepEqual(R(change, 'fixplan', '--change', 'add-x', '--round', '1').awaitingDeveloper.map((c) => c.finding), ['F1'])
})

test('an open blocking finding makes a BLOCKED record, not a refusal; a fix no round re-reviewed blocks it too', () => {
  const change = setup({ files: { 'src/a.ts': 'a1\na2\n', 'src/b.ts': 'b1\n' } })
  reviewed(change, finding('F1', 'HIGH'), finding('F2', 'HIGH', { file: 'src/b.ts', line: 1 }))
  R(change, 'fix', '--change', 'add-x', '--round', '1', '--finding', 'F2', '--file', reply(change, 'fp', { finding: 'F2', outcome: 'false-positive', failureMode: 'm', argument: 'a' }))
  fix(change, 1, 'F1', { 'src/a.ts': 'a1\na2 fixed\n' })
  runSuite(change)
  const out = R(change, 'assemble', '--change', 'add-x')
  assert.deepEqual([out.ok, out.verdict], [true, 'BLOCKED'])
  assert.deepEqual(out.outstanding.map((o) => o.slice(0, 2)), ['F2', 'F1'])
  assert.match(out.outstanding[0], /a false-positive claim waiting for the developer/)
  assert.match(out.outstanding[1], /not re-reviewed; open round 2/)
  assert.doesNotMatch(out.report, /archive/)
  const md = readFileSync(join(change, out.file), 'utf8')
  assert.match(md, /\| F2 \| 1 \| HIGH \| `src\/b\.ts:1` \| title F2 \| outstanding \|/)
  assert.match(md, /## Outstanding\n\n- F2: open HIGH finding/)
  assert.equal(R(change, 'check', '--file', out.file).verdict, 'BLOCKED')
})

// ---------------------------------------------------------------- dispositions

test('dismissed needs the developer ruling of this run and a committed marker covering the line, or no line to mark', () => {
  const change = setup({ files: { 'src/a.ts': 'const a = 1\nconst b = run(x)\nconst c = 3\n' } })
  rule(change, { finding: 'F1', as: 'dismissed', decision: 'a ruling of an earlier run' })
  reviewed(change, finding('F1', 'HIGH', { key: 'CWE-95' }), finding('F2', 'HIGH', { line: null }), finding('F3', 'LOW', { line: 3 }))
  const none = R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'dismissed')
  assert.match(none.error, /F1 has no developer ruling in this review/)
  assert.match(none.rulingCommand, /ledger\.mjs ruling --change add-x --finding F1 --as dismissed --decision/)
  rule(change, { finding: 'F1', as: 'accepted', decision: 'x' })
  assert.match(R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'dismissed').error, /the developer ruled F1 accepted \(ruling-2\), not dismissed/)
  rule(change, { finding: 'F1', as: 'dismissed', decision: 'x is a constant here' })
  const unmarked = R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'dismissed')
  assert.match(unmarked.error, /no committed ADF IGNORE CWE-95 marker covers src\/a\.ts:2 at HEAD/)
  assert.equal(unmarked.markCommand, 'review.mjs mark --file src/a.ts --line 2 --key CWE-95 --reason "<the developer\'s reason>" --commit')
  R(change, 'mark', '--file', 'src/a.ts', '--line', '2', '--key', 'CWE-79', '--reason', 'another key', '--commit')
  assert.match(R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'dismissed').error, /covers src\/a\.ts:3 at HEAD \(line 2 when reviewed\)/)
  const marked = R(change, 'mark', '--file', 'src/a.ts', '--line', '3', '--key', 'CWE-95', '--reason', 'x is a constant here', '--commit')
  assert.match(marked.commit, /^[0-9a-f]{40}$/)
  const dismissed = R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'dismissed')
  assert.deepEqual([dismissed.ok, dismissed.marker], [true, { file: 'src/a.ts', line: 3, kind: 'ignore', key: 'CWE-95' }])
  assert.match(R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'dismissed', '--body-file', PROMPT).error, /keeps no body/)
  rule(change, { finding: 'F2', as: 'dismissed', decision: 'the whole module is generated' })
  const lineless = R(change, 'disposition', '--change', 'add-x', '--finding', 'F2', '--as', 'dismissed')
  assert.deepEqual([lineless.ok, lineless.marker, lineless.absent], [true, null, 'the finding names no line'])
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /F3 \(LOW\) has no disposition/)
  write(change, '.superpowers/sdd/add-x/why.txt', 'Cosmetic.\n')
  R(change, 'disposition', '--change', 'add-x', '--finding', 'F3', '--as', 'recorded', '--body-file', sdd(change, 'why.txt'))
  const out = R(change, 'assemble', '--change', 'add-x')
  assert.deepEqual([out.ok, out.verdict], [true, 'PASS'], out.error)
  const md = readFileSync(join(change, out.file), 'utf8')
  assert.match(md, /\| F1 \| 1 \| HIGH \| `src\/a\.ts:2` \| title F1 \| dismissed — x is a constant here; marker ADF IGNORE CWE-95 at `src\/a\.ts:3` \|/)
  assert.match(md, /\| F2 \| 1 \| HIGH \| `src\/a\.ts` \| title F2 \| dismissed — the whole module is generated; no marker: the finding names no line \|/)
  assert.match(md, /## Developer rulings\n\n- `F1` dismissed: x is a constant here \(ruling-3\)\n- `F2` dismissed: the whole module is generated \(ruling-4\)/)
  assert.doesNotMatch(md, /## Suite after the fixes/, 'no fix landed, so no suite run is needed')
  const check = R(change, 'check', '--file', out.file)
  assert.deepEqual([check.dispositions.map((d) => d.kind), check.warnings], [['dismissed', 'dismissed', 'recorded'], []])
})

test('a dismissed line gone from HEAD needs no marker; a file with no comment syntax cannot be dismissed', () => {
  const change = setup({ files: { 'src/a.ts': 'one\ntwo\nthree\n', 'data/x.json': '{\n  "a": 1\n}\n' } })
  reviewed(change)
  const head = git(change, 'rev-parse', 'HEAD')
  commitIn(change, 'src/a.ts', 'zero\none\nthree\n', 'edit')
  assert.deepEqual(markerCheck(change, head, finding('F1', 'HIGH', { line: 2 })), { absent: 'line 2 of src/a.ts was changed or removed after the review' })
  assert.throws(() => markerCheck(change, head, finding('F1', 'HIGH', { line: 3 })), /covers src\/a\.ts:3 at HEAD \(line 3 when reviewed\)/)
  assert.deepEqual(markerCheck(change, head, finding('F1', 'HIGH', { file: 'src/gone.ts', line: 1 })), { absent: 'src/gone.ts is not in the reviewed commit' })
  assert.throws(() => markerCheck(change, head, finding('F1', 'HIGH', { file: 'data/x.json', line: 2 })), /no comment syntax.*accepted instead/)
  assert.equal(mapLine('@@ -0,0 +1 @@\n', 5), 6)
  assert.equal(mapLine('@@ -3 +3 @@\n', 3), null)
  assert.equal(mapLine('@@ -3 +3 @@\n', 4), 4)
  assert.equal(mapLine('@@ -2,2 +1,0 @@\n@@ -9,0 +8,3 @@\n', 5), 3)
  assert.equal(mapLine('@@ -2,2 +1,0 @@\n@@ -9,0 +8,3 @@\n', 10), 11)
})

test('accepted needs a ruling and closes a blocking finding; recorded is for a non-blocking severity with a body', () => {
  const change = setup()
  reviewed(change, finding('F1', 'HIGH'), finding('F2', 'LOW'))
  assert.match(R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'recorded', '--body-file', PROMPT).error, /HIGH, a blocking severity/)
  assert.match(R(change, 'disposition', '--change', 'add-x', '--finding', 'F2', '--as', 'recorded').error, /needs --body-file/)
  assert.match(R(change, 'disposition', '--change', 'add-x', '--finding', 'F9', '--as', 'recorded').error, /F9 is not a stored finding/)
  assert.match(R(change, 'disposition', '--change', 'add-x', '--finding', 'F2', '--as', 'fixed').error, /--as must be dismissed, accepted or recorded/)
  assert.match(R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'accepted').error, /no developer ruling/)
  rule(change, { finding: 'F1', as: 'accepted', decision: 'the endpoint is internal until the gateway lands' })
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /F1: the developer ruled it accepted \(ruling-1\); apply it/)
  write(change, '.superpowers/sdd/add-x/f1.txt', 'Follow-up: the gateway change.\n')
  assert.equal(R(change, 'disposition', '--change', 'add-x', '--finding', 'F1', '--as', 'accepted', '--body-file', sdd(change, 'f1.txt')).disposition, 'accepted — the endpoint is internal until the gateway lands')
  R(change, 'disposition', '--change', 'add-x', '--finding', 'F2', '--as', 'recorded', '--body-file', PROMPT)
  const out = R(change, 'assemble', '--change', 'add-x')
  assert.equal(out.verdict, 'PASS', out.error)
  const md = readFileSync(join(change, out.file), 'utf8')
  assert.match(md, /### F1\. `src\/a\.ts:2` — accepted\n\nHIGH, Bugs: title F1\n\nbody F1\n\nWhy it was left: the endpoint is internal until the gateway lands\n\nFollow-up: the gateway change\./)
  assert.match(md, /### F2\. `src\/a\.ts:2` — recorded, non-blocking/)
})

// ---------------------------------------------------------------- rounds, slices, ranges

test('three rounds at most; the developer ruling allows a fourth, and the record names it', () => {
  const change = setup()
  reviewed(change, finding('F1', 'HIGH'))
  fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 r1\nline3\n' })
  for (const k of [2, 3]) {
    assert.equal(R(change, 'round', '--change', 'add-x').round, k)
    R(change, 'input', '--round', String(k), '--change', 'add-x', '--prompt', PROMPT)
    const stored = R(change, 'response', '--change', 'add-x', '--round', String(k), '--file', reply(change, `ai-review-r${k}`, findings(finding('F1', 'HIGH'))))
    assert.deepEqual(stored.ids, [`F${k}`])
    assert.equal(R(change, 'fixplan', '--change', 'add-x', '--round', String(k)).next.level, 'architecture')
    fix(change, k, `F${k}`, { 'src/a.ts': `line1\nline2 r${k}\nline3\n` })
  }
  const capped = R(change, 'round', '--change', 'add-x')
  assert.deepEqual([capped.ok, capped.escalate], [false, true])
  assert.match(capped.error, /round 4 is past the cap of 3/)
  assert.match(capped.rulingCommand, /--check review-round-4/)
  rule(change, { check: 'review-round-4', reason: 'the third fix is a one-line guard' })
  assert.deepEqual(R(change, 'round', '--change', 'add-x').ruling, { id: 'ruling-1', reason: 'the third fix is a one-line guard' })
  R(change, 'input', '--round', '4', '--change', 'add-x', '--prompt', PROMPT)
  R(change, 'response', '--change', 'add-x', '--round', '4', '--file', reply(change, 'ai-review-r4', findings()))
  runSuite(change)
  const out = R(change, 'assemble', '--change', 'add-x')
  assert.deepEqual([out.verdict, out.rounds], ['PASS', 4], out.error)
  const md = readFileSync(join(change, out.file), 'utf8')
  assert.match(md, /\*\*Round cap\*\*: 3, passed by the developer's ruling: round 4 \(ruling-1: the third fix is a one-line guard\)/)
  assert.match(md, /- `review-round-4`: the third fix is a one-line guard \(ruling-1\)/)
})

test('slices need the developer approval; each slice reply is stored, and the merge renumbers the findings in slice order', () => {
  const change = setup({ files: { 'apps/client/a.ts': 'a\n'.repeat(60), 'apps/server/b.ts': 'b\n'.repeat(60) }, review: { maxBytes: 300 } })
  const start = R(change, 'start', '--change', 'add-x')
  assert.equal(start.over, true)
  const n = start.slices.length
  assert.ok(n >= 2)
  R(change, 'round', '--change', 'add-x')
  const unapproved = R(change, 'input', '--round', '1', '--slice', '1', '--change', 'add-x', '--prompt', PROMPT)
  assert.deepEqual([unapproved.ok, unapproved.needsRuling, unapproved.proof.ok], [false, true, true])
  assert.match(unapproved.rulingCommand, /--check review-slices/)
  rule(change, { check: 'review-slices', reason: 'one reviewer per app' })
  for (let s = 1; s <= n; s++) assert.equal(R(change, 'input', '--round', '1', '--slice', String(s), '--change', 'add-x', '--prompt', PROMPT).file, join(reviewDir(change, 'add-x'), `input-r1-s${s}.md`))
  const store = (s, value) => R(change, 'response', '--change', 'add-x', '--round', '1', '--slice', String(s), '--file', reply(change, `ai-review-r1-s${s}`, value))
  assert.match(R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'x', findings())).error, new RegExp(`goes by ${n} slices`))
  const first = store(1, findings(finding('F1', 'LOW'), finding('F2', 'LOW')))
  assert.deepEqual([first.complete, first.missing], [false, Array.from({ length: n - 1 }, (_, i) => i + 2)])
  assert.match(store(1, findings()).error, /already stored/)
  let last
  for (let s = 2; s <= n; s++) last = store(s, findings(finding('F1', 'MEDIUM', { file: `slice${s}.ts` })))
  assert.equal(last.complete, true)
  assert.deepEqual(last.ids, Array.from({ length: n + 1 }, (_, i) => `F${i + 1}`))
  assert.deepEqual(last.renumbered.F3, { slice: 2, id: 'F1' })
  const stored = JSON.parse(readFileSync(last.findingsFile, 'utf8'))
  assert.deepEqual(stored.findings.map((f) => f.file), ['src/a.ts', 'src/a.ts', ...Array.from({ length: n - 1 }, (_, i) => `slice${i + 2}.ts`)])
  assert.match(stored.summary, /^Slice 1: Reviewed\./)
})

test('an explicit range for a change needs the developer ruling, and the record names it', () => {
  const change = setup()
  const base = git(change, 'rev-parse', 'HEAD~2')
  const refused = R(change, 'start', '--change', 'add-x', '--range', `${base}..HEAD`)
  assert.match(refused.error, /an explicit range for add-x needs the developer's ruling/)
  rule(change, { check: 'review-range', reason: 'the code reached develop outside apply' })
  const out = R(change, 'start', '--change', 'add-x', '--range', `${base}..HEAD`)
  assert.deepEqual([out.ok, out.range.from, out.rangeRuling], [true, 'range', { id: 'ruling-1', reason: 'the code reached develop outside apply' }])
  R(change, 'round', '--change', 'add-x')
  R(change, 'input', '--round', '1', '--change', 'add-x', '--prompt', PROMPT)
  R(change, 'response', '--change', 'add-x', '--round', '1', '--file', reply(change, 'r', findings()))
  const md = readFileSync(join(change, R(change, 'assemble', '--change', 'add-x').file), 'utf8')
  assert.match(md, new RegExp(`\\*\\*Range\\*\\*: \`${base}\\.\\.[0-9a-f]{40}\` \\(an explicit range, ruling-1: the code reached develop outside apply\\)`))
})

// ---------------------------------------------------------------- the record's refusals

test('an empty filtered diff is recorded as not reviewed, PASS with zero counts', () => {
  const { change } = host()
  commitAll(change, { 'docs/guide.md': 'prose\n' })
  assert.equal(R(change, 'start', '--change', 'add-x').empty, true)
  assert.match(R(change, 'round', '--change', 'add-x').error, /empty: nothing to review; record it with assemble --change add-x --not-reviewed/)
  assert.match(R(change, 'assemble', '--change', 'add-x', '--not-reviewed', ' ').error, /needs the reason/)
  const out = R(change, 'assemble', '--change', 'add-x', '--not-reviewed', 'The change is documentation only.', '--commit')
  assert.deepEqual([out.ok, out.verdict, out.rounds], [true, 'PASS', 0], out.error)
  const md = readFileSync(join(change, out.file), 'utf8')
  assert.match(md, /\*\*Rounds\*\*: `0`/)
  assert.match(md, /\| — \| — \| — \| — \| — \| no findings \|/)
  assert.match(md, /## Not reviewed\n\nThe filtered diff was empty: no reviewer was dispatched\. The change is documentation only\.\n\nThe review filter excluded \d+ of the \d+ changed file\(s\)\./)
  assert.deepEqual(checkRecord(md).counts, { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 })
  const code = setup()
  R(code, 'start', '--change', 'add-x')
  assert.match(R(code, 'assemble', '--change', 'add-x', '--not-reviewed', 'x').error, /is not empty \(1 file\(s\)\): it is reviewed/)
})

test('assemble refuses a dirty tree and a commit no round reviewed; a marker-only commit is no such commit', () => {
  const change = setup()
  reviewed(change)
  assert.equal(R(change, 'assemble', '--change', 'add-x').verdict, 'PASS')
  write(change, 'src/a.ts', 'dirty\n')
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /changes outside adf\/changes\/add-x\/review\.md: src\/a\.ts/)
  git(change, 'checkout', '--', 'src/a.ts')
  R(change, 'mark', '--file', 'src/a.ts', '--line', '1', '--key', 'CWE-1', '--reason', 'r', '--commit')
  assert.equal(R(change, 'assemble', '--change', 'add-x').verdict, 'PASS')
  const stray = commitIn(change, 'src/z.ts', 'new code\n', 'more work')
  assert.match(R(change, 'assemble', '--change', 'add-x').error, new RegExp(`no round reviewed and that are not a recorded fix: ${stray.slice(0, 7)}`))
  assert.match(R(change, 'round', '--change', 'add-x').error, /left nothing to re-review/)
})

// A tick of tasks.md, a verify record or a file the review's filter drops is nothing a round
// reads: it never makes the review start again.
test('a commit of the change record or of files the filter excludes after round 1 does not block assemble', () => {
  const change = setup()
  reviewed(change)
  commitIn(change, 'adf/changes/add-x/tasks.md', '- [x] 1.1 done\n', 'chore: tick')
  commitIn(change, 'docs/guide.md', 'prose\n', 'docs: guide')
  assert.equal(R(change, 'assemble', '--change', 'add-x').verdict, 'PASS')
})

test('re-entry after a PASS record: start reports the record stands while only record commits followed it', () => {
  const change = setup()
  reviewed(change)
  const record = R(change, 'assemble', '--change', 'add-x', '--commit')
  assert.equal(record.verdict, 'PASS')
  const reviewedAt = git(change, 'rev-parse', 'HEAD~1')
  commitIn(change, 'adf/changes/add-x/tasks.md', '- [x] 1.1 done\n', 'chore: tick')
  const startFile = join(reviewDir(change, 'add-x'), 'start.json')
  const run = readFileSync(startFile, 'utf8')
  const again = R(change, 'start', '--change', 'add-x')
  assert.deepEqual([again.ok, again.recordStands, again.record], [true, true, { file: 'adf/changes/add-x/review.md', verdict: 'PASS', commit: reviewedAt }])
  assert.match(again.next, /the record stands/)
  assert.equal(readFileSync(startFile, 'utf8'), run, 'the run is left as it was')
  // --fresh is the developer's request for a new review: it overrides a standing record.
  const forced = R(change, 'start', '--change', 'add-x', '--fresh')
  assert.deepEqual([forced.ok, forced.recordStands, forced.counts.kept], [true, undefined, 1])
  assert.notEqual(readFileSync(startFile, 'utf8'), run)
  // New code after the PASS: the record no longer stands, and start --fresh starts again.
  R(change, 'round', '--change', 'add-x')
  commitIn(change, 'src/b.ts', 'new code\n', 'more work')
  assert.match(R(change, 'start', '--change', 'add-x').error, /pass --fresh/)
  const fresh = R(change, 'start', '--change', 'add-x', '--fresh')
  assert.deepEqual([fresh.ok, fresh.recordStands], [true, undefined])
})

test('the suite after the fixes runs with the base check; a new failure blocks unless the developer rules on it', () => {
  const change = setup({ command: 'test ! -f src/a.test.ts' })
  reviewed(change, finding('F1', 'HIGH'))
  fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 fixed\nline3\n', 'src/a.test.ts': 'x\n' })
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /suite has not run/)
  R(change, 'round', '--change', 'add-x')
  R(change, 'input', '--round', '2', '--change', 'add-x', '--prompt', PROMPT)
  R(change, 'response', '--change', 'add-x', '--round', '2', '--file', reply(change, 'r2', findings()))
  const ran = runSuite(change)
  assert.deepEqual([ran.ok, ran.status, ran.section.base.exit, ran.section.file], [false, 'fail', 0, '.superpowers/sdd/add-x/review/suite.json'])
  const blocked = R(change, 'assemble', '--change', 'add-x')
  assert.equal(blocked.verdict, 'BLOCKED')
  assert.match(blocked.outstanding[0], /^the suite after the fixes: fail/)
  rule(change, { check: 'review-suite', reason: 'the flag test is the pending fixture' })
  const ruled = R(change, 'assemble', '--change', 'add-x')
  assert.equal(ruled.verdict, 'PASS')
  assert.match(readFileSync(join(change, ruled.file), 'utf8'), /- `review-suite`: the flag test is the pending fixture \(ruling-1\)[\s\S]*## Suite after the fixes[\s\S]*- base check: `develop`/)
  commitIn(change, 'src/a.ts', 'line1\nline2 fixed\nline3 more\n', 'fix: more')
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /no round reviewed/)
})

// ---------------------------------------------------------------- check

// A review record with a findings table of no Round column, as records before the column were.
const reviewRecord = (verdict, extra = '') =>
  [
    '# AI Code Review Record',
    '',
    '**Change**: `add-x`',
    '**Reviewed commit**: `6bc8b234687da861a3690611cad0cf5d0309e13c`',
    verdict,
    '',
    '**Rounds**: `2` (one review, one fix round)',
    '',
    '**Counts**: CRITICAL `0` | HIGH `2` | MEDIUM `1` | LOW `0`',
    '',
    '## Findings',
    '',
    '| # | Severity | Where | Disposition |',
    '|---|---|---|---|',
    '| 1 | HIGH | `a.ts:4` | fixed in `abc1234` |',
    '| 2 | HIGH | `b.ts:1` | dismissed — reason; marker ADF IGNORE K1 at `b.ts:1` |',
    '| 3 | MEDIUM | `c.ts` | test added |',
    '| 4 | HIGH | `d.ts` | fixed, abc1234 |',
    '| 5 | HIGH | `e.ts` | fixed in `abc1234` — found by round 2 |',
    '| 6 | HIGH | `f.ts` | dismissed — reason; marker added |',
    extra
  ].join('\n')

test('check reads a record as archive does: the exact verdict token, the sha, the rounds, the counts, the dispositions', () => {
  const ok = checkRecord(reviewRecord('**Verdict**: PASS'))
  assert.deepEqual([ok.ok, ok.verdict, ok.commit, ok.change, ok.rounds, ok.counts], [true, 'PASS', '6bc8b234687da861a3690611cad0cf5d0309e13c', 'add-x', 2, { CRITICAL: 0, HIGH: 2, MEDIUM: 1, LOW: 0 }])
  assert.deepEqual(ok.dispositions.map((d) => [d.id, d.severity, d.where, d.kind]), [['1', 'HIGH', 'a.ts:4', 'fixed'], ['2', 'HIGH', 'b.ts:1', 'dismissed'], ['3', 'MEDIUM', 'c.ts', 'other'], ['4', 'HIGH', 'd.ts', 'other'], ['5', 'HIGH', 'e.ts', 'other'], ['6', 'HIGH', 'f.ts', 'other']])
  // The whole cell is matched against the template's forms, not its first word.
  assert.deepEqual(ok.warnings, ['disposition outside the vocabulary: 3 "test added"; 4 "fixed, abc1234"; 5 "fixed in `abc1234` — found by round 2"; 6 "dismissed — reason; marker added"'])
  const over = reviewRecord('**Verdict**: PASS').replace('**Rounds**: `2` (one review, one fix round)', '**Rounds**: `4`')
  assert.ok(checkRecord(over).warnings.includes("4 rounds, above the round cap of 3, and no **Round cap** line names the developer's ruling"))
  const ruled = over.replace('**Rounds**: `4`', "**Rounds**: `4`\n**Round cap**: 3, passed by the developer's ruling: round 4 (ruling-1: one more)")
  assert.equal(checkRecord(ruled).warnings.some((w) => /round cap/.test(w)), false)
  assert.equal(checkRecord(reviewRecord('**Verdict:** `BLOCKED`')).verdict, 'BLOCKED')
  const template = checkRecord(reviewRecord('**Verdict**: `PASS` | `BLOCKED`'))
  assert.deepEqual([template.ok, template.verdict, template.errors], [false, null, ['the verdict reads "PASS|BLOCKED", not PASS or BLOCKED']])
  assert.equal(checkRecord(reviewRecord('**Verdict**: PASS — nothing blocked')).ok, false)
  assert.deepEqual(checkRecord('**Verdict**: PASS\n').errors, ['no reviewed commit sha'])
  assert.deepEqual(checkRecord('**Verdict**: PASS\n**Reviewed commit**: `abc1234`\n').warnings, ['no **Rounds** count', 'no **Counts** line with the four severities', 'no ## Findings section'])
  assert.ok(checkRecord(reviewRecord('**Verdict**: PASS').replace('fixed in `abc1234` |', 'outstanding |')).warnings.includes('a PASS record lists an outstanding finding'))
})

test('check reads the Round column of each findings row, null without one', () => {
  const table = ['| # | Round | Severity | Where | Title | Disposition |', '|---|---|---|---|---|---|', '| F1 | 1 | HIGH | `a.ts:4` | a title | fixed in `abc1234` |', '| F2 | 2 | HIGH | `a.ts:9` | a title | fixed in `def5678` |'].join('\n')
  const withRound = reviewRecord('**Verdict**: PASS').replace(/\| # \| Severity[\s\S]*$/, table)
  assert.deepEqual(checkRecord(withRound).dispositions.map((d) => [d.id, d.round]), [['F1', 1], ['F2', 2]])
  assert.equal(checkRecord(withRound.replace('| F2 | 2 |', '| F2 | 2b |')).dispositions[1].round, null, 'a cell that is not a whole number')
  assert.deepEqual(checkRecord(reviewRecord('**Verdict**: PASS')).dispositions.map((d) => d.round), [null, null, null, null, null, null])
})

// ---------------------------------------------------------------- a quick change

const QUICK_MD = '## Goal\n\nFix a.\n\n## Scope\n\nsrc/a.ts.\n\n## Plan\n\n1. Fix line 2\n   **Files:** `src/a.ts`\n   **Action:** fix it\n   **Check:** the tests\n\n## Summary\n'

// A quick change: its metadata names the quick schema, its plan is quick.md's.
function setupQuick() {
  const { change } = host({ '.adf.json': '{"base":"develop","schema":"quick"}\n', 'quick.md': QUICK_MD })
  commitAll(change, { 'adf/settings.json': JSON.stringify({ wholeSuiteCommand: 'true' }), 'src/a.ts': 'line1\nline2\nline3\n' })
  return change
}

// The record quick.mjs tests writes: the affected tests command's run at `commit`.
function affectedTests(change, { commit = git(change, 'rev-parse', 'HEAD'), status = 0 } = {}) {
  write(change, '.superpowers/sdd/add-x/quick/tests.json', JSON.stringify({ command: 'node --test src/a.test.ts', commit, status, output: 'ok\n' }))
}

test('a quick change passes with a fixed finding and no second round', () => {
  const change = setupQuick()
  assert.deepEqual(R(change, 'start', '--change', 'add-x').plan, { paths: 1, touched: ['src/a.ts'], untouched: [] })
  reviewed(change, finding('F1', 'HIGH'))
  const { sha, out } = fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 fixed\nline3\n' })
  assert.equal(out.ok, true, out.error)
  affectedTests(change)
  const record = R(change, 'assemble', '--change', 'add-x', '--commit')
  assert.deepEqual([record.ok, record.verdict, record.rounds, record.outstanding], [true, 'PASS', 1, []], record.error)
  const md = readFileSync(join(change, record.file), 'utf8')
  assert.match(md, new RegExp(`\\| F1 \\| 1 \\| HIGH \\| \`src/a\\.ts:2\` \\| title F1 \\| fixed in \`${sha.slice(0, 7)}\`, not re-reviewed \\(quick task\\) \\|`))
  assert.match(md, /## Affected tests after the fixes\n\n- command: `node --test src\/a\.test\.ts`; ran at `[0-9a-f]{40}`\n- result: exit 0/)
  assert.doesNotMatch(md, /## Outstanding|## Suite after the fixes/)
  const check = R(change, 'check', '--file', record.file)
  assert.deepEqual([check.ok, check.dispositions.map((d) => d.kind), check.warnings], [true, ['fixed'], []])
})

test('a quick record says that no test ran when no directory of the map took a file', () => {
  const change = setupQuick()
  R(change, 'start', '--change', 'add-x')
  reviewed(change, finding('F1', 'HIGH'))
  fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 fixed\nline3\n' })
  write(change, '.superpowers/sdd/add-x/quick/tests.json', JSON.stringify({ command: 'none: x', commit: git(change, 'rev-parse', 'HEAD'), status: null, output: '', runs: [], uncovered: ['src/a.ts'], dependents: [] }))
  const out = R(change, 'assemble', '--change', 'add-x')
  assert.equal(out.ok, true, out.error)
  assert.match(readFileSync(join(change, 'adf/changes/add-x/review.md'), 'utf8'), /- result: no test ran; changed files that no command tests: src\/a\.ts/)
})

test('a quick change needs the affected tests at HEAD after a fix', () => {
  const change = setupQuick()
  R(change, 'start', '--change', 'add-x')
  reviewed(change, finding('F1', 'HIGH'))
  fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 fixed\nline3\n' })
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /a fix landed and the affected tests have not run after it: quick\.mjs tests --change add-x/)
  affectedTests(change, { status: 1 })
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /the affected tests failed at [0-9a-f]{7} \(exit 1\).*quick\.mjs tests --change add-x/)
  affectedTests(change, { commit: git(change, 'rev-parse', 'HEAD~1') })
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /the affected tests ran at [0-9a-f]{7}, not HEAD [0-9a-f]{7}: run quick\.mjs tests --change add-x again/)
  commitAll(change, { 'src/b.ts': 'b\n' })
  affectedTests(change)
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /commit\(s\) after round 1 that no round reviewed and that are not a recorded fix/)
})

test('a quick change refuses round 2', () => {
  const change = setupQuick()
  R(change, 'start', '--change', 'add-x')
  reviewed(change, finding('F1', 'HIGH'))
  fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 fixed\nline3\n' })
  assert.equal(R(change, 'round', '--change', 'add-x').error, 'a quick task has one review round; take the rest to /adf:propose')
})

// A dependency audit: its metadata names the deps schema; its tests record is deps/tests.json.
function setupDeps() {
  const { change } = host({ '.adf.json': '{"base":"develop","schema":"deps"}\n', 'deps.md': '## Goal\n\nUpdate.\n' })
  commitAll(change, { 'adf/settings.json': JSON.stringify({ wholeSuiteCommand: 'true' }), 'src/a.ts': 'line1\nline2\nline3\n' })
  return change
}

test('a deps change has one round', () => {
  const change = setupDeps()
  R(change, 'start', '--change', 'add-x')
  reviewed(change, finding('F1', 'HIGH'))
  fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 fixed\nline3\n' })
  assert.equal(R(change, 'round', '--change', 'add-x').error, 'a dependency audit has one review round; take the rest to /adf:propose')
})

test('a deps fix needs deps/tests.json at HEAD', () => {
  const change = setupDeps()
  R(change, 'start', '--change', 'add-x')
  reviewed(change, finding('F1', 'HIGH'))
  const { sha } = fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 fixed\nline3\n' })
  const record = (extra) => write(change, '.superpowers/sdd/add-x/deps/tests.json', JSON.stringify({ command: 'npm test', commit: git(change, 'rev-parse', 'HEAD'), status: 0, output: 'ok\n', ...extra }))
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /a fix landed and the affected tests have not run after it: deps\.mjs tests --change add-x/)
  record({ status: 1 })
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /the affected tests failed at [0-9a-f]{7} \(exit 1\).*deps\.mjs tests --change add-x/)
  record({ commit: git(change, 'rev-parse', 'HEAD~1') })
  assert.match(R(change, 'assemble', '--change', 'add-x').error, /not HEAD [0-9a-f]{7}: run deps\.mjs tests --change add-x again/)
  record({})
  const out = R(change, 'assemble', '--change', 'add-x', '--commit')
  assert.deepEqual([out.ok, out.verdict], [true, 'PASS'], out.error)
  // A dependency audit runs the archive steps itself: the next step is its own end step (N7).
  assert.match(out.report, /Next step: \/adf:deps-audit add-x\./)
  assert.doesNotMatch(out.report, /\/adf:archive/)
  const md = readFileSync(join(change, out.file), 'utf8')
  assert.match(md, new RegExp(`fixed in \`${sha.slice(0, 7)}\`, not re-reviewed \\(dependency audit\\)`))
  assert.match(md, /one round \(dependency audit\)/)
  const check = R(change, 'check', '--file', out.file)
  assert.deepEqual([check.ok, check.dispositions.map((d) => d.kind), check.warnings], [true, ['fixed'], []])
})

test('a full change still needs the re-review', () => {
  const change = setup()
  reviewed(change, finding('F1', 'HIGH'))
  fix(change, 1, 'F1', { 'src/a.ts': 'line1\nline2 fixed\nline3\n' })
  assert.equal(runSuite(change).ok, true)
  const out = R(change, 'assemble', '--change', 'add-x')
  assert.deepEqual([out.ok, out.verdict], [true, 'BLOCKED'], out.error)
  assert.match(out.outstanding[0], /^F1: fixed in `[0-9a-f]{7}` and not re-reviewed; open round 2/)
  assert.equal(R(change, 'round', '--change', 'add-x').round, 2)
})
