#!/usr/bin/env node
// CLI over lib/dispatch.mjs: the name, agent, worktree, reply or section files and prompt of a
// subagent dispatch, and the count of its attempts. Prints one JSON object on stdout; exit 1 on a
// refusal, exit 2 on a usage error.
//
//   dispatch.mjs plan    --change <name> --role <role> [--task <N>] [--group <G>] [--subject sweep]
//                        [--round <k>] [--pass 1|2] [--topic <word>] [--check c4|c8]
//                        [--root <change worktree>]
//       { ok, name, role, agent, worktree, replyFile, ... }, and `model` when the settings map the
//       level (`levelModels`, read from --root); a verify dispatch also names the sectionFile its
//       recorded reply becomes. In Codex, which loads no plugin agent, `agent` is replaced by
//       `level`, `reasoningEffort` (the agent file's `effort`) and `preamble` (its body), and
//       `prompt` starts with the preamble
//       --round names a task's fix round, or a fix or re-review round after a merge review or
//       the final review (fix B r2); with --subject sweep, a fix or re-review of a sweep
//       finding's consolidation round (fix sweep r1), and on sweep the round's re-sweep
//       (sweep r1). --pass names one of the first sweep's two passes, dispatched in parallel
//       with one prompt (sweep p1, sweep p2); sweep takes --pass or --round. A consolidation's
//       fix and re-review are refused before `sweep.mjs consolidate` recorded their round; their
//       prompt carries the open sweep findings and the consolidation's own (lib/loop.mjs
//       consolidationState), and the fix's files in scope are the duplicates' files. A re-sweep's
//       range is the consolidation's diff, its prompt carries the open sweep findings to report
//       again where they stand, and it has no dispositions question. An accepted re-sweep writes
//       the round's `re-sweep` ledger record, returned as `reSweep`
//   dispatch.mjs plan    --change <name> --role ai-review --round <k> [--slice <n>] [--root <dir>]
//   dispatch.mjs plan    --change <name> --role ai-fix --finding F<n> --round <k> [--root <dir>]
//       the review stage: `ai-review r<k>` (`ai-review r<k> s<n>` for one slice of a diff over
//       review.maxBytes) at architecture, with `inputFile`, the file `review.mjs input --out`
//       writes; `ai-fix F<n> r<k>`, one per finding, at integration, architecture from round 2
//   dispatch.mjs prompt  (the inputs of plan) [--question-file <file>] [--base <sha> --head <sha>]
//                        [--home <dir>]
//       the plan and `prompt`, the full text with every fixed field filled; the question file's
//       content goes into the question slot verbatim. --base and --head name a review's range;
//       final-review without them reads the change's (lib/sweep.mjs changeRange: the apply
//       round's base, else the merge base, to HEAD) and returns it as `range` ({ base, head,
//       inferred: true }).
//       For a role that reads the review package (PACKAGE_ROLES) the call cuts it through the
//       skill's review-package (lib/sdd.mjs reviewPackage), names the file in `Review package`
//       and returns `package` ({ file, stray }); a range it cannot cut is refused. --home names
//       the runtime home the Superpowers skill is found in (default: the home of the runtime
//       that runs the script).
//       ai-review refuses while its input file is missing. ai-fix reads the finding from the
//       round's findings file (`review.mjs response` wrote it, ids renumbered) and refuses unless
//       the finding is the `next` of the round's fix plan (`review.mjs fixplan`); it names the
//       finding's file in scope and, for a false-positive claim the developer rejected, the
//       rejected argument and their decision.
//   dispatch.mjs plan    --change <name> --role spec-merge --capability <capability> [--root <dir>]
//   dispatch.mjs plan    --change <name> --role ingest [--root <dir>]
//       archive: `spec-merge <capability>` adjudicates the capability's conflicts of the
//       three-way spec merge check; `ingest` puts what the change taught into the knowledge
//       base. Both at architecture, both replying in JSON under the core's schemas, checked by
//       `specs.mjs resolution` and `ingest.mjs check`. The spec-merge prompt writes the base,
//       current and delta text of each conflict to .superpowers/sdd/<change>/spec-merge/
//       <capability>/ and names those files; it refuses a capability with no unresolved
//       conflict. The ingest prompt reads `ingest.mjs stale`'s input file and refuses while it
//       is missing; its change may already be archived.
//   dispatch.mjs attempt --change <name> --name "<dispatch name>" [--root <change worktree>]
//       records one attempt of the dispatch and returns { ok, name, attempt, next }: attempt the
//       count of its dispatches, for the metrics; next read from its refused replies since its
//       last valid one, never from that count: dispatch (none refused), retry (one), stop (two:
//       BLOCKED). Counted from the name's last developer reset, and for verify, the review
//       stage and the roles an apply round runs again (final-review, sweep, fix, re-review) from
//       the current run's start, as reply counts them. A stop carries reset: { command, note }, the
//       `dispatch.mjs reset` command and that the developer is asked first (none for ai-review,
//       ai-fix and verify)
//   dispatch.mjs reset   --change <name> --name "<dispatch name>" --reason "<text>" [--yes <plan>]
//                        [--root <change worktree>]
//       the developer reset of a stopped dispatch whose stop the environment caused, held for the
//       developer's yes (lib/attempts.mjs resetAttempts). Without --yes { ok, state: pending,
//       held, name, plan, covers, preview, waiting }, nothing written; with --yes <plan> the
//       `attempt-reset` ledger record, { ok, state: done, name, record, ledger, next: dispatch }.
//       The log keeps every attempt; only the limit counts from the reset. Refused for a name
//       that has not stopped, for ai-review, ai-fix and verify, and for a plan id that is not the
//       current preview's
//   dispatch.mjs round   --change <name> [--task <N> | --group <G>] [--root <change worktree>]
//       where a fix loop stands, read from the recorded attempts: a task's, a group's after its
//       merge review, or, with neither, the final review's (from the current apply round's
//       start, `plan.mjs reopen`). A round is complete once its
//       re-review was attempted. { ok, subject, completed, max, next, round?, fix?, reReview? }:
//       next `fix` names the round's two dispatches; at the breaker (MAX_ROUNDS) next is
//       `adjudicate` for a task and `escalate-to-developer` for a group or the final review, and
//       so it is before the breaker when the running round's fix returned BLOCKED with no commit
//       (then with `blockedFix` and `reason`)
//   dispatch.mjs reply   --change <name> --name "<dispatch name>" --file <reply file>
//                        [--resume yes|no] [--root <change worktree>]
//       checks the reply through its role's checker (the role read from the name) and records a
//       `valid` or `invalid` event of the name (lib/attempts.mjs). { ok, valid, errors, next, mode,
//       invalid, replyFile, log, result? }: next `proceed` for a valid reply; for a refused one
//       `retry` (the first) or `stop` (the second: BLOCKED, nothing it reported is recorded,
//       `reset` as `attempt` gives it);
//       mode `resume` on a retry, `fresh` when --resume no says the harness cannot resume the
//       agent, else null. A missing reply file is a refused reply: its `invalid` event keeps
//       `prose`, the agent's last run read from its transcript (lib/attempts.mjs missingReply),
//       and the output does not carry it. The checkers: lib/reply.mjs
//       for the apply roles, whose computed `result` (the impl status, the review verdicts, ...)
//       the valid event records and the output carries; review.mjs checkFindings for ai-review,
//       checkFix for ai-fix (its finding must be the name's), spec-merge.mjs
//       checkSpecMergeReply against the capability's conflicts,
//       ingest.mjs checkIngestFile against the ingest input; lib/verify-reply.mjs for `verify c4`
//       and `verify c8`, which on a valid reply also writes the section verify.mjs verdict reads
//       (and its joined patches: verify/c8.diff for c8, verify/c4.diff for c4), returned as
//       `section`; their retries count from the verify
//       session's start. A valid `sweep p1` or `sweep p2` reply's dispositions are written as
//       `debt` records in the same call, once per requirement over both passes (lib/sweep.mjs
//       recordDispositions), listed as `debt`: each id, or why it was skipped
//
// In review mode `final-only` (the change's `review-mode` record, lib/review-mode.mjs) plan,
// prompt, attempt and reply refuse every task review, task fix, merge review and group fix loop
// by name (lib/dispatch.mjs modeRefusal), attempt and reply before anything is recorded; round
// refuses --task and --group; and a done impl's result says next `tick` in place of `review`.
// The `final-review` prompt then reads every task: after Deferred it carries `Review mode`,
// `Tasks` (each task of the plan, or of the apply round, lib/plan.mjs roundTasks, with its group
// and Files), `Acceptance` (each task's items, `Task <n>, item <i>`), `Implementer concerns` (the
// concerns of each task's last accepted impl, or none) and `Test-first proofs` (each test-first
// task's kept tdd/T<n>.json, or its commit and test command when the flow ran no proof or a kept
// proof stopped, with its error, which adds the skeleton final-test-first after final-only). Its
// reply answers each task's items
// (lib/reply.mjs), and reply adds to its result one critical tests finding of each task whose kept
// proof is false while its commit passes, and `tddProofs` (lib/loop.mjs withProofFindings).
//
// An `impl`, a `fix` and an `ai-fix` prompt carry `Check commands`, the settings' `checks`
// (lib/settings.mjs), so the agent runs the
// project's own install, build, test and lint commands.
//
// prompt reads the loop state by script (lib/loop.mjs). A `fix` or `re-review` whose subject (the
// task, the group, or the final review) has an accepted review carries `Open findings`, rendered
// from the results and the rulings, each with the places of its class the last re-review found
// missed, so its question file becomes optional; with no open finding it refuses. A `re-review`
// of no consolidation also carries `Defect classes`, the classes and instances its round's fix
// stated (lib/loop.mjs roundClasses; no field when it stated none). `final-review` writes
// .superpowers/sdd/<change>/deferred.json and carries what the earlier reviews deferred. In an
// apply round the final review's loop, the sweep's findings and consolidation rounds and the
// deferred list read only the round's events and records. A task's
// `review` carries `Acceptance`, the task's acceptance items numbered from 1 (lib/reply.mjs
// acceptanceContext, as the reply's check reads them; no field for a task with none): its reply answers each item with a test or
// null, and lib/reply.mjs checks each test and turns each null into a finding. The `review` of a test-first task runs its proof first when the
// settings' `testFirstShares` is a list (lib/tdd-proof.mjs taskProof) and carries
// the result; without it, the reviewer runs tdd-proof. reply then adds to a task review's result
// the proof's critical finding (proof false, commitPasses true), to a sweep's the HEAD it ran
// on, and rewrites deferred.json after every accepted review or re-review.
//
// prompt for a `re-review` with --base and --head (the fix's range) also returns `unplanned`:
// the files that range touched which no task of the plan names, each with its owning task
// (the task itself for a task's round), the files to record with `plan.mjs added`.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readArchiveState } from './lib/archive.mjs'
import { attemptsFile, missingReply, recordDispatch, recordReply, resetAttempts, runSince, standingOf } from './lib/attempts.mjs'
import {
  dispatchAgent,
  ARCHIVE_ROLES,
  CLASS_FINDING,
  DispatchError,
  dispatchName,
  modeRefusal,
  parseGraph,
  parseName,
  planDispatch,
  REVIEW_ROLES,
  renderPrompt,
  roundOf,
  sddDir,
  taskBody,
  verifyDirOf
} from './lib/dispatch.mjs'
import { changeArtifacts, checkIngestFile, findChangeDir, ingestInputFile } from './lib/ingest.mjs'
import { mainCheckout } from './lib/installed.mjs'
import { isMain } from './lib/main.mjs'
import { detectRuntime } from './lib/runtime.mjs'
import { roundTasks, unplannedIn } from './lib/plan.mjs'
import { parsePlanTasks } from './lib/plan-symbols.mjs'
import { acceptanceContext, checkReply, replyContext, ROLES as REPLY_ROLES } from './lib/reply.mjs'
import { checkFindings, checkFix } from './lib/review.mjs'
import { reviewPackage } from './lib/sdd.mjs'
import { checkSpecMergeReply, writeConflictTexts } from './lib/spec-merge.mjs'
import { mergePreview } from './lib/specs.mjs'
import { fixTarget, Refusal } from './lib/review-state.mjs'
import { changeRange, recordDispositions, recordReSweep, sweepInputs } from './lib/sweep.mjs'
import { applyRound, frozenOf, readRecords } from './lib/ledger.mjs'
import { reviewModeOf } from './lib/review-mode.mjs'
import {
  atOrAfter,
  consolidationState,
  LOOP_ROLES,
  openFindings,
  renderClass,
  renderDeferred,
  renderSweepFinding,
  roundClasses,
  roundStart,
  subjectHistory,
  subjectOf,
  subjectSince,
  subjectState,
  sweepState,
  SWEEP_SUBJECT,
  withProofFinding,
  withProofFindings,
  writeDeferred
} from './lib/loop.mjs'
import { lastImplResult, readShares, readTaskProof, taskProof } from './lib/tdd-proof.mjs'
import { gitIn } from './lib/workspace.mjs'
import { c4Inputs, c4Scope, candidatesFile, recordVerifyReply, schemaPath } from './lib/verify-reply.mjs'
import { skillCandidates } from './lib/verify.mjs'
import { CHANGES_DIR, GUIDE_FILE, SETTINGS_FILE } from './lib/layout.mjs'
import { getSetting } from './lib/settings.mjs'

