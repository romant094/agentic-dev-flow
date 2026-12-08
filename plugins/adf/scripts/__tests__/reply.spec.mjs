// lib/reply.mjs, the role table of the apply replies, in real git repositories: the commits read
// from git and bounded by the change's range, the test result from the records `suite.mjs
// covering` wrote, the scope from the plan's **Files:**, each review verdict computed from the
// findings, the re-review's open set, and the sweep's dispositions and verdict.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run as dispatch } from '../dispatch.mjs'
import { parseName } from '../lib/dispatch.mjs'
import { appendScripted } from '../lib/ledger.mjs'
import { checkReply, replyContext, ROLES } from '../lib/reply.mjs'
import { NO_COUNT_LINE, runCovering } from '../lib/suite.mjs'
import { run as runCli, UsageError } from '../reply.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'reply.mjs')
const CHANGE = 'add-x'
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

const PLAN = `# Plan

## Execution Graph

| Group | Tasks | Files | Wave |
|---|---|---|---|
| A | 1, 2 | x | 1 |

---

### Task 1: parser

> Implements \`tasks.md\` 1.1.

**Files:**
- Modify: \`src/a.mjs\` — the parser
- Test: \`test/a.spec.mjs\` — its test

**Level:** mechanical

- [ ] **Step 3: Commit** — \`feat: the parser\`

---

### Task 2: printer

> Implements \`tasks.md\` 1.2.

**Files:**
- Create: \`src/b.mjs\` — the printer

**Level:** integration

- [ ] **Step 2: Commit** — none; this task only checks the printer.
`

// PLAN with an acceptance list on Task 1, a test-first task, and one item of prose on Task 2.
const ACCEPTANCE_PLAN = PLAN.replace(
  '**Level:** mechanical\n',
  '**Level:** mechanical\n\n**Behaviour and acceptance:**\n- parses a date\n- refuses an empty line\n\n- [ ] **Step 1: RED** — a failing test\n- [ ] **Step 2: GREEN** — the parser\n'
).replace('**Level:** integration\n', '**Level:** integration\n\n**Behaviour and acceptance:** prints it.\n')

// The covering runner: `pass`, `fail` (TAP names the failure), `none` (no count line), `zero`
// (a summary of no test).
const RUNNER = `const mode = process.argv[2]
const out = {
  pass: 'ok 1 - parses\\n# tests 1\\n# pass 1\\n# fail 0\\n',
  fail: 'not ok 1 - parses\\n# tests 1\\n# pass 0\\n# fail 1\\n',
  none: 'checked 3 files\\n',
  zero: '# tests 0\\n# pass 0\\n# fail 0\\n'
}
process.stdout.write(out[mode])
process.exit(mode === 'fail' ? 1 : 0)
`

function write(root, file, text) {
  mkdirSync(dirname(join(root, file)), { recursive: true })
  writeFileSync(join(root, file), text)
}

function commit(root, files, message = Object.keys(files)[0]) {
  for (const [file, text] of Object.entries(files)) write(root, file, text)
  git(root, 'add', '--', ...Object.keys(files))
  git(root, 'commit', '-q', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

// A repository whose develop holds the change's records and the runner, with the change branch
// checked out: the change's range is develop..HEAD, and the plan has one group, so every dispatch
// works in the root.
function host(planText = PLAN) {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), 'adf-reply-'))), 'repo')
  execFileSync('git', ['init', '-q', '-b', 'develop', root])
  git(root, 'config', 'user.email', 't@example.com')
  git(root, 'config', 'user.name', 'T')
  write(root, '.gitignore', '.superpowers/\n')
  const init = commit(root, {
    'runner.cjs': RUNNER,
    'src/a.mjs': 'export const a = 1\n',
    [`adf/changes/${CHANGE}/.adf.json`]: `${JSON.stringify({ schema: 'adf', base: 'develop' })}\n`,
    [`adf/changes/${CHANGE}/plan.md`]: planText,
    [`adf/changes/${CHANGE}/tasks.md`]: '- [ ] 1.1 parser\n- [ ] 1.2 printer\n'
  }, 'init')
  git(root, 'checkout', '-q', '-b', `feat/${CHANGE}`)
  return { root, init }
}

const covering = (root, name, mode, now) => runCovering(root, { change: CHANGE, name, command: `node runner.cjs ${mode}`, worktree: root, now }).file
const check = (root, name, reply) => checkReply(parseName(name).role, JSON.stringify(reply), () => replyContext(root, CHANGE, name))
const implReply = (over = {}) => ({ role: 'impl', outcome: 'done', commits: [], testRuns: [], concerns: [], summary: 'Parser added.', ...over })

// ---------------------------------------------------------------- the table

test('the table holds the apply roles and the retro, the v1 spec-merge role gone, each on a schema of its own', () => {
  assert.deepEqual(Object.keys(ROLES), ['impl', 'fix', 'review', 'final-review', 'merge-review', 're-review', 'sweep', 'investigate', 'retro'])
  for (const { schema, check: c, compute } of Object.values(ROLES)) assert.ok(schema.endsWith('.schema.json') && typeof c === 'function' && typeof compute === 'function')
})

test('the schema refuses before any context is read; a role other than the name gives is refused', () => {
  let read = false
  const context = () => {
    read = true
    return {}
  }
  assert.match(checkReply('impl', 'not json', context).errors.join('\n'), /^not JSON: /)
  assert.ok(checkReply('impl', JSON.stringify({ role: 'impl', status: 'DONE' }), context).errors.includes('$: status is not allowed'))
  assert.ok(checkReply('impl', '{"role":"impl","outcome":"done","commits":["abc1234"],"testRuns":["t.json"],"concerns":[],"summary":"s","constructor":1}', context).errors.includes('$: constructor is not allowed'))
  assert.deepEqual(checkReply('impl', JSON.stringify(implReply({ role: 'fix', commits: ['abc1234'], testRuns: ['t.json'] })), context).errors, ['$.role: must be impl, the role of this dispatch'])
  assert.equal(read, false)
  assert.throws(() => checkReply('spec-merge', '{}', context), /no reply checker/)
})

