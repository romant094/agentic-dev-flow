// The replies of the apply roles: a role table `{ schema, check, compute }`. A subagent replies
// with one JSON object under its role's schema in schema/, and the reply states no verdict.
// `check` refuses what the schema cannot see (git, the test-run records, the open findings, the
// sweep's inputs); `compute` gives every verdict from the accepted reply. The dispatch name gives
// the role (lib/dispatch.mjs parseName), and the reply's `role` must be that role.
//
//   role                          schema                   check -> compute
//   impl, fix                     impl.schema.json         commits, test runs, scope; a fix's
//                                                          classes -> status
//   review, final-review,         task-review.schema.json  category agrees with kind; a task
//     merge-review                                         review answers each acceptance item
//                                                          once, with a test the worktree holds
//                                                          or null, and so does a final review
//                                                          in final-only for every task -> ids,
//                                                          spec and quality verdicts, result
//   re-review                     re-review.schema.json    the open set answered, each named
//                                                          test held -> open set
//   sweep                         sweep.schema.json        dispositions -> CLEAN | FINDINGS
//   investigate                   investigate.schema.json  the schema only; nothing computed
//   retro                         retro.schema.json        keys, waiting items, candidate,
//                                                          plugins -> keys resolved, ordered
//
// The schema files are lib/dispatch.mjs APPLY_SCHEMAS (RETRO_ROLES for retro), which also names
// each in the role's prompt. retro serves no change: lib/retro.mjs checks and records it.
//
// The context (`replyContext`) is read once the schema accepts the reply:
//   { root, change, name, parts, reviewMode?, planText?, worktree?, scope?, readTest?,
//     acceptance?, finalAcceptance?, history?, rulings?, sweep?, input? }
// root is the change worktree; reviewMode the change's (lib/review-mode.mjs reviewModeOf; none
// for a retro): a name the mode skips is refused first (lib/dispatch.mjs modeRefusal), and
// planDispatch gets the mode too; worktree the dispatch's own (a group worktree for a task of a
// parallel group; the change worktree for a re-review of no task and for a final review in
// review mode final-only); scope the plan tasks whose **Files:** bound the dispatch;
// readTest(file) a file's text in worktree, null when absent (a review, a re-review and a final
// review in final-only); acceptance a task review's
// acceptanceContext; finalAcceptance a final review's in final-only, one acceptanceContext for
// each task of the plan, or of the apply round (lib/plan.mjs roundTasks); history the computed
// results of the subject's accepted reviews in attempts.jsonl (the reviews and a fix of no
// consolidation); rulings the ledger's last ruling of each id on the subject (lib/loop.mjs);
// sweep lib/sweep.mjs sweepInputs; input a retro's input.json (lib/retro.mjs input), whose
// change is undefined.
//
// The computed results:
//
//   impl, fix
//     { status: DONE | DONE_WITH_CONCERNS | BLOCKED | NEEDS_CONTEXT,
//       next: review (impl) | tick (impl, review mode final-only) | re-review (fix) |
//             read-concerns | provide-context | blocked,
//       commits: [{ sha, subject, files }]   oldest first, read from git,
//       range: { base, head } | null          the review package: the first commit's parent
//                                             to the last commit,
//       tests: { result: pass | fail | null, counts, runs: [{ file, command, exit, counts,
//                failing, timedOut? }] }     result from the last run by its stamp, counts
//                                            from the last run that printed a count line
//                                            (lib/suite.mjs lastCounted),
//       concerns: [{ text, file?, source: agent | script }], outOfScope: [file], blocker?,
//       classes? }
//     Each commit must lie in the change's commits of the dispatch worktree (the merge-base of
//     the metadata's base with HEAD, to HEAD). A done reply needs a passing last run (exit 0, not
//     timed out, no failed count). Its last counted run must pass and count a test (a total of 0
//     is refused). No counted run, and a file outside the scope's **Files:** (the task's; a
//     group's tasks for `fix <G>`; every task for the final `fix`), are script concerns:
//     DONE_WITH_CONCERNS.
//     A done fix of a subject with open F<n> findings (lib/loop.mjs loopState; never a
//     consolidation's fix) states `classes`: one for each open F<n>, no other id. Each instance's
//     file is read as git names it and lies inside the dispatch worktree. A `fixed` instance's
//     file, or a test of it (lib/review-state.mjs isTestOf), is among the files of the reply's
//     commits; a `left` one exists, lies outside the scope's **Files:** and is a script concern.
//     Only such a fix states classes, never one before an accepted review of its subject (a
//     merge resolver); the result carries them.
//
//   review, final-review, merge-review
//     { subject, findings: [{ id, ...finding, planMandated }], spec: pass | fail,
//       quality: approved | needs-fixes, open, toRule, deferred: [id], unverifiable,
//       result: rule | fix | clean }
//     Ids are F<k>, after the highest id of the subject (T<n>, a group letter, or `final`), so
//     they stay distinct across rounds. Each `test: null` of a task review's acceptance answer
//     adds a `tests` finding after the reply's own (source `acceptance`, its `item`): important
//     in a test-first task (RED and GREEN steps), minor in another. In review mode final-only the
//     final review answers every task's items, each answer naming its `task` (required there,
//     refused in a task review; a final review in per-task carries no acceptance), and each null
//     is a finding of that task: `task`, the title "No test exercises acceptance item <i> of Task
//     <n>", and the file and severity of that task's acceptanceContext. spec fails on any spec
//     finding (category missing, extra, misunderstood); quality needs fixes on a critical or
//     important finding. A plan-mandated finding goes to toRule, a minor quality finding to
//     deferred, every other finding to open, the fix loop's input. result: rule while toRule or
//     unverifiable is not empty (a ruling can add to the fix), else fix while open is not, else
//     clean.
//
//   re-review
//     { subject, previous, addressed: [id], findings, open, toRule, deferred, outOfScope, result }
//     previous must answer exactly the subject's open set (lib/loop.mjs loopState: the last
//     accepted review's or re-review's, with the ledger's rulings on the subject applied); an
//     addressed acceptance finding names the test that now exercises its item; an addressed
//     answer has no `missed` place (a place of the class the fix left); open is its
//     not-addressed ids and the new open findings; result as for a review.
//
//   sweep
//     { verdict: CLEAN | FINDINGS, findings, dropped, dispositions? }
//     Dispositions are required exactly when sweepInputs reports a second question (never for a
//     re-sweep, `sweep r<k>`), one for each REMOVED or RENAMED requirement it lists; no `introduced` or `existing` carries text after
//     its line (lib/sweep.mjs locationErrors); the findings a DUP marker accepts are dropped.
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { attemptsFile } from './attempts.mjs'
import { globToRegExp } from './changes.mjs'
import { APPLY_SCHEMAS, CLASS_FINDING, modeRefusal, parseName, planDispatch, RETRO_ROLES, retroInputFile, sddDir } from './dispatch.mjs'
import { parseReply, readSchema, validateJson } from './json-schema.mjs'
import { applyRound, frozenOf, isSweepId, readRecords } from './ledger.mjs'
import { consolidationState, loopState, REVIEW_ROLES, subjectHistory, subjectOf, subjectRulings, subjectSince, SWEEP_SUBJECT } from './loop.mjs'
import { acceptanceItems, dispatchTasks, parsePlan, rangeCommits, roundTasks, taskMatchers } from './plan.mjs'
import { readRegistry } from './registry.mjs'
import { isTestOf, repoPath } from './review-state.mjs'
import { reviewModeOf } from './review-mode.mjs'
import { check as checkRetro, compute as computeRetro } from './retro.mjs'
import { lastCounted, NO_COUNT_LINE, readTestRecord, recordName, TESTS_DIR } from './suite.mjs'
import { isTestFile } from './tdd-proof.mjs'
import { dupFilter, locationErrors, sweepInputs } from './sweep.mjs'
import { relativeFindings } from './dup.mjs'
import { gitIn } from './workspace.mjs'
import { CHANGES_DIR } from './layout.mjs'