export const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const PROMPTS_DIR = join(PLUGIN_ROOT, 'schema', 'prompts')

export const USAGE = `usage:
  dispatch.mjs plan --change <name> --role <role> [--task <N>] [--group <G>] [--subject sweep] [--round <k>] [--pass 1|2] [--topic <word>] [--check c4|c8] [--slice <n>] [--finding F<n>] [--capability <capability>] [--root <dir>]
  dispatch.mjs prompt (the inputs of plan) [--question-file <file>] [--base <sha> --head <sha>] [--home <dir>]
  dispatch.mjs attempt --change <name> --name "<dispatch name>" [--root <dir>]
  dispatch.mjs reset --change <name> --name "<dispatch name>" --reason "<text>" [--yes <plan>] [--root <dir>]
  dispatch.mjs reply --change <name> --name "<dispatch name>" --file <reply file> [--resume yes|no] [--root <dir>]
  dispatch.mjs round --change <name> [--task <N> | --group <G>] [--root <dir>]`

export class UsageError extends Error {}

const FLAGS = ['--change', '--role', '--task', '--group', '--subject', '--round', '--pass', '--topic', '--check', '--slice', '--finding', '--capability', '--root', '--question-file', '--base', '--head', '--name', '--file', '--resume', '--reason', '--yes', '--home']

