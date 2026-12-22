// dispatch.mjs: the fixed name, level, worktree, reply file and prompt of every dispatch, and the
// attempt count behind the one-retry rule.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { roundTasks, schedule } from '../lib/plan.mjs'
import { dispatchAgent, dispatchName, MAX_ROUNDS, modelOf, modeRefusal, normalize, parseGraph, parseName, planDispatch, renderPrompt, REVIEW_MODES, ROLES, roundOf, ruleSkeletons, singleGroup, verbatimBlocks } from '../lib/dispatch.mjs'
import { frameTools, renderSkeleton } from '../lib/scope.mjs'
import { PLUGIN_ROOT, PROMPTS_DIR, run } from '../dispatch.mjs'
import { appendRecord, appendScripted } from '../lib/ledger.mjs'
import { recordDispatch, recordReply, runSince, standingOf } from '../lib/attempts.mjs'
import { subjectState, writeDeferred } from '../lib/loop.mjs'
import { readLedger as readMetricsLedger, readReplies } from '../lib/metrics-records.mjs'
import { ROLES as REPLY_ROLES } from '../lib/reply.mjs'
import { superpowersHome } from './git-host.mjs'
import { prompt, response, toolRun, writeAgents } from './agent-transcripts.mjs'
import { RUNTIMES } from '../lib/runtime.mjs'
import { setSetting } from '../lib/settings.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'dispatch.mjs')
const CHANGE = 'add-x'
const MAIN = '/main'
const AGENTS = join(PLUGIN_ROOT, 'agents')

const task = (n, level, extra = '') => `### Task ${n}: thing ${n}

> Implements \`tasks.md\` 1.${n}.

**Files:**
- Modify: \`src/t${n}.mjs\` — the change
- Test: \`test/t${n}.spec.mjs\` — its test

**Interfaces:** none

**Level:** ${level}

**Behaviour and acceptance:** it works.

${extra}- [ ] **Step 9: Commit** — feat: t${n}
`

const plan = (rows, tasks) => `# Plan

## Execution Graph

| Group | Tasks | Files | Wave |
|---|---|---|---|
${rows.map(([g, t, w]) => `| ${g} | ${t} | x | ${w} |`).join('\n')}

---

${tasks.join('\n---\n\n')}`

const PLAN = plan(
  [
    ['A', '1, 2', 1],
    ['B', '3', 1],
    ['C', '4', 2]
  ],
  [task(1, 'mechanical'), task(2, 'integration', '- [ ] **Step 1: RED** — a failing test\n'), task(3, 'architecture'), task(4, 'mechanical')]
)

function host(planText = PLAN) {
  const root = mkdtempSync(join(tmpdir(), 'adf-dispatch-'))
  const dir = join(root, 'adf', 'changes', CHANGE)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'plan.md'), planText)
  writeFileSync(join(dir, '.adf.json'), JSON.stringify({ base: 'develop' }))
  return root
}

// The host made a repository with two commits, base and head, a range the fake skill can cut.
function rangeHost() {
  const root = host()
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'develop')
  const commit = (file) => {
    writeFileSync(join(root, file), `${file}\n`)
    git('add', file)
    git('-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', file)
    return git('rev-parse', 'HEAD')
  }
  const base = commit('b.txt')
  const head = commit('c.txt')
  return { root, base, head, home: superpowersHome() }
}

const call = (root, ...args) => run([...args, '--change', CHANGE, '--root', root], { main: MAIN })
const cli = (root, ...args) => {
  const r = spawnSync(process.execPath, [CLI, ...args, '--root', root], { encoding: 'utf8' })
  return { status: r.status, out: JSON.parse(r.stdout) }
}
const tree = (root, planText = PLAN) => ({ root, main: MAIN, planText, exists: existsSync })

test('names take the fixed form for every role', () => {
  assert.equal(dispatchName({ role: 'impl', task: 3 }), 'T3 impl')
  assert.equal(dispatchName({ role: 'fix', task: 3, round: 2 }), 'T3 fix r2')
  assert.equal(dispatchName({ role: 're-review', task: 12, round: 1 }), 'T12 re-review r1')
  assert.equal(dispatchName({ role: 'final-review' }), 'final-review')
  assert.equal(dispatchName({ role: 'sweep', pass: 1 }), 'sweep p1')
  assert.equal(dispatchName({ role: 'sweep', pass: 2 }), 'sweep p2')
  assert.equal(dispatchName({ role: 'merge-review', group: 'B' }), 'merge-review B')
  assert.equal(dispatchName({ role: 'fix', group: 'B' }), 'fix B')
  assert.equal(dispatchName({ role: 'fix' }), 'fix')
  assert.equal(dispatchName({ role: 're-review', group: 'B' }), 're-review B')
  assert.equal(dispatchName({ role: 'investigate', topic: 'auth' }), 'investigate auth')
  assert.equal(dispatchName({ role: 'fix', group: 'B', round: 2 }), 'fix B r2')
  assert.equal(dispatchName({ role: 're-review', group: 'B', round: 1 }), 're-review B r1')
  assert.equal(dispatchName({ role: 'fix', round: 3 }), 'fix r3')
  for (const c of ['c4', 'c8']) assert.equal(dispatchName({ role: 'verify', check: c }), `verify ${c}`)
})

test('a name out of the form is refused', () => {
  const bad = [
    [{ role: 'implement', task: 1 }, /unknown role/],
    [{ role: 'investigate', topic: 'two words' }, /one word/],
    [{ role: 'investigate', topic: 'a-b' }, /one word/],
    [{ role: 'investigate' }, /needs --topic/],
    [{ role: 'impl' }, /needs --task/],
    [{ role: 'final-review', task: 2 }, /serves no single task/],
    [{ role: 'merge-review' }, /needs --group/],
    [{ role: 'merge-review', group: 'b' }, /not a group letter/],
    [{ role: 'sweep', group: 'A' }, /takes no --group/],
    [{ role: 'sweep' }, /sweep needs --pass 1 or --pass 2/],
    [{ role: 'sweep', pass: 3 }, /sweep needs --pass 1 or --pass 2/],
    [{ role: 'sweep', pass: 1, round: 1 }, /a re-sweep \(--round\) takes no --pass/],
    [{ role: 'final-review', pass: 1 }, /--pass belongs to sweep/],
    [{ role: 'fix', task: 1, round: 0 }, /positive integer/],
    [{ role: 'merge-review', group: 'A', round: 2 }, /belongs to a task dispatch, to a fix or re-review, or to a re-sweep/],
    [{ role: 'final-review', round: 1 }, /belongs to a task dispatch/],
    [{ role: 'verify', check: 'c5' }, /needs --check/],
    [{ role: 'verify', check: 'assemble' }, /needs --check/],
    [{ role: 'verify', check: 'c6' }, /needs --check/],
    [{ role: 'impl', task: 1, group: 'A' }, /from the plan/]
  ]
  for (const [inputs, message] of bad) assert.throws(() => dispatchName(inputs), message, JSON.stringify(inputs))
})

test('parseName reads back every fixed-form name and refuses the rest', () => {
  for (const name of ['T3 impl', 'T3 fix r2', 'final-review', 'sweep p1', 'sweep p2', 'sweep r2', 'merge-review B', 'fix B', 'fix B r2', 're-review B r1', 'fix r3', 'fix', 're-review', 'investigate auth', 'verify c8']) {
    const parts = parseName(name)
    assert.ok(parts, name)
    assert.equal(dispatchName(parts), name)
  }
  for (const name of ['T3 implement', 'T0 impl', 'investigate two words', 'merge-review', 'merge-review B r2', 'verify c5', 'verify c6', 'verify assemble', 'review', 'Task 3 impl', 'sweep p3', 'sweep p1 r1']) assert.equal(parseName(name), null, name)
  // The single first sweep of before the two passes is still read from older logs.
  assert.deepEqual(parseName('sweep'), { role: 'sweep' })
})

test('the graph numbers groups by row and reads their tasks and wave', () => {
  assert.deepEqual(parseGraph(PLAN), [
    { letter: 'A', number: 1, tasks: [1, 2], wave: 1 },
    { letter: 'B', number: 2, tasks: [3], wave: 1 },
    { letter: 'C', number: 3, tasks: [4], wave: 2 }
  ])
  assert.deepEqual(parseGraph(plan([['A', '1-3', 1]], [])).at(0).tasks, [1, 2, 3])
})

test('a labelled group cell is a group to dispatch as it is to plan.mjs schedule: one parser', () => {
  const labelled = plan(
    [
      ['A: contracts, storage, core', '1, 2', 1],
      ['**Group B** — the client', '3', 1],
      ['C', '4', 2]
    ],
    [task(1, 'mechanical'), task(2, 'integration'), task(3, 'architecture'), task(4, 'mechanical')]
  )
  assert.deepEqual(parseGraph(labelled), parseGraph(PLAN))
  assert.deepEqual(
    schedule(labelled, { state: () => ({}) }).groups.map((g) => [g.n, g.letter, g.tasks, g.wave]),
    parseGraph(labelled).map((g) => [g.number, g.letter, g.tasks, g.wave])
  )
  const root = host(labelled)
  assert.equal(planDispatch({ change: CHANGE, role: 'impl', task: 1 }, tree(root, labelled)).group, 'A')
  assert.equal(planDispatch({ change: CHANGE, role: 'merge-review', group: 'B' }, tree(root, labelled)).name, 'merge-review B')
})

test('the level follows the task, the review floor and the round-2 step up', () => {
  const root = host()
  const agent = (inputs) => planDispatch({ change: CHANGE, ...inputs }, tree(root)).agent
  assert.equal(agent({ role: 'impl', task: 1 }), 'adf:mechanical')
  assert.equal(agent({ role: 'impl', task: 3 }), 'adf:architecture')
  assert.equal(agent({ role: 'review', task: 1 }), 'adf:integration')
  assert.equal(agent({ role: 're-review', task: 3, round: 1 }), 'adf:architecture')
  assert.equal(agent({ role: 'fix', task: 1, round: 1 }), 'adf:mechanical')
  assert.equal(agent({ role: 'fix', task: 1, round: 2 }), 'adf:integration')
  assert.equal(agent({ role: 'fix', task: 3, round: 3 }), 'adf:architecture')
  assert.equal(agent({ role: 'merge-review', group: 'B' }), 'adf:architecture')
  assert.equal(agent({ role: 'fix', group: 'B', round: 1 }), 'adf:integration')
  assert.equal(agent({ role: 'fix', group: 'B', round: 2 }), 'adf:architecture')
  assert.equal(agent({ role: 're-review', group: 'B', round: 2 }), 'adf:integration')
  assert.equal(agent({ role: 'final-review' }), 'adf:architecture')
  assert.equal(agent({ role: 'sweep', pass: 2 }), 'adf:integration')
  assert.equal(agent({ role: 'verify', check: 'c4' }), 'adf:architecture')
  assert.equal(agent({ role: 'verify', check: 'c8' }), 'adf:integration')
})

test('a task runs in its group worktree, or in the change worktree when wave 1 has one group', () => {
  const root = host()
  const p = planDispatch({ change: CHANGE, role: 'impl', task: 3 }, tree(root))
  assert.equal(p.worktree, join(MAIN, '.claude', 'worktrees', `${CHANGE}--group-2`))
  assert.equal(p.group, 'B')
  assert.equal(planDispatch({ change: CHANGE, role: 'merge-review', group: 'B' }, tree(root)).worktree, root)
  const single = plan([['A', '1', 1], ['B', '2', 2]], [task(1, 'mechanical'), task(2, 'mechanical')])
  assert.equal(planDispatch({ change: CHANGE, role: 'impl', task: 2 }, tree(root, single)).worktree, root)
  // The groups an apply round froze do not count: one live wave-1 group runs in the change worktree.
  assert.equal(planDispatch({ change: CHANGE, role: 'impl', task: 3 }, { ...tree(root), frozen: ['A'] }).worktree, root)
  assert.equal(planDispatch({ change: CHANGE, role: 'impl', task: 3 }, { ...tree(root), frozen: ['C'] }).worktree, join(MAIN, '.claude', 'worktrees', `${CHANGE}--group-2`))
  assert.deepEqual([singleGroup(parseGraph(PLAN)), singleGroup(parseGraph(PLAN), ['A']), singleGroup(parseGraph(PLAN), ['A', 'B'])], [false, true, false])
})

test('a task outside the plan, without a level or outside the graph is refused', () => {
  const root = host()
  assert.throws(() => planDispatch({ change: CHANGE, role: 'impl', task: 9 }, tree(root)), /Task 9 is not in the plan/)
  const noLevel = plan([['A', '1', 1]], [task(1, 'fast')])
  assert.throws(() => planDispatch({ change: CHANGE, role: 'impl', task: 1 }, tree(root, noLevel)), /no \*\*Level/)
  const outside = plan([['A', '1', 1]], [task(1, 'mechanical'), task(2, 'mechanical')])
  assert.throws(() => planDispatch({ change: CHANGE, role: 'impl', task: 2 }, tree(root, outside)), /in no group/)
  assert.throws(() => planDispatch({ change: CHANGE, role: 'merge-review', group: 'D' }, tree(root)), /group D is not/)
})

test('in review mode final-only the task and group review dispatches are refused, by name, in plan, attempt, reply and round; impl, the resolver and the final loop run', () => {
  assert.deepEqual(REVIEW_MODES, ['per-task', 'final-only'])
  assert.equal(modeRefusal('final-only', 'T1 review'), 'T1 review does not run in review mode final-only: no task review and no merge review runs, and the final review reads the whole change')
  for (const name of ['T1 review', 'T1 re-review r1', 'T1 fix r2', 'merge-review B', 'fix B r1', 're-review B r1', 're-review B']) {
    assert.match(modeRefusal('final-only', name) ?? '', new RegExp(`^${name} does not run in review mode final-only`), name)
  }
  for (const name of ['T1 impl', 'fix B', 'final-review', 'fix r1', 're-review r1', 'sweep p1', 'sweep r1', 'fix sweep r1', 're-review sweep r1', 'investigate auth', 'ai-review r1']) {
    assert.equal(modeRefusal('final-only', name), null, name)
  }
  assert.equal(modeRefusal('per-task', 'T1 review'), null)
  const root = host()
  const finalOnly = { ...tree(root), reviewMode: 'final-only' }
  assert.throws(() => planDispatch({ change: CHANGE, role: 'review', task: 1 }, finalOnly), /T1 review does not run in review mode final-only/)
  assert.equal(planDispatch({ change: CHANGE, role: 'impl', task: 1 }, finalOnly).worktree, join(MAIN, '.claude', 'worktrees', `${CHANGE}--group-1`))
  appendScripted(root, CHANGE, 'review-mode', { mode: 'final-only', source: 'settings' })
  // A refused attempt writes nothing: neither the in-flight read nor a loop's round count sees it.
  assert.throws(() => call(root, 'attempt', '--name', 'T1 review'), /T1 review does not run in review mode final-only/)
  assert.equal(existsSync(join(root, '.superpowers/sdd', CHANGE, 'attempts.jsonl')), false)
  assert.throws(() => call(root, 'reply', '--name', 'merge-review A', '--file', 'r.json'), /merge-review A does not run/)
  assert.equal(existsSync(join(root, '.superpowers/sdd', CHANGE, 'attempts.jsonl')), false, 'a refused reply records nothing')
  for (const loop of [['--task', '1'], ['--group', 'A']]) {
    assert.throws(() => call(root, 'round', ...loop), /review mode final-only has no task loop and no group loop/, loop.join(' '))
  }
  assert.equal(call(root, 'round').next, 'fix')
  assert.throws(() => call(root, 'plan', '--role', 'merge-review', '--group', 'A'), /merge-review A does not run in review mode final-only/)
  assert.throws(() => call(root, 'prompt', '--role', 'review', '--task', '1'), /T1 review does not run in review mode final-only/)
  assert.equal(call(root, 'plan', '--role', 'impl', '--task', '1').ok, true)
})