export const SCHEMA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'schema')
export const SPEC_CATEGORIES = ['missing', 'extra', 'misunderstood']
export { REVIEW_ROLES, subjectHistory, subjectOf }

export class ReplyError extends Error {}

const attempt = (fn) => {
  try {
    return fn()
  } catch {
    return null
  }
}
const readOr = (path) => attempt(() => readFileSync(path, 'utf8'))
const real = (path) => attempt(() => realpathSync(path)) ?? resolve(path)

// ---------------------------------------------------------------- reviews

const kindOf = (category) => (SPEC_CATEGORIES.includes(category) ? 'spec' : 'quality')

const findingErrors = (findings, path) =>
  findings.flatMap((f, i) => (kindOf(f.category) === f.kind ? [] : [`${path}[${i}].kind: category ${f.category} is a ${kindOf(f.category)} finding, not ${f.kind}`]))

const highestId = (history) => Math.max(0, ...history.flatMap((r) => r.findings ?? []).map((f) => Number(/^F(\d+)$/.exec(f.id ?? '')?.[1] ?? 0)))

// Numbers the findings after the subject's highest id and sorts them into the loop's routes.
function routeFindings(findings, history) {
  const first = highestId(history) + 1
  const numbered = findings.map((f, i) => ({ id: `F${first + i}`, ...f, planMandated: f.planMandated === true }))
  const toRule = numbered.filter((f) => f.planMandated)
  const deferred = numbered.filter((f) => !f.planMandated && f.severity === 'minor' && f.kind === 'quality')
  const open = numbered.filter((f) => !toRule.includes(f) && !deferred.includes(f))
  const ids = (list) => list.map((f) => f.id)
  return { findings: numbered, open: ids(open), toRule: ids(toRule), deferred: ids(deferred) }
}