// ---------------------------------------------------------------- impl and fix

test('a done impl is DONE: commits read from git oldest first, the review range, the last run', () => {
  const { root } = host()
  const first = commit(root, { 'test/a.spec.mjs': 'test\n' }, 'test: the parser fails')
  const red = covering(root, 'T1 impl', 'fail', '2026-10-19T10:00:00.000Z')
  const second = commit(root, { 'src/a.mjs': 'export const a = 2\n', [`adf/changes/${CHANGE}/tasks.md`]: '- [x] 1.1 parser\n' }, 'feat: the parser')
  const green = covering(root, 'T1 impl', 'pass', '2026-10-19T10:05:00.000Z')
  // The agent lists them in any order; the red run before the green is TDD's, not a failure.
  const out = check(root, 'T1 impl', implReply({ commits: [second.slice(0, 7), first], testRuns: [green, red] }))
  assert.deepEqual(out.errors, [])
  const r = out.result
  assert.deepEqual([r.status, r.next, r.outOfScope, r.concerns], ['DONE', 'review', [], []])
  assert.deepEqual(r.commits, [
    { sha: first, subject: 'test: the parser fails', files: ['test/a.spec.mjs'] },
    { sha: second, subject: 'feat: the parser', files: [`adf/changes/${CHANGE}/tasks.md`, 'src/a.mjs'] }
  ])
  assert.deepEqual(r.range, { base: git(root, 'rev-parse', `${first}^`), head: second })
  assert.deepEqual(r.tests, {
    result: 'pass',
    counts: { pass: 1, fail: 0, skipped: 0, total: 1 },
    runs: [
      { file: red, command: 'node runner.cjs fail', exit: 1, counts: { pass: 0, fail: 1, skipped: 0, total: 1 }, failing: ['parses'] },
      { file: green, command: 'node runner.cjs pass', exit: 0, counts: { pass: 1, fail: 0, skipped: 0, total: 1 }, failing: [] }
    ]
  })
})

test('in review mode final-only a done impl says next tick; a fix still says re-review', () => {
  const { root } = host()
  const first = commit(root, { 'test/a.spec.mjs': 'test\n' }, 'test: the parser fails')
  const red = covering(root, 'T1 impl', 'fail', '2026-10-19T10:00:00.000Z')
  const second = commit(root, { 'src/a.mjs': 'export const a = 2\n', [`adf/changes/${CHANGE}/tasks.md`]: '- [x] 1.1 parser\n' }, 'feat: the parser')
  const green = covering(root, 'T1 impl', 'pass', '2026-10-19T10:05:00.000Z')
  appendScripted(root, CHANGE, 'review-mode', { mode: 'final-only', source: 'settings' })
  const done = check(root, 'T1 impl', implReply({ commits: [second, first], testRuns: [green, red] }))
  assert.deepEqual([done.errors, done.result.status, done.result.next], [[], 'DONE', 'tick'])
  const blocked = check(root, 'T1 impl', implReply({ outcome: 'blocked', blocker: 'The parser needs the grammar.', commits: [second], testRuns: [red] }))
  assert.deepEqual([blocked.valid, blocked.result.status, blocked.result.next], [true, 'BLOCKED', 'blocked'])
  // The final review's fix loop runs in both modes.
  const third = commit(root, { 'src/a.mjs': 'export const a = 3\n' }, 'fix: the parser')
  const fixRun = covering(root, 'fix r1', 'pass', '2026-10-19T10:10:00.000Z')
  const fix = check(root, 'fix r1', implReply({ role: 'fix', commits: [third], testRuns: [fixRun] }))
  assert.deepEqual([fix.errors, fix.result.status, fix.result.next], [[], 'DONE', 're-review'])
})

test('a sha outside the change range, or no commit at all, is refused', () => {
  const { root, init } = host()
  const sha = commit(root, { 'src/a.mjs': 'export const a = 2\n' })
  const run = covering(root, 'T1 impl', 'pass')
  const errors = check(root, 'T1 impl', implReply({ commits: [sha, init, 'deadbee', sha], testRuns: [run] })).errors
  assert.deepEqual(errors, [
    `$.commits[1]: ${init} lies outside develop..HEAD, the change's commits in ${root}`,
    `$.commits[2]: deadbee is no commit in ${root}`,
    `$.commits[3]: ${sha} is named twice`
  ])
})

test('a done impl with no commit is valid only for a task whose Commit step says none', () => {
  const { root } = host()
  const run = covering(root, 'T2 impl', 'pass')
  const out = check(root, 'T2 impl', implReply({ testRuns: [run] }))
  assert.deepEqual(out.errors, [])
  assert.deepEqual([out.result.status, out.result.next, out.result.commits, out.result.range], ['DONE', 'review', [], null])
  const other = covering(root, 'T1 impl', 'pass')
  assert.deepEqual(check(root, 'T1 impl', implReply({ testRuns: [other] })).errors, [
    "$.commits: a done reply names at least one commit; Task 1's Commit step does not say none"
  ])
})