function parse(argv) {
  const values = {}
  const rest = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      rest.push(arg)
      continue
    }
    if (!FLAGS.includes(arg)) throw new UsageError(`unknown flag ${arg}`)
    const value = argv[i + 1]
    if (value === undefined || value.startsWith('--')) throw new UsageError(`${arg} needs a value`)
    const key = arg.slice(2)
    if (Object.hasOwn(values, key)) throw new UsageError(`${arg} is given twice`)
    values[key] = value
    i++
  }
  return { values, rest }
}

const number = (v) => (v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : v)
const readOr = (path) => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function skeletons() {
  const out = {}
  for (const f of readdirSync(PROMPTS_DIR)) if (f.endsWith('.md')) out[f.slice(0, -3)] = readFileSync(join(PROMPTS_DIR, f), 'utf8')
  return out
}

// The review stage's fields: the reviewer reads its input file alone; the fixer reads its one
// finding from the round's findings file and works in that finding's file.
function reviewFields(inputs, plan, root) {
  const fields = [['Dispatch name', plan.name], ['Change', inputs.change], ['Round', plan.round]]
  if (inputs.role === 'ai-review') {
    if (!existsSync(plan.inputFile)) throw new DispatchError(`no ${plan.inputFile}: run review.mjs input --out ${plan.inputFile} first`)
    if (plan.slice !== undefined) fields.push(['Slice', plan.slice])
    return [...fields, ['Input file', plan.inputFile], ['Reply file', plan.replyFile]]
  }
  let target
  try {
    target = fixTarget(root, inputs.change, { round: plan.round, finding: plan.finding })
  } catch (error) {
    if (error instanceof Refusal) throw new DispatchError(error.message)
    throw new DispatchError(`cannot read round ${plan.round}'s findings: ${error.message}`)
  }
  const { findingsFile, finding, rejected } = target
  if (typeof finding.file !== 'string' || finding.file === '') throw new DispatchError(`${plan.finding} in ${findingsFile} names no file`)
  const where = `${join(plan.worktree, finding.file)}${Number.isInteger(finding.line) ? `:${finding.line}` : ''}`
  fields.push(['Worktree', plan.worktree], ['Finding', `${plan.finding} (${finding.severity}): ${finding.title}`], ['Findings file', findingsFile], ['Files in scope', [where]])
  if (rejected) fields.push(['Rejected false-positive argument', rejected.argument], ["Developer's decision", rejected.decision])
  return [...fields, ['Check commands', checksField(root)], ['Reply file', plan.replyFile]]
}

const shown = (path) => path ?? 'absent'

// The `Check commands` field of the implementer and fix prompts: the settings' `checks`, or a
// line saying the settings give none.
function checksField(root) {
  const commands = getSetting(root, 'checks')
  return commands.length ? commands : `none in the settings, ${SETTINGS_FILE}`
}