const resultOf = ({ open, toRule, unverifiable = [] }) => (toRule.length || unverifiable.length ? 'rule' : open.length ? 'fix' : 'clean')

// ---------------------------------------------------------------- acceptance

// What a task review's acceptance answer is checked against: the task's acceptance items
// (lib/plan.mjs acceptanceItems), whether the task is test-first (RED and GREEN steps), the file
// an item with no test is reported on (the task's first Test: path, else its first Files path),
// and readTest(file), a test file's text or null. replyContext and the parity replay build it.
export function acceptanceContext(planText, task, readTest) {
  const found = parsePlan(planText).tasks.find((t) => t.number === task)
  const files = found?.files ?? []
  return {
    task,
    items: found ? acceptanceItems(found).items : [],
    testFirst: Boolean(found?.red && found?.green),
    file: (files.find((f) => f.verb === 'Test') ?? files[0])?.path ?? null,
    readTest
  }
}

// A path that is absolute or climbs out of the worktree; such a file is never read.
const leavesWorktree = (file) => isAbsolute(file) || /^\.\.(?:[\\/]|$)/.test(normalize(file))

// The errors of one named test: a path inside the worktree, a test file there, holding its name.
function testErrors(test, path, readTest, worktree) {
  if (leavesWorktree(test.file)) return [`${path}.file: ${test.file} is not a path inside the dispatch worktree`]
  const text = readTest(test.file)
  if (text === null) return [`${path}.file: ${test.file} does not exist in ${worktree}`]
  if (!isTestFile(test.file)) return [`${path}.file: ${test.file} is not a test file`]
  if (!text.includes(test.name)) return [`${path}.name: ${test.file} has no test named "${test.name}"`]
  return []
}

// One task's items answered once each, by number, and every test named holds. `entries` are
// [answer, index] pairs, the index the answer's place in the reply's list; `of` adds the task to
// the message of an item answered twice (a final review answers many tasks).
function acceptanceErrors(entries, acceptance, worktree, of = '') {
  const { task, items, readTest } = acceptance
  const errors = []
  const seen = new Set()
  for (const [{ item, test }, i] of entries) {
    if (seen.has(item)) errors.push(`$.acceptance[${i}].item: item ${item}${of} is answered twice`)
    else if (item > items.length) errors.push(`$.acceptance[${i}].item: Task ${task} has ${items.length} acceptance item${items.length === 1 ? '' : 's'}, not ${item}`)
    seen.add(item)
    if (test !== null) errors.push(...testErrors(test, `$.acceptance[${i}].test`, readTest, worktree))
  }
  items.forEach((_, i) => {
    if (!seen.has(i + 1)) errors.push(`$.acceptance: item ${i + 1} of Task ${task} is not answered`)
  })
  return errors
}

const indexed = (answers) => answers.map((a, i) => [a, i])

// A task review answers its own task's items, so no answer names a task.
function taskAcceptanceErrors(answers, acceptance, worktree) {
  const named = indexed(answers).flatMap(([a, i]) => (a.task === undefined ? [] : [`$.acceptance[${i}].task: a task review answers its own task's items; drop task`]))
  return [...named, ...acceptanceErrors(indexed(answers), acceptance, worktree)]
}

// A final review in review mode final-only answers each item of each task it reads (`contexts`,
// one acceptanceContext per task), each answer naming its task.
function finalAcceptanceErrors(answers, contexts, worktree) {
  if (answers === undefined) return ['$.acceptance: required in review mode final-only: one answer for each acceptance item of each task']
  const tasks = contexts.map((c) => c.task)
  const errors = indexed(answers).flatMap(([{ task }, i]) => {
    if (task === undefined) return [`$.acceptance[${i}].task: required in review mode final-only: the task whose item the answer is`]
    if (!tasks.includes(task)) return [`$.acceptance[${i}].task: Task ${task} is not a task of this review (${tasks.map((n) => `Task ${n}`).join(', ') || 'none'})`]
    return []
  })
  for (const c of contexts) errors.push(...acceptanceErrors(indexed(answers).filter(([a]) => a.task === c.task), c, worktree, ` of Task ${c.task}`))
  return errors
}