test('a failing last run, or one that ran no test, is refused for done; blocked keeps it', () => {
  const { root } = host()
  const sha = commit(root, { 'src/a.mjs': 'export const a = 2\n' })
  const green = covering(root, 'T1 impl', 'pass', '2026-10-19T10:00:00.000Z')
  const red = covering(root, 'T1 impl', 'fail', '2026-10-19T10:05:00.000Z')
  assert.deepEqual(check(root, 'T1 impl', implReply({ commits: [sha], testRuns: [green, red] })).errors, [
    `$.testRuns: the last covering run ${red} failed (exit 1, failing parses); a done reply needs a passing run`
  ])
  const zero = covering(root, 'T1 impl', 'zero', '2026-10-19T10:10:00.000Z')
  assert.deepEqual(check(root, 'T1 impl', implReply({ commits: [sha], testRuns: [zero] })).errors, [`$.testRuns: the last covering run ${zero} ran no test`])
  const blocked = check(root, 'T1 impl', implReply({ outcome: 'blocked', blocker: 'The parser needs the grammar.', commits: [sha], testRuns: [red] }))
  assert.deepEqual([blocked.valid, blocked.result.status, blocked.result.next, blocked.result.tests.result, blocked.result.blocker], [true, 'BLOCKED', 'blocked', 'fail', 'The parser needs the grammar.'])
  const context = check(root, 'T1 impl', implReply({ outcome: 'needs-context', blocker: 'Which grammar?' }))
  assert.deepEqual([context.result.status, context.result.next, context.result.range, context.result.tests.result], ['NEEDS_CONTEXT', 'provide-context', null, null])
})

test('the count comes from the last run that printed a count line: a later run with none adds no concern, only uncounted runs add one, and a failed or empty counted run is refused', () => {
  const { root } = host()
  const sha = commit(root, { 'src/a.mjs': 'export const a = 2\n' })
  let minute = 0
  const run = (mode) => covering(root, 'T1 impl', mode, `2026-10-19T10:${String(minute++).padStart(2, '0')}:00.000Z`)
  const reply = (testRuns) => check(root, 'T1 impl', implReply({ commits: [sha], testRuns }))
  // A type check after the tests prints no count line: the tests' run gives the count.
  const counted = reply([run('pass'), run('none')])
  assert.deepEqual(counted.errors, [])
  assert.deepEqual([counted.result.status, counted.result.concerns, counted.result.tests.counts, counted.result.tests.result], ['DONE', [], { pass: 1, fail: 0, skipped: 0, total: 1 }, 'pass'])
  const none = run('none')
  const uncounted = reply([none])
  assert.deepEqual([uncounted.result.status, uncounted.result.concerns, uncounted.result.tests.counts], ['DONE_WITH_CONCERNS', [{ text: NO_COUNT_LINE, file: none, source: 'script' }], null])
  const red = run('fail')
  assert.deepEqual(reply([red, run('none')]).errors, [`$.testRuns: the last run that counted tests, ${red}, failed (exit 1, failing parses); a done reply needs a passing run`])
  const zero = run('zero')
  assert.deepEqual(reply([zero, run('none')]).errors, [`$.testRuns: the last run that counted tests, ${zero}, ran no test`])
})

test('a failed counted run, then a passing counted run, then a run with no count line, is DONE with the passing run\'s count', () => {
  const { root } = host()
  const sha = commit(root, { 'src/a.mjs': 'export const a = 2\n' })
  let minute = 0
  const run = (mode) => covering(root, 'T1 impl', mode, `2026-10-19T11:${String(minute++).padStart(2, '0')}:00.000Z`)
  const red = run('fail')
  const green = run('pass')
  const done = check(root, 'T1 impl', implReply({ commits: [sha], testRuns: [red, green, run('none')] }))
  assert.deepEqual(done.errors, [])
  assert.deepEqual([done.result.status, done.result.concerns, done.result.tests.counts, done.result.tests.result], ['DONE', [], { pass: 1, fail: 0, skipped: 0, total: 1 }, 'pass'])
})

test('a test-run record of another dispatch, outside the tests directory or not a record, is refused', () => {
  const { root } = host()
  const sha = commit(root, { 'src/a.mjs': 'export const a = 2\n' })
  const other = covering(root, 'T2 impl', 'pass')
  write(root, 'run.json', '{}')
  write(root, `.superpowers/sdd/${CHANGE}/tests/T1-impl-broken.json`, '{"command":"x"}')
  const errors = check(root, 'T1 impl', implReply({ commits: [sha], testRuns: [other, 'run.json', `.superpowers/sdd/${CHANGE}/tests/T1-impl-broken.json`] })).errors
  assert.equal(errors[0], `$.testRuns[0]: ${other} is the record of another dispatch, not of T1 impl`)
  assert.equal(errors[1], `$.testRuns[1]: run.json is not a test-run record under .superpowers/sdd/${CHANGE}/tests/`)
  assert.match(errors[2], /^\$\.testRuns\[2\]: .*T1-impl-broken\.json: not a test-run record \(exit\)$/)
})