// spec-merge: the capability's unresolved conflicts, each text in a file the agent reads.
function specMergeFields(inputs, plan, root) {
  let preview
  try {
    preview = mergePreview(root, inputs.change)
  } catch (error) {
    throw new DispatchError(`cannot preview the spec merge: ${error.message}`)
  }
  const conflicts = preview.conflicts.filter((c) => c.capability === plan.capability)
  if (conflicts.length === 0) throw new DispatchError(`${plan.capability} has no unresolved conflict in ${inputs.change}; there is nothing to adjudicate`)
  const fields = [['Dispatch name', plan.name], ['Change', inputs.change], ['Worktree', plan.worktree], ['Capability', plan.capability]]
  if (preview.base) fields.push(['Merge base', preview.base.sha])
  writeConflictTexts(root, inputs.change, plan.capability, conflicts).forEach((c, i) => {
    const what = c.operation === 'RENAMED' ? `RENAMED to "${c.to}"` : c.operation
    fields.push([`Conflict ${i + 1}`, [`requirement: ${c.requirement} (${what}), side: ${c.side}`, `base: ${shown(c.base)}`, `current: ${shown(c.current)}`, `delta: ${shown(c.delta)}`]])
  })
  return [...fields, ['Reply file', plan.replyFile]]
}

// ingest: the archived change's artifacts, the knowledge base's instruction and the stale list,
// from the input file `ingest.mjs stale` wrote.
function ingestFields(inputs, plan, root) {
  const file = ingestInputFile(root, inputs.change)
  const text = readOr(file)
  if (text === null) throw new DispatchError(`no ${file}: run ingest.mjs stale --change ${inputs.change} first`)
  const input = JSON.parse(text)
  const dir = join(root, input.changeDir)
  return [
    ['Dispatch name', plan.name],
    ['Change', inputs.change],
    ['Worktree', plan.worktree],
    ['Change artifacts', existsSync(dir) ? changeArtifacts(dir) : []],
    ['Ingest instruction', input.knowledge.instruction],
    ['Knowledge index', input.knowledge.index ? join(root, input.knowledge.index) : undefined],
    ['Knowledge paths', input.knowledge.paths],
    ['Stale pages', input.stale.length === 0 ? 'none' : input.stale.map((s) => `${join(root, s.path)}: ${s.reasons.join('; ')}`)],
    ['Reply file', plan.replyFile]
  ]
}

// The test-first proof the flow ran, as the review prompt's field entries.
const proofLines = (p) => [
  `proof: ${p.proof}`,
  `parentFails: ${p.parentFails}`,
  `commitPasses: ${p.commitPasses}`,
  `commit: ${p.commit}`,
  `test: ${p.test}`,
  `test files: ${(p.testFiles ?? []).join(', ')}`,
  `outputs: ${p.outputFiles?.parent}, ${p.outputFiles?.commit}`,
  ...(p.error ? [`error: ${p.error}`] : []),
  `record: ${p.file}`
]

// The tasks a final review in review mode final-only reads (lib/plan.mjs roundTasks: the plan's,
// or the apply round's), each with its acceptance context and, for a test-first task (RED and
// GREEN steps), its kept proof (tdd/T<n>.json) or null.
function finalTasks(root, change, planText) {
  return roundTasks(planText, applyRound(readRecords(root, change))).map((n) => {
    const acceptance = acceptanceContext(planText, n)
    return { n, acceptance, proof: acceptance.testFirst ? readTaskProof(root, change, n) : null }
  })
}

// A kept proof that stopped (an `error`, or no result of the commit run) proves nothing: the
// flow did not run it to the end. The reason for the Test-first proofs field, or null.
const proofStopped = (p) => (p.error ? `its proof stopped: ${p.error}` : p.commitPasses === null || p.commitPasses === undefined ? 'its proof did not run the commit' : null)

// The final review's fields in review mode final-only, after Deferred: every task with its group
// and Files, the acceptance items numbered per task, the concerns of each task's last accepted
// impl, and each test-first task's kept proof, or its commit and test command when the flow ran
// none to the end. { fields, unproved }: unproved when a test-first task has no kept proof, or a
// kept proof that stopped.
function finalOnlyFields(root, change, planText) {
  const tasks = finalTasks(root, change, planText)
  const parsed = new Map(parsePlanTasks(planText).map((t) => [t.number, t]))
  const graph = parseGraph(planText)
  const impls = new Map(tasks.map(({ n }) => [n, lastImplResult(root, change, n)]))
  const listed = tasks.map(({ n }) => {
    const group = graph.find((g) => g.tasks.includes(n))?.letter
    const files = parsed.get(n).files.map((f) => `${f.verb}: ${f.path}${f.to ? ` -> ${f.to}` : ''}`)
    return `Task ${n}${group ? ` (group ${group})` : ''}: ${files.join(', ') || 'no Files'}`
  })
  const items = tasks.flatMap(({ n, acceptance }) => acceptance.items.map((text, i) => `Task ${n}, item ${i + 1}: ${text}`))
  const concerns = tasks.flatMap(({ n }) => (impls.get(n)?.concerns ?? []).map((c) => `Task ${n}: ${c.text}${c.file ? ` (${c.file})` : ''} [${c.source}]`))
  const testFirst = tasks.filter(({ acceptance }) => acceptance.testFirst)
  const shares = readShares(root)
  const proofs = testFirst.map(({ n, proof: p }) => {
    // The commit and the test command as lib/tdd-proof.mjs taskProof reads them.
    const impl = impls.get(n)
    const commit = impl?.range?.head ?? impl?.commits?.at(-1)?.sha ?? 'unknown'
    const test = impl?.tests?.runs?.at(-1)?.command ?? 'unknown'
    const stopped = p && proofStopped(p)
    if (stopped) return `Task ${n}: not run by the flow (${stopped}): commit ${p.commit ?? commit}, test ${p.test ?? test}, record ${p.file}`
    if (p) return `Task ${n}: proof ${p.proof}, parentFails ${p.parentFails}, commitPasses ${p.commitPasses}, commit ${p.commit}, test ${p.test}, outputs ${p.outputFiles?.parent}, ${p.outputFiles?.commit}, record ${p.file}`
    const why = shares === null ? `${SETTINGS_FILE} sets no testFirstShares` : `no tdd/T${n}.json is kept`
    return `Task ${n}: not run by the flow (${why}): commit ${commit}, test ${test}`
  })
  return {
    fields: [
      ['Review mode', 'final-only: no task review and no merge review ran'],
      ['Tasks', listed],
      ['Acceptance', items],
      ['Implementer concerns', concerns.length ? concerns : 'none'],
      ['Test-first proofs', proofs]
    ],
    unproved: testFirst.some(({ proof }) => !proof || proofStopped(proof) !== null)
  }
}