// An item answered with no test is a finding of the review, routed with the reply's own; a final
// review's names its task.
const acceptanceFinding = (acceptance, item, change, { named = false } = {}) => ({
  severity: acceptance.testFirst ? 'important' : 'minor',
  kind: 'quality',
  category: 'tests',
  file: acceptance.file ?? `${CHANGES_DIR}/${change}/plan.md`,
  line: null,
  title: `No test exercises acceptance item ${item}${named ? ` of Task ${acceptance.task}` : ''}`,
  body: acceptance.items[item - 1],
  source: 'acceptance',
  ...(named ? { task: acceptance.task } : {}),
  item
})

function acceptanceFindings(answers, ctx) {
  const nulls = answers.filter((a) => a.test === null)
  if (!ctx.finalAcceptance) return nulls.map(({ item }) => acceptanceFinding(ctx.acceptance, item, ctx.change))
  const byTask = new Map(ctx.finalAcceptance.map((c) => [c.task, c]))
  return nulls.map(({ task, item }) => acceptanceFinding(byTask.get(task), item, ctx.change, { named: true }))
}

// ---------------------------------------------------------------- the review roles

const review = {
  schema: APPLY_SCHEMAS.review,
  check(reply, ctx) {
    const errors = findingErrors(reply.findings, '$.findings')
    if (reply.role === 'review') return [...errors, ...taskAcceptanceErrors(reply.acceptance, ctx.acceptance, ctx.worktree)]
    // In review mode final-only no task review ran: the final review answers every task's items.
    if (reply.role === 'final-review' && ctx.finalAcceptance) return [...errors, ...finalAcceptanceErrors(reply.acceptance, ctx.finalAcceptance, ctx.worktree)]
    if (reply.acceptance !== undefined) errors.push(`$.acceptance: a ${reply.role} reply carries no acceptance map; only a task review answers acceptance items`)
    return errors
  },
  compute(reply, ctx) {
    const routed = routeFindings([...reply.findings, ...acceptanceFindings(reply.acceptance ?? [], ctx)], ctx.history)
    return {
      subject: subjectOf(ctx.parts),
      findings: routed.findings,
      spec: reply.findings.some((f) => f.kind === 'spec') ? 'fail' : 'pass',
      quality: routed.findings.some((f) => f.severity === 'critical' || f.severity === 'important') ? 'needs-fixes' : 'approved',
      open: routed.open,
      toRule: routed.toRule,
      deferred: routed.deferred,
      unverifiable: reply.unverifiable,
      result: resultOf({ ...routed, unverifiable: reply.unverifiable })
    }
  }
}

const reReview = {
  schema: APPLY_SCHEMAS['re-review'],
  check(reply, ctx) {
    const errors = findingErrors(reply.findings, '$.findings')
    const subject = subjectOf(ctx.parts)
    // A consolidation's re-review answers the open sweep findings and its own loop's.
    const open = ctx.consolidation ? ctx.consolidation.open : ctx.history.length ? loopState(ctx.history, ctx.rulings).open : undefined
    if (open === undefined) return [...errors, `$.previous: no accepted review of ${subject} is recorded, so there is no open set to answer`]
    const seen = new Set()
    reply.previous.forEach(({ id }, i) => {
      if (seen.has(id)) errors.push(`$.previous[${i}].id: ${id} is answered twice`)
      else if (!open.includes(id)) errors.push(`$.previous[${i}].id: ${id} is not an open finding of ${subject}`)
      seen.add(id)
    })
    for (const id of open) if (!seen.has(id)) errors.push(`$.previous: the open finding ${id} of ${subject} is not answered`)
    // A test is checked wherever one is named; an addressed acceptance finding must name one.
    const recorded = new Map(ctx.history.flatMap((r) => r.findings ?? []).map((f) => [f.id, f]))
    reply.previous.forEach(({ id, status, test, missed = [] }, i) => {
      if (test !== undefined) errors.push(...testErrors(test, `$.previous[${i}].test`, ctx.readTest, ctx.worktree))
      else if (status === 'addressed' && recorded.get(id)?.source === 'acceptance') {
        errors.push(`$.previous[${i}].test: ${id} is an acceptance finding; an addressed answer names the test that now exercises item ${recorded.get(id).item}`)
      }
      // A place of the class the fix left keeps its finding open.
      if (status === 'addressed' && missed.length) errors.push(`$.previous[${i}].missed: an addressed finding has no missed place; answer not-addressed`)
    })
    return errors
  },
  compute(reply, ctx) {
    const routed = routeFindings(reply.findings, ctx.history)
    const status = (s) => reply.previous.filter((p) => p.status === s).map((p) => p.id)
    // A sweep finding (S<n>) stays the re-sweep's to clear: it is reported, never looped.
    const swept = isSweepId
    const open = [...status('not-addressed').filter((id) => !swept(id)), ...routed.open]
    return {
      subject: subjectOf(ctx.parts),
      previous: reply.previous,
      addressed: status('addressed'),
      ...(ctx.consolidation ? { notConsolidated: status('not-addressed').filter(swept) } : {}),
      findings: routed.findings,
      open,
      toRule: routed.toRule,
      deferred: routed.deferred,
      outOfScope: reply.outOfScope,
      result: resultOf({ open, toRule: routed.toRule })
    }
  }
}