test('a file outside the task scope, and a run with no count line, make DONE_WITH_CONCERNS', () => {
  const { root } = host()
  const sha = commit(root, { 'src/a.mjs': 'export const a = 2\n', 'src/b.mjs': 'export const b = 1\n', 'README.md': 'x\n' })
  const run = covering(root, 'T1 impl', 'pass')
  const out = check(root, 'T1 impl', implReply({ commits: [sha], testRuns: [run], concerns: [{ text: 'The name is a guess.', file: 'src/a.mjs' }] }))
  assert.deepEqual([out.result.status, out.result.next, out.result.outOfScope], ['DONE_WITH_CONCERNS', 'read-concerns', ['README.md', 'src/b.mjs']])
  assert.deepEqual(out.result.concerns, [
    { text: 'The name is a guess.', file: 'src/a.mjs', source: 'agent' },
    { text: 'changed outside the **Files:** of Task 1', file: 'README.md', source: 'script' },
    { text: 'changed outside the **Files:** of Task 1', file: 'src/b.mjs', source: 'script' }
  ])
  // The final fix is bounded by every task: src/b.mjs is Task 2's.
  const fix = covering(root, 'fix r1', 'none')
  const final = check(root, 'fix r1', implReply({ role: 'fix', commits: [sha], testRuns: [fix] }))
  assert.deepEqual([final.result.status, final.result.next, final.result.outOfScope], ['DONE_WITH_CONCERNS', 'read-concerns', ['README.md']])
  assert.deepEqual(final.result.concerns[0], { text: NO_COUNT_LINE, file: fix, source: 'script' })
  // A fix within its task's files is DONE and goes to its re-review.
  const fixed = commit(root, { 'src/a.mjs': 'export const a = 3\n' })
  const task = check(root, 'T1 fix r1', implReply({ role: 'fix', commits: [fixed], testRuns: [covering(root, 'T1 fix r1', 'pass')] }))
  assert.deepEqual([task.result.status, task.result.next, task.result.range.head], ['DONE', 're-review', fixed])
})

test('in review mode final-only the context refuses a task review and a group loop by name, so reply.mjs check does', () => {
  const { root } = host()
  appendScripted(root, CHANGE, 'review-mode', { mode: 'final-only', source: 'settings' })
  for (const name of ['merge-review A', 're-review A', 're-review A r1', 'fix A r1', 'T1 review', 'T1 re-review r1']) {
    assert.throws(() => replyContext(root, CHANGE, name), (error) => error.message.startsWith(`${name} does not run in review mode final-only`), name)
  }
  write(root, 'r/merge.json', JSON.stringify(asRole(reviewReply([]), 'merge-review')))
  assert.throws(() => runCli(['check', '--change', CHANGE, '--name', 'merge-review A', '--file', 'r/merge.json', '--root', root], { main: root }), /merge-review A does not run in review mode final-only/)
  // The final review and its fix loop are checked as in per-task.
  assert.equal(replyContext(root, CHANGE, 'final-review').reviewMode, 'final-only')
  assert.equal(replyContext(root, CHANGE, 're-review r1').reviewMode, 'final-only')
})

test('the context refuses a task the plan lacks', () => {
  const { root } = host()
  assert.throws(() => replyContext(root, CHANGE, 'T9 impl'), /Task 9 is not in the plan/)
  assert.throws(() => replyContext(root, CHANGE, 'verify c4'), /not the dispatch name of a reply role/)
})

// ---------------------------------------------------------------- reviews

const finding = (over = {}) => ({ severity: 'important', kind: 'quality', category: 'quality', file: 'src/a.mjs', line: 3, title: 'Unchecked error', body: 'The error is dropped.', ...over })
// PLAN's tasks have no acceptance field, so a task review answers an empty list.
const reviewReply = (findings, unverifiable = []) => ({ role: 'review', summary: 'Reviewed.', findings, unverifiable, acceptance: [] })
// A merge or final review built from the same reply carries no acceptance map.
const asRole = ({ acceptance, ...reply }, role) => ({ ...reply, role })
// Records a reply through `dispatch.mjs reply`, so later checks read it from the attempts log.
const recorded = (root, name, value) => {
  const file = join(root, 'replies', `${name.replace(/ /g, '-')}.json`)
  write(root, `replies/${name.replace(/ /g, '-')}.json`, JSON.stringify(value))
  return dispatch(['reply', '--change', CHANGE, '--name', name, '--file', file, '--root', root], { main: root })
}

test('a review computes the spec and quality verdicts, the ids and the result', () => {
  const { root } = host()
  const clean = check(root, 'T1 review', reviewReply([finding({ severity: 'minor' })])).result
  assert.deepEqual([clean.spec, clean.quality, clean.open, clean.deferred, clean.result, clean.subject], ['pass', 'approved', [], ['F1'], 'clean', 'T1'])
  const fix = check(root, 'T1 review', reviewReply([finding({ severity: 'minor', kind: 'spec', category: 'missing' }), finding(), finding({ severity: 'minor', category: 'tests' })])).result
  assert.deepEqual([fix.spec, fix.quality, fix.open, fix.deferred, fix.toRule, fix.result], ['fail', 'needs-fixes', ['F1', 'F2'], ['F3'], [], 'fix'])
  assert.deepEqual(fix.findings.map((f) => [f.id, f.planMandated]), [['F1', false], ['F2', false], ['F3', false]])
  const rule = check(root, 'T1 review', reviewReply([finding(), finding({ severity: 'critical', planMandated: true })])).result
  assert.deepEqual([rule.quality, rule.open, rule.toRule, rule.result], ['needs-fixes', ['F1'], ['F2'], 'rule'])
  const unverifiable = check(root, 'final-review', asRole(reviewReply([], [{ requirement: 'R2', check: 'Run it on the bench.' }]), 'final-review')).result
  assert.deepEqual([unverifiable.spec, unverifiable.quality, unverifiable.result, unverifiable.subject], ['pass', 'approved', 'rule', 'final'])
})

test('a category that disagrees with its kind is refused', () => {
  const { root } = host()
  assert.deepEqual(check(root, 'T1 review', reviewReply([finding({ category: 'missing' }), finding({ kind: 'spec', category: 'extra' }), finding({ kind: 'spec', category: 'merge-meaning' })])).errors, [
    '$.findings[0].kind: category missing is a spec finding, not quality',
    '$.findings[2].kind: category merge-meaning is a quality finding, not spec'
  ])
})