// The roles whose skeleton reads the review package; the prompt cuts it for them.
const PACKAGE_ROLES = ['review', 're-review', 'final-review', 'merge-review', 'fix']

// Cuts the review package of a range, or refuses the dispatch naming why it could not.
function cutPackage(root, change, base, head, home) {
  let pkg
  try {
    pkg = reviewPackage(root, change, base, head, { home })
  } catch (error) {
    throw new DispatchError(`cannot cut the review package of ${base}..${head}: ${error.message}`)
  }
  if (!pkg.ok) throw new DispatchError(`cannot cut the review package of ${base}..${head}: ${pkg.error}`)
  return pkg
}

function promptFor(inputs, plan, values, root, planText, main, cut) {
  const { change } = inputs
  const sdd = sddDir(root, change)
  const fields = [['Dispatch name', plan.name], ['Change', change]]
  const tokens = { '${CLAUDE_PLUGIN_ROOT}': PLUGIN_ROOT, '<change>': change, '<root>': root, '<worktree>': plan.worktree }
  if (Object.hasOwn(ARCHIVE_ROLES, inputs.role)) {
    if (values.base !== undefined || values.head !== undefined) throw new UsageError(`--base and --head do not belong to ${inputs.role}`)
    const question = values['question-file'] === undefined ? undefined : readQuestion(values['question-file'])
    const archiveFields = inputs.role === 'spec-merge' ? specMergeFields(inputs, plan, root) : ingestFields(inputs, plan, root)
    return renderPrompt({ plan, change, skeletons: skeletons(), fields: archiveFields, question, tokens })
  }
  if (Object.hasOwn(REVIEW_ROLES, inputs.role)) {
    if (values.base !== undefined || values.head !== undefined) throw new UsageError(`--base and --head do not belong to ${inputs.role}: its range is in its input`)
    const question = values['question-file'] === undefined ? undefined : readQuestion(values['question-file'])
    return renderPrompt({ plan, change, skeletons: skeletons(), fields: reviewFields(inputs, plan, root), question, tokens })
  }
  let testFirst = false
  let dispositions = false
  let proof = null
  let questionOptional = false
  let classes = false
  let finalOnly = false
  let unproved = false
  if ((values.base === undefined) !== (values.head === undefined)) throw new UsageError('--base and --head go together')
  // The final review reads the change's range (lib/sweep.mjs changeRange) when none is given; a
  // range that does not resolve leaves the prompt without one, as before.
  if (inputs.role === 'final-review' && values.base === undefined) {
    let inferred = null
    try {
      inferred = changeRange(root, change)
    } catch {
      // No base to read: the caller passes --base and --head.
    }
    if (inferred) {
      values = { ...values, base: inferred.from, head: inferred.head }
      cut.range = { base: inferred.from, head: inferred.head, inferred: true }
    }
  }
  const range = values.base && values.head ? `${values.base}..${values.head}` : undefined

  if (inputs.task !== undefined) {
    const task = parsePlanTasks(planText).find((t) => t.number === inputs.task)
    const body = taskBody(planText, inputs.task)
    testFirst = /\*\*Step \d+: RED\*\*/.test(body)
    tokens['<n>'] = inputs.task
    if (values.head) tokens["<the task's commit>"] = values.head
    fields.push(['Task', `Task ${inputs.task} (group ${plan.group})`])
    fields.push(['Worktree', plan.worktree])
    fields.push(['Files in scope', task.files.map((f) => `${f.verb}: ${join(plan.worktree, f.path)}${f.to ? ` -> ${join(plan.worktree, f.to)}` : ''}`)])
    // A task review answers each acceptance item by its number (lib/reply.mjs checks the answer).
    if (inputs.role === 'review') {
      const { items } = acceptanceContext(planText, inputs.task)
      fields.push(['Acceptance', items.map((item, i) => `${i + 1}. ${item}`)])
    }
    // A fix round is a fresh dispatch: it reads the implementer's brief as the implementer did.
    if (inputs.role === 'impl' || inputs.role === 'fix') fields.push(['Task brief', join(sdd, `task-${inputs.task}-brief.md`)])
    // A test-first task's proof runs here, before its review, when the settings name the
    // shares (lib/tdd-proof.mjs taskProof); otherwise the reviewer runs it.
    if (inputs.role === 'review' && testFirst) {
      proof = taskProof(root, change, inputs.task, { planText, main })
      fields.push(['Test-first proof', proof.ran ? proofLines(proof) : `not run by the flow: ${proof.reason}`])
    }
  } else if (plan.tasks) {
    const tasks = parsePlanTasks(planText).filter((t) => plan.tasks.includes(t.number))
    fields.push(['Tasks', `group ${plan.group}: ${plan.tasks.map((n) => `Task ${n}`).join(', ')}`])
    fields.push(['Worktree', plan.worktree])
    fields.push(['Files in scope', [...new Set(tasks.flatMap((t) => t.files.map((f) => join(plan.worktree, f.path))))]])
  } else {
    fields.push(['Worktree', plan.worktree])
  }
  // A dispatch that serves no single task records its compromises without a task number.
  if (inputs.task === undefined) tokens[' --task <n>'] = ''
  if (inputs.role !== 'verify') {
    fields.push(['Plan', join(root, CHANGES_DIR, change, 'plan.md')])
    if (inputs.role === 'impl' || inputs.role === 'fix') fields.push(['Check commands', checksField(root)])
    // A fix and its re-review carry the subject's open findings, rendered from the accepted
    // review results and the rulings, once a review of the subject is recorded.
    if ((inputs.role === 'fix' || inputs.role === 're-review') && inputs.subject === SWEEP_SUBJECT) {
      // A consolidation round: the open sweep findings and its own loop's, in their files.
      const records = readRecords(root, change)
      if (!records.filter(atOrAfter(roundStart(records))).some((r) => r.kind === 'consolidation' && r.round === String(inputs.round))) {
        throw new DispatchError(`no consolidation of round ${inputs.round} is recorded: run sweep.mjs consolidate --change ${change} --reason "<why>" first`)
      }
      const state = consolidationState(root, change)
      if (state.open.length === 0) throw new DispatchError('the sweep has no open finding and its consolidation none: there is nothing to consolidate')
      fields.push(['Files in scope', state.files.map((f) => (isAbsolute(f) ? f : join(plan.worktree, f)))], ['Open findings', state.rendered])
      questionOptional = true
    } else if (inputs.role === 'fix' || inputs.role === 're-review') {
      const state = subjectState(root, change, subjectOf(inputs))
      if (state.state !== 'unreviewed') {
        try {
          fields.push(['Open findings', openFindings(state, change)])
        } catch (error) {
          throw new DispatchError(error.message)
        }
        questionOptional = true
        // Only an open F<n> has a defect class; a ruled-fix U<n> has none.
        classes = inputs.role === 'fix' && state.open.some((id) => CLASS_FINDING.test(id))
      }
      // The re-review checks every instance of each class its round's fix stated.
      if (inputs.role === 're-review') {
        const fixName = dispatchName({ role: 'fix', task: inputs.task, group: inputs.group, round: inputs.round })
        fields.push(['Defect classes', roundClasses(readOr(attemptsFile(root, change)) ?? '', fixName).map(renderClass)])
      }
    }
    // The final review receives what the earlier reviews deferred.
    if (inputs.role === 'final-review') {
      const deferred = writeDeferred(root, change)
      const items = deferred.items.filter((i) => i.subject !== 'final')
      fields.push(['Deferred', items.length ? items.map(renderDeferred) : 'none'], ['Deferred file', deferred.file])
      // In review mode final-only no task review and no merge review ran: it reads every task.
      if (reviewModeOf(root, change) === 'final-only') {
        const final = finalOnlyFields(root, change, planText)
        fields.push(...final.fields)
        finalOnly = true
        unproved = final.unproved
      }
    }
    if (range) {
      fields.push(['Range', range])
      if (PACKAGE_ROLES.includes(inputs.role)) {
        const pkg = cutPackage(root, change, values.base, values.head, values.home)
        cut.package = { file: pkg.file, stray: pkg.stray }
        fields.push(['Review package', pkg.file])
      }
    }
    if (inputs.role === 'sweep') {
      let sweep
      try {
        sweep = sweepInputs(root, change, { reSweep: inputs.round })
      } catch (error) {
        throw new DispatchError(error.message)
      }
      tokens['<base>'] = sweep.base
      dispositions = sweep.secondQuestion
      fields.push(['Base', sweep.base], ['Range', sweep.range], ['Planning guide', join(root, GUIDE_FILE)])
      // A re-sweep reads the consolidation's diff and re-reports the open findings that still stand.
      if (inputs.round !== undefined) {
        const open = sweepState(root, change).open
        fields.push(['Open sweep findings', open.length ? open.map(renderSweepFinding) : 'none'])
      } else {
        fields.push([
          'Removed or renamed',
          sweep.removedOrRenamed.map((r) => `${r.op} ${r.from ? `${r.from} -> ${r.requirement ?? '(no TO)'}` : r.requirement} (${r.spec}): ${r.codeDisposition ?? 'no Code Disposition'}`)
        ])
      }
    }
    fields.push(['Reply role', plan.role], ['Reply file', plan.replyFile])
  } else {
    const verify = verifyDirOf(root, change)
    tokens['<verify>'] = `${verify}/`
    tokens['<id>'] = plan.section ?? ''
    const run = readOr(join(verify, 'run.json'))
    if (run === null) throw new DispatchError(`no ${join(verify, 'run.json')}: run verify.mjs run first`)
    const { base, head } = JSON.parse(run)
    fields.push(['Base', base], ['Range', base && head ? `${base}..${head}` : undefined], ['Run record', join(verify, 'run.json')])
    if (inputs.check === 'c4') {
      // One list with the checker of `untestable.where` (lib/verify-reply.mjs c4Scope); the checks
      // run with the developer (developer.txt) are recorded runs: what they exercised counts.
      fields.push(['Files in scope', c4Scope(root, change)])
      // The lists the reply answers entry by entry, from the script (lib/verify-reply.mjs).
      let listed
      try {
        listed = c4Inputs(root, change)
      } catch (error) {
        throw new DispatchError(error.message)
      }
      const where = (p) => (p.position === 'below' ? 'at or below' : 'above')
      fields.push(['Case', listed.case ?? 'no design and no delta specs'])
      fields.push(['Prose edits', listed.proseEdits.length ? listed.proseEdits.map((p) => `${p.capability} ${p.commit} (${where(p)} ## Requirements)`) : 'none'])
      fields.push(['Removed or renamed', listed.removals.length ? listed.removals.map((r) => `${r.op} ${r.requirement}${r.from ? ` (from ${r.from})` : ''} (${r.spec}): ${r.codeDisposition ?? 'no Code Disposition'}`) : 'none'])
    }
    if (inputs.check === 'c8') {
      if (!existsSync(candidatesFile(root, change))) skillCandidates(root, { change })
      fields.push(['Files in scope', [join(verify, 'c8-candidates.txt')]])
    }
    fields.push(['Reply schema', schemaPath(inputs.check)], ['Reply file', plan.replyFile])
  }
  const question = values['question-file'] === undefined ? undefined : readQuestion(values['question-file'])
  return renderPrompt({ plan, change, skeletons: skeletons(), fields, question, tokens, testFirst, dispositions, proof: Boolean(proof?.ran), classes, finalOnly, unproved, questionOptional })
}