// ---------------------------------------------------------------- impl and fix

// A covering run passed: it finished with exit 0 and its runner counted no failure.
const passed = (run) => run.exit === 0 && !run.timedOut && !(run.counts && run.counts.fail > 0)

function readCommits(reply, ctx, git, errors) {
  if (reply.commits.length === 0) return []
  const range = rangeCommits(ctx.worktree, ctx.change, { git })
  const order = range.commits.map((c) => c.sha)
  const filesOf = new Map(range.commits.map((c) => [c.sha, c.files]))
  const shas = []
  reply.commits.forEach((sha, i) => {
    const full = attempt(() => git('rev-parse', '--verify', '--quiet', `${sha}^{commit}`))
    if (!full) errors.push(`$.commits[${i}]: ${sha} is no commit in ${ctx.worktree}`)
    else if (!filesOf.has(full)) errors.push(`$.commits[${i}]: ${sha} lies outside ${range.base}..HEAD, the change's commits in ${ctx.worktree}`)
    else if (shas.includes(full)) errors.push(`$.commits[${i}]: ${sha} is named twice`)
    else shas.push(full)
  })
  shas.sort((a, b) => order.indexOf(b) - order.indexOf(a))
  const subjects = new Map()
  if (shas.length) {
    for (const line of git('show', '-s', '--format=%H%x1f%s', ...shas).split('\n')) {
      const [sha, subject] = line.split('\x1f')
      subjects.set(sha, subject ?? '')
    }
  }
  return shas.map((sha) => ({ sha, subject: subjects.get(sha) ?? '', files: filesOf.get(sha) }))
}

function readRuns(reply, ctx, errors) {
  const testsDir = join(sddDir(ctx.root, ctx.change), TESTS_DIR)
  const stem = `${recordName(ctx.name)}-`
  const runs = []
  ;(reply.testRuns ?? []).forEach((file, i) => {
    const path = resolve(ctx.root, file)
    const rel = relative(testsDir, path)
    if (rel.startsWith('..') || isAbsolute(rel) || /[\\/]/.test(rel)) return errors.push(`$.testRuns[${i}]: ${file} is not a test-run record under ${relative(ctx.root, testsDir)}/`)
    if (!basename(path).startsWith(stem)) return errors.push(`$.testRuns[${i}]: ${file} is the record of another dispatch, not of ${ctx.name}`)
    let record
    try {
      record = readTestRecord(path)
    } catch (error) {
      return errors.push(`$.testRuns[${i}]: ${error.message}`)
    }
    if (real(record.worktree) !== real(ctx.worktree)) return errors.push(`$.testRuns[${i}]: ${file} ran in ${record.worktree}, not in ${ctx.worktree}, this dispatch's worktree`)
    runs.push({ file: relative(ctx.root, path), command: record.command, exit: record.exit, counts: record.counts, failing: record.failing, ...(record.timedOut ? { timedOut: true } : {}) })
  })
  return runs.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
}

const place = (x) => `${x.file}${Number.isInteger(x.line) ? `:${x.line}` : ''}`