test('the reply file sits in the change worktree and is never overwritten', () => {
  const root = host()
  const first = call(root, 'plan', '--role', 'fix', '--task', '3', '--round', '2')
  assert.equal(first.replyFile, join(root, '.superpowers', 'sdd', CHANGE, 'replies', 'T3-fix-r2.json'))
  mkdirSync(dirname(first.replyFile), { recursive: true })
  writeFileSync(first.replyFile, '{}')
  assert.equal(call(root, 'plan', '--role', 'fix', '--task', '3', '--round', '2').replyFile, first.replyFile.replace(/\.json$/, '-2.json'))
  const v = call(root, 'plan', '--role', 'verify', '--check', 'c8')
  assert.equal(v.replyFile, join(root, '.superpowers', 'sdd', CHANGE, 'replies', 'verify-c8.json'))
  assert.equal(v.sectionFile, join(root, '.superpowers', 'sdd', CHANGE, 'verify', 'c8.json'))
})

test('an implementer prompt carries every fixed field and clause, with paths absolute', () => {
  const root = host()
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Implement Task 3.\n{{not a field}} stays as written.')
  const { prompt } = call(root, 'prompt', '--role', 'impl', '--task', '3', '--question-file', q)
  const wt = join(MAIN, '.claude', 'worktrees', `${CHANGE}--group-2`)
  assert.match(prompt, /You are dispatched as `T3 impl`, at the architecture capability level/)
  assert.ok(prompt.includes(`Worktree: ${wt}`))
  assert.ok(prompt.includes(`Modify: ${join(wt, 'src/t3.mjs')}`))
  assert.ok(prompt.includes(`Task brief: ${join(root, '.superpowers', 'sdd', CHANGE, 'task-3-brief.md')}`))
  assert.ok(prompt.includes('Implement Task 3.\n{{not a field}} stays as written.'))
  assert.ok(prompt.includes('never edit a checkbox in `tasks.md`: the flow ticks it;'))
  assert.ok(prompt.includes(`node "${PLUGIN_ROOT}/scripts/ledger.mjs" debt --change ${CHANGE}`))
  assert.ok(prompt.includes(`--task 3 --root ${root}`))
  assert.ok(prompt.includes(`\`git -C ${wt}\``))
  assert.ok(prompt.includes(`node "${PLUGIN_ROOT}/scripts/commit.mjs" --root ${wt} --only <path>`))
  assert.match(prompt, /which tests cover a file\s+is your call/)
  assert.ok(prompt.includes(`JSON Schema, \`${PLUGIN_ROOT}/schema/impl.schema.json\`.`))
  assert.ok(prompt.includes(`node "${PLUGIN_ROOT}/scripts/suite.mjs" covering --change ${CHANGE} --name "T3 impl" --command "<the command>" --worktree ${wt} --root ${root}`))
  assert.match(prompt, /in the reply's\s+`testRuns`/)
  assert.ok(prompt.includes(join(root, '.superpowers', 'sdd', CHANGE, 'replies', 'T3-impl.json')))
  assert.doesNotMatch(prompt, /\$\{CLAUDE_PLUGIN_ROOT\}|<change>|<root>|<worktree>|<!--/)
})

// #51: the implementer and the fixers run the project's own commands, never a guessed one.
test('the implementer and fix prompts carry the settings\' check commands', () => {
  const root = host()
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Do it.')
  const field = (prompt) => /- Check commands:.*(\n  - .*)*/.exec(prompt)?.[0]
  assert.equal(field(call(root, 'prompt', '--role', 'impl', '--task', '1', '--question-file', q).prompt), '- Check commands: none in the settings, adf/settings.json')
  setSetting(root, 'checks', ['Install: `npm ci`', 'Test one file: `npx vitest run <file>`', 'npm run lint'])
  const expected = '- Check commands:\n  - Install: `npm ci`\n  - Test one file: `npx vitest run <file>`\n  - npm run lint'
  for (const role of ['impl', 'fix']) assert.equal(field(call(root, 'prompt', '--role', role, '--task', '1', '--round', '1', '--question-file', q).prompt), expected, role)
  assert.equal(field(call(root, 'prompt', '--role', 'review', '--task', '1', '--question-file', q).prompt), undefined)
  const prompt = call(root, 'prompt', '--role', 'impl', '--task', '1', '--question-file', q).prompt
  assert.match(prompt, /run the project's checks only with the commands the\s+`Check commands` field quotes/)
})

test('a review proves the test can fail only for a test-first task; its question is required', () => {
  const { root, base, head, home } = rangeHost()
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Review it.')
  const proof = /the review proves the new test can fail/
  const tdd = call(root, 'prompt', '--role', 'review', '--task', '2', '--question-file', q, '--base', base, '--head', head, '--home', home).prompt
  assert.match(tdd, proof)
  assert.ok(tdd.includes(`scripts/tdd-proof.mjs" --worktree ${join(MAIN, '.claude', 'worktrees', `${CHANGE}--group-1`)} --commit ${head} --test`))
  assert.match(call(root, 'prompt', '--role', 'review', '--task', '2', '--question-file', q).prompt, /--commit <the task's commit>/)
  const out = call(root, 'prompt', '--role', 'review', '--task', '1', '--question-file', q, '--base', base, '--head', head, '--home', home)
  const plain = out.prompt
  assert.doesNotMatch(plain, proof)
  // The prompt cuts the package it names: the file exists, holding the range's diff.
  const file = join(root, '.superpowers', 'sdd', CHANGE, `review-${base.slice(0, 7)}..${head.slice(0, 7)}.diff`)
  assert.ok(plain.includes(`Review package: ${file}`))
  assert.deepEqual(out.package, { file, stray: [] })
  assert.match(readFileSync(file, 'utf8'), /c\.txt/)
  assert.match(plain, /A reviewer that accepts a compromise records it/)
  assert.match(plain, /so do not\s+re-run them to confirm it/)
  assert.match(plain, /state no verdict: the script assigns the ids/)
  assert.doesNotMatch(plain, /`previous`/)
  // A re-review carries its own skeleton after the reviewer rules: the open set and outOfScope.
  const reReview = call(root, 'prompt', '--role', 're-review', '--task', '1', '--round', '1', '--question-file', q).prompt
  assert.match(reReview, /You review; you do not fix/)
  assert.match(reReview, /Answer each of them\s+once in `previous`/)
  assert.match(reReview, /`outOfScope`/)
  const refused = cli(root, 'prompt', '--change', CHANGE, '--role', 'review', '--task', '1')
  assert.equal(refused.status, 1)
  assert.match(refused.out.error, /needs --question-file/)
})

test('a range the skill cannot cut is refused, naming the cause; a role that reads no package cuts none', () => {
  const { root, base, head, home } = rangeHost()
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Review it.')
  // The fake review-package refuses a head that does not descend from the base.
  assert.throws(() => call(root, 'prompt', '--role', 'review', '--task', '1', '--question-file', q, '--base', head, '--head', base, '--home', home), /cannot cut the review package .*review-package exited 3/)
  const refused = cli(root, 'prompt', '--change', CHANGE, '--role', 'review', '--task', '1', '--question-file', q, '--base', 'nope', '--head', head, '--home', home)
  assert.equal(refused.status, 1)
  assert.match(refused.out.error, /cannot cut the review package of nope\.\..*does not resolve/)
  assert.throws(() => call(root, 'prompt', '--role', 'review', '--task', '1', '--question-file', q, '--base', base, '--head', head, '--home', join(home, 'none')), /cannot cut the review package .*not installed/)
  const impl = call(root, 'prompt', '--role', 'impl', '--task', '1', '--question-file', q, '--base', base, '--head', head, '--home', home)
  assert.ok(impl.prompt.includes(`Range: ${base}..${head}`))
  assert.doesNotMatch(impl.prompt, /Review package/)
  assert.equal(impl.package, undefined)
})

test('a fix round is a fresh dispatch: its prompt carries the task brief, the range and the package', () => {
  const { root, base, head, home } = rangeHost()
  const q = join(root, 'q.txt')
  writeFileSync(q, 'F1: the guard is missing.')
  const { prompt } = call(root, 'prompt', '--role', 'fix', '--task', '1', '--round', '1', '--question-file', q, '--base', base, '--head', head, '--home', home)
  const sdd = join(root, '.superpowers', 'sdd', CHANGE)
  assert.ok(prompt.includes(`Task brief: ${join(sdd, 'task-1-brief.md')}`))
  assert.ok(prompt.includes(`Range: ${base}..${head}`))
  assert.ok(prompt.includes(`Review package: ${join(sdd, `review-${base.slice(0, 7)}..${head.slice(0, 7)}.diff`)}`))
})

test('the sweep prompt names the base, the range and the fixed question; a merge review names the group files', () => {
  const root = host()
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })
  git('init', '-q', '-b', 'develop')
  git('-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'init')
  const sweep = call(root, 'prompt', '--role', 'sweep', '--pass', '1').prompt
  assert.ok(sweep.includes('You are dispatched as `sweep p1`'))
  assert.ok(sweep.includes('Base: develop'))
  assert.match(sweep, /Range: [0-9a-f]{40}\.\.[0-9a-f]{40}/)
  assert.ok(sweep.includes("the change's base is `develop`"))
  assert.equal(call(root, 'prompt', '--role', 'sweep', '--pass', '2').prompt.replace(/sweep([ -])p2/g, 'sweep$1p1'), sweep, 'the two passes differ only in the name and the reply file')
  assert.match(sweep, /whose behaviour the tree already has/)
  assert.doesNotMatch(sweep, /A second question/)
  const specs = join(root, 'adf', 'changes', CHANGE, 'specs', 'cap')
  mkdirSync(specs, { recursive: true })
  writeFileSync(join(specs, 'spec.md'), '## REMOVED Requirements\n\n### Requirement: Old thing\n\n**Reason**: gone\n')
  const second = call(root, 'prompt', '--role', 'sweep', '--pass', '1').prompt
  assert.match(second, /A second question/)
  assert.ok(second.includes('REMOVED Old thing (specs/cap/spec.md): no Code Disposition'))
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Check the merge.')
  const merge = call(root, 'prompt', '--role', 'merge-review', '--group', 'A', '--question-file', q).prompt
  assert.ok(merge.includes(join(root, 'src/t1.mjs')) && merge.includes(join(root, 'src/t2.mjs')))
  assert.ok(!merge.includes('src/t3.mjs'))
  assert.match(merge, /agree in\s+meaning/)
  const fix = call(root, 'prompt', '--role', 'fix', '--group', 'A', '--round', '2', '--question-file', q)
  assert.equal(fix.name, 'fix A r2')
  assert.ok(fix.prompt.includes(`--reason <why> --root ${root}`))
  // A merge resolver fixes no finding, so its prompt asks for no defect class.
  assert.doesNotMatch(fix.prompt, /defect class/)
  assert.doesNotMatch(fix.prompt, /<n>/)
})

test('a verify prompt reads base and range from run.json and names its reply file and the lists it answers', () => {
  const root = host()
  assert.match(cli(root, 'prompt', '--change', CHANGE, '--role', 'verify', '--check', 'c4').out.error, /run verify\.mjs run first/)
  const verify = join(root, '.superpowers', 'sdd', CHANGE, 'verify')
  mkdirSync(verify, { recursive: true })
  writeFileSync(join(verify, 'run.json'), JSON.stringify({ base: 'origin/develop', head: 'abc123' }))
  mkdirSync(join(root, '.claude', 'skills', 'deploy'), { recursive: true })
  writeFileSync(join(root, '.claude', 'skills', 'deploy', 'SKILL.md'), 'x')
  // The c4 prompt lists the range's hand edits of capability specs, read from git.
  assert.match(cli(root, 'prompt', '--change', CHANGE, '--role', 'verify', '--check', 'c4').out.error, /git/)
  for (const args of [['init', '-q', '-b', 'develop'], ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init']]) spawnSync('git', args, { cwd: root })
  const c4 = call(root, 'prompt', '--role', 'verify', '--check', 'c4').prompt
  assert.ok(c4.includes('Range: origin/develop..abc123'))
  assert.ok(c4.includes(`Reply file: ${join(root, '.superpowers', 'sdd', CHANGE, 'replies', 'verify-c4.json')}`))
  assert.ok(c4.includes(`Reply schema: ${join(PLUGIN_ROOT, 'schema', 'verify-c4.schema.json')}`))
  assert.match(c4, /- Prose edits: none\n- Removed or renamed: none\n/)
  assert.ok(c4.includes(`write it as one JSON\nobject under \`${PLUGIN_ROOT}/schema/verify-c4.schema.json\``))
  assert.match(c4, /Every design decision traces to a requirement/)
  assert.ok(c4.includes(`git runs as \`git -C ${root}\``))
  const c8 = call(root, 'prompt', '--role', 'verify', '--check', 'c8').prompt
  assert.ok(c8.includes(`Files in scope:\n  - ${join(verify, 'c8-candidates.txt')}`))
  assert.ok(!c8.includes(join(root, '.claude', 'skills', 'deploy', 'SKILL.md')))
  assert.ok(c8.includes(join(verify, 'c8-candidates.txt')))
  assert.match(c4, /`proseEdits`/)
  for (const p of [c4, c8]) assert.doesNotMatch(p, /\{\{\w+\}\}|<verify>|<id>|<root>|<change>/)
})

test('attempts per name: each dispatch is counted; next follows the refused replies, not the count', () => {
  const root = host()
  const attempt = (name) => call(root, 'attempt', '--name', name)
  assert.deepEqual([1, 2, 3].map(() => attempt('T3 impl')).map((a) => [a.attempt, a.next]), [[1, 'dispatch'], [2, 'dispatch'], [3, 'dispatch']])
  recordReply(root, CHANGE, { name: 'T3 impl', file: join(root, 'r.json'), errors: ['bad'] })
  assert.deepEqual([attempt('T3 impl').attempt, attempt('T3 impl').next], [4, 'retry'])
  recordReply(root, CHANGE, { name: 'T3 impl', file: join(root, 'r.json'), errors: ['bad'] })
  assert.equal(attempt('T3 impl').next, 'stop')
  assert.deepEqual(attempt('T3 fix r1'), { ok: true, name: 'T3 fix r1', attempt: 1, next: 'dispatch', file: join(root, '.superpowers', 'sdd', CHANGE, 'attempts.jsonl') })
  const bad = cli(root, 'attempt', '--change', CHANGE, '--name', 'T3 implement')
  assert.equal(bad.status, 1)
})

// The limit's stop names the way out the developer owns: the reset, asked for first. A role that
// restarts its own count names none.
test('a stop on the limit names the developer reset and says the developer is asked first', () => {
  const root = host()
  const attempt = (name) => call(root, 'attempt', '--name', name)
  const reply = (name) => recordReply(root, CHANGE, { name, file: join(root, 'r.json'), errors: ['write denied'] })
  const command = `dispatch.mjs reset --change ${CHANGE} --name "T3 impl" --reason "<the developer's reason>"`
  assert.equal(attempt('T3 impl').reset, undefined)
  assert.equal(reply('T3 impl').reset, undefined)
  attempt('T3 impl')
  const stopped = reply('T3 impl')
  assert.equal(stopped.next, 'stop')
  assert.equal(stopped.reset.command, command)
  assert.match(stopped.reset.note, /ask the developer first/)
  const third = attempt('T3 impl')
  assert.deepEqual([third.next, third.reset.command], ['stop', command])
  assert.match(third.reset.note, /ask the developer first/)
  for (const name of ['ai-fix F1 r1', 'verify c4']) {
    for (const n of [1, 2]) {
      attempt(name)
      assert.equal(reply(name).reset, undefined, `${name} ${n}`)
    }
    const out = attempt(name)
    assert.deepEqual([out.next, out.reset], ['stop', undefined], name)
  }
})

// A dispatch stopped because the environment refused it (a permission denial, a missing tool)
// gets a way out once the environment is fixed: a developer reset, held for the developer's yes.
test('a developer reset restarts the count of a stopped dispatch; the preview changes nothing; history and metrics keep every attempt', () => {
  const root = host()
  const log = join(root, '.superpowers', 'sdd', CHANGE, 'attempts.jsonl')
  const ledger = join(root, '.superpowers', 'sdd', CHANGE, 'ledger.jsonl')
  const attempt = () => call(root, 'attempt', '--name', 'ingest')
  const reply = (errors) => recordReply(root, CHANGE, { name: 'ingest', file: join(root, 'r.json'), errors })
  assert.equal(attempt().next, 'dispatch')
  assert.equal(reply(['knowledge base write denied']).next, 'retry')
  assert.equal(attempt().next, 'retry')
  assert.equal(reply(['knowledge base write denied']).next, 'stop')
  // The limit stops the name, and nothing it replies is recorded.
  assert.equal(attempt().next, 'stop')
  assert.throws(() => reply([]), /stopped after 2 invalid replies/)

  const reset = (...extra) => call(root, 'reset', '--name', 'ingest', '--reason', 'the permission is granted now', ...extra)
  // Only a stopped name is reset, and only with the developer's reason.
  call(root, 'attempt', '--name', 'T3 impl')
  assert.throws(() => call(root, 'reset', '--name', 'T3 impl', '--reason', 'x'), /T3 impl has not stopped/)
  assert.equal(cli(root, 'reset', '--change', CHANGE, '--name', 'ingest').status, 2)

  const before = readFileSync(log, 'utf8')
  const preview = reset()
  assert.equal(preview.ok, true)
  assert.equal(preview.state, 'pending')
  assert.equal(preview.held, true)
  assert.match(preview.plan, /^reset-[0-9a-f]{12}$/)
  assert.deepEqual(preview.covers, { events: 5, dispatches: 3, invalid: 2, valid: 0 })
  assert.match(preview.preview.join('\n'), /ingest: 3 dispatches and 2 invalid replies stop counting/)
  assert.match(preview.waiting, new RegExp(`--yes ${preview.plan}`))
  // The preview writes nothing, and asking again gives the same plan.
  assert.equal(readFileSync(log, 'utf8'), before)
  assert.equal(existsSync(ledger), false)
  assert.equal(reset().plan, preview.plan)

  // A wrong plan id is refused, and so is a plan the log has moved past.
  const wrong = cli(root, 'reset', '--change', CHANGE, '--name', 'ingest', '--reason', 'the permission is granted now', '--yes', 'reset-000000000000')
  assert.equal(wrong.status, 1)
  assert.match(wrong.out.error, /does not match/)
  assert.equal(existsSync(ledger), false)
  attempt()
  assert.throws(() => reset('--yes', preview.plan), /does not match/)
  assert.equal(existsSync(ledger), false)

  const plan = reset().plan
  const applied = reset('--yes', plan)
  assert.equal(applied.ok, true)
  assert.equal(applied.state, 'done')
  assert.equal(applied.next, 'dispatch')
  const records = readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(records.length, 1)
  const { at, sessionId, ...record } = records[0]
  assert.equal(typeof at, 'string')
  assert.deepEqual(record, {
    id: 'attempt-reset-1',
    kind: 'attempt-reset',
    by: 'developer',
    name: 'ingest',
    reason: 'the permission is granted now',
    plan,
    covers: { events: 6, dispatches: 4, invalid: 2, valid: 0 },
    skip: 6
  })
  assert.deepEqual(applied.record, records[0])
  // Every earlier attempt stays in the log.
  assert.ok(readFileSync(log, 'utf8').startsWith(before))
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 7)

  // After the reset the name dispatches again, and the limit counts from the reset.
  assert.deepEqual(attempt(), { ok: true, name: 'ingest', attempt: 1, next: 'dispatch', file: log })
  assert.equal(reply(['still refused']).next, 'retry')
  assert.equal(attempt().next, 'retry')
  assert.equal(reply([]).next, 'proceed')
  // Nothing to reset now: the name has not stopped since.
  assert.throws(() => reset(), /ingest has not stopped/)

  // The metrics count every attempt once, before and after the reset; the ledger counts the record.
  const replies = readReplies(root, CHANGE).value.ingest
  assert.deepEqual(replies, { dispatches: 6, valid: 1, invalid: 3, retries: 2, stops: 1 })
  assert.equal(readMetricsLedger(root, CHANGE).value.counts['attempt-reset'], 1)
  // The ledger CLI does not write a reset: only the held command does.
  assert.throws(() => appendRecord(root, CHANGE, 'attempt-reset', { name: 'ingest', reason: 'x' }), /unknown kind/)
})

test('a reset is refused for a dispatch whose run restarts on its own', () => {
  const root = host()
  for (const name of ['ai-review r1', 'ai-fix F1 r1', 'verify c4']) {
    assert.throws(() => call(root, 'reset', '--name', name, '--reason', 'x'), /restarts its own count/, name)
  }
  assert.throws(() => call(root, 'reset', '--name', 'T3 implement', '--reason', 'x'), /not a dispatch name/)
})

// An apply round (`plan.mjs reopen`) runs the final review, the sweep and the final review's fix
// loop again under their own names: their counts start at the round; a task's stays its own.
test('in an apply round the final review, the sweep and the final fix loop dispatch again, counted from the round', () => {
  const root = host()
  const T0 = '2000-01-01T00:00:00.000Z'
  const refused = (name) => recordReply(root, CHANGE, { name, file: join(root, 'r.json'), errors: ['bad'], now: T0 })
  for (const name of ['final-review', 'sweep p1', 'T3 impl']) {
    recordDispatch(root, CHANGE, name, { now: T0 })
    refused(name)
    refused(name)
  }
  recordDispatch(root, CHANGE, 're-review r1', { now: T0 })
  // Round 0, no round record: as before.
  for (const name of ['final-review', 'sweep p1', 'T3 impl']) assert.equal(standingOf(root, CHANGE, name, { since: runSince(root, CHANGE, parseName(name).role) }).next, 'stop', name)
  assert.equal(call(root, 'round').round, 2)
  appendScripted(root, CHANGE, 'apply-round', { round: '1', checks: 'tree', task: '2.1', group: 'B', base: 'a'.repeat(40), verify: 'b'.repeat(40), frozen: 'A' }, { now: '2000-01-02T00:00:00.000Z' })
  for (const name of ['final-review', 'sweep p1']) {
    assert.deepEqual([call(root, 'attempt', '--name', name).attempt, call(root, 'reply', '--name', name, '--file', 'missing.json').next], [1, 'retry'], name)
  }
  assert.equal(call(root, 'attempt', '--name', 'T3 impl').next, 'stop', "a task's count is its own")
  assert.deepEqual([call(root, 'round').round, call(root, 'round').fix], [1, 'fix r1'])
})

test("in an apply round the final review's loop and the deferred list read only the round; a task's loop is its own", () => {
  const root = host()
  const T0 = '2000-01-01T00:00:00.000Z'
  const finding = (id, severity) => ({ id, severity, category: 'quality', file: 'src/t3.mjs', line: 1, title: 't', body: 'b' })
  recordReply(root, CHANGE, { name: 'final-review', file: 'f.json', result: { subject: 'final', findings: [finding('F1', 'important')], open: ['F1'], toRule: [], deferred: [], outOfScope: [] }, now: T0 })
  recordReply(root, CHANGE, { name: 'T3 review', file: 't.json', result: { subject: 'T3', findings: [finding('F1', 'minor')], open: [], toRule: [], deferred: ['F1'], outOfScope: [] }, now: T0 })
  assert.deepEqual([subjectState(root, CHANGE, 'final').state, subjectState(root, CHANGE, 'T3').state, writeDeferred(root, CHANGE).items.length], ['fix', 'clean', 1])
  appendScripted(root, CHANGE, 'apply-round', { round: '1', checks: 'tree', task: '2.1', group: 'B', base: 'a'.repeat(40), verify: 'b'.repeat(40), frozen: 'A' }, { now: '2000-01-02T00:00:00.000Z' })
  assert.deepEqual([subjectState(root, CHANGE, 'final').state, subjectState(root, CHANGE, 'T3').state, writeDeferred(root, CHANGE).items.length], ['unreviewed', 'clean', 0])
})

test('a fix loop counts its rounds by the re-reviews attempted and trips the breaker at the cap', () => {
  const lines = (...names) => names.map((name) => JSON.stringify({ name })).join('\n')
  assert.deepEqual(roundOf('', { task: 3 }), { subject: 'T3', completed: 0, max: MAX_ROUNDS, next: 'fix', round: 1, fix: 'T3 fix r1', reReview: 'T3 re-review r1' })
  // A fix without its re-review is the round still running; another subject's rounds do not count.
  const text = lines('T3 review', 'T3 fix r1', 'T3 re-review r1', 'T3 re-review r1', 'T3 fix r2', 'T4 re-review r4', 're-review B r2', 'not json')
  assert.deepEqual([roundOf(text, { task: 3 }).completed, roundOf(text, { task: 3 }).round, roundOf(text, { task: 3 }).fix], [1, 2, 'T3 fix r2'])
  assert.deepEqual([roundOf(text, { group: 'B' }).reReview, roundOf(text, {}).fix], ['re-review B r3', 'fix r1'])
  const full = lines(...[1, 2, 3, 4, 5].map((k) => `T3 re-review r${k}`), ...[1, 2, 3, 4, 5].map((k) => `re-review B r${k}`), ...[1, 2, 3, 4, 5].map((k) => `re-review r${k}`))
  assert.deepEqual(roundOf(full, { task: 3 }), { subject: 'T3', completed: 5, max: 5, next: 'adjudicate' })
  assert.equal(roundOf(full, { group: 'B' }).next, 'escalate-to-developer')
  assert.equal(roundOf(full, {}).next, 'escalate-to-developer')
  assert.throws(() => roundOf('', { task: 3, group: 'B' }), /not both/)
  const root = host()
  for (const name of ['fix A r1', 're-review A r1']) call(root, 'attempt', '--name', name)
  assert.deepEqual(call(root, 'round', '--group', 'A'), { ok: true, subject: 'A', completed: 1, max: 5, next: 'fix', round: 2, fix: 'fix A r2', reReview: 're-review A r2' })
  assert.equal(cli(root, 'round', '--change', CHANGE, '--role', 'fix').status, 2)
})

test('a fix round that returns BLOCKED with no commit goes to adjudication before the breaker', () => {
  const event = (name, extra = {}) => JSON.stringify({ name, ...extra })
  const blocked = (name, commits = []) => event(name, { event: 'valid', result: { status: 'BLOCKED', next: 'blocked', commits, range: null, blocker: 'nothing to fix' } })
  const text = [event('T7 review'), event('T7 fix r1'), blocked('T7 fix r1')].join('\n')
  assert.deepEqual(roundOf(text, { task: 7 }), {
    subject: 'T7',
    completed: 0,
    max: MAX_ROUNDS,
    next: 'adjudicate',
    blockedFix: 'T7 fix r1',
    reason: 'T7 fix r1 returned BLOCKED with no commit: nothing is left to re-review, so the open findings are ruled now'
  })
  // A group's or the final review's loop goes to the developer, as at the breaker.
  assert.equal(roundOf([event('fix B r2'), blocked('fix B r2'), event('re-review B r1')].join('\n'), { group: 'B' }).next, 'escalate-to-developer')
  assert.equal(roundOf(blocked('fix r1'), {}).next, 'escalate-to-developer')
  // Without that condition the loop runs on to the breaker: a blocked fix with a commit, a done
  // fix, an earlier round's blocked fix, another subject's.
  assert.equal(roundOf(blocked('T7 fix r1', [{ sha: 'a'.repeat(40) }]), { task: 7 }).next, 'fix')
  assert.equal(roundOf(event('T7 fix r1', { event: 'valid', result: { status: 'DONE', commits: [] } }), { task: 7 }).next, 'fix')
  assert.deepEqual(Object.values(roundOf([blocked('T7 fix r1'), event('T7 re-review r1')].join('\n'), { task: 7 })).slice(3, 5), ['fix', 2])
  assert.equal(roundOf(blocked('T8 fix r1'), { task: 7 }).next, 'fix')
})

test('a re-review over a fix range names the files no task covers, owned by the task under review', () => {
  const root = host()
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'develop')
  const commit = (file) => {
    mkdirSync(dirname(join(root, file)), { recursive: true })
    writeFileSync(join(root, file), `${file}\n`)
    git('add', file)
    git('-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', file)
    return git('rev-parse', 'HEAD')
  }
  const base = commit('src/t1.mjs')
  commit('src/t3.mjs')
  const head = commit('src/extra.mjs')
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Check the fix.')
  const home = superpowersHome()
  const task = call(root, 'prompt', '--role', 're-review', '--task', '1', '--round', '1', '--base', base, '--head', head, '--question-file', q, '--home', home)
  assert.deepEqual(task.unplanned, [{ file: 'src/extra.mjs', verb: 'Create', owner: 1 }])
  const group = call(root, 'prompt', '--role', 're-review', '--group', 'B', '--round', '1', '--base', base, '--head', head, '--question-file', q, '--home', home)
  assert.deepEqual(group.unplanned, [{ file: 'src/extra.mjs', verb: 'Create', owner: null }])
  assert.equal(call(root, 'prompt', '--role', 're-review', '--task', '1', '--question-file', q).unplanned, undefined)
  assert.equal(cli(root, 'prompt', '--change', CHANGE, '--role', 're-review', '--task', '1', '--base', 'nope', '--head', head, '--question-file', q).status, 1)
})

test('the CLI separates a usage error from a refusal', () => {
  const root = host()
  assert.equal(cli(root, 'plan', '--change', CHANGE).status, 2)
  assert.equal(cli(root, 'launch', '--change', CHANGE, '--role', 'impl').status, 2)
  assert.equal(cli(root, 'plan', '--change', CHANGE, '--role', 'impl', '--task').status, 2)
  assert.equal(cli(root, 'plan', '--change', CHANGE, '--role', 'implement', '--task', '1').status, 1)
  assert.equal(cli(root, 'plan', '--change', 'nope', '--role', 'sweep').status, 1)
  const ok = cli(root, 'plan', '--change', CHANGE, '--role', 'investigate', '--topic', 'auth')
  assert.equal(ok.status, 0)
  assert.equal(ok.out.name, 'investigate auth')
  assert.equal(ok.out.worktree, root)
})

// A skeleton under schema/prompts/ is the one full statement of what an agent is told; the
// instruction points at it. A block marked verbatim is the exception, a copy of its instruction
// checked word for word: a reworded instruction that leaves its copy behind would send agents the
// old rule.
test('every verbatim block of a prompt skeleton is in its instruction, word for word', () => {
  const pluginRoot = join(PROMPTS_DIR, '..', '..')
  for (const f of readdirSync(PROMPTS_DIR)) {
    for (const { source, text } of verbatimBlocks(readFileSync(join(PROMPTS_DIR, f), 'utf8'))) {
      const instruction = normalize(readFileSync(join(pluginRoot, source), 'utf8'))
      assert.ok(instruction.includes(normalize(text)), `${f}: a verbatim block is not in ${source}: ${text.slice(0, 80)}`)
    }
  }
})

// The frame's `## Tools` is the one statement of the tool rules: every prompt skeleton is either
// a rule skeleton renderPrompt wraps in the frame, or rendered by renderSkeleton, which appends
// that section. A skeleton rendered neither way would reach its agent without the rules.
test('every prompt skeleton reaches its agent through the frame or renderSkeleton, so with the Tools rule', () => {
  const plans = ROLES.flatMap((role) => [{ role, check: 'c4', round: 1 }, { role, check: 'c8', round: 2, subject: 'sweep' }])
  const options = [{}, { testFirst: true }, { testFirst: true, proof: true }, { dispositions: true }, { classes: true }, { finalOnly: true }, { finalOnly: true, unproved: true }]
  const framed = new Set(['frame', ...plans.flatMap((p) => options.flatMap((o) => ruleSkeletons(p, o)))])
  const libDir = join(PLUGIN_ROOT, 'scripts', 'lib')
  const skeletal = new Set()
  for (const dir of [libDir, join(libDir, 'deps')]) for (const f of readdirSync(dir).filter((n) => n.endsWith('.mjs'))) {
    const source = readFileSync(join(dir, f), 'utf8')
    if (!/renderSkeleton\(/.test(source)) continue
    for (const [, name] of source.matchAll(/'prompts', '([\w-]+)\.md'/g)) if (name !== 'frame') skeletal.add(name)
  }
  const prompts = readdirSync(PROMPTS_DIR).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3))
  assert.deepEqual(prompts.filter((p) => !framed.has(p) && !skeletal.has(p)), [])
  assert.deepEqual([...skeletal].sort(), ['deps-residual', 'land-comment', 'quick-estimate', 'scope-check'])
  for (const name of skeletal) assert.ok(renderSkeleton(join(PROMPTS_DIR, `${name}.md`), {}).includes(frameTools()), name)
  assert.ok(frameTools().startsWith('## Tools\n') && !frameTools().includes('\n## ') && !frameTools().includes('<!--'), frameTools())
})

// The apply skeletons carry no verbatim block, and the apply instruction and command restate
// none of their sentences: a rule an agent is told lives in its skeleton alone.
test('the apply instruction and command restate no sentence of an apply prompt skeleton', () => {
  const pluginRoot = join(PROMPTS_DIR, '..', '..')
  const surfaces = ['schema/instructions/apply.md', 'skills/apply/SKILL.md'].map((p) => normalize(readFileSync(join(pluginRoot, p), 'utf8')))
  const skeletons = readdirSync(PROMPTS_DIR).filter((f) => f.endsWith('.md') && !f.startsWith('verify'))
  assert.ok(skeletons.length >= 8, skeletons.join(', '))
  const restated = []
  for (const f of skeletons) {
    const text = readFileSync(join(PROMPTS_DIR, f), 'utf8')
    assert.deepEqual(verbatimBlocks(text), [], `${f} carries a verbatim block`)
    const prose = text
      .split('\n')
      .filter((l) => !/^\s*<!--.*-->\s*$/.test(l))
      .join('\n')
    for (const sentence of normalize(prose).split(/(?<=[.;:])\s+/)) {
      if (sentence.length < 40 || /\{\{|<\w/.test(sentence)) continue
      if (surfaces.some((s) => s.includes(sentence))) restated.push(`${f}: ${sentence}`)
    }
  }
  assert.deepEqual(restated, [])
})

// Each apply role's prompt names the schema file its checker (lib/reply.mjs) reads, so a role
// moved to another schema cannot leave the agent reading the old shape.
test('each apply role prompt names the schema its checker reads', () => {
  const skeletons = Object.fromEntries(readdirSync(PROMPTS_DIR).filter((f) => f.endsWith('.md')).map((f) => [f.slice(0, -3), readFileSync(join(PROMPTS_DIR, f), 'utf8')]))
  assert.match(skeletons.reply, /\{\{schema\}\}/)
  assert.doesNotMatch(skeletons.reply, /[a-z-]+\.schema\.json/)
  for (const [role, { schema }] of Object.entries(REPLY_ROLES)) {
    assert.ok(existsSync(join(PLUGIN_ROOT, 'schema', schema)), `no schema/${schema}`)
    const plan = { name: role, role, agent: 'adf:integration', replyFile: 'r.json' }
    const prompt = renderPrompt({ plan, change: 'c', skeletons, fields: [], question: 'q', tokens: {} })
    assert.ok(prompt.includes(`JSON Schema, \`\${CLAUDE_PLUGIN_ROOT}/schema/${schema}\`.`), `the ${role} prompt does not name ${schema}`)
  }
})

// An agent whose rules say it dispatches no agent gets no rule on how to dispatch one (N8): the
// frame's dispatch bullet is for an agent that may dispatch.
test('a role that may dispatch no agent gets no foreground dispatch rule; one that may keeps it', () => {
  const skeletons = Object.fromEntries(readdirSync(PROMPTS_DIR).filter((f) => f.endsWith('.md')).map((f) => [f.slice(0, -3), readFileSync(join(PROMPTS_DIR, f), 'utf8')]))
  const prompt = (role, over = {}) => renderPrompt({ plan: { name: role, role, agent: 'adf:architecture', replyFile: 'r.json', round: 1, ...over }, change: 'c', skeletons, fields: [], question: 'q', tokens: {} })
  for (const role of ['ai-review', 'ai-fix', 'ingest', 'spec-merge', 'sweep', 'investigate']) {
    const text = prompt(role)
    assert.match(text, /dispatch no agent/i, role)
    assert.doesNotMatch(text, /Dispatch every agent in the foreground/, role)
    assert.match(text, /## Tools\n\n- Read files with Read/, role)
    assert.match(text, /its work is lost\.|report it and stop that step\.|named script itself is refused\./, role)
  }
  assert.match(prompt('impl', { task: 1 }), /Dispatch every agent in the foreground/)
})

// The orchestrator's own rules never reach an agent: a prompt is what the agent does.
test('no apply prompt skeleton speaks to the orchestrator', () => {
  for (const f of readdirSync(PROMPTS_DIR).filter((n) => n.endsWith('.md') && !n.startsWith('verify'))) {
    const sent = readFileSync(join(PROMPTS_DIR, f), 'utf8')
      .split('\n')
      .filter((l) => !/^\s*<!--.*-->\s*$/.test(l))
      .join('\n')
    assert.doesNotMatch(sent, /\bdispatch text\b|\bthe orchestrator\b|\ban implementer prompt\b|\bthe prompt (names|tells|says)\b/i, f)
  }
})

// ---------------------------------------------------------------- the review stage

test('the review stage names one reviewer per round or slice and one fixer per finding', () => {
  assert.equal(dispatchName({ role: 'ai-review', round: 1 }), 'ai-review r1')
  assert.equal(dispatchName({ role: 'ai-review', round: 2, slice: 3 }), 'ai-review r2 s3')
  assert.equal(dispatchName({ role: 'ai-fix', finding: 'F12', round: 1 }), 'ai-fix F12 r1')
  for (const name of ['ai-review r1', 'ai-review r2 s3', 'ai-fix F12 r1']) assert.equal(dispatchName(parseName(name)), name)
  assert.deepEqual(parseName('ai-fix F4 r2'), { role: 'ai-fix', finding: 'F4', round: 2 })
  assert.deepEqual(parseName('ai-review r3 s1'), { role: 'ai-review', round: 3, slice: 1 })
  for (const name of ['ai-review', 'ai-review r0', 'ai-review s1 r1', 'ai-fix F1', 'ai-fix r1', 'ai-fix F0 r1', 'ai-fix 1 r1']) assert.equal(parseName(name), null, name)
  const bad = [
    [{ role: 'ai-review' }, /needs --round/],
    [{ role: 'ai-fix', finding: 'F1' }, /needs --round/],
    [{ role: 'ai-fix', round: 1 }, /needs --finding F<n>/],
    [{ role: 'ai-fix', finding: '3', round: 1 }, /needs --finding F<n>/],
    [{ role: 'ai-review', round: 1, finding: 'F1' }, /--finding belongs to ai-fix/],
    [{ role: 'ai-fix', finding: 'F1', round: 1, slice: 1 }, /--slice belongs to ai-review/],
    [{ role: 'ai-review', round: 1, slice: 0 }, /positive integer/],
    [{ role: 'ai-review', round: 1, task: 2 }, /takes no --task or --group/],
    [{ role: 'ai-fix', finding: 'F1', round: 1, group: 'A' }, /takes no --task or --group/],
    [{ role: 'fix', task: 1, slice: 1 }, /--slice belongs to ai-review/]
  ]
  for (const [inputs, message] of bad) assert.throws(() => dispatchName(inputs), message, JSON.stringify(inputs))
})

test('the reviewer runs at architecture every round; the fixer at integration, one level up from round 2', () => {
  const root = host('no plan needed')
  const sdd = join(root, '.superpowers', 'sdd', CHANGE)
  const r1 = call(root, 'plan', '--role', 'ai-review', '--round', '1')
  assert.deepEqual(
    { name: r1.name, agent: r1.agent, worktree: r1.worktree, round: r1.round, inputFile: r1.inputFile, replyFile: r1.replyFile },
    { name: 'ai-review r1', agent: 'adf:architecture', worktree: root, round: 1, inputFile: join(sdd, 'review', 'input-r1.md'), replyFile: join(sdd, 'replies', 'ai-review-r1.json') }
  )
  const s2 = call(root, 'plan', '--role', 'ai-review', '--round', '3', '--slice', '2')
  assert.equal(s2.agent, 'adf:architecture')
  assert.equal(s2.slice, 2)
  assert.equal(s2.inputFile, join(sdd, 'review', 'input-r3-s2.md'))
  const f1 = call(root, 'plan', '--role', 'ai-fix', '--finding', 'F2', '--round', '1')
  assert.deepEqual({ name: f1.name, agent: f1.agent, finding: f1.finding }, { name: 'ai-fix F2 r1', agent: 'adf:integration', finding: 'F2' })
  assert.equal(call(root, 'plan', '--role', 'ai-fix', '--finding', 'F2', '--round', '2').agent, 'adf:architecture')
  // Two fixes of one round have names and reply files of their own.
  assert.notEqual(call(root, 'plan', '--role', 'ai-fix', '--finding', 'F3', '--round', '1').replyFile, f1.replyFile)
  assert.throws(() => call(root, 'plan', '--role', 'ai-fix', '--finding', 'F2', '--round', '1', '--question-file', 'x.md'), /belong to prompt/)
})

test('a retry counts only for the same review dispatch name', () => {
  const root = host()
  const refuse = (name) => recordReply(root, CHANGE, { name, file: join(root, 'r.json'), errors: ['bad'] })
  assert.equal(call(root, 'attempt', '--name', 'ai-fix F1 r1').next, 'dispatch')
  assert.equal(call(root, 'attempt', '--name', 'ai-fix F2 r1').next, 'dispatch')
  assert.equal(call(root, 'attempt', '--name', 'ai-review r1 s1').next, 'dispatch')
  assert.equal(call(root, 'attempt', '--name', 'ai-review r1 s2').next, 'dispatch')
  refuse('ai-fix F1 r1')
  assert.equal(call(root, 'attempt', '--name', 'ai-fix F1 r1').next, 'retry')
  assert.equal(call(root, 'attempt', '--name', 'ai-fix F1 r2').next, 'dispatch')
  assert.equal(call(root, 'attempt', '--name', 'ai-fix F2 r1').next, 'dispatch')
  refuse('ai-fix F1 r1')
  assert.equal(call(root, 'attempt', '--name', 'ai-fix F1 r1').next, 'stop')
  // A review dispatch closes no apply fix round.
  assert.equal(call(root, 'round').completed, 0)
})

// lib/attempts.mjs through `dispatch.mjs reply`: one events log, keyed by the dispatch name.
// Valid with no commit and no test run, so it reads no git: the role table is lib/reply.mjs's.
const IMPL_OK = { role: 'impl', outcome: 'needs-context', commits: [], concerns: [], blocker: 'Which grammar?', summary: 'Stopped before the parser.' }
const writeReply = (root, name, value) => {
  const file = join(root, 'replies', `${name}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  return file
}
const events = (root) => readFileSync(join(root, '.superpowers', 'sdd', CHANGE, 'attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))

test('two invalid replies of one dispatch give retry, then stop; a stopped dispatch records nothing more', () => {
  const root = host()
  assert.equal(call(root, 'attempt', '--name', 'T3 impl').next, 'dispatch')
  const bad = writeReply(root, 'bad', { role: 'impl', status: 'DONE' })
  const first = call(root, 'reply', '--name', 'T3 impl', '--file', bad)
  assert.deepEqual([first.ok, first.valid, first.next, first.mode, first.invalid], [false, false, 'retry', 'resume', 1])
  assert.ok(first.errors.some((e) => /commits is required/.test(e)))
  // The retry resumes the agent; the attempt count reads only the dispatch events.
  assert.equal(call(root, 'attempt', '--name', 'T3 impl').next, 'retry')
  const second = call(root, 'reply', '--name', 'T3 impl', '--file', join(root, 'replies', 'absent.json'))
  assert.deepEqual([second.valid, second.next, second.mode, second.invalid], [false, 'stop', null, 2])
  assert.match(second.errors[0], /no reply file/)
  assert.throws(() => call(root, 'reply', '--name', 'T3 impl', '--file', writeReply(root, 'good', IMPL_OK)), /stopped after 2 invalid replies/)
  assert.deepEqual(events(root).map((e) => e.event), ['dispatch', 'invalid', 'dispatch', 'invalid'])
  assert.deepEqual(Object.keys(events(root)[1]).sort(), ['at', 'errors', 'event', 'file', 'mode', 'name', 'next'])
  assert.deepEqual(events(root)[3].prose, { none: 'no session id: CLAUDE_CODE_SESSION_ID is not set' })
  // Without resume the retry is a fresh dispatch; a valid reply proceeds.
  const fresh = call(root, 'reply', '--name', 'T4 impl', '--file', bad, '--resume', 'no')
  assert.deepEqual([fresh.next, fresh.mode], ['retry', 'fresh'])
  const good = call(root, 'reply', '--name', 'T4 impl', '--file', writeReply(root, 'good', IMPL_OK))
  assert.deepEqual([good.ok, good.valid, good.errors, good.next, good.mode, good.invalid], [true, true, [], 'proceed', null, 1])
  assert.deepEqual([good.result.status, good.result.next], ['NEEDS_CONTEXT', 'provide-context'])
  assert.equal(events(root).at(-1).event, 'valid')
  assert.deepEqual(events(root).at(-1).result, good.result)
  const exit = cli(root, 'reply', '--change', CHANGE, '--name', 'T5 impl', '--file', bad)
  assert.equal(exit.status, 1)
  assert.equal(exit.out.next, 'retry')
  assert.equal(cli(root, 'reply', '--change', CHANGE, '--name', 'T5 impl', '--file', bad, '--resume', 'maybe').status, 2)
  assert.throws(() => call(root, 'reply', '--name', 'verify c4', '--file', bad), /run verify\.mjs run first/)
  assert.throws(() => call(root, 'reply', '--name', 'T3 implement', '--file', bad), /fixed form/)
})

// A reply in prose with no file: the refusal keeps the agent's last run, read from its transcript,
// so a retrospective tells an agent at its turn ceiling from one that skipped the write.
test('a missing reply file records prose from the dispatched agent\'s transcript; a reply with a file records none', () => {
  const root = host()
  const at = (s) => new Date(Date.parse('2026-10-01T10:00:00.000Z') + s * 1000).toISOString()
  const records = [prompt(at(0), 'Implement Task 3.'), ...toolRun(119, at(1)), response('last', at(1000), { text: 'I ran out of turns' })]
  const projectsDir = writeAgents({ repoPath: root, agents: [{ id: 'a1', description: 'T3 impl', records }] })
  const reply = (name, file) => run(['reply', '--change', CHANGE, '--name', name, '--file', file, '--root', root], { main: MAIN, env: { CLAUDE_CODE_SESSION_ID: 'S1' }, runtime: 'claude-code', projectsDir })
  const out = reply('T3 impl', join(root, 'replies', 'absent.json'))
  assert.deepEqual([out.valid, out.next, out.prose], [false, 'retry', undefined])
  const refused = events(root).at(-1)
  assert.deepEqual(refused.prose, { turns: 120, maxTurns: 120, atCeiling: true, stopReason: 'tool_use', tail: 'I ran out of turns', truncated: false })
  assert.match(refused.errors[0], /no reply file .*a reply that is prose and no file is a refusal/)
  reply('T4 impl', writeReply(root, 'bad', { role: 'impl', status: 'DONE' }))
  assert.equal(Object.hasOwn(events(root).at(-1), 'prose'), false)
})

test('a reader that throws gives prose none with its error, and the refusal is still recorded', () => {
  const root = host()
  const projectsDir = join(root, 'projects')
  writeFileSync(projectsDir, 'a file, not a directory\n')
  const out = run(['reply', '--change', CHANGE, '--name', 'T3 impl', '--file', join(root, 'replies', 'absent.json'), '--root', root], { main: MAIN, env: { CLAUDE_CODE_SESSION_ID: 'S1' }, runtime: 'claude-code', projectsDir })
  assert.deepEqual([out.valid, out.next], [false, 'retry'])
  const refused = events(root).at(-1)
  assert.match(refused.prose.none, /ENOTDIR/)
  assert.equal(refused.next, 'retry')
})

// A valid NEEDS_CONTEXT reply after one schema retry once used up the limit by dispatch count, so
// the re-dispatch carrying the answer stopped.
test('a re-dispatch with the answer to NEEDS_CONTEXT after a schema retry is not stopped', () => {
  const root = host()
  assert.equal(call(root, 'attempt', '--name', 'T3 impl').next, 'dispatch')
  assert.equal(call(root, 'reply', '--name', 'T3 impl', '--file', writeReply(root, 'bad', { role: 'impl', status: 'DONE' })).next, 'retry')
  assert.equal(call(root, 'attempt', '--name', 'T3 impl').next, 'retry')
  assert.equal(call(root, 'reply', '--name', 'T3 impl', '--file', writeReply(root, 'good', IMPL_OK)).result.status, 'NEEDS_CONTEXT')
  // The valid reply ends the refusal streak: the answer is a dispatch, and the limit counts anew.
  const answer = call(root, 'attempt', '--name', 'T3 impl')
  assert.deepEqual([answer.attempt, answer.next], [3, 'dispatch'])
  assert.equal(call(root, 'reply', '--name', 'T3 impl', '--file', join(root, 'replies', 'bad.json')).next, 'retry')
  assert.equal(call(root, 'attempt', '--name', 'T3 impl').next, 'retry')
  assert.equal(call(root, 'reply', '--name', 'T3 impl', '--file', join(root, 'replies', 'bad.json')).next, 'stop')
  assert.equal(call(root, 'attempt', '--name', 'T3 impl').next, 'stop')
})

// Verify and the review stage restart their own count; `attempt` counts from the run's start as
// `reply` does.
test('a third verify session dispatches verify c4 again', () => {
  const root = host()
  const verify = join(root, '.superpowers', 'sdd', CHANGE, 'verify')
  mkdirSync(verify, { recursive: true })
  for (const day of ['01', '02']) {
    const started = `2020-01-${day}T00:00:00.000Z`
    writeFileSync(join(verify, 'run.json'), JSON.stringify({ at: started, started }))
    for (const minute of ['01', '02']) {
      const now = `2020-01-${day}T00:${minute}:00.000Z`
      recordDispatch(root, CHANGE, 'verify c4', { now })
      recordReply(root, CHANGE, { name: 'verify c4', file: join(root, 'r.json'), errors: ['bad'], since: started, now })
    }
    assert.equal(recordDispatch(root, CHANGE, 'verify c4', { now: `2020-01-${day}T00:03:00.000Z` }).next, 'stop', day)
  }
  writeFileSync(join(verify, 'run.json'), JSON.stringify({ at: '2020-01-03T00:00:00.000Z', started: '2020-01-03T00:00:00.000Z' }))
  assert.equal(call(root, 'attempt', '--name', 'verify c4').next, 'dispatch')
})

test('a review dispatch counts from the review run\'s start', () => {
  const root = host()
  const now = '2020-01-01T00:00:00.000Z'
  for (const n of [1, 2]) {
    recordDispatch(root, CHANGE, 'ai-review r1', { now })
    recordReply(root, CHANGE, { name: 'ai-review r1', file: join(root, 'r.json'), errors: [`bad ${n}`], now })
  }
  assert.equal(call(root, 'attempt', '--name', 'ai-review r1').next, 'stop')
  const review = join(root, '.superpowers', 'sdd', CHANGE, 'review')
  mkdirSync(review, { recursive: true })
  writeFileSync(join(review, 'start.json'), JSON.stringify({ at: '2020-01-02T00:00:00.000Z' }))
  assert.equal(call(root, 'attempt', '--name', 'ai-review r1').next, 'dispatch')
})

test('a legacy attempts log gives the same rounds as the events log', () => {
  const names = ['T3 impl', 'T3 review', 'T3 fix r1', 'T3 re-review r1', 'T3 fix r2', 'T3 re-review r2', 'fix B r1', 're-review B r1', 'fix r1']
  const legacy = names.map((name) => JSON.stringify({ name, at: '2026-10-01T00:00:00.000Z' })).join('\n')
  const root = host()
  for (const name of names) {
    call(root, 'attempt', '--name', name)
    const role = parseName(name).role
    call(root, 'reply', '--name', name, '--file', writeReply(root, name.replace(/ /g, '-'), { role, verdict: 'pass', findings: [] }))
  }
  const current = readFileSync(join(root, '.superpowers', 'sdd', CHANGE, 'attempts.jsonl'), 'utf8')
  for (const subject of [{ task: 3 }, { group: 'B' }, {}]) assert.deepEqual(roundOf(current, subject), roundOf(legacy, subject), JSON.stringify(subject))
  assert.equal(roundOf(legacy, { task: 3 }).round, 3)
  // A legacy line counts as a dispatch for attempt and for the reply's standing.
  const old = host()
  mkdirSync(join(old, '.superpowers', 'sdd', CHANGE), { recursive: true })
  writeFileSync(join(old, '.superpowers', 'sdd', CHANGE, 'attempts.jsonl'), `${legacy}\n`)
  const legacyAttempt = call(old, 'attempt', '--name', 'T3 impl')
  assert.deepEqual([legacyAttempt.attempt, legacyAttempt.next], [2, 'dispatch'])
  assert.equal(call(old, 'round', '--task', '3').round, 3)
})

test('distinct dispatch names never share an invalid count', () => {
  const root = host()
  // Two fixers whose replies both lack a valid finding: each keeps its own count.
  const noFinding = writeReply(root, 'no-finding', { outcome: 'fixed' })
  assert.equal(call(root, 'reply', '--name', 'ai-fix F1 r1', '--file', noFinding).next, 'retry')
  assert.equal(call(root, 'reply', '--name', 'ai-fix F2 r1', '--file', noFinding).next, 'retry')
  assert.equal(call(root, 'reply', '--name', 'ai-fix F1 r2', '--file', noFinding).next, 'retry')
  assert.equal(call(root, 'reply', '--name', 'ai-review r1 s1', '--file', noFinding).next, 'retry')
  assert.equal(call(root, 'reply', '--name', 'T3 fix r1', '--file', noFinding).next, 'retry')
  assert.equal(call(root, 'reply', '--name', 'ai-fix F1 r1', '--file', noFinding).next, 'stop')
  assert.equal(call(root, 'reply', '--name', 'ai-fix F2 r1', '--file', noFinding).next, 'stop')
  assert.deepEqual(
    events(root).map((e) => [e.name, e.next]),
    [['ai-fix F1 r1', 'retry'], ['ai-fix F2 r1', 'retry'], ['ai-fix F1 r2', 'retry'], ['ai-review r1 s1', 'retry'], ['T3 fix r1', 'retry'], ['ai-fix F1 r1', 'stop'], ['ai-fix F2 r1', 'stop']]
  )
  // A fixer's reply is checked against the finding its name carries, never keyed by its content.
  const f2 = writeReply(root, 'f2', { finding: 'F2', outcome: 'fixed', sha: 'abc1234', failureMode: 'off by one', defectClass: 'an index is off by one', instances: [{ file: 'src/a.ts', line: 1, state: 'fixed' }] })
  assert.deepEqual(call(root, 'reply', '--name', 'ai-fix F3 r1', '--file', f2).errors, ['$.finding: F2 is not F3, the finding this dispatch was sent to fix'])
  assert.equal(call(root, 'reply', '--name', 'ai-fix F2 r2', '--file', f2).next, 'proceed')
})

test('the reviewer prompt names its one input and its JSON reply, and from round 2 distrusts the last round', () => {
  const root = host()
  const plan1 = call(root, 'plan', '--role', 'ai-review', '--round', '1')
  assert.throws(() => call(root, 'prompt', '--role', 'ai-review', '--round', '1'), /run review\.mjs input --out/)
  mkdirSync(dirname(plan1.inputFile), { recursive: true })
  writeFileSync(plan1.inputFile, 'criteria\n\nHere is the diff:\n')
  const { prompt } = call(root, 'prompt', '--role', 'ai-review', '--round', '1')
  assert.match(prompt, /You are dispatched as `ai-review r1`, at the architecture capability level/)
  assert.ok(prompt.includes(`- Input file: ${plan1.inputFile}`))
  assert.ok(prompt.includes(`- Reply file: ${plan1.replyFile}`))
  assert.ok(prompt.includes(`Its whole input is \`${plan1.inputFile}\``))
  assert.ok(prompt.includes(`Write it to \`${plan1.replyFile}\``))
  assert.match(prompt, /use no other tool/)
  // No worktree, plan or reply.mjs: the reviewer reads the input file alone, and its reply is
  // the JSON review.mjs response checks.
  assert.doesNotMatch(prompt, /Worktree:|Plan:|reply\.mjs|git -C|previous round's verdict/)
  assert.doesNotMatch(prompt, /\{\{|\$\{CLAUDE_PLUGIN_ROOT\}|<!--/)

  const plan2 = call(root, 'plan', '--role', 'ai-review', '--round', '2', '--slice', '1')
  mkdirSync(dirname(plan2.inputFile), { recursive: true })
  writeFileSync(plan2.inputFile, 'x')
  const second = call(root, 'prompt', '--role', 'ai-review', '--round', '2', '--slice', '1').prompt
  assert.ok(second.includes('- Slice: 1'))
  assert.match(second, /A previous round's verdict, a fix commit's message and a\s+fixer's claim/)
  // A place a fix left is outside the diff: a finding on it names that place.
  assert.match(second, /A place listed `left` is code from\s+before the change[\s\S]*its `file`\s+and `line` are the listed place, not a path of the diff/)
  assert.throws(() => call(root, 'prompt', '--role', 'ai-review', '--round', '1', '--base', 'a', '--head', 'b'), /do not belong to ai-review/)
  assert.throws(() => call(root, 'prompt', '--role', 'ai-review', '--round', '1', '--findings', 'x'), /unknown flag --findings/)
})

test('the fixer prompt reads its finding from the round findings file, only for the fix plan next entry', () => {
  const root = host()
  const review = join(root, '.superpowers', 'sdd', CHANGE, 'review')
  const roundFile = (k, name, value) => {
    mkdirSync(join(review, `r${k}`), { recursive: true })
    writeFileSync(join(review, `r${k}`, name), JSON.stringify(value))
    return join(review, `r${k}`, name)
  }
  const entry = (finding, extra = {}) => ({ finding, name: `ai-fix ${finding} r1`, ...extra })
  const stored = {
    summary: 's',
    findings: [
      { id: 'F1', severity: 'HIGH', category: 'correctness', file: 'src/a.mjs', line: 7, title: 'off by one', body: 'b' },
      { id: 'F2', severity: 'CRITICAL', category: 'security', file: 'src/b.mjs', line: null, title: 'injection', body: 'b' }
    ]
  }
  const fix = (finding, round = '1') => call(root, 'prompt', '--role', 'ai-fix', '--finding', finding, '--round', round)
  assert.throws(() => fix('F1'), /round 1's findings are not stored/)
  const findings = roundFile(1, 'findings.json', stored)
  assert.throws(() => fix('F1'), /round 1 has no fix plan: run review\.mjs fixplan/)
  roundFile(1, 'fixplan.json', { round: 1, next: entry('F1'), fixes: [entry('F1'), entry('F2')] })
  assert.throws(() => fix('F9'), /F9 is not a finding of round 1/)
  assert.throws(() => fix('F2'), /F2 is not the next fix of round 1 \(F1\)/)
  assert.throws(() => call(root, 'prompt', '--role', 'ai-fix', '--finding', 'F1', '--round', '1', '--findings', findings), /unknown flag --findings/)
  const out = fix('F1')
  assert.equal(out.agent, 'adf:integration')
  const { prompt } = out
  assert.match(prompt, /You are dispatched as `ai-fix F1 r1`, at the integration capability level/)
  assert.ok(prompt.includes('- Finding: F1 (HIGH): off by one'))
  assert.ok(prompt.includes(`- Findings file: ${findings}`))
  assert.ok(prompt.includes(`  - ${join(root, 'src/a.mjs')}:7`))
  assert.ok(prompt.includes(`node "${PLUGIN_ROOT}/scripts/commit.mjs" --root ${root} --only <path>`))
  assert.ok(prompt.includes(`valid under \`${join(PLUGIN_ROOT, 'schema', 'review-fix.schema.json')}\``))
  assert.ok(prompt.includes(`Write it to\n\`${out.replyFile}\``) || prompt.includes(`Write it to \`${out.replyFile}\``))
  assert.match(prompt, /`failureMode` states the failure/)
  assert.ok(prompt.includes('- Check commands: none in the settings, adf/settings.json'), prompt)
  assert.match(prompt, /with the commands the `Check commands` field\s+quotes/)
  assert.match(prompt, /`git -C /)
  assert.doesNotMatch(prompt, /reply\.mjs|\{\{|\$\{CLAUDE_PLUGIN_ROOT\}|<worktree>|<!--|Rejected false-positive argument/)
  roundFile(2, 'findings.json', stored)
  const rejected = { argument: 'src/b.mjs:1 escapes it', decision: 'the escape does not cover the header', ruling: 'ruling-1' }
  roundFile(2, 'fixplan.json', { round: 2, next: entry('F2', { rejected }), fixes: [entry('F2', { rejected })] })
  const f2 = fix('F2', '2')
  assert.equal(f2.agent, 'adf:architecture')
  assert.ok(f2.prompt.includes(`  - ${join(root, 'src/b.mjs')}\n`))
  assert.ok(f2.prompt.includes('- Rejected false-positive argument: src/b.mjs:1 escapes it'))
  assert.ok(f2.prompt.includes("- Developer's decision: the escape does not cover the header"))
  assert.match(f2.prompt, /the developer has ruled that the finding holds/)
})

// ---------------------------------------------------------------- archive

test('archive names one spec-merge per capability and one ingest, both at architecture', () => {
  assert.equal(dispatchName({ role: 'spec-merge', capability: 'widgets' }), 'spec-merge widgets')
  assert.equal(dispatchName({ role: 'ingest' }), 'ingest')
  assert.deepEqual(parseName('spec-merge new-cap'), { role: 'spec-merge', capability: 'new-cap' })
  assert.deepEqual(parseName('ingest'), { role: 'ingest' })
  for (const name of ['spec-merge', 'spec-merge Widgets', 'spec-merge a b', 'ingest r1']) assert.equal(parseName(name), null, name)
  const bad = [
    [{ role: 'spec-merge' }, /needs --capability/],
    [{ role: 'spec-merge', capability: 'Bad_Name' }, /needs --capability/],
    [{ role: 'spec-merge', capability: 'a', round: 1 }, /takes only --capability/],
    [{ role: 'ingest', task: 1 }, /takes no task/],
    [{ role: 'ingest', capability: 'a' }, /--capability belongs to spec-merge/],
    [{ role: 'sweep', capability: 'a' }, /--capability belongs to spec-merge/]
  ]
  for (const [inputs, message] of bad) assert.throws(() => dispatchName(inputs), message, JSON.stringify(inputs))
  const root = host('no plan needed')
  const replies = join(root, '.superpowers', 'sdd', CHANGE, 'replies')
  const merge = call(root, 'plan', '--role', 'spec-merge', '--capability', 'widgets')
  assert.deepEqual(
    { name: merge.name, agent: merge.agent, worktree: merge.worktree, capability: merge.capability, replyFile: merge.replyFile },
    { name: 'spec-merge widgets', agent: 'adf:architecture', worktree: root, capability: 'widgets', replyFile: join(replies, 'spec-merge-widgets.json') }
  )
  const ingest = call(root, 'plan', '--role', 'ingest')
  assert.deepEqual({ name: ingest.name, agent: ingest.agent, replyFile: ingest.replyFile }, { name: 'ingest', agent: 'adf:architecture', replyFile: join(replies, 'ingest.json') })
})

test('the spec-merge prompt names the three texts of each conflict by path, the schema and the reply file', async () => {
  const { mergeRepo } = await import('./fixtures/spec-merge/repo.mjs')
  const req = (name, body) => `### Requirement: ${name}\n${body}\n\n#### Scenario: Works\n- **WHEN** x\n- **THEN** y\n`
  const main = `# widgets Specification\n\n## Purpose\nWidgets are built, stored and shipped by the system, one at a time.\n\n## Requirements\n${req('Store', 'The system SHALL store.')}`
  const { change, onDevelop } = mergeRepo({ main: { widgets: main }, delta: { widgets: `## MODIFIED Requirements\n\n${req('Store', 'The system SHALL store widgets dry.')}` } })
  onDevelop({ 'adf/specs/widgets/spec.md': main.replace('SHALL store.', 'SHALL store widgets cold.') })
  const out = run(['prompt', '--change', CHANGE, '--role', 'spec-merge', '--capability', 'widgets', '--root', change], { main: change })
  const dir = join(change, '.superpowers', 'sdd', CHANGE, 'spec-merge', 'widgets')
  for (const [which, text] of [['base', 'SHALL store.'], ['current', 'SHALL store widgets cold.'], ['delta', 'SHALL store widgets dry.']]) {
    assert.ok(out.prompt.includes(`${which}: ${join(dir, `1-${which}.md`)}`), which)
    assert.ok(readFileSync(join(dir, `1-${which}.md`), 'utf8').includes(text), which)
  }
  assert.match(out.prompt, /requirement: Store \(MODIFIED\), side: base-branch/)
  assert.ok(out.prompt.includes(join(PLUGIN_ROOT, 'schema', 'spec-merge-resolution.schema.json')))
  assert.ok(out.prompt.includes(out.replyFile))
  assert.match(out.prompt, /read-only/)
  assert.throws(() => run(['prompt', '--change', CHANGE, '--role', 'spec-merge', '--capability', 'other', '--root', change], { main: change }), /no unresolved conflict/)
})

test('the ingest prompt reads its input file and runs on the archived change; without the file it is refused', () => {
  const root = host('no plan needed')
  const archived = join(root, 'adf', 'changes', 'archive', `2026-10-19-${CHANGE}`)
  mkdirSync(join(archived, 'specs', 'widgets'), { recursive: true })
  writeFileSync(join(archived, 'proposal.md'), '# x\n')
  writeFileSync(join(archived, 'specs', 'widgets', 'spec.md'), '## ADDED Requirements\n')
  execFileSync('rm', ['-r', join(root, 'adf', 'changes', CHANGE)])
  assert.throws(() => run(['prompt', '--change', CHANGE, '--role', 'ingest', '--root', root], { main: MAIN }), /run ingest\.mjs stale/)
  assert.throws(() => run(['prompt', '--change', CHANGE, '--role', 'sweep', '--root', root], { main: MAIN }), /no change/)
  const input = join(root, '.superpowers', 'sdd', CHANGE, 'ingest', 'input.json')
  mkdirSync(dirname(input), { recursive: true })
  writeFileSync(input, JSON.stringify({
    change: CHANGE,
    changeDir: `adf/changes/archive/2026-10-19-${CHANGE}`,
    base: 'abc1234',
    knowledge: { index: '.claude/memory/index.md', instruction: '/plugins/adf-memory/instructions/ingest.md', paths: ['.claude/memory/**'], log: ['.claude/memory/log.md'] },
    stale: [{ path: '.claude/memory/entities/a.md', reasons: ['names src/a.mjs, which the change deleted'] }]
  }))
  const out = run(['prompt', '--change', CHANGE, '--role', 'ingest', '--root', root], { main: MAIN })
  assert.equal(out.name, 'ingest')
  for (const text of [
    join(archived, 'proposal.md'),
    join(archived, 'specs', 'widgets', 'spec.md'),
    '/plugins/adf-memory/instructions/ingest.md',
    join(root, '.claude/memory/index.md'),
    `${join(root, '.claude/memory/entities/a.md')}: names src/a.mjs, which the change deleted`,
    'What invariant does this change rely on that no single file shows?',
    'What would a future implementer most plausibly get wrong here?',
    join(PLUGIN_ROOT, 'schema', 'ingest.schema.json'),
    out.replyFile
  ]) assert.ok(out.prompt.includes(text), text)
  const attempt = () => run(['attempt', '--change', CHANGE, '--name', 'ingest', '--root', root], { main: MAIN })
  assert.deepEqual([attempt(), attempt()].map((a) => [a.attempt, a.next]), [[1, 'dispatch'], [2, 'dispatch']])
})

// ---------------------------------------------------------------- the retrospective

test('the retro is named by its id, at architecture, with its state under .superpowers/retro/<id>/', () => {
  assert.equal(dispatchName({ role: 'retro', id: '2026-10-19-window' }), 'retro 2026-10-19-window')
  assert.equal(dispatchName({ role: 'retro', id: '2026-10-19-my-change' }), 'retro 2026-10-19-my-change')
  assert.deepEqual(parseName('retro 2026-10-19-window'), { role: 'retro', id: '2026-10-19-window' })
  assert.deepEqual(parseName('retro 2026-10-19-period'), { role: 'retro', id: '2026-10-19-period' })
  assert.deepEqual(parseName('retro 2026-10-19-my-change'), { role: 'retro', id: '2026-10-19-my-change' })
  for (const name of ['retro', 'retro 2026-10-19', 'retro 2026-10-window', 'retro 2026-10-19-window r1', 'retro 2026-10-19-Window', 'retro 2026-10-19-']) assert.equal(parseName(name), null, name)
  const bad = [
    [{ role: 'retro' }, /needs an id <YYYY-MM-DD>-<window \| period \| change name>/],
    [{ role: 'retro', id: '2026-10-19' }, /needs an id/],
    [{ role: 'retro', id: '19.10.2026-window' }, /needs an id/],
    [{ role: 'retro', id: '2026-10-19-window', round: 1 }, /takes only an id/],
    [{ role: 'ingest', id: '2026-10-19-window' }, /an id belongs to retro/]
  ]
  for (const [inputs, message] of bad) assert.throws(() => dispatchName(inputs), message, JSON.stringify(inputs))
  const root = '/host'
  const id = '2026-10-19-window'
  const dir = join(root, '.superpowers', 'retro', id)
  const taken = new Set([join(dir, 'replies', `retro-${id}.json`)])
  const plan = planDispatch({ role: 'retro', id }, { root, main: root, planText: null, exists: (p) => taken.has(p) })
  assert.deepEqual(plan, {
    name: `retro ${id}`,
    role: 'retro',
    agent: 'adf:architecture',
    worktree: root,
    id,
    inputFile: join(dir, 'input.json'),
    replyFile: join(dir, 'replies', `retro-${id}-2.json`)
  })
})

test('the retro prompt serves the retrospective, reads its input file, is read-only and names its schema', () => {
  const skeletons = Object.fromEntries(readdirSync(PROMPTS_DIR).filter((f) => f.endsWith('.md')).map((f) => [f.slice(0, -3), readFileSync(join(PROMPTS_DIR, f), 'utf8')]))
  const plan = planDispatch({ role: 'retro', id: '2026-10-19-window' }, { root: '/host', main: '/host', planText: null, exists: () => false })
  const prompt = renderPrompt({ plan, skeletons, fields: [['Dispatch name', plan.name]], tokens: { '${CLAUDE_PLUGIN_ROOT}': PLUGIN_ROOT } })
  assert.match(prompt, /^You are dispatched as `retro 2026-10-19-window`, at the architecture capability level, for the retrospective 2026-10-19-window\./)
  assert.ok(prompt.includes(`Read the input file, \`${plan.inputFile}\`.`))
  assert.ok(prompt.includes(`JSON Schema, \`${join(PLUGIN_ROOT, 'schema', 'retro.schema.json')}\`.`))
  assert.ok(prompt.includes(plan.replyFile))
  assert.match(prompt, /This dispatch is read-only/)
  assert.match(prompt, /None beyond the rules below\./, 'the question is optional')
  for (const cls of ['late-caught', 're-derivation', 'premature-done']) assert.ok(prompt.includes(`\`${cls}\``), cls)
  assert.doesNotMatch(prompt, /\{\{\w+\}\}/)
})

test('a task review prompt numbers the acceptance items and carries the acceptance rules', () => {
  const root = host()
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Review Task 1.')
  const prompt = call(root, 'prompt', '--role', 'review', '--task', '1', '--question-file', q).prompt
  assert.ok(prompt.includes('- Acceptance:\n  - 1. it works.'), prompt)
  assert.match(prompt, /- Files in scope:\n(?: {2}- .*\n)+- Acceptance:\n/)
  assert.ok(prompt.includes('Answer each item once in `acceptance`'), prompt)
  // A task with no acceptance item gets no field; the rules still say how to answer.
  const bare = host(PLAN.replaceAll('**Behaviour and acceptance:** it works.\n', ''))
  writeFileSync(join(bare, 'q.txt'), 'Review Task 1.')
  const none = call(bare, 'prompt', '--role', 'review', '--task', '1', '--question-file', join(bare, 'q.txt')).prompt
  assert.doesNotMatch(none, /- Acceptance:/)
  assert.ok(none.includes('Answer each item once in `acceptance`'), none)
  assert.deepEqual(ruleSkeletons({ role: 'review' }), ['reviewer', 'acceptance', 'git', 'reply'])
  assert.deepEqual(ruleSkeletons({ role: 'review' }, { testFirst: true }), ['reviewer', 'acceptance', 'test-first', 'git', 'reply'])
  assert.deepEqual(ruleSkeletons({ role: 'review' }, { testFirst: true, proof: true }), ['reviewer', 'acceptance', 'test-first-proof', 'git', 'reply'])
  assert.deepEqual(ruleSkeletons({ role: 'final-review' }), ['reviewer', 'git', 'reply'])
})

// ---------------------------------------------------------------- loop state by script

const LOOP_FINDING = { severity: 'important', kind: 'quality', category: 'quality', file: 'src/t1.mjs', line: 3, title: 'Unchecked error', body: 'The error is dropped.\nIt reaches the caller.' }
// A task review answers the plan's one acceptance item with null: its group worktree does not
// exist here, so the item becomes a minor acceptance finding after the reply's own.
const loopReview = (findings, unverifiable = []) => ({ role: 'review', summary: 'Reviewed.', findings, unverifiable, acceptance: [{ item: 1, test: null }] })
// A merge or final review built from the same reply carries no acceptance map.
const asRole = ({ acceptance, ...reply }, role) => ({ ...reply, role })
const loopReReview = (previous, outOfScope = []) => ({ role: 're-review', summary: 'Checked.', previous: previous.map(([id, status]) => ({ id, status, file: 'src/t1.mjs', line: 3 })), findings: [], outOfScope })

test('the fix and re-review prompts render the open findings, honour the rulings and refuse when none is open', () => {
  const root = host()
  const reviewed = call(root, 'reply', '--name', 'T1 review', '--file', writeReply(root, 'T1-review', loopReview([LOOP_FINDING, { ...LOOP_FINDING, title: 'Plan says so', planMandated: true }, { ...LOOP_FINDING, severity: 'minor', title: 'Naming' }])))
  assert.deepEqual([reviewed.result.open, reviewed.result.toRule, reviewed.result.deferred], [['F1'], ['F2'], ['F3', 'F4']])
  // No question file: the findings are the question.
  const fix = call(root, 'prompt', '--role', 'fix', '--task', '1', '--round', '1').prompt
  assert.ok(fix.includes('- Open findings:\n  - F1 (important, quality) src/t1.mjs:3: Unchecked error\n    The error is dropped.\n    It reaches the caller.'), fix)
  assert.doesNotMatch(fix, /F2 \(|F3 \(|F4 \(/)
  assert.match(fix, /None beyond the rules below\./)
  const rule = (finding, as) => appendRecord(root, CHANGE, 'ruling', { subject: 'T1', finding, as, decision: 'the plan is wrong here' })
  rule('F2', 'fix')
  rule('F1', 'accepted')
  const ruled = call(root, 'prompt', '--role', 're-review', '--task', '1', '--round', '1').prompt
  assert.ok(ruled.includes('  - F2 (important, quality) src/t1.mjs:3: Plan says so\n    The error is dropped.\n    It reaches the caller.\n    Ruled fix: the plan is wrong here'), ruled)
  assert.doesNotMatch(ruled, /F1 \(/)
  // The re-review answers the open set the rulings leave: F2, not F1.
  const wrong = call(root, 'reply', '--name', 'T1 re-review r1', '--file', writeReply(root, 'rr-wrong', loopReReview([['F1', 'addressed']])))
  assert.deepEqual(wrong.errors, ['$.previous[0].id: F1 is not an open finding of T1', '$.previous: the open finding F2 of T1 is not answered'])
  const done = call(root, 'reply', '--name', 'T1 re-review r1', '--file', writeReply(root, 'rr-done', loopReReview([['F2', 'addressed']], [{ file: 'src/old.mjs', line: null, title: 'Old naming' }])))
  assert.deepEqual([done.valid, done.result.open, done.result.result], [true, [], 'clean'])
  assert.throws(() => call(root, 'prompt', '--role', 'fix', '--task', '1', '--round', '2'), /T1 has no open finding to fix/)
  // A subject with no accepted review still needs the question, and its fix states no class.
  assert.throws(() => call(root, 'prompt', '--role', 'fix', '--task', '3', '--round', '1'), /needs --question-file/)
  writeFileSync(join(root, 'q3.txt'), 'Fix the parser.')
  assert.doesNotMatch(call(root, 'prompt', '--role', 'fix', '--task', '3', '--round', '1', '--question-file', join(root, 'q3.txt')).prompt, /defect class/)
  // A plan-mandated finding alone is ruled first, not fixed.
  call(root, 'reply', '--name', 'merge-review A', '--file', writeReply(root, 'mr', asRole(loopReview([{ ...LOOP_FINDING, planMandated: true }]), 'merge-review')))
  assert.throws(() => call(root, 'prompt', '--role', 'fix', '--group', 'A', '--round', '1'), /A has no open finding to fix; A is not clean \(to rule F1\)/)
})

test("the re-review carries the round's defect classes; a missed place keeps the finding open and reaches the next fix", () => {
  const root = host()
  call(root, 'reply', '--name', 'T1 review', '--file', writeReply(root, 'T1-review', loopReview([LOOP_FINDING])))
  const CLASS = { finding: 'F1', defectClass: 'an unchecked error', search: 'grep -n catch src', instances: [{ file: 'src/t1.mjs', line: 3, state: 'fixed' }, { file: 'src/t2.mjs', line: 9, state: 'left', reason: "another task's file" }] }
  recordReply(root, CHANGE, { name: 'T1 fix r1', file: 'f.json', result: { status: 'DONE', commits: [], classes: [CLASS] } })
  const prompt = call(root, 'prompt', '--role', 're-review', '--task', '1', '--round', '1').prompt
  assert.ok(prompt.includes("- Defect classes:\n  - F1: an unchecked error\n    Search: grep -n catch src\n    - src/t1.mjs:3 fixed\n    - src/t2.mjs:9 left: another task's file"), prompt)
  assert.match(prompt, /- Open findings:\n(?: {2}.*\n)+- Defect classes:\n/)
  assert.ok(prompt.includes('with each such place in `missed`'), prompt)
  const answer = (status) => ({ ...loopReReview([]), previous: [{ id: 'F1', status, file: 'src/t1.mjs', line: 3, missed: [{ file: 'src/t1.mjs', line: 9 }] }] })
  const addressed = call(root, 'reply', '--name', 'T1 re-review r1', '--file', writeReply(root, 'rr-addressed', answer('addressed')))
  assert.deepEqual(addressed.errors, ['$.previous[0].missed: an addressed finding has no missed place; answer not-addressed'])
  const missed = call(root, 'reply', '--name', 'T1 re-review r1', '--file', writeReply(root, 'rr-missed', answer('not-addressed')))
  assert.deepEqual([missed.valid, missed.result.open], [true, ['F1']])
  assert.deepEqual(subjectState(root, CHANGE, 'T1').missed, { F1: [{ file: 'src/t1.mjs', line: 9 }] })
  const next = call(root, 'prompt', '--role', 'fix', '--task', '1', '--round', '2').prompt
  assert.ok(next.includes('  - F1 (important, quality) src/t1.mjs:3: Unchecked error\n    The error is dropped.\n    It reaches the caller.\n    Missed: src/t1.mjs:9'), next)
  assert.ok(next.includes('Each open finding with an F id (F1, F2, ...) is one instance of a defect class'), next)
  // A round with no stated class gives no field.
  assert.doesNotMatch(call(root, 'prompt', '--role', 're-review', '--task', '1', '--round', '2').prompt, /- Defect classes:/)
  // The defect-class rules go only to a fix whose Open findings field holds an F<n>.
  assert.deepEqual(ruleSkeletons({ role: 'fix' }, { classes: true }), ['implementer', 'defect-class', 'git', 'reply'])
  assert.deepEqual(ruleSkeletons({ role: 'fix' }), ['implementer', 'git', 'reply'])
  assert.deepEqual(ruleSkeletons({ role: 'fix', subject: 'sweep', round: 1 }, { classes: true }), ['implementer', 'consolidation', 'git', 'reply'])
})

// #28: an unverifiable item ruled fix is an open finding of the fix loop, like an F<n>.
test('an unverifiable item ruled fix shows among the open findings, and the re-review settles it', () => {
  const root = host()
  const reviewed = call(root, 'reply', '--name', 'T1 review', '--file', writeReply(root, 'T1-review', loopReview([], [{ requirement: 'The cache expires after an hour', check: 'No test sets the clock' }])))
  assert.deepEqual([reviewed.result.open, reviewed.result.result], [[], 'rule'])
  appendRecord(root, CHANGE, 'ruling', { subject: 'T1', finding: 'U1', as: 'fix', decision: 'add a test with a fake clock' })
  const state = subjectState(root, CHANGE, 'T1')
  assert.deepEqual([state.state, state.open, state.unverifiable], ['fix', ['U1'], []])
  const fix = call(root, 'prompt', '--role', 'fix', '--task', '1', '--round', '1').prompt
  assert.ok(fix.includes('- Open findings:\n  - U1 (unverifiable): The cache expires after an hour\n    Check: No test sets the clock\n    Ruled fix: add a test with a fake clock'), fix)
  // A ruled-fix U<n> has no defect class, so the prompt asks for none.
  assert.doesNotMatch(fix, /defect class/)
  const done = call(root, 'reply', '--name', 'T1 re-review r1', '--file', writeReply(root, 'rr-u', loopReReview([['U1', 'addressed']])))
  assert.deepEqual([done.valid, done.result.open, done.result.result], [true, [], 'clean'])
  assert.equal(subjectState(root, CHANGE, 'T1').state, 'clean')
})

test('the deferred minors and out-of-scope items are collected into deferred.json and fed to the final review', () => {
  const root = host()
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Review the branch.')
  call(root, 'reply', '--name', 'T1 review', '--file', writeReply(root, 'T1-review', loopReview([LOOP_FINDING, { ...LOOP_FINDING, severity: 'minor', title: 'Naming', body: 'Call it parse.' }])))
  const file = join(root, '.superpowers', 'sdd', CHANGE, 'deferred.json')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).map((i) => [i.subject, i.id, i.source, i.title]), [['T1', 'F2', 'minor', 'Naming'], ['T1', 'F3', 'minor', 'No test exercises acceptance item 1']])
  call(root, 'reply', '--name', 'T1 re-review r1', '--file', writeReply(root, 'rr', loopReReview([['F1', 'addressed']], [{ file: 'src/old.mjs', line: 7, title: 'Old naming' }])))
  const items = JSON.parse(readFileSync(file, 'utf8'))
  assert.deepEqual(items.map((i) => [i.subject, i.dispatch, i.source]), [['T1', 'T1 review', 'minor'], ['T1', 'T1 review', 'minor'], ['T1', 'T1 re-review r1', 'out-of-scope']])
  const final = call(root, 'prompt', '--role', 'final-review', '--question-file', q).prompt
  assert.ok(final.includes('- Deferred:\n  - T1 F2 (minor, quality) src/t1.mjs:3: Naming\n    Call it parse.\n  - T1 F3 (minor, tests) test/t1.spec.mjs: No test exercises acceptance item 1\n    it works.\n  - T1 out of scope src/old.mjs:7: Old naming'), final)
  assert.ok(final.includes(`- Deferred file: ${file}`))
  assert.match(call(host(), 'prompt', '--role', 'final-review', '--question-file', q).prompt, /- Deferred: none/)
})

// 14b N15: the final review's range is the change's, from its base (or the apply round's) to
// HEAD; the script reads it, so the command needs only the question.
test('the final review infers its range: the merge base, or the apply round\'s base, to HEAD', () => {
  const { root, base, head, home } = rangeHost()
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  git('reset', '-q', '--hard', base)
  git('checkout', '-q', '-b', 'feat/x', head)
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Review the branch.')
  const out = call(root, 'prompt', '--role', 'final-review', '--question-file', q, '--home', home)
  assert.ok(out.prompt.includes(`- Range: ${base}..${head}`), out.prompt)
  assert.match(out.prompt, /- Review package: .*\.diff/)
  assert.deepEqual(out.range, { base, head, inferred: true })
  // Given flags win.
  const given = call(root, 'prompt', '--role', 'final-review', '--question-file', q, '--base', base, '--head', head, '--home', home)
  assert.equal(given.range, undefined)
  // In an apply round the range starts at the round's base.
  writeFileSync(join(root, 'd.txt'), 'd\n')
  git('add', 'd.txt')
  git('-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '-m', 'd')
  const tip = git('rev-parse', 'HEAD')
  appendScripted(root, CHANGE, 'apply-round', { round: '1', checks: 'tree', task: '2.1', group: 'B', base: head, verify: head, frozen: 'A' })
  assert.deepEqual(call(root, 'prompt', '--role', 'final-review', '--question-file', q, '--home', home).range, { base: head, head: tip, inferred: true })
})

// ---------------------------------------------------------------- the final review in final-only

const TDD_STEPS = '- [ ] **Step 1: RED** — fail\n- [ ] **Step 2: GREEN** — pass\n'
const FINAL_PLAN = plan([['A', '1, 2', 1]], [task(1, 'integration'), task(2, 'integration', TDD_STEPS)])

// A host in review mode final-only, with the question file of its final review.
function finalOnlyHost(planText = FINAL_PLAN) {
  const root = host(planText)
  appendScripted(root, CHANGE, 'review-mode', { mode: 'final-only', source: 'settings' })
  writeFileSync(join(root, 'q.txt'), 'Review the change.')
  return root
}
const finalPrompt = (root) => call(root, 'prompt', '--role', 'final-review', '--question-file', join(root, 'q.txt')).prompt
const writeProof = (root, n, proof) => {
  const file = join(root, '.superpowers', 'sdd', CHANGE, 'tdd', `T${n}.json`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ ...proof, file }))
  return file
}

test('in review mode final-only the final review prompt carries every task, its acceptance items, the implementer concerns and the test-first proofs', () => {
  assert.deepEqual(ruleSkeletons({ role: 'final-review' }, { finalOnly: true, unproved: true }), ['reviewer', 'final-only', 'final-test-first', 'git', 'reply'])
  assert.deepEqual(ruleSkeletons({ role: 'final-review' }, { finalOnly: true }), ['reviewer', 'final-only', 'git', 'reply'])
  assert.deepEqual(ruleSkeletons({ role: 'final-review' }), ['reviewer', 'git', 'reply'])
  const root = finalOnlyHost()
  recordReply(root, CHANGE, { name: 'T1 impl', file: 'i1.json', result: { status: 'DONE_WITH_CONCERNS', concerns: [{ text: 'a stub stays', file: 'src/t1.mjs', source: 'agent' }] } })
  recordReply(root, CHANGE, { name: 'T2 impl', file: 'i2.json', result: { status: 'DONE', range: { base: 'b0', head: 'c2' }, tests: { result: 'pass', runs: [{ command: 'node t2' }] }, concerns: [] } })
  const record = writeProof(root, 2, { proof: true, parentFails: true, commitPasses: true, commit: 'c2', test: 'node t2', outputFiles: { parent: 'p.txt', commit: 'c.txt' }, task: 2 })
  const proved = finalPrompt(root)
  assert.ok(proved.includes('- Review mode: final-only: no task review and no merge review ran'), proved)
  assert.ok(proved.includes('- Tasks:\n  - Task 1 (group A): Modify: src/t1.mjs, Test: test/t1.spec.mjs\n  - Task 2 (group A): Modify: src/t2.mjs, Test: test/t2.spec.mjs\n'), proved)
  assert.ok(proved.includes('- Acceptance:\n  - Task 1, item 1: it works.\n  - Task 2, item 1: it works.\n'), proved)
  assert.ok(proved.includes('- Implementer concerns:\n  - Task 1: a stub stays (src/t1.mjs) [agent]\n'), proved)
  assert.ok(proved.includes(`- Test-first proofs:\n  - Task 2: proof true, parentFails true, commitPasses true, commit c2, test node t2, outputs p.txt, c.txt, record ${record}\n`), proved)
  assert.ok(proved.includes('No task review and no merge review ran on this change'), proved)
  assert.doesNotMatch(proved, /scripts\/tdd-proof\.mjs" --worktree/)
  // A test-first task with no kept proof is listed with its commit and test, and the reviewer runs
  // its proof in the change worktree, which outlives the group worktrees.
  rmSync(record)
  const unproved = finalPrompt(root)
  assert.ok(unproved.includes('  - Task 2: not run by the flow (adf/settings.json sets no testFirstShares): commit c2, test node t2'), unproved)
  assert.ok(unproved.includes(`scripts/tdd-proof.mjs" --worktree ${root}`), unproved)
  setSetting(root, 'testFirstShares', [])
  assert.ok(finalPrompt(root).includes('  - Task 2: not run by the flow (no tdd/T2.json is kept): commit c2, test node t2'))
  // Without an accepted impl the commit and the test are unknown, and no concern is recorded.
  const bare = finalOnlyHost()
  const none = finalPrompt(bare)
  assert.ok(none.includes('- Implementer concerns: none\n'), none)
  assert.ok(none.includes('  - Task 2: not run by the flow (adf/settings.json sets no testFirstShares): commit unknown, test unknown'), none)
  // A task in no row of the group table is listed without a group.
  const rowless = finalPrompt(finalOnlyHost(FINAL_PLAN.replace('| A | 1, 2 | x | 1 |\n', '| A | 1 | x | 1 |\n')))
  assert.ok(rowless.includes('- Tasks:\n  - Task 1 (group A): Modify: src/t1.mjs, Test: test/t1.spec.mjs\n  - Task 2: Modify: src/t2.mjs, Test: test/t2.spec.mjs\n'), rowless)
  // In review mode per-task the final review carries none of these fields.
  const perTask = host(FINAL_PLAN)
  writeFileSync(join(perTask, 'q.txt'), 'Review the change.')
  const plain = finalPrompt(perTask)
  assert.doesNotMatch(plain, /- Review mode:/)
  assert.doesNotMatch(plain, /- Tasks:/)
  assert.doesNotMatch(plain, /No task review and no merge review ran/)
})

test('in review mode final-only a kept proof that stopped with an error, or never ran the commit, is not run by the flow', () => {
  const root = finalOnlyHost()
  const record = writeProof(root, 2, { proof: false, parentFails: null, commitPasses: null, commit: 'c2', test: 'node t2', error: 'the proof worktree could not be provisioned', task: 2 })
  const errored = finalPrompt(root)
  assert.ok(errored.includes(`  - Task 2: not run by the flow (its proof stopped: the proof worktree could not be provisioned): commit c2, test node t2, record ${record}`), errored)
  assert.ok(errored.includes(`scripts/tdd-proof.mjs" --worktree ${root}`), errored)
  writeProof(root, 2, { proof: false, parentFails: true, commitPasses: null, commit: 'c2', test: 'node t2', task: 2 })
  const partial = finalPrompt(root)
  assert.ok(partial.includes(`  - Task 2: not run by the flow (its proof did not run the commit): commit c2, test node t2, record ${record}`), partial)
  assert.ok(partial.includes(`scripts/tdd-proof.mjs" --worktree ${root}`), partial)
})

test("in an apply round the final-only fields name only the round's tasks", () => {
  assert.deepEqual(roundTasks(PLAN, null), [1, 2, 3, 4])
  assert.deepEqual(roundTasks(PLAN, { tasks: ['1.3'] }), [3])
  assert.deepEqual(roundTasks(PLAN, { tasks: ['1.4', '1.2'] }), [2, 4])
  const root = finalOnlyHost()
  appendScripted(root, CHANGE, 'apply-round', { round: '1', checks: 'tests', task: '1.2', group: 'none', base: 'b', verify: 'v', frozen: 'none' })
  const prompt = finalPrompt(root)
  assert.ok(prompt.includes('- Tasks:\n  - Task 2 (group A): Modify: src/t2.mjs, Test: test/t2.spec.mjs\n- Acceptance:\n  - Task 2, item 1: it works.\n'), prompt)
  assert.doesNotMatch(prompt, /Task 1 \(group A\)/)
  assert.ok(!prompt.includes('Task 1, item 1'), prompt)
})

test("in review mode final-only the final review's reply adds one critical tests finding for each task whose proof is false while its commit passes", () => {
  const root = finalOnlyHost(plan([['A', '1, 2', 1]], [task(1, 'integration', TDD_STEPS), task(2, 'integration', TDD_STEPS)]))
  writeProof(root, 1, { proof: false, parentFails: false, commitPasses: true, commit: 'c1', parent: 'p1', testFiles: ['test/t1.spec.mjs'], outputFiles: { parent: 'p1.txt', commit: 'c1.txt' } })
  writeProof(root, 2, { proof: true, parentFails: true, commitPasses: true, commit: 'c2' })
  const reply = { role: 'final-review', summary: 'Reviewed.', findings: [], unverifiable: [], acceptance: [{ task: 1, item: 1, test: null }, { task: 2, item: 1, test: null }] }
  const out = call(root, 'reply', '--name', 'final-review', '--file', writeReply(root, 'final-review', reply))
  assert.deepEqual(out.errors, [])
  const { findings, open, quality, tddProofs } = out.result
  assert.deepEqual(findings.map((f) => [f.id, f.source, f.severity, f.task]), [['F1', 'acceptance', 'important', 1], ['F2', 'acceptance', 'important', 2], ['F3', 'tdd-proof', 'critical', 1]])
  const { severity, category, file, title, task: of, source } = findings[2]
  assert.deepEqual({ severity, category, file, title, task: of, source }, { severity: 'critical', category: 'tests', file: 'test/t1.spec.mjs', title: "The new test of Task 1 passes without the task's code", task: 1, source: 'tdd-proof' })
  assert.deepEqual([open, quality, out.result.result], [['F1', 'F2', 'F3'], 'needs-fixes', 'fix'])
  assert.deepEqual(tddProofs.map((p) => [p.task, p.proof]), [[1, false], [2, true]])
  // The fix loop's prompt carries the proof's finding.
  assert.match(call(root, 'prompt', '--role', 'fix', '--round', '1').prompt, /F3 \(critical, tests\) test\/t1\.spec\.mjs: The new test of Task 1 passes without the task's code/)
})

test('scope-check <KEY> is a fixed-form name: parsed with its key, refused with a space, a colon or no key', async () => {
  const { scopeCheckName, SCOPE_ROLES } = await import('../lib/dispatch.mjs')
  assert.deepEqual(parseName('scope-check PROJ-12'), { role: 'scope-check', key: 'PROJ-12' })
  assert.deepEqual(parseName('scope-check #41'), { role: 'scope-check', key: '#41' })
  for (const name of ['scope-check', 'scope-check two words', 'scope-check A:B']) assert.equal(parseName(name), null, name)
  assert.equal(scopeCheckName('PROJ-12'), 'scope-check PROJ-12')
  assert.throws(() => scopeCheckName('a b'), /is not a scope key/)
  assert.deepEqual(SCOPE_ROLES['scope-check'], { level: 'integration', schema: 'scope-check.schema.json' })
})

test('land-comment <KEY> is a fixed-form name: parsed with its key, refused with a space, a colon or no key', async () => {
  const { landCommentName, LAND_ROLES } = await import('../lib/dispatch.mjs')
  assert.deepEqual(parseName('land-comment PROJ-12'), { role: 'land-comment', key: 'PROJ-12' })
  for (const name of ['land-comment', 'land-comment two words', 'land-comment A:B']) assert.equal(parseName(name), null, name)
  assert.equal(landCommentName('PROJ-12'), 'land-comment PROJ-12')
  assert.throws(() => landCommentName('a b'), /is not a scope key/)
  assert.deepEqual(LAND_ROLES['land-comment'], { level: 'integration', schema: 'land-comment.schema.json' })
})

function writeQuestion(root) {
  const q = join(root, 'q.txt')
  writeFileSync(q, 'Implement Task 2.')
  return q
}

test('prompt output names no ${CLAUDE_PLUGIN_ROOT}, in either runtime', () => {
  const root = host()
  for (const runtime of ['claude-code', 'codex']) {
    const out = run(['prompt', '--role', 'impl', '--task', '2', '--question-file', writeQuestion(root), '--change', CHANGE, '--root', root], { main: MAIN, runtime })
    assert.doesNotMatch(JSON.stringify(out), /\$\{CLAUDE_PLUGIN_ROOT\}/)
  }
})

test('claude-code dispatch names adf:integration', () => {
  assert.deepEqual(dispatchAgent('integration', 'claude-code', {}, AGENTS), { agent: 'adf:integration' })
  const out = run(['plan', '--role', 'impl', '--task', '2', '--change', CHANGE, '--root', host()], { main: MAIN, runtime: 'claude-code' })
  assert.equal(out.agent, 'adf:integration')
})

test('codex dispatch carries effort medium and the integration body, and the prompt file starts with it', () => {
  const agent = dispatchAgent('integration', 'codex', {}, AGENTS)
  const body = readFileSync(join(AGENTS, 'integration.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '').trim()
  assert.deepEqual(agent, { reasoningEffort: 'medium', preamble: body })
  assert.match(body, /^You are a subagent of an ADF change workflow/)
  const root = host()
  const out = run(['prompt', '--role', 'impl', '--task', '2', '--question-file', writeQuestion(root), '--change', CHANGE, '--root', root], { main: MAIN, runtime: 'codex' })
  assert.equal(out.agent, undefined)
  assert.equal(out.reasoningEffort, 'medium')
  assert.equal(out.preamble, body)
  assert.ok(out.prompt.startsWith(`${body}\n\n`))
})

test('a mapped level prints its model in both runtimes; an unmapped level prints none', () => {
  assert.equal(modelOf({ codex: { mechanical: 'm' } }, 'codex', 'mechanical'), 'm')
  assert.equal(modelOf({}, 'codex', 'mechanical'), null)
  assert.equal(modelOf(undefined, 'codex', 'mechanical'), null)
  assert.deepEqual(dispatchAgent('integration', 'claude-code', { 'claude-code': { integration: 'small-model' } }, AGENTS), { agent: 'adf:integration', model: 'small-model' })
  const root = host()
  setSetting(root, 'levelModels', { 'claude-code': { integration: 'small-model' }, codex: { integration: 'codex-model' } })
  const mapped = run(['plan', '--role', 'impl', '--task', '2', '--change', CHANGE, '--root', root], { main: MAIN, runtime: 'claude-code' })
  assert.deepEqual([mapped.agent, mapped.model], ['adf:integration', 'small-model'])
  const unmapped = run(['plan', '--role', 'impl', '--task', '1', '--change', CHANGE, '--root', root], { main: MAIN, runtime: 'claude-code' })
  assert.equal(unmapped.agent, 'adf:mechanical')
  assert.equal(Object.hasOwn(unmapped, 'model'), false)
  const codex = run(['prompt', '--role', 'impl', '--task', '2', '--question-file', writeQuestion(root), '--change', CHANGE, '--root', root], { main: MAIN, runtime: 'codex' })
  assert.deepEqual([codex.level, codex.reasoningEffort, codex.model], ['integration', 'medium', 'codex-model'])
  assert.ok(codex.prompt.startsWith(`${codex.preamble}\n\n`))
})

test('the runtime pages pass the printed model and leave it unset when none is printed; the agent files say the settings may map the level', () => {
  for (const runtime of ['claude-code', 'codex']) {
    const text = readFileSync(join(PLUGIN_ROOT, 'schema', 'runtimes', `${runtime}.md`), 'utf8').replace(/\s+/g, ' ')
    assert.match(text, /printed `model`/, runtime)
    assert.match(text, /unset/, runtime)
  }
  for (const level of ['mechanical', 'integration', 'architecture']) {
    const text = readFileSync(join(AGENTS, `${level}.md`), 'utf8').replace(/\s+/g, ' ')
    assert.match(text, /The project's settings may map this level to a model/, level)
    assert.doesNotMatch(text, /chose the model/, level)
  }
})

test('every runtime reference has the same section headings', () => {
  const dir = join(PLUGIN_ROOT, 'schema', 'runtimes')
  const headings = (runtime) => readFileSync(join(dir, `${runtime}.md`), 'utf8').split('\n').filter((l) => l.startsWith('## '))
  const [first, ...others] = RUNTIMES.map(headings)
  assert.equal(first.length, 4)
  for (const other of others) assert.deepEqual(other, first)
})

test('the agent files name no runtime-specific agent id, so their body is right as a Codex preamble', () => {
  for (const level of ['mechanical', 'integration', 'architecture']) assert.doesNotMatch(dispatchAgent(level, 'codex', {}, AGENTS).preamble, /adf:/)
})