// The errors of one reply under its role's checker and, for an apply role, the computed result
// of a valid one: { errors, result? }. `parts` is the parsed dispatch name.
function replyCheck(parts, text, ctx) {
  if (!Object.hasOwn(REPLY_ROLES, parts.role)) return { errors: replyErrors(parts, text, ctx) }
  const checked = checkReply(parts.role, text, () => replyContext(ctx.root, ctx.change, ctx.name, { main: ctx.main }))
  const result = checked.valid && checked.result !== undefined ? withRecords(parts, checked.result, ctx) : undefined
  return { errors: checked.errors, ...(result === undefined ? {} : { result }) }
}

// What the recorded result adds to the computed one from the change's own records: a task
// review's test-first proof (lib/loop.mjs withProofFinding); in review mode final-only, the kept
// proofs of the final review's test-first tasks (lib/loop.mjs withProofFindings), numbered after
// the final loop's ids of the current apply round; and the HEAD a sweep ran on, against which a
// later sweep's silence on a finding counts as a consolidation (lib/loop.mjs sweepState).
function withRecords(parts, result, { root, change }) {
  if (parts.role === 'review' && parts.task !== undefined) {
    const history = subjectHistory(readOr(attemptsFile(root, change)) ?? '', `T${parts.task}`)
    return withProofFinding(result, readTaskProof(root, change, parts.task), history)
  }
  if (parts.role === 'final-review' && reviewModeOf(root, change) === 'final-only') {
    const planText = readOr(join(root, CHANGES_DIR, change, 'plan.md')) ?? ''
    const proofs = finalTasks(root, change, planText).flatMap(({ n, proof }) => (proof ? [{ ...proof, task: n }] : []))
    const history = subjectHistory(readOr(attemptsFile(root, change)) ?? '', 'final', subjectSince(readRecords(root, change), 'final'))
    return withProofFindings(result, proofs, history)
  }
  if (parts.role === 'sweep') {
    try {
      return { ...result, head: gitIn(root)('rev-parse', 'HEAD') }
    } catch {
      return result
    }
  }
  return result
}