// A fix's `classes` checked against its subject's open findings, the worktree, the reply's
// commits and the files in scope (inScope, named scopeName): { errors, concerns }, a script
// concern for each instance left. Only a fix of no consolidation answers findings with classes.
function classFacts(reply, ctx, { commits, inScope, scopeName }) {
  if (ctx.parts.role !== 'fix' || ctx.parts.subject === SWEEP_SUBJECT) {
    return { errors: reply.classes === undefined ? [] : [`$.classes: ${ctx.name} fixes no open finding of a review, so its reply carries no classes`], concerns: [] }
  }
  const subject = subjectOf(ctx.parts)
  // A fix before any accepted review of its subject, such as a merge resolver, answers no finding.
  if (!ctx.history.length) {
    return { errors: reply.classes === undefined ? [] : [`$.classes: no accepted review of ${subject} is recorded, so the reply carries no classes`], concerns: [] }
  }
  const open = loopState(ctx.history, ctx.rulings).open.filter((id) => CLASS_FINDING.test(id))
  const done = reply.outcome === 'done'
  if (reply.classes === undefined) {
    return { errors: done && open.length ? [`$.classes: required for a done fix of ${subject}: one class for each open finding, ${open.join(', ')}`] : [], concerns: [] }
  }
  const errors = []
  const seen = new Set()
  reply.classes.forEach(({ finding }, i) => {
    if (seen.has(finding)) errors.push(`$.classes[${i}].finding: ${finding} is answered twice`)
    else if (!open.includes(finding)) errors.push(`$.classes[${i}].finding: ${finding} is not an open finding of ${subject}`)
    seen.add(finding)
  })
  if (done) for (const id of open) if (!seen.has(id)) errors.push(`$.classes: the open finding ${id} of ${subject} has no class`)
  // Each instance's file is read as git names it (lib/review-state.mjs repoPath). A fixed instance
  // is in the commits when they touch its file or a test of it, so a commit may delete it; only a
  // left one must exist.
  const touched = commits.flatMap((c) => c.files)
  const concerns = []
  reply.classes.forEach(({ finding, instances }, i) => {
    instances.forEach((x, j) => {
      const path = `$.classes[${i}].instances[${j}]`
      const file = repoPath(x.file)
      if (file === null) errors.push(`${path}: ${x.file} is not a path inside the dispatch worktree`)
      else if (x.state === 'fixed' && !touched.some((f) => f === file || isTestOf(f, file))) errors.push(`${path}: ${x.file} is fixed, but no commit of this reply touches it or a test of it`)
      else if (x.state === 'left' && inScope(file)) errors.push(`${path}: ${x.file} is in the files in scope of ${scopeName}; an instance there is fixed, never left`)
      else if (x.state === 'left' && !existsSync(join(ctx.worktree, file))) errors.push(`${path}: ${x.file} does not exist in ${ctx.worktree}`)
      else if (x.state === 'left') concerns.push({ text: `an instance of ${finding}'s class stays at ${place({ ...x, file })}: ${x.reason}`, file, source: 'script' })
    })
  })
  return { errors, concerns }
}