test('a re-review answers exactly the open set; the round open set and the ids continue', () => {
  const { root } = host()
  const reply = (name, value) => recorded(root, name, value)
  const reReview = (previous, findings = []) => ({ role: 're-review', summary: 'Checked.', previous, findings, outOfScope: [{ file: 'src/c.mjs', line: null, title: 'Old naming' }] })
  const p = (id, status) => ({ id, status, file: 'src/a.mjs', line: 3 })
  assert.deepEqual(check(root, 'T1 re-review r1', reReview([])).errors, ['$.previous: no accepted review of T1 is recorded, so there is no open set to answer'])

  const reviewed = reply('T1 review', reviewReply([finding(), finding({ kind: 'spec', category: 'misunderstood' }), finding({ severity: 'minor' })]))
  assert.deepEqual([reviewed.valid, reviewed.result.open, reviewed.result.deferred], [true, ['F1', 'F2'], ['F3']])
  assert.deepEqual(readFileSync(join(root, '.superpowers', 'sdd', CHANGE, 'attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).result.open), [['F1', 'F2']])

  assert.deepEqual(check(root, 'T1 re-review r1', reReview([p('F1', 'addressed'), p('F3', 'addressed'), p('F1', 'addressed')])).errors, [
    '$.previous[1].id: F3 is not an open finding of T1',
    '$.previous[2].id: F1 is answered twice',
    '$.previous: the open finding F2 of T1 is not answered'
  ])
  const round = reply('T1 re-review r1', reReview([p('F1', 'addressed'), p('F2', 'not-addressed')], [finding({ severity: 'critical', category: 'tests' }), finding({ severity: 'minor' })]))
  assert.deepEqual(round.errors, [])
  const r = round.result
  assert.deepEqual([r.addressed, r.open, r.deferred, r.result], [['F1'], ['F2', 'F4'], ['F5'], 'fix'])
  assert.deepEqual(r.findings.map((f) => f.id), ['F4', 'F5'])
  assert.deepEqual(r.outOfScope, [{ file: 'src/c.mjs', line: null, title: 'Old naming' }])
  // The next round answers the open set the last re-review left; another subject has its own.
  const last = reply('T1 re-review r2', reReview([p('F2', 'addressed'), p('F4', 'addressed')]))
  assert.deepEqual([last.result.open, last.result.result], [[], 'clean'])
  assert.match(check(root, 're-review B r1', reReview([])).errors[0], /no accepted review of B/)
})

// ---------------------------------------------------------------- acceptance

const TEST_FILE = 'test/a.spec.mjs'
const named = (name, file = TEST_FILE) => ({ file, name })
const PARSES = "test('parses a date', () => {})\n"
const REFUSES = "test('refuses an empty line', () => {})\n"

test('a task review answers every acceptance item once, with a test the worktree holds', () => {
  const { root } = host(ACCEPTANCE_PLAN)
  commit(root, { [TEST_FILE]: PARSES + REFUSES })
  const answer = (acceptance) => check(root, 'T1 review', { ...reviewReply([]), acceptance })
  const both = answer([{ item: 1, test: named('parses a date') }, { item: 2, test: named('refuses an empty line') }])
  assert.deepEqual([both.errors, both.result.findings, both.result.result], [[], [], 'clean'])
  assert.deepEqual(answer([{ item: 1, test: named('parses a date') }, { item: 1, test: named('parses a date') }, { item: 3, test: null }]).errors, [
    '$.acceptance[1].item: item 1 is answered twice',
    '$.acceptance[2].item: Task 1 has 2 acceptance items, not 3',
    '$.acceptance: item 2 of Task 1 is not answered'
  ])
  // A file outside the worktree that would pass is never read: the path alone refuses it.
  writeFileSync(join(root, '..', 'x.spec.mjs'), REFUSES)
  const second = (test) => answer([{ item: 1, test: named('parses a date') }, { item: 2, test }]).errors
  assert.deepEqual(second(named('refuses an empty line', 'test/none.spec.mjs')), [`$.acceptance[1].test.file: test/none.spec.mjs does not exist in ${root}`])
  assert.deepEqual(second(named('refuses an empty line', 'src/a.mjs')), ['$.acceptance[1].test.file: src/a.mjs is not a test file'])
  assert.deepEqual(second(named('trims the line')), [`$.acceptance[1].test.name: ${TEST_FILE} has no test named "trims the line"`])
  assert.deepEqual(second(named('refuses an empty line', '../x.spec.mjs')), ['$.acceptance[1].test.file: ../x.spec.mjs is not a path inside the dispatch worktree'])
  const absolute = join(root, TEST_FILE)
  assert.deepEqual(second(named('refuses an empty line', absolute)), [`$.acceptance[1].test.file: ${absolute} is not a path inside the dispatch worktree`])
  const { acceptance, ...bare } = reviewReply([])
  assert.deepEqual(check(root, 'T1 review', bare).errors, ['$: acceptance is required'])
})

test('a null test makes an acceptance finding: important in a test-first task, minor in another', () => {
  const { root } = host(ACCEPTANCE_PLAN)
  commit(root, { [TEST_FILE]: PARSES })
  const t1 = check(root, 'T1 review', { ...reviewReply([finding({ severity: 'minor' })]), acceptance: [{ item: 1, test: named('parses a date') }, { item: 2, test: null }] })
  assert.deepEqual(t1.errors, [])
  assert.deepEqual(t1.result.findings[1], {
    id: 'F2',
    severity: 'important',
    kind: 'quality',
    category: 'tests',
    file: TEST_FILE,
    line: null,
    title: 'No test exercises acceptance item 2',
    body: 'refuses an empty line',
    planMandated: false,
    source: 'acceptance',
    item: 2
  })
  assert.deepEqual([t1.result.open, t1.result.deferred, t1.result.quality, t1.result.result], [['F2'], ['F1'], 'needs-fixes', 'fix'])
  const t2 = check(root, 'T2 review', { ...reviewReply([]), acceptance: [{ item: 1, test: null }] })
  assert.deepEqual(t2.errors, [])
  assert.deepEqual([t2.result.findings[0].severity, t2.result.findings[0].file, t2.result.findings[0].body, t2.result.findings[0].item], ['minor', 'src/b.mjs', 'prints it.', 1])
  assert.deepEqual([t2.result.open, t2.result.deferred, t2.result.quality, t2.result.result], [[], ['F1'], 'approved', 'clean'])
})

test('acceptance belongs to a task review only', () => {
  const { root } = host(ACCEPTANCE_PLAN)
  for (const [name, role] of [['final-review', 'final-review'], ['merge-review A', 'merge-review']]) {
    assert.deepEqual(check(root, name, { ...reviewReply([]), role }).errors, [`$.acceptance: a ${role} reply carries no acceptance map; only a task review answers acceptance items`])
  }
  // A task review answers its own task's items: an answer naming a task is refused.
  const tasked = check(root, 'T1 review', { ...reviewReply([]), acceptance: [{ task: 1, item: 1, test: null }, { item: 2, test: null }] })
  assert.match(tasked.errors.join('\n'), /^\$\.acceptance\[0\]\.task: a task review answers its own task's items; drop task$/m)
})

// Task 1 with one item, not test-first; Task 2 with one item, test-first (RED and GREEN).
const FINAL_ONLY_PLAN = PLAN.replace('**Level:** mechanical\n', '**Level:** mechanical\n\n**Behaviour and acceptance:** parses a date.\n').replace(
  '**Level:** integration\n',
  '**Level:** integration\n\n**Behaviour and acceptance:** prints it.\n\n- [ ] **Step 1: RED** — a failing test\n- [ ] **Step 2: GREEN** — the printer\n'
)

test("in review mode final-only the final review answers each task's acceptance items; a null test is a finding of that task", () => {
  const { root } = host(FINAL_ONLY_PLAN)
  commit(root, { [TEST_FILE]: PARSES })
  appendScripted(root, CHANGE, 'review-mode', { mode: 'final-only', source: 'settings' })
  const answers = [{ task: 1, item: 1, test: named('parses a date') }, { task: 2, item: 1, test: null }]
  const final = (acceptance) => check(root, 'final-review', { ...asRole(reviewReply([]), 'final-review'), ...(acceptance === undefined ? {} : { acceptance }) })
  const valid = final(answers)
  assert.deepEqual(valid.errors, [])
  assert.deepEqual(valid.result.findings, [
    {
      id: 'F1',
      severity: 'important',
      kind: 'quality',
      category: 'tests',
      file: 'src/b.mjs',
      line: null,
      title: 'No test exercises acceptance item 1 of Task 2',
      body: 'prints it.',
      planMandated: false,
      source: 'acceptance',
      task: 2,
      item: 1
    }
  ])
  assert.deepEqual([valid.result.open, valid.result.result, valid.result.subject], [['F1'], 'fix', 'final'])
  assert.deepEqual(final(undefined).errors, ['$.acceptance: required in review mode final-only: one answer for each acceptance item of each task'])
  assert.deepEqual(final([answers[1]]).errors, ['$.acceptance: item 1 of Task 1 is not answered'])
  assert.match(final([...answers, { task: 3, item: 1, test: null }]).errors.join('\n'), /^\$\.acceptance\[2\]\.task: Task 3 is not a task of this review/m)
  assert.match(final([{ item: 1, test: named('parses a date') }, answers[1]]).errors.join('\n'), /^\$\.acceptance\[0\]\.task: required in review mode final-only/m)
  assert.deepEqual(final([...answers, { task: 2, item: 1, test: null }]).errors, ['$.acceptance[2].item: item 1 of Task 2 is answered twice'])
  assert.deepEqual(final([...answers, { task: 2, item: 2, test: null }]).errors, ['$.acceptance[2].item: Task 2 has 1 acceptance item, not 2'])
  // Each named test is checked in the change worktree as a task review's is.
  assert.deepEqual(final([{ task: 1, item: 1, test: named('trims the line') }, answers[1]]).errors, [`$.acceptance[0].test.name: ${TEST_FILE} has no test named "trims the line"`])
})

test('a re-review addresses an acceptance finding only with a test', () => {
  const { root } = host(ACCEPTANCE_PLAN)
  commit(root, { [TEST_FILE]: PARSES })
  const reviewed = recorded(root, 'T1 review', { ...reviewReply([]), acceptance: [{ item: 1, test: named('parses a date') }, { item: 2, test: null }] })
  assert.deepEqual([reviewed.valid, reviewed.result.open], [true, ['F1']])
  const answer = (test) => ({ role: 're-review', summary: 'Checked.', previous: [{ id: 'F1', status: 'addressed', file: TEST_FILE, line: null, ...(test ? { test } : {}) }], findings: [], outOfScope: [] })
  assert.deepEqual(check(root, 'T1 re-review r1', answer()).errors, ['$.previous[0].test: F1 is an acceptance finding; an addressed answer names the test that now exercises item 2'])
  // A test is checked wherever it is given.
  assert.deepEqual(check(root, 'T1 re-review r1', answer(named('refuses an empty line'))).errors, [`$.previous[0].test.name: ${TEST_FILE} has no test named "refuses an empty line"`])
  commit(root, { [TEST_FILE]: PARSES + REFUSES })
  const fixed = check(root, 'T1 re-review r1', answer(named('refuses an empty line')))
  assert.deepEqual([fixed.errors, fixed.result.result], [[], 'clean'])
})

// ---------------------------------------------------------------- the defect classes of a fix

const instance = (file, line, state, reason) => ({ file, line, state, ...(reason ? { reason } : {}) })
const defectClass = (id, ...instances) => ({ finding: id, defectClass: 'an unchecked error', search: 'grep -n catch src', instances })

test("a done fix states the class of every open finding and each instance, checked against its commits and the task's files", () => {
  const { root } = host()
  const reviewed = recorded(root, 'T1 review', reviewReply([finding(), finding({ line: 5, title: 'Unchecked parse' })]))
  assert.deepEqual([reviewed.valid, reviewed.result.open], [true, ['F1', 'F2']])
  const sha = commit(root, { 'src/a.mjs': 'export const a = 2\n' })
  const run = covering(root, 'T1 fix r1', 'pass')
  const fix = (classes) => check(root, 'T1 fix r1', implReply({ role: 'fix', commits: [sha], testRuns: [run], ...(classes ? { classes } : {}) }))
  assert.deepEqual(fix().errors, ['$.classes: required for a done fix of T1: one class for each open finding, F1, F2'])
  assert.deepEqual(fix([defectClass('F1', instance('src/a.mjs', 3, 'fixed')), defectClass('F7', instance('src/a.mjs', 5, 'fixed')), defectClass('F1', instance('src/a.mjs', 3, 'fixed'))]).errors, [
    '$.classes[1].finding: F7 is not an open finding of T1',
    '$.classes[2].finding: F1 is answered twice',
    '$.classes: the open finding F2 of T1 has no class'
  ])
  assert.deepEqual(fix([defectClass('F1', instance('src/gone.mjs', 1, 'left', 'the old parser'), instance('runner.cjs', 1, 'fixed')), defectClass('F2', instance('src/a.mjs', 5, 'left', 'the caller checks it'))]).errors, [
    `$.classes[0].instances[0]: src/gone.mjs does not exist in ${root}`,
    '$.classes[0].instances[1]: runner.cjs is fixed, but no commit of this reply touches it or a test of it',
    '$.classes[1].instances[0]: src/a.mjs is in the files in scope of Task 1; an instance there is fixed, never left'
  ])
  const classes = [defectClass('F1', instance('src/a.mjs', 3, 'fixed'), instance('runner.cjs', 1, 'left', 'shared by the other tools')), defectClass('F2', instance('src/a.mjs', 5, 'fixed'))]
  const valid = fix(classes)
  assert.deepEqual(valid.errors, [])
  assert.deepEqual([valid.result.status, valid.result.next], ['DONE_WITH_CONCERNS', 'read-concerns'])
  assert.deepEqual(valid.result.concerns, [{ text: "an instance of F1's class stays at runner.cjs:1: shared by the other tools", file: 'runner.cjs', source: 'script' }])
  assert.deepEqual(valid.result.classes, classes)
})

test('an instance file is read as git names it: ./ dropped, a path outside the worktree refused, a deleted fixed file accepted', () => {
  const { root } = host()
  commit(root, { 'src/old.mjs': 'export const old = 1\n' })
  recorded(root, 'T1 review', reviewReply([finding()]))
  write(root, 'src/a.mjs', 'export const a = 2\n')
  git(root, 'rm', '-q', 'src/old.mjs')
  git(root, 'add', 'src/a.mjs')
  git(root, 'commit', '-q', '-m', 'fix: the error')
  const sha = git(root, 'rev-parse', 'HEAD')
  const run = covering(root, 'T1 fix r1', 'pass')
  const fix = (...instances) => check(root, 'T1 fix r1', implReply({ role: 'fix', commits: [sha], testRuns: [run], classes: [defectClass('F1', ...instances)] }))
  assert.deepEqual(fix(instance('./src/a.mjs', 5, 'left', 'the caller checks it'), instance(join(root, 'src/a.mjs'), 3, 'fixed'), instance('../other/a.mjs', 1, 'left', 'another repository')).errors, [
    '$.classes[0].instances[0]: ./src/a.mjs is in the files in scope of Task 1; an instance there is fixed, never left',
    `$.classes[0].instances[1]: ${join(root, 'src/a.mjs')} is not a path inside the dispatch worktree`,
    '$.classes[0].instances[2]: ../other/a.mjs is not a path inside the dispatch worktree'
  ])
  // A fixed instance needs only a commit of the reply on its file: the commit may delete it.
  const valid = fix(instance('./src/a.mjs', 3, 'fixed'), instance('src/old.mjs', 1, 'fixed'), instance('.//runner.cjs', 1, 'left', 'shared by the other tools'))
  assert.deepEqual(valid.errors, [])
  assert.deepEqual(valid.result.concerns.filter((c) => c.file === 'runner.cjs'), [{ text: "an instance of F1's class stays at runner.cjs:1: shared by the other tools", file: 'runner.cjs', source: 'script' }])
})

test('a test-only fix covers an instance on its source file', () => {
  const { root } = host()
  recorded(root, 'T1 review', reviewReply([finding({ category: 'tests', title: 'No test of the error' })]))
  const sha = commit(root, { [TEST_FILE]: REFUSES }, 'test: the error')
  const run = covering(root, 'T1 fix r1', 'pass')
  const classes = [defectClass('F1', instance('src/a.mjs', 3, 'fixed'), instance('src/a.mjs', 5, 'fixed'))]
  const out = check(root, 'T1 fix r1', implReply({ role: 'fix', commits: [sha], testRuns: [run], classes }))
  assert.deepEqual([out.errors, out.result.status, out.result.classes], [[], 'DONE', classes])
  // Only a fix of a review's open findings states classes.
  const impl = check(root, 'T1 impl', implReply({ commits: [sha], testRuns: [covering(root, 'T1 impl', 'pass')], classes }))
  assert.deepEqual(impl.errors, ['$.classes: T1 impl fixes no open finding of a review, so its reply carries no classes'])
})

test('a fix of a subject with no accepted review, such as a merge resolver, carries no classes', () => {
  const { root } = host()
  const sha = commit(root, { 'src/a.mjs': 'export const a = 2\n' })
  const classes = [defectClass('F1', instance('src/a.mjs', 3, 'fixed'))]
  for (const [name, subject] of [['T1 fix r1', 'T1'], ['fix A r1', 'A']]) {
    const out = check(root, name, implReply({ role: 'fix', commits: [sha], testRuns: [covering(root, name, 'pass')], classes }))
    assert.deepEqual(out.errors, [`$.classes: no accepted review of ${subject} is recorded, so the reply carries no classes`])
  }
})

// ---------------------------------------------------------------- sweep and investigate

test('the sweep needs a disposition for each removed or renamed requirement exactly when one is listed', () => {
  const { root } = host()
  const sweepReply = (over = {}) => ({ role: 'sweep', findings: [], ...over })
  const disposition = (requirement) => ({ requirement, disposition: 'Deleted with its callers.' })
  assert.deepEqual(check(root, 'sweep', sweepReply({ dispositions: [disposition('Old export')] })).errors, ['$.dispositions: the change lists no REMOVED or RENAMED requirement, so the reply gives no disposition'])
  assert.deepEqual(check(root, 'sweep', sweepReply()).result, { verdict: 'CLEAN', findings: [], dropped: [] })

  commit(root, { [`adf/changes/${CHANGE}/specs/cap/spec.md`]: '## REMOVED Requirements\n\n### Requirement: Old export\n\n**Code Disposition:** deleted.\n\n### Requirement: Old import\n' })
  assert.deepEqual(check(root, 'sweep', sweepReply()).errors, ['$.dispositions: required, one for each REMOVED or RENAMED requirement: Old export, Old import'])
  assert.deepEqual(check(root, 'sweep', sweepReply({ dispositions: [disposition('Old export'), disposition('Other'), disposition('Old export')] })).errors, [
    '$.dispositions[1].requirement: Other is no REMOVED or RENAMED requirement of the change',
    '$.dispositions[2].requirement: Old export is answered twice',
    '$.dispositions: Old import has no disposition'
  ])
  // The verdict is computed after the DUP filter.
  commit(root, { 'src/b.mjs': '// ADF DUP src/a.mjs:1 -- kept\nexport const b = 1\n' })
  const dup = { introduced: 'src/b.mjs:2', existing: 'src/a.mjs:1', why: 'Same constant.' }
  const other = { introduced: 'src/c.mjs:1', existing: 'src/a.mjs:1', why: 'Same constant.' }
  const both = [disposition('Old export'), disposition('Old import')]
  const accepted = check(root, 'sweep', sweepReply({ findings: [dup], dispositions: both })).result
  assert.deepEqual(accepted, { verdict: 'CLEAN', findings: [], dropped: [{ ...dup, marker: 'src/b.mjs:1' }], dispositions: both })
  assert.equal(check(root, 'sweep', sweepReply({ findings: [dup, other], dispositions: both })).result.verdict, 'FINDINGS')
})

test('an investigation is checked by its schema alone and computes nothing', () => {
  const { root } = host()
  const out = check(root, 'investigate retry', { role: 'investigate', answer: 'The key is the name.', evidence: [{ file: 'src/a.mjs', line: 1 }] })
  assert.deepEqual([out.valid, out.result], [true, undefined])
  assert.deepEqual(check(root, 'investigate retry', { role: 'investigate', answer: 'x' }).errors, ['$: evidence is required'])
})

// ---------------------------------------------------------------- the CLI

test('reply.mjs check prints ok, valid, errors and the result; exit 1 refuses, exit 2 is a wrong call', () => {
  const { root } = host()
  write(root, 'r/inv.json', `\`\`\`json\n${JSON.stringify({ role: 'investigate', answer: 'yes', evidence: [] })}\n\`\`\``)
  write(root, 'r/review.json', JSON.stringify(reviewReply([finding()])))
  const ok = runCli(['check', '--change', CHANGE, '--name', 'investigate retry', '--file', 'r/inv.json', '--root', root])
  assert.deepEqual(ok, { ok: true, valid: true, errors: [], result: null, name: 'investigate retry', role: 'investigate', file: join(root, 'r/inv.json'), fenced: true })
  assert.equal(runCli(['check', '--change', CHANGE, '--name', 'T1 review', '--file', 'r/review.json'], { cwd: root, main: root }).result.result, 'fix')
  const cli = (...args) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd: root })
    return { status: r.status, out: JSON.parse(r.stdout) }
  }
  const refused = cli('check', '--change', CHANGE, '--name', 'T1 re-review r1', '--file', 'r/review.json')
  assert.deepEqual([refused.status, refused.out.ok, refused.out.valid, refused.out.result], [1, false, false, null])
  write(root, 'r/impl.json', JSON.stringify(implReply({ outcome: 'blocked', blocker: 'No grammar.' })))
  const unplanned = cli('check', '--change', CHANGE, '--name', 'T9 impl', '--file', 'r/impl.json')
  assert.deepEqual([unplanned.status, unplanned.out.ok], [1, false])
  assert.match(unplanned.out.error, /Task 9 is not in the plan/)
  assert.equal(cli('check', '--change', CHANGE, '--name', 'verify c4', '--file', 'r/inv.json').status, 2)
  assert.equal(cli('check', '--change', CHANGE, '--name', 'T1 review', '--file', 'r/absent.json').status, 2)
  assert.equal(cli('--role', 'impl', 'r/inv.json').status, 2)
  assert.throws(() => runCli(['check', '--name', 'T1 review', '--file', 'x']), UsageError)
})