// The errors of one reply of a review-stage or archive role under its checker.
function replyErrors(parts, text, { root, change, file, main }) {
  const { role } = parts
  if (role === 'ai-review') return checkFindings(text).errors
  if (role === 'ai-fix') {
    const checked = checkFix(text)
    if (!checked.valid) return checked.errors
    return checked.reply.finding === parts.finding ? [] : [`$.finding: ${checked.reply.finding} is not ${parts.finding}, the finding this dispatch was sent to fix`]
  }
  if (role === 'spec-merge') {
    let conflicts
    try {
      conflicts = mergePreview(root, change).conflicts.filter((c) => c.capability === parts.capability)
    } catch (error) {
      throw new DispatchError(`cannot preview the spec merge: ${error.message}`)
    }
    if (conflicts.length === 0) throw new DispatchError(`${parts.capability} has no unresolved conflict in ${change}; there is nothing to resolve`)
    return checkSpecMergeReply(text, { capability: parts.capability, conflicts }).errors
  }
  if (role === 'ingest') {
    // The debt files archive's placement wrote changed for another reason (archive.mjs ingest).
    const exclude = readArchiveState(main, change).steps.placements.detail?.debtFiles ?? []
    try {
      return checkIngestFile(root, change, file, { exclude }).errors
    } catch (error) {
      throw new DispatchError(error.message)
    }
  }
  throw new DispatchError(`a ${role} reply has no checker here`)
}

// `transcripts` ({ env, runtime, projectsDir }) is where a reply in prose is read from
// (lib/attempts.mjs missingReply).
function recordReplyOf(values, { root, change, main, transcripts }) {
  const { name, file } = values
  const parts = parseName(name)
  if (!parts) throw new DispatchError(`"${name}" is not a dispatch name in the fixed form`)
  if (values.resume !== undefined && !['yes', 'no'].includes(values.resume)) throw new UsageError('--resume is yes or no')
  if (parts.role === 'verify') return recordVerifyReply(root, change, { name, file, resume: values.resume !== 'no', transcripts })
  const path = resolve(root, file)
  // The review stage and an apply round's restarted roles count only their current run's events
  // (lib/attempts.mjs runSince).
  const since = runSince(root, change, parts.role)
  // A stopped dispatch's reply is not checked: recordReply refuses it.
  const stopped = standingOf(root, change, name, { since }).next === 'stop'
  const text = stopped ? null : readOr(path)
  const { errors, result, prose } = stopped
    ? { errors: [] }
    : text === null
      ? missingReply(path, { name, repoPath: root, ...transcripts })
      : replyCheck(parts, text, { root, change, name, file: path, main })
  const recorded = recordReply(root, change, { name, file: path, errors, result, prose, resume: values.resume !== 'no', since })
  // The deferred list follows every accepted review and re-review.
  if (recorded.valid && LOOP_ROLES.includes(parts.role)) writeDeferred(root, change)
  // An accepted sweep's dispositions become debt records in the same call (lib/sweep.mjs).
  const debt = recorded.valid && parts.role === 'sweep' && result?.dispositions ? recordDispositions(root, change, result.dispositions) : undefined
  // An accepted re-sweep closes its consolidation round in the ledger.
  const reSweep = recorded.valid && parts.role === 'sweep' && parts.round !== undefined ? recordReSweep(root, change, parts.round) : undefined
  return { ...recorded, ...(result === undefined ? {} : { result }), ...(debt === undefined ? {} : { debt }), ...(reSweep === undefined ? {} : { reSweep }) }
}

function existsArchived(root, change) {
  try {
    return Boolean(findChangeDir(root, change))
  } catch {
    return false
  }
}