// What git and the test-run records say about an impl or fix reply: { errors, commits, runs,
// last, counted, concerns, outOfScope }. Memoised per reply object, since check and compute both
// read it.
const FACTS = new WeakMap()
function implFacts(reply, ctx) {
  if (FACTS.has(reply)) return FACTS.get(reply)
  const errors = []
  const git = gitIn(ctx.worktree)
  const commits = readCommits(reply, ctx, git, errors)
  const runs = readRuns(reply, ctx, errors)
  const last = runs.at(-1)
  const counted = lastCounted(runs)

  const concerns = reply.concerns.map((c) => ({ ...c, source: 'agent' }))
  if (reply.outcome === 'done' && reply.commits.length === 0) {
    const task = ctx.parts.role === 'impl' ? parsePlan(ctx.planText).tasks.find((t) => t.number === ctx.parts.task) : null
    if (!task?.commitsNothing) {
      errors.push(`$.commits: a done reply names at least one commit${task ? `; Task ${task.number}'s Commit step does not say none` : ''}`)
    }
  }
  // The last run must pass; the last run that printed a count line must pass and count a test.
  const how = (run) => (run.timedOut ? 'timed out' : `exit ${run.exit}${run.failing.length ? `, failing ${run.failing.join(', ')}` : ''}`)
  const named = (run) => (run === last ? `the last covering run ${run.file}` : `the last run that counted tests, ${run.file},`)
  if (reply.outcome === 'done' && last) {
    if (!passed(last)) errors.push(`$.testRuns: ${named(last)} failed (${how(last)}); a done reply needs a passing run`)
    else if (counted === null) concerns.push({ text: NO_COUNT_LINE, file: last.file, source: 'script' })
    else if (!passed(counted)) errors.push(`$.testRuns: ${named(counted)} failed (${how(counted)}); a done reply needs a passing run`)
    else if (counted.counts.total === 0) errors.push(`$.testRuns: ${named(counted)} ran no test`)
  }

  const covers = taskMatchers(parsePlan(ctx.planText).tasks)
    .filter((t) => ctx.scope.includes(t.number))
    .flatMap((t) => t.covers)
  const prefix = `${CHANGES_DIR}/${ctx.change}/`
  const allowed = (readRegistry(ctx.root)?.outsidePlan ?? []).map((g) => globToRegExp(g))
  // A consolidation's fix also works in the duplicate's files (lib/loop.mjs consolidationState).
  const own = new Set(ctx.consolidation?.files ?? [])
  const exempt = (file) => file.startsWith(prefix) || own.has(file) || allowed.some((re) => re.test(file)) || covers.some((c) => c(file))
  const outOfScope = [...new Set(commits.flatMap((c) => c.files))].filter((file) => !exempt(file))
  const scopeName = ctx.parts.task !== undefined ? `Task ${ctx.parts.task}` : ctx.parts.group !== undefined ? `group ${ctx.parts.group}'s tasks` : 'any task of the plan'
  for (const file of outOfScope) concerns.push({ text: `changed outside the **Files:** of ${scopeName}`, file, source: 'script' })
  const classes = classFacts(reply, ctx, { commits, inScope: (file) => covers.some((c) => c(file)), scopeName })
  errors.push(...classes.errors)
  concerns.push(...classes.concerns)

  const facts = { errors, commits, runs, last, counted, concerns, outOfScope }
  FACTS.set(reply, facts)
  return facts
}

const STATUS = { blocked: 'BLOCKED', 'needs-context': 'NEEDS_CONTEXT' }
const NEXT = { BLOCKED: 'blocked', NEEDS_CONTEXT: 'provide-context', DONE_WITH_CONCERNS: 'read-concerns' }

const impl = {
  schema: APPLY_SCHEMAS.impl,
  check: (reply, ctx) => implFacts(reply, ctx).errors,
  compute(reply, ctx) {
    const { commits, runs, last, counted, concerns, outOfScope } = implFacts(reply, ctx)
    const status = STATUS[reply.outcome] ?? (concerns.length ? 'DONE_WITH_CONCERNS' : 'DONE')
    const base = commits.length ? attempt(() => gitIn(ctx.worktree)('rev-parse', `${commits[0].sha}^`)) : null
    return {
      status,
      // In review mode final-only no task review runs: a done impl is ticked.
      next: NEXT[status] ?? (ctx.parts.role === 'fix' ? 're-review' : ctx.reviewMode === 'final-only' ? 'tick' : 'review'),
      commits,
      range: base ? { base, head: commits.at(-1).sha } : null,
      tests: { result: last ? (passed(last) ? 'pass' : 'fail') : null, counts: counted?.counts ?? null, runs },
      concerns,
      outOfScope,
      ...(reply.blocker ? { blocker: reply.blocker } : {}),
      ...(reply.classes ? { classes: reply.classes } : {})
    }
  }
}

// ---------------------------------------------------------------- sweep

const sweep = {
  schema: APPLY_SCHEMAS.sweep,
  check(reply, ctx) {
    const listed = ctx.sweep.removedOrRenamed.map((r) => r.requirement ?? r.from)
    const given = reply.dispositions ?? []
    const located = locationErrors(reply.findings, ctx.root)
    const none = ctx.sweep.reSweep !== undefined ? 'a re-sweep answers no dispositions question' : 'the change lists no REMOVED or RENAMED requirement'
    if (!ctx.sweep.secondQuestion) return [...located, ...(given.length ? [`$.dispositions: ${none}, so the reply gives no disposition`] : [])]
    if (reply.dispositions === undefined) return [...located, `$.dispositions: required, one for each REMOVED or RENAMED requirement: ${listed.join(', ')}`]
    const errors = [...located]
    const seen = new Set()
    given.forEach(({ requirement }, i) => {
      if (!listed.includes(requirement)) errors.push(`$.dispositions[${i}].requirement: ${requirement} is no REMOVED or RENAMED requirement of the change`)
      else if (seen.has(requirement)) errors.push(`$.dispositions[${i}].requirement: ${requirement} is answered twice`)
      seen.add(requirement)
    })
    for (const requirement of listed) if (!seen.has(requirement)) errors.push(`$.dispositions: ${requirement} has no disposition`)
    return errors
  },
  compute: (reply, ctx) => ({ ...dupFilter(ctx.root, relativeFindings(ctx.root, reply.findings)), ...(reply.dispositions ? { dispositions: reply.dispositions } : {}) })
}

// ---------------------------------------------------------------- the table

export const ROLES = {
  impl,
  fix: impl,
  review,
  'final-review': review,
  'merge-review': review,
  're-review': reReview,
  sweep,
  investigate: { schema: APPLY_SCHEMAS.investigate, check: () => [], compute: () => undefined },
  retro: { schema: RETRO_ROLES.retro.schema, check: (reply, ctx) => checkRetro(reply, ctx.input), compute: (reply, ctx) => computeRetro(reply, ctx.input) }
}

export const schemaOf = (role) => readSchema(join(SCHEMA_DIR, ROLES[role].schema))

// What the checker of `name`'s role reads besides the reply. Throws a ReplyError when the name is
// no reply role's or does not fit the change (no plan, a task or group the plan lacks).
export function replyContext(root, change, name, { main = root } = {}) {
  const parts = parseName(name)
  if (!parts || !Object.hasOwn(ROLES, parts.role)) throw new ReplyError(`"${name}" is not the dispatch name of a reply role (${Object.keys(ROLES).join(', ')})`)
  const ctx = { root, change, name, parts }
  try {
    // The change's review mode; a retro serves no change. A name the mode does not run is refused
    // here too, since reply.mjs check reaches this without dispatch.mjs.
    if (change !== undefined) ctx.reviewMode = reviewModeOf(root, change)
    const refusal = modeRefusal(ctx.reviewMode, name)
    if (refusal) throw new ReplyError(refusal)
    // A task's dispatch, and an impl or fix of any scope, reads the plan and works where it says.
    const implOrFix = parts.role === 'impl' || parts.role === 'fix'
    if (implOrFix || parts.role === 'review' || (parts.role === 're-review' && parts.task !== undefined)) {
      const planText = readOr(join(root, CHANGES_DIR, change, 'plan.md'))
      if (planText === null) throw new Error(`${CHANGES_DIR}/${change}/plan.md does not exist`)
      const plan = planDispatch({ change, ...parts }, { root, main, planText, exists: existsSync, frozen: frozenOf(root, change), reviewMode: ctx.reviewMode })
      Object.assign(ctx, { planText, worktree: plan.worktree, ...(implOrFix ? { scope: dispatchTasks(planText, parts) } : {}) })
    }
    // A review reads the tests it names in its worktree; any other re-review in the change worktree.
    if (parts.role === 'review' || parts.role === 're-review') {
      const worktree = (ctx.worktree ??= root)
      ctx.readTest = (file) => readOr(join(worktree, file))
      if (parts.role === 'review') ctx.acceptance = acceptanceContext(ctx.planText, parts.task, ctx.readTest)
    }
    // In review mode final-only the final review answers the acceptance items of every task of
    // the plan, or of the apply round, and names its tests in the change worktree.
    if (parts.role === 'final-review' && ctx.reviewMode === 'final-only') {
      const planText = readOr(join(root, CHANGES_DIR, change, 'plan.md'))
      if (planText === null) throw new Error(`${CHANGES_DIR}/${change}/plan.md does not exist`)
      const readTest = (file) => readOr(join(root, file))
      Object.assign(ctx, { planText, worktree: root, readTest })
      ctx.finalAcceptance = roundTasks(planText, applyRound(readRecords(root, change))).map((n) => acceptanceContext(planText, n, readTest))
    }
    // A fix of no consolidation answers its subject's open findings with classes.
    if ([...REVIEW_ROLES, 're-review'].includes(parts.role) || (parts.role === 'fix' && parts.subject !== SWEEP_SUBJECT)) {
      // The final review's loop counts from the current apply round (lib/loop.mjs subjectSince).
      const records = readRecords(root, change)
      const since = subjectSince(records, subjectOf(parts))
      ctx.history = subjectHistory(readOr(attemptsFile(root, change)) ?? '', subjectOf(parts), since)
      ctx.rulings = subjectRulings(records, subjectOf(parts), since)
    }
    if (parts.subject === SWEEP_SUBJECT) ctx.consolidation = consolidationState(root, change)
    if (parts.role === 'sweep') ctx.sweep = sweepInputs(root, change, { reSweep: parts.round })
    if (parts.role === 'retro') {
      const text = readOr(retroInputFile(root, parts.id))
      if (text === null) throw new Error(`${retroInputFile(root, parts.id)} does not exist: write the retrospective's input first`)
      ctx.input = JSON.parse(text)
    }
  } catch (error) {
    throw new ReplyError(error.message)
  }
  return ctx
}

// One reply's text checked as `role`: { valid, errors, result, fenced }. `context` is the
// replyContext, or a function giving it, called only once the schema accepts the reply. `result`
// is the computed result of a valid reply (undefined for investigate), null for a refused one.
export function checkReply(role, text, context) {
  if (!Object.hasOwn(ROLES, role)) throw new ReplyError(`role ${role} has no reply checker; known: ${Object.keys(ROLES).join(', ')}`)
  const parsed = parseReply(text)
  const refuse = (errors) => ({ valid: false, errors, result: null, fenced: parsed.fenced })
  if (parsed.errors.length) return refuse(parsed.errors)
  const errors = validateJson(schemaOf(role), parsed.reply)
  if (errors.length === 0 && parsed.reply.role !== role) errors.push(`$.role: must be ${role}, the role of this dispatch`)
  if (errors.length) return refuse(errors)
  const ctx = typeof context === 'function' ? context() : context
  const { check, compute } = ROLES[role]
  const checked = check(parsed.reply, ctx)
  if (checked.length) return refuse(checked)
  return { valid: true, errors: [], result: compute(parsed.reply, ctx), fenced: parsed.fenced }
}