function readQuestion(file) {
  try {
    return readFileSync(file, 'utf8')
  } catch (e) {
    throw new UsageError(`cannot read --question-file ${file}: ${e.message}`)
  }
}

// The plan as printed: Claude Code names the agent; Codex gets the level's effort and preamble.
// Both get the level's `model` when the settings' `levelModels` map it.
function forRuntime(plan, runtime, levelModels) {
  if (plan.agent === undefined) return plan
  const { agent, ...rest } = plan
  const level = agent.replace(/^adf:/, '')
  const fields = dispatchAgent(level, runtime, levelModels)
  return runtime === 'codex' ? { ...rest, level, ...fields } : { ...plan, ...fields }
}

// A dispatch the change's review mode skips is refused before anything is recorded.
function refuseSkipped(root, change, name) {
  const refusal = modeRefusal(reviewModeOf(root, change), name)
  if (refusal) throw new DispatchError(refusal)
}

export function run(argv, { cwd = process.cwd(), main, env = process.env, runtime = detectRuntime({ env, scriptPath: PLUGIN_ROOT }), projectsDir } = {}) {
  const { values, rest } = parse(argv)
  const [command, ...extra] = rest
  if (extra.length > 0 || !['plan', 'prompt', 'attempt', 'reset', 'round', 'reply'].includes(command) || !values.change) throw new UsageError(USAGE)
  const root = resolve(cwd, values.root ?? '.')
  const change = values.change
  // The ingest runs on the archived change; every other dispatch on an active one.
  const archived = values.role === 'ingest' || values.name === 'ingest'
  if (!/^[a-z0-9][a-z0-9-]*$/.test(change) || !(existsSync(join(root, CHANGES_DIR, change)) || (archived && existsArchived(root, change)))) {
    throw new DispatchError(`no change "${change}" in ${join(root, CHANGES_DIR)}`)
  }

  if (command === 'attempt') {
    if (!values.name || Object.keys(values).some((k) => !['change', 'name', 'root'].includes(k))) throw new UsageError(USAGE)
    refuseSkipped(root, change, values.name)
    return { ok: true, ...recordDispatch(root, change, values.name) }
  }

  if (command === 'reset') {
    if (!values.name || !values.reason || Object.keys(values).some((k) => !['change', 'name', 'reason', 'yes', 'root'].includes(k))) throw new UsageError(USAGE)
    return resetAttempts(root, change, values.name, { reason: values.reason, yes: values.yes ?? null })
  }

  if (command === 'reply') {
    if (!values.name || !values.file || Object.keys(values).some((k) => !['change', 'name', 'file', 'resume', 'root'].includes(k))) throw new UsageError(USAGE)
    refuseSkipped(root, change, values.name)
    return { name: values.name, ...recordReplyOf(values, { root, change, main: main ?? mainCheckout(root), transcripts: { env, runtime, projectsDir } }) }
  }

  if (command === 'round') {
    if (Object.keys(values).some((k) => !['change', 'task', 'group', 'root'].includes(k))) throw new UsageError(USAGE)
    // The final review's loop counts from the current apply round (lib/attempts.mjs runSince).
    const final = values.task === undefined && values.group === undefined
    if (!final && reviewModeOf(root, change) === 'final-only') {
      throw new DispatchError('review mode final-only has no task loop and no group loop: run dispatch.mjs round with neither --task nor --group, after the final review')
    }
    return { ok: true, ...roundOf(readOr(attemptsFile(root, change)) ?? '', { task: number(values.task), group: values.group, since: final ? runSince(root, change, 'final-review') : null }) }
  }

  if (!values.role) throw new UsageError(USAGE)
  if (values.name) throw new UsageError('--name belongs to attempt, reset and reply')
  if (values.reason || values.yes) throw new UsageError('--reason and --yes belong to reset')
  if (values.file || values.resume) throw new UsageError('--file and --resume belong to reply')
  if (command === 'plan' && (values['question-file'] || values.base || values.head || values.home)) throw new UsageError('--question-file, --base, --head and --home belong to prompt')
  const inputs = {
    change,
    role: values.role,
    task: number(values.task),
    group: values.group,
    subject: values.subject,
    round: number(values.round),
    topic: values.topic,
    check: values.check,
    slice: number(values.slice),
    finding: values.finding,
    capability: values.capability,
    pass: number(values.pass)
  }
  const planText = readOr(join(root, CHANGES_DIR, change, 'plan.md'))
  const checkout = main ?? mainCheckout(root)
  const plan = planDispatch(inputs, { root, main: checkout, planText, exists: existsSync, frozen: frozenOf(root, change), reviewMode: reviewModeOf(root, change) })
  const shown = forRuntime(plan, runtime, getSetting(root, 'levelModels'))
  if (command === 'plan') return { ok: true, ...shown }
  const cut = {}
  const body = promptFor(inputs, plan, values, root, planText, checkout, cut)
  const prompt = shown.preamble === undefined ? body : `${shown.preamble}\n\n${body}`
  if (inputs.role !== 're-review' || !values.base) return { ok: true, ...shown, prompt, ...cut }
  let found
  try {
    found = unplannedIn(root, change, planText, { range: `${values.base}..${values.head}`, owner: inputs.task })
  } catch (error) {
    throw new DispatchError(`cannot read the fix's range ${values.base}..${values.head}: ${error.message}`)
  }
  return { ok: true, ...shown, prompt, ...cut, unplanned: found.files.map(({ file, verb, owner }) => ({ file, verb, owner })) }
}

if (isMain(import.meta.url)) {
  try {
    const out = run(process.argv.slice(2))
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
    if (out.ok === false) process.exitCode = 1
  } catch (error) {
    const usage = error instanceof UsageError
    process.stdout.write(`${JSON.stringify({ ok: false, error: error.message, ...(usage ? { usage: USAGE } : {}) })}\n`)
    process.exitCode = usage ? 2 : 1
  }
}
