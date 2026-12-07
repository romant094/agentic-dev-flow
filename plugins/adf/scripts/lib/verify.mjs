// The mechanical checks of verify, and the verdict over every section of the record.
//
// `runChecks` runs each check against the change worktree, writes its raw output to
// `<root>/.superpowers/sdd/<change>/verify/<id>.txt` and returns one result per check:
// { id, title, verdict: pass | warn | fail | not-run, summary, output } with `output` relative
// to the root. The checks the `verify-check` hook's providers return follow the core's, one
// section each (`extensionChecks`). The list is kept in `verify/run.json`. Judgement checks are agent dispatches
// whose JSON replies `dispatch.mjs reply` checks and turns into a section of the same shape,
// `verify/<id>.json` (lib/verify-reply.mjs); `computeVerdict` reads both, applies the developer's
// rulings from the ledger, and computes the verdict line.
//
// Every git call runs at the root: from a subdirectory a scan silently narrows.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { attemptsFile, parseEvents, readLog } from './attempts.mjs'
import { changeDir, globToRegExp, META_FILE, parseTasks, readChangeMeta, skippedArtifacts } from './changes.mjs'
import { parseName } from './dispatch.mjs'
import { baseCheckPath, listGroups } from './groups.mjs'
import { commitPaths } from './commit.mjs'
import { appendRecord, appendScripted, docEditsOf, readRecords, sessionOf, skillEditShas } from './ledger.mjs'
import { baseRef, EXTENSIONS } from './plan-symbols.mjs'
import { readRegistry } from './registry.mjs'
import { onlyOutsideReview } from './review-state.mjs'
import { c4Lines, c8Lines, fence as fenceText } from './reply-render.mjs'
import { callHook, CORE, hookProviders, knowledgePaths } from './roles.mjs'
import { scopeNaming } from './scope.mjs'
import { checkSpecsBase, extractRequirementsSection, MESSAGES, parseDeltaSpec, validateProject } from './specs.mjs'
import { countsOf, lastCounted, NO_COUNT_LINE, readTestRecord, SET_MESSAGE } from './suite.mjs'
import { defaultHome } from './runtime.mjs'
import { gitIn } from './workspace.mjs'
import { CHANGES_DIR, COMMIT_SCOPE, ROOT, SETTINGS_FILE, SPECS_DIR } from './layout.mjs'
import { isSetMessage } from './settings.mjs'

export const CHECKS = {
  validation: 'Structural validation',
  tasks: 'Task completion',
  deltas: 'Delta spec sync state',
  'specs-base': 'Spec base snapshot',
  tree: 'Implementation signal',
  'test-record': 'Apply test record',
  worktrees: 'No leftover worktrees',
  'out-of-plan': 'Out-of-plan commits'
}
// A ruling never turns these into warnings: uncommitted work is outside every range a later
// stage reads, and a leftover worktree is an apply that stopped.
export const UNACCEPTABLE = ['tree', 'worktrees']
// An agent's section may replace only the test record's result: the re-run of a stale record.
export const REPLACEABLE = ['test-record']
export const VERDICTS = ['pass', 'warn', 'fail', 'not-run']
export const RECORD_FILE = '.apply-test-record.md'
// The `**Commit:**` field of the apply test record, on a line of its own.
export const RECORD_COMMIT = /^\*\*Commit:\*\*[ \t]*`?([0-9a-f]{7,40})`?[ \t]*$/m
// Judgement sections every verify writes; a verdict without one of them is refused.
export const REQUIRED_SECTIONS = ['c4', 'c8']
export const DEVELOPER_ID = 'developer'
export const SKILLS_DIR = '.claude/skills/'
// The c8 candidates as the c8 reply is checked against them, the CONFIRMED patches joined, and
// the doc-drift patches of the c4 reply joined: files of <verify> that are no section.
export const C8_CANDIDATES = 'c8-candidates.json'
export const C8_DIFF = 'c8.diff'
export const C4_DIFF = 'c4.diff'
const NOT_SECTIONS = ['run.json', C8_CANDIDATES]

export const verifyDir = (root, change) => join(root, '.superpowers', 'sdd', change, 'verify')
const relOutput = (change, file) => `.superpowers/sdd/${change}/verify/${file}`
const changePrefix = (change) => `${CHANGES_DIR}/${change}/`

function attempt(fn) {
  try {
    return fn()
  } catch {
    return null
  }
}

// `git log --name-only` over a range: [{ sha, files }]. Renames are split into a deletion and
// an addition, so both paths are accounted for.
function commitsIn(git, range) {
  const text = git('log', '--no-renames', '--name-only', '--format=%x1e%H%x1f%s', range)
  return text
    .split('\x1e')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [head, ...files] = chunk.split('\n').map((l) => l.trim())
      const [sha, subject = ''] = head.split('\x1f')
      return { sha, subject, files: files.filter(Boolean) }
    })
}

function readMeta(root, change) {
  return readChangeMeta(root, changeDir(root, change))
}

// The reason a change skipped its specs (`changes.mjs skip specs --reason`), '' with none given;
// null when it did not skip them.
function specsSkipped(root, change) {
  const skipped = skippedArtifacts(readMeta(root, change))
  return skipped.has('specs') ? (skipped.get('specs') ?? '') : null
}
const skippedSpecs = (reason) => `specs skipped${reason ? ` (${reason})` : ''}`

export function resolveBase(root, change, git) {
  const meta = readMeta(root, change)
  if (!meta) return { error: `cannot read ${changePrefix(change)}${META_FILE}` }
  try {
    return { ref: baseRef(meta, (name) => attempt(() => git('rev-parse', '--verify', '--quiet', name)) !== null) }
  } catch (error) {
    return { error: error.message }
  }
}

// ---------------------------------------------------------------- checks

function checkValidation(root, change) {
  let own
  try {
    own = validateProject(root, { change, strict: true })
  } catch (error) {
    return { verdict: 'fail', summary: error.message, text: error.message }
  }
  const item = own.items[0]
  const lines = [`change ${change}, strict: ${item.valid ? 'valid' : 'invalid'}`]
  for (const issue of item.issues) lines.push(`  ${issue.level} ${issue.path}: ${issue.message}`)
  // The corpus run is advisory: an inherited invalid item is not this change's failure.
  const corpus = attempt(() => validateProject(root, { strict: true }))
  const others = (corpus?.items ?? []).filter((i) => !(i.type === 'change' && i.id === change) && !i.valid)
  lines.push('', `advisory, the rest of the corpus (strict): ${others.length === 0 ? 'every item valid' : `${others.length} invalid`}`)
  for (const other of others) {
    lines.push(`  ${other.type} ${other.id}`)
    for (const issue of other.issues) lines.push(`    ${issue.level} ${issue.path}: ${issue.message}`)
  }
  const errors = item.issues.length
  // A change that skipped its specs has no delta; that alone is no failure.
  const skip = specsSkipped(root, change)
  if (skip !== null && !item.valid && item.issues.every((i) => i.message.startsWith(MESSAGES.CHANGE_NO_DELTAS))) {
    return { verdict: 'pass', summary: `N/A: ${skippedSpecs(skip)}`, text: lines.join('\n') }
  }
  return item.valid
    ? { verdict: 'pass', summary: `${change} validates strictly`, text: lines.join('\n') }
    : { verdict: 'fail', summary: `${change} has ${errors} validation issue${errors === 1 ? '' : 's'}`, text: lines.join('\n') }
}

// The change's scope is mapped onto its tasks by the one rule of lib/scope.mjs scopeNaming, which
// the tasks gate applied at propose.
function scopeKeys(root, change, tasks) {
  const { lines, unnamed } = scopeNaming(root, change, tasks)
  return { lines, unnamed: unnamed.map((u) => u.key) }
}

function checkTasks(root, change, tracks) {
  const path = join(changeDir(root, change), tracks)
  if (!existsSync(path)) return { verdict: 'fail', summary: `${change} has no ${tracks}`, text: `${path} is missing` }
  const tasks = parseTasks(readFileSync(path, 'utf8'))
  const open = tasks.filter((t) => !t.done)
  const keys = scopeKeys(root, change, tasks)
  const text = [`${tasks.length - open.length} of ${tasks.length} ticked`, ...open.map((t) => `open: ${t.description}`), ...keys.lines].join('\n')
  const unnamed = keys.unnamed.length ? `; ${keys.unnamed.length} scope key(s) no task names: ${keys.unnamed.join(', ')}` : ''
  if (tasks.length === 0) return { verdict: 'fail', summary: `${tracks} lists no tasks${unnamed}`, text }
  if (open.length > 0) return { verdict: 'fail', summary: `${open.length} of ${tasks.length} tasks open${unnamed}`, text, open: open.map((t) => t.description) }
  if (unnamed) return { verdict: 'fail', summary: `all ${tasks.length} tasks ticked${unnamed}`, text, unnamed: keys.unnamed }
  return { verdict: 'pass', summary: `all ${tasks.length} tasks ticked`, text }
}

const sameBlock = (a, b) => a.split('\n').map((l) => l.trimEnd()).join('\n').trim() === b.split('\n').map((l) => l.trimEnd()).join('\n').trim()

// One capability's delta against its main spec: synced, needs sync, or conflict (a delta
// archive could not apply: it modifies, removes or renames a requirement the main spec lacks,
// or adds one the main spec already holds with other text).
export function deltaState(deltaText, mainText) {
  const delta = parseDeltaSpec(deltaText)
  const main = new Map(
    (mainText === null ? [] : extractRequirementsSection(mainText).bodyBlocks).map((b) => [b.name, b.raw])
  )
  const pending = []
  const conflicts = []
  const renamedTo = new Set()
  for (const { from, to } of delta.renamed) {
    if (main.has(to) && !main.has(from)) continue
    if (main.has(from) && !main.has(to)) {
      pending.push(`RENAMED ${from} -> ${to}`)
      renamedTo.add(to)
    } else conflicts.push(`RENAMED ${from} -> ${to}: the main spec holds ${main.has(from) ? 'both names' : 'neither name'}`)
  }
  for (const block of delta.added) {
    if (!main.has(block.name)) pending.push(`ADDED ${block.name}`)
    else if (!sameBlock(main.get(block.name), block.raw)) conflicts.push(`ADDED ${block.name}: the main spec already holds it with other text`)
  }
  for (const block of delta.modified) {
    if (main.has(block.name)) {
      if (!sameBlock(main.get(block.name), block.raw)) pending.push(`MODIFIED ${block.name}`)
    } else if (renamedTo.has(block.name)) pending.push(`MODIFIED ${block.name}`)
    else conflicts.push(`MODIFIED ${block.name}: not in the main spec`)
  }
  for (const name of delta.removed) if (main.has(name)) pending.push(`REMOVED ${name}`)
  const state = conflicts.length > 0 ? 'conflict' : pending.length > 0 ? 'needs sync' : 'synced'
  return { state, pending, conflicts }
}

function checkDeltas(root, change) {
  const specsDir = join(changeDir(root, change), 'specs')
  const capabilities = existsSync(specsDir)
    ? readdirSync(specsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && existsSync(join(specsDir, e.name, 'spec.md')))
        .map((e) => e.name)
        .sort()
    : []
  // A change that skipped its specs modifies no requirement, so it has no delta spec.
  const skip = specsSkipped(root, change)
  if (skip !== null) {
    if (capabilities.length === 0) return { verdict: 'pass', summary: `N/A: ${skippedSpecs(skip)}`, text: 'no delta specs' }
    return {
      verdict: 'fail',
      summary: `${skippedSpecs(skip)}, yet the change has delta specs: ${capabilities.join(', ')}`,
      text: `${skippedSpecs(skip)}: a change that skips specs modifies no requirement. Delete the delta specs, or keep them and remove "specs" from "skipped" in ${changePrefix(change)}${META_FILE}.`
    }
  }
  if (capabilities.length === 0) return { verdict: 'pass', summary: 'N/A: the change has no delta specs', text: 'no delta specs' }
  const lines = []
  const byState = { synced: [], 'needs sync': [], conflict: [] }
  for (const name of capabilities) {
    const mainPath = join(root, SPECS_DIR, name, 'spec.md')
    const mainText = existsSync(mainPath) ? readFileSync(mainPath, 'utf8') : null
    const result = deltaState(readFileSync(join(specsDir, name, 'spec.md'), 'utf8'), mainText)
    byState[result.state].push(name)
    lines.push(`${name}: ${result.state}${mainText === null ? ' (no main spec yet)' : ''}`)
    for (const item of [...result.conflicts, ...result.pending]) lines.push(`  ${item}`)
  }
  const text = lines.join('\n')
  if (byState.conflict.length > 0) return { verdict: 'fail', summary: `cannot be merged at archive: ${byState.conflict.join(', ')}`, text }
  if (byState['needs sync'].length > 0) return { verdict: 'pass', summary: `needs sync, expected before archive: ${byState['needs sync'].join(', ')}`, text }
  return { verdict: 'pass', summary: `already synced: ${byState.synced.join(', ')}`, text }
}

// specs-base.json against the delta specs (`specs.mjs base --check`): archive's three-way check
// reads each touched requirement's base from it, so a missing or stale entry fails; with no file
// at all the merge falls back to the merge base, and the check warns as archive.mjs check does.
function checkSpecsBaseSnapshot(root, change) {
  const result = checkSpecsBase(root, change)
  const named = (list) => list.map((m) => `${m.capability}: ${m.requirement}`)
  const text = [
    `${result.file}: ${result.exists ? 'present' : 'absent'}; ${result.touched} requirement(s) modified, removed or renamed`,
    ...named(result.missing).map((m) => `missing: ${m}`),
    ...named(result.stale).map((m) => `stale: ${m}`)
  ].join('\n')
  if (result.warning) return { verdict: 'warn', summary: result.warning, text }
  if (!result.ok) return { verdict: 'fail', summary: result.refusal, text }
  if (result.touched === 0) return { verdict: 'pass', summary: 'N/A: no MODIFIED, REMOVED or RENAMED requirement', text }
  return { verdict: 'pass', summary: `every base current for ${result.touched} requirement(s)`, text }
}

function checkTree(git, base) {
  const status = git('status', '--porcelain', '--untracked-files=all')
  const lines = [`git status --porcelain:`, status || '(clean)']
  const problems = []
  if (status) problems.push(`${status.split('\n').length} uncommitted path(s)`)
  if (base.error) {
    lines.push('', `range: ${base.error}`)
    problems.push('no base ref for the range')
  } else {
    const log = git('log', '--oneline', `${base.ref}..HEAD`)
    lines.push('', `range ${base.ref}..HEAD:`, log || '(empty)')
    if (!log) problems.push(`the range ${base.ref}..HEAD is empty`)
  }
  const text = lines.join('\n')
  if (problems.length > 0) return { verdict: 'fail', summary: problems.join('; '), text }
  return { verdict: 'pass', summary: `clean; ${git('rev-list', '--count', `${base.ref}..HEAD`)} commit(s) in ${base.ref}..HEAD`, text }
}

// Numbers a test summary states as counts: "15 passed", "17 tests", "3/3 suites",
// "pass 15", "PASS (15)", "# tests 4".
const COUNT_WORDS = 'tests?|specs?|pass(?:ed|es|ing)?|fail(?:ed|s|ing|ures?)?|suites?|files?|cases?|ok'
export function countsIn(text) {
  const counts = []
  const after = new RegExp(`(\\d+)(?:\\s*/\\s*\\d+)?\\s+(?:${COUNT_WORDS})\\b`, 'gi')
  const before = new RegExp(`\\b(?:${COUNT_WORDS})\\s*[:=(]?\\s*(\\d+)`, 'gi')
  for (const m of String(text ?? '').matchAll(after)) counts.push(Number(m[1]))
  for (const m of String(text ?? '').matchAll(before)) counts.push(Number(m[1]))
  return counts
}

// The accepted impl and fix replies (their `valid` events in attempts.jsonl, lib/attempts.mjs)
// with a covering test-run record (lib/suite.mjs runCovering) that cannot be read, with no run
// that printed a count line, or whose last run that printed one (lib/suite.mjs lastCounted)
// counts more tests than the apply record; a done reply that names no run at all. A run with no
// count line after a counted one, such as a type check, changes nothing. One task's tests are a
// part of the whole suite, so a larger total means the record missed a suite.
// The record's total is the runner summary countsOf reads in it, else its largest count.
export function reconcileCounts(root, change, recordText) {
  const events = parseEvents(readLog(attemptsFile(root, change))).filter(
    (e) => e.event === 'valid' && ['impl', 'fix'].includes(parseName(e.name)?.role) && e.result?.tests
  )
  const recordTotal = recordText === null ? null : countsOf(recordText)?.total ?? Math.max(0, ...countsIn(recordText))
  const warnings = []
  for (const { name, result } of events) {
    const runs = result.tests.runs ?? []
    if (runs.length === 0) {
      if (/^DONE/.test(result.status ?? '')) warnings.push(`${name}: the reply names no covering test run`)
      continue
    }
    let records
    try {
      records = runs.map((run) => ({ file: run.file, counts: readTestRecord(resolve(root, run.file)).counts }))
    } catch (error) {
      warnings.push(`${name}: ${error.message}`)
      continue
    }
    const counted = lastCounted(records)
    if (counted === null) warnings.push(`${name}: ${NO_COUNT_LINE}`)
    else if (recordTotal !== null && counted.counts.total > recordTotal) {
      warnings.push(`${name}: the covering run ${counted.file} counts ${counted.counts.total} tests, more than the apply record (${recordTotal})`)
    }
  }
  return { replies: events.length, warnings }
}

function checkTestRecord(root, change, git) {
  const path = join(changeDir(root, change), RECORD_FILE)
  const recordText = existsSync(path) ? readFileSync(path, 'utf8') : null
  const counts = reconcileCounts(root, change, recordText)
  const countLines = [`test counts: ${counts.replies} impl/fix repl${counts.replies === 1 ? 'y' : 'ies'} read`, ...counts.warnings.map((w) => `  warning: ${w}`)]
  const done = (verdict, summary, lines) => ({ verdict, summary, text: [...lines, '', ...countLines].join('\n'), countWarnings: counts.warnings })
  if (recordText === null) return done('fail', 'no apply test record: run the suite', [`${changePrefix(change)}${RECORD_FILE} is missing`])
  // An environment-broken run measured nothing: not run, never green, until the developer rules.
  if (/^\*\*Result:\*\* environment-broken[ \t]*$/m.test(recordText)) {
    return done('not-run', 'the whole suite was not measured: the apply test record says the environment is broken', ['**Result:** environment-broken'])
  }
  // Only the record's own field counts: a "commit <hex>" inside quoted runner output is not it.
  const m = RECORD_COMMIT.exec(recordText)
  if (!m) return done('fail', 'the apply test record names no commit: run the suite', ['no `**Commit:** <sha>` line in the record'])
  const sha = attempt(() => git('rev-parse', '--verify', '--quiet', `${m[1]}^{commit}`))
  if (!sha || attempt(() => git('merge-base', '--is-ancestor', sha, 'HEAD')) === null) {
    return done('fail', `the recorded commit ${m[1]} is not in this branch: run the suite`, [`record commit: ${m[1]}`])
  }
  const prefix = changePrefix(change)
  const after = commitsIn(git, `${sha}..HEAD`)
  const stale = after
    .map((c) => ({ ...c, outside: c.files.filter((f) => !f.startsWith(prefix)) }))
    .filter((c) => c.outside.length > 0)
  const lines = [`record commit: ${sha}`, `commits since: ${after.length}, outside ${prefix}: ${stale.length}`]
  for (const c of stale) lines.push(`  ${c.sha}`, ...c.outside.map((f) => `    ${f}`))
  if (stale.length > 0) return done('fail', 'stale: re-run the suite', lines)
  if (counts.warnings.length > 0) return done('warn', `the record is current; ${counts.warnings.length} test count warning(s)`, lines)
  return done('pass', `the record is current at ${sha.slice(0, 7)}`, lines)
}

function checkWorktrees(root, change, git) {
  const groups = listGroups(root, change)
  const baseCheck = baseCheckPath(root, change)
  const listing = attempt(() => git('worktree', 'list', '--porcelain')) ?? ''
  const leftovers = [...groups.map((g) => g.root), ...(listing.split('\n').includes(`worktree ${baseCheck}`) ? [baseCheck] : [])]
  const text = [`git worktree list --porcelain:`, listing, '', `leftover worktrees of ${change}: ${leftovers.length === 0 ? 'none' : ''}`, ...leftovers.map((p) => `  ${p}`)].join('\n')
  if (leftovers.length > 0) return { verdict: 'fail', summary: `${leftovers.length} leftover worktree(s): ${leftovers.join(', ')}`, text }
  return { verdict: 'pass', summary: 'no group or base-check worktree of this change', text }
}

const stripDot = (p) => p.replace(/^\.\//, '')

// Every path a plan's `**Files:**` blocks name, for the out-of-plan check. plan-symbols reads a
// bullet's path list only up to the first prose, which suits its existence check; here every
// backticked path-like token of the bullet counts: "`a.ts` (note), `b.ts`" names both, and so do
// a Move's two ends or any other verb's. A `:12-30` suffix is dropped. A bare file name is a
// sibling of the bullet's first path, and may also be the file at the repository root. A
// bullet or line naming no backticked path is unparsed, unless it is a no-op (`<Verb>: none`,
// `Revert: commits …`). The token right after the bullet's verb is a path whatever its shape
// (`Dockerfile`, `.env.example`), and so is any dotfile name.
const PATH_TOKEN = new RegExp(`^[^\\s()\`]+$`)
const PATH_EXT = new RegExp(`\\.(?:${EXTENSIONS})$`)
const isPlanPath = (t) => PATH_TOKEN.test(t) && (t.includes('/') || PATH_EXT.test(t) || /^\.[\w.-]+$/.test(t))

function filesBlock(lines, from) {
  const out = []
  for (let i = from; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*<!--.*-->\s*$/.test(line) || !line.trim()) continue
    if (/^(?:\*\*|#|---|- \[[ xX]\])/.test(line)) break
    if (/^\s+\S/.test(line) && out.length && out.at(-1).bullet) out.at(-1).text += `\n${line.trim()}`
    else out.push({ text: line.trim(), bullet: /^-\s/.test(line) })
  }
  return out
}

export function plannedPaths(planText) {
  const lines = planText.split('\n')
  const starts = []
  lines.forEach((line, i) => {
    const m = /^###\s+Task\s+(\d+)\b/.exec(line)
    if (m) starts.push({ number: Number(m[1]), i })
  })
  const paths = []
  const unparsed = []
  starts.forEach(({ number, i }, k) => {
    const body = lines.slice(i + 1, k + 1 < starts.length ? starts[k + 1].i : lines.length)
    const at = body.findIndex((l) => /^\*\*Files:\*\*/.test(l))
    if (at < 0) return
    for (const { text } of filesBlock(body, at + 1)) {
      const lead = /^-\s+\w+:\s*`/.test(text) ? 0 : -1
      const tokens = [...text.matchAll(/`([^`]+)`/g)]
        .map((m) => stripDot(m[1].replace(/:\d+(?:-\d+)?$/, '')))
        .filter((t, k) => isPlanPath(t) || (k === lead && PATH_TOKEN.test(t)))
      if (tokens.length === 0) {
        if (!/^-\s+\w+:\s*none\.?\s*$/i.test(text) && !/^-\s+Revert:\s*commits?\b/i.test(text)) unparsed.push({ task: number, line: text.split('\n')[0] })
        continue
      }
      const first = tokens.find((t) => t.includes('/'))
      const dir = first ? first.slice(0, first.lastIndexOf('/') + 1) : ''
      for (const t of tokens) {
        if (t.includes('/') || !dir) paths.push(t)
        else paths.push(dir + t, t)
      }
    }
  })
  return { tasks: starts.length, paths: [...new Set(paths)], unparsed }
}

// A planned path segment holding a placeholder (`<timestamp>`, `YYYYMMDDHHMMSS`) matches any
// run of characters within that segment; a glob is a glob; a directory covers what is under it.
const PLACEHOLDER = /<[^<>/]+>|(?<![A-Za-z0-9])(?:YYYY|YY|MM|DD|HH|mm|SS|ss){2,}(?![A-Za-z])/g
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
export function pathMatcher(entry) {
  if (/[*?]/.test(entry)) return (file) => globToRegExp(entry).test(file)
  if (PLACEHOLDER.test(entry)) {
    PLACEHOLDER.lastIndex = 0
    const dir = entry.endsWith('/')
    const source = entry.split(PLACEHOLDER).map(escapeRe).join('[^/]+')
    const re = new RegExp(`^${source}${dir ? '' : '(?:/|$)'}`)
    return (file) => re.test(file)
  }
  const dir = entry.endsWith('/') ? entry : `${entry}/`
  return (file) => file === entry || file.startsWith(dir)
}

// The knowledge provider's declared paths (lib/roles.mjs knowledgePaths) are allowed like the
// registry's outsidePlan globs: an ingest writes the knowledge base, which no plan names. A
// doc-edit commit (`verify.mjs doc-edit`; `docEdits`, the ledger's records) is exempt for the
// files its record lists, and only those: the c4 patches it applied. No "Added during apply" line
// is written for them: the record and the record's c4 section name the edit.
function checkOutOfPlan(root, change, git, base, skillEdits, knowledge, docEdits = []) {
  if (base.error) return { verdict: 'not-run', summary: `no commit range: ${base.error}`, text: base.error }
  const planPath = join(changeDir(root, change), 'plan.md')
  if (!existsSync(planPath)) return { verdict: 'fail', summary: `${change} has no plan.md`, text: `${planPath} is missing` }
  const planned = plannedPaths(readFileSync(planPath, 'utf8'))
  const entries = planned.paths
  const matchers = entries.map(pathMatcher)
  const allowed = (readRegistry(root)?.outsidePlan ?? []).map((g) => globToRegExp(g))
  const known = knowledge.paths.map((g) => globToRegExp(g))
  const prefix = changePrefix(change)
  const exempt = skillEdits.map(({ sha, from }) => {
    const full = attempt(() => git('rev-parse', '--verify', '--quiet', `${sha}^{commit}`))
    if (!full) throw Object.assign(new Error(from === 'ledger' ? `the ledger's skill-edit ${sha} is not a commit` : `--skill-edit ${sha} is not a commit`), { skillEdit: true })
    return full
  })
  // The files of each doc-edit commit, by its full sha; a record whose sha is no commit (a rewritten
  // history) exempts nothing, and the output names it.
  const docFiles = new Map()
  const noCommit = []
  for (const { sha, files } of docEdits) {
    const full = attempt(() => git('rev-parse', '--verify', '--quiet', `${sha}^{commit}`))
    if (full) docFiles.set(full, new Set([...(docFiles.get(full) ?? []), ...files]))
    else noCommit.push(sha)
  }
  const findings = []
  for (const { sha, subject, files } of commitsIn(git, `${base.ref}..HEAD`)) {
    const skillEdit = exempt.includes(sha)
    // The flow's own write of the settings: `suite.mjs set --commit` during apply, or
    // `settings.mjs set --commit`.
    const guideSet = subject === SET_MESSAGE || isSetMessage(subject)
    for (const file of files) {
      if (file.startsWith(prefix)) continue
      if (guideSet && file === SETTINGS_FILE) continue
      if (skillEdit && file.startsWith('.claude/skills/')) continue
      if (docFiles.get(sha)?.has(file)) continue
      if (allowed.some((re) => re.test(file))) continue
      if (known.some((re) => re.test(file))) continue
      if (matchers.some((covers) => covers(file))) continue
      findings.push({ sha, file, why: skillEdit ? 'an approved skill edit touched a file outside .claude/skills/' : 'no task names it' })
    }
  }
  const { unparsed } = planned
  const lines = [
    `range ${base.ref}..HEAD; plan tasks: ${planned.tasks}; plan paths: ${entries.length}; outsidePlan globs: ${allowed.length}; skill-edit commits: ${exempt.length}; doc-edit commits: ${docFiles.size}`,
    ...(noCommit.length ? [`doc-edit records whose sha is no commit, which exempt nothing: ${noCommit.join(', ')}`] : []),
    `knowledge paths: ${knowledge.state === 'done' ? knowledge.paths.join(', ') || 'none' : `none (knowledge role ${knowledge.state})`}${knowledge.error ? `; ${knowledge.error}` : ''}`,
    `out of plan: ${findings.length === 0 ? 'none' : ''}`,
    ...findings.map((f) => `  ${f.sha} ${f.file} (${f.why})`),
    `unparsed Files bullets: ${unparsed.length === 0 ? 'none' : ''}`,
    ...unparsed.map((u) => `  Task ${u.task}: ${u.line}`)
  ]
  const text = lines.join('\n')
  if (findings.length > 0) {
    const files = [...new Set(findings.map((f) => f.file))]
    return { verdict: 'fail', summary: `${files.length} file(s) outside every task: ${files.join(', ')}`, text, findings }
  }
  if (unparsed.length > 0) return { verdict: 'warn', summary: `every file is in the plan; unparsed Files bullets: ${unparsed.map((u) => `Task ${u.task}: ${u.line}`).join('; ')}`, text }
  return { verdict: 'pass', summary: 'every file the range touched is named by a task, the change directory, outsidePlan or the knowledge paths', text }
}

// ---------------------------------------------------------------- extension checks

// The `verify-check` hook's checks, one section each with the id `ext:<plugin>:<id>`, rulable
// like the core's checks. The hook gets the range: { change, base: { ref, commit }, head, files },
// `files` the paths base...HEAD changed. What keeps a provider's checks from standing is a
// section of its own, `ext:<plugin>:verify-check`: `not-run` when it refused, was degraded, was
// not called after another's refusal, returned a malformed check or got no range; `warn` when
// its registry entry is absent here, since its checks did not run.
export const EXT_HOOK = 'verify-check'
export const extId = (plugin, id) => `ext:${plugin}:${id}`
const EXT_NAME = /^[a-z][a-z0-9-]*$/
const extFile = (id) => `${id.replace(/:/g, '.')}.txt`

export function extensionChecks(root, change, git, base, core) {
  const own = (plugin, verdict, summary) => ({ id: extId(plugin, EXT_HOOK), title: `${EXT_HOOK} of ${plugin}`, verdict, summary, text: summary })
  let hook
  try {
    if (base.error) return hookProviders(root, EXT_HOOK, core).plugins.map((p) => own(p.declaration.name, 'not-run', `no commit range: ${base.error}`))
    const commit = git('rev-parse', '--verify', '--quiet', `${base.ref}^{commit}`)
    const files = git('diff', '--name-only', '--no-renames', `${base.ref}...HEAD`).split('\n').filter(Boolean)
    hook = callHook(root, EXT_HOOK, { change, base: { ref: base.ref, commit }, head: git('rev-parse', 'HEAD'), files }, core)
  } catch (error) {
    return [own('registry', 'not-run', `the ${EXT_HOOK} hook could not be called: ${error.message}`)]
  }
  const out = []
  for (const r of hook.results) {
    if (r.state === 'refused') out.push(own(r.plugin, 'not-run', `${r.plugin} refused: ${r.error ?? 'no reason given'}`))
    else if (r.state === 'degraded') out.push(own(r.plugin, 'not-run', `${r.plugin} could not run its checks: ${r.hint ?? 'no hint given'}`))
    else if (!Array.isArray(r.checks)) out.push(own(r.plugin, 'not-run', `${r.plugin} returned no checks list`))
    else {
      const seen = new Set()
      const bad = []
      for (const c of r.checks) {
        if (!EXT_NAME.test(c?.id ?? '') || c.id === EXT_HOOK || seen.has(c.id) || !VERDICTS.includes(c.verdict)) {
          bad.push(JSON.stringify(c?.id ?? null))
          continue
        }
        seen.add(c.id)
        const title = typeof c.title === 'string' && c.title.trim() ? c.title.trim() : c.id
        out.push({ id: extId(r.plugin, c.id), title: `${title} (${r.plugin})`, verdict: c.verdict, summary: String(c.summary ?? ''), text: String(c.text ?? c.summary ?? '') })
      }
      if (bad.length) out.push(own(r.plugin, 'not-run', `${r.plugin} returned malformed check(s) ${bad.join(', ')}: each needs a kebab-case id of its own, other than ${EXT_HOOK}, and a verdict of ${VERDICTS.join(', ')}`))
    }
  }
  for (const name of hook.skipped ?? []) out.push(own(name, 'not-run', `not called: an earlier ${EXT_HOOK} provider refused`))
  for (const a of hook.absent ?? []) out.push(own(a.id.split('@')[0], 'warn', `${a.id} is in the registry but ${a.reason === 'disabled' ? 'disabled' : 'not installed'}; its checks did not run`))
  return out
}

// ---------------------------------------------------------------- run

// A verify session starts fresh: sections left by an earlier session describe a HEAD that may
// have moved, so they are deleted before its first run. The session is the harness's
// (CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID in Codex), kept in run.json: a run whose session differs from the one that
// wrote run.json clears the directory itself, and so does a run at a HEAD other than the one
// run.json names, unless every commit between changes only what no review reads (the change's
// own directory, files the review filter excludes: lib/review-state.mjs onlyOutsideReview), as
// verify's own record commit does. A commit a `doc-edit` record of the ledger names keeps the
// session too: it applies the patches of the session's own c4 reply, so the c4 and c8 sections
// still describe the range, and review round 1 reads the commit. `fresh` forces the clearing.
// With no session id in the environment and HEAD unmoved nothing is cleared unless `fresh` asks.
//
// The approved skill edits are the ledger's `skill-edit` records, read on every run, plus any
// `skillEdits` the caller names. The doc edits are its `doc-edit` records: out-of-plan exempts the
// files each one lists.
export function runChecks(rootArg, { change, skillEdits = [], tracks = 'tasks.md', fresh = false, env = process.env, now = new Date().toISOString(), home = defaultHome(env) }) {
  const root = resolve(rootArg)
  if (!existsSync(changeDir(root, change))) throw new Error(`no change "${change}" in ${root}/${CHANGES_DIR}`)
  const git = gitIn(root)
  const base = resolveBase(root, change, git)
  const outDir = verifyDir(root, change)
  const session = sessionOf(env)
  const previous = attempt(() => JSON.parse(readFileSync(join(outDir, 'run.json'), 'utf8')))
  const head = attempt(() => git('rev-parse', 'HEAD'))
  const records = readRecords(root, change)
  const docEdits = docEditsOf(records)
  const cleared = fresh
    ? 'fresh'
    : previous && session && previous.session !== session
      ? 'new session'
      : previous?.head && head && previous.head !== head && !onlyOutsideReview(root, change, previous.head, { keep: docEdits.map((d) => d.sha) })
        ? 'head moved'
        : null
  if (cleared) rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  const ledgerShas = skillEditShas(records)
  const edits = [...ledgerShas.map((sha) => ({ sha, from: 'ledger' })), ...skillEdits.filter((sha) => !ledgerShas.includes(sha)).map((sha) => ({ sha, from: 'argument' }))]
  const guard = (fn) => {
    try {
      return fn()
    } catch (error) {
      if (error.skillEdit) throw error
      return { verdict: 'not-run', summary: `the check could not run: ${error.message}`, text: String(error.stack ?? error.message) }
    }
  }
  const results = {
    validation: guard(() => checkValidation(root, change)),
    tasks: guard(() => checkTasks(root, change, tracks)),
    deltas: guard(() => checkDeltas(root, change)),
    'specs-base': guard(() => checkSpecsBaseSnapshot(root, change)),
    tree: guard(() => checkTree(git, base)),
    'test-record': guard(() => checkTestRecord(root, change, git)),
    worktrees: guard(() => checkWorktrees(root, change, git)),
    'out-of-plan': guard(() => checkOutOfPlan(root, change, git, base, edits, knowledgePaths(root, { ...CORE, home }), docEdits))
  }
  const checks = Object.entries(results).map(([id, { verdict, summary, text, countWarnings }]) => {
    writeFileSync(join(outDir, `${id}.txt`), `${text}\n`)
    return { id, title: CHECKS[id], verdict, summary, output: relOutput(change, `${id}.txt`), ...(countWarnings ? { countWarnings } : {}) }
  })
  for (const { id, title, verdict, summary, text } of extensionChecks(root, change, git, base, { ...CORE, home })) {
    writeFileSync(join(outDir, extFile(id)), `${text}\n`)
    checks.push({ id, title, verdict, summary, output: relOutput(change, extFile(id)) })
  }
  // When this verify session started: the verify replies' retries count from it
  // (lib/verify-reply.mjs), and the verdict reads only the replies accepted since.
  const started = cleared || !previous ? now : previous.started ?? previous.at ?? now
  const run = {
    change,
    at: now,
    started,
    session,
    cleared,
    base: base.ref ?? null,
    head,
    skillEdits: edits.map((e) => e.sha),
    checks
  }
  writeFileSync(join(outDir, 'run.json'), `${JSON.stringify(run, null, 2)}\n`)
  return { ...run, ok: !checks.some((c) => c.verdict === 'fail') }
}

// ---------------------------------------------------------------- verdict

const DISPLAY = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', 'not-run': 'NOT RUN' }

function validSection(section, id, root) {
  const errors = []
  if (section?.id !== id) errors.push(`id must be "${id}"`)
  if (typeof section?.title !== 'string' || !section.title.trim()) errors.push('title must be a non-empty string')
  if (!VERDICTS.includes(section?.verdict)) errors.push(`verdict must be one of ${VERDICTS.join(', ')}`)
  if (typeof section?.summary !== 'string') errors.push('summary must be a string')
  if (typeof section?.output !== 'string' || !section.output) errors.push('output must be a path')
  else if (!existsSync(resolve(root, section.output))) errors.push(`its output file ${section.output} does not exist`)
  return errors
}

// The last `valid` event of the `verify <id>` dispatch since the session started, or undefined.
function lastAccepted(root, change, id, since) {
  return parseEvents(readLog(attemptsFile(root, change)))
    .filter((e) => e.name === `verify ${id}` && e.event === 'valid' && (since === null || String(e.at ?? '') >= since))
    .at(-1)
}

// A c4 or c8 section is written by `dispatch.mjs reply` (lib/verify-reply.mjs) from an accepted
// reply, never by an agent: it must name the reply of the last `valid` event of its dispatch since
// the session started, and carry that event's computed verdict. Null when it does.
function unbackedSection(root, change, id, section, since) {
  const last = lastAccepted(root, change, id, since)
  if (!last) return `no accepted verify ${id} reply is recorded in this session; record the reply with dispatch.mjs reply, which writes the section`
  if (typeof section.reply !== 'string' || resolve(root, section.reply) !== resolve(root, last.file)) {
    return `it is not the section of the last accepted verify ${id} reply (${relative(root, resolve(root, last.file))}); record the reply with dispatch.mjs reply, which writes the section`
  }
  if (last.result?.verdict !== section.verdict) return `its verdict ${section.verdict} is not the computed ${last.result?.verdict}`
  return null
}

// The latest ruling per check id, from the ledger's `ruling --check --reason` records.
export function checkRulings(records) {
  const rulings = new Map()
  for (const r of records) if (r.kind === 'ruling' && typeof r.check === 'string') rulings.set(r.check, r)
  return rulings
}

// The doc edits of an accepted c4 section: `none` when its result lists no `fix` item, `applied`
// when a `doc-edit` record names its reply, `declined` when the developer's ruling on doc-edit is
// the latest on that id and not older than the last accepted c4 reply of the session (a decline
// of an earlier reply does not cover a newer one), and `waiting` otherwise.
function docEditState(root, change, section, records, rulings, since) {
  const fix = section?.result?.fix ?? []
  if (fix.length === 0) return { state: 'none' }
  const reply = resolve(root, String(section.reply))
  if (docEditsOf(records).some((d) => resolve(root, d.reply) === reply)) return { state: 'applied' }
  const ruling = rulings.get('doc-edit')
  const accepted = lastAccepted(root, change, 'c4', since)
  if (ruling && accepted && String(ruling.at ?? '') >= String(accepted.at ?? '')) return { state: 'declined', ruling }
  return { state: 'waiting', count: fix.length }
}

// A refusal names what resolves it: `redispatch` lists the section ids whose dispatch (or
// writer) must run again, `needsRuling` the checks that were not run and wait for the
// developer's ruling, `rerun` is true when a script check's output is gone and
// `verify.mjs run` must run again, and `docEdit` is true while a doc edit of c4 waits.
const PLUGIN_SCRIPTS = join(dirname(fileURLToPath(import.meta.url)), '..')
const script = (name) => `node "${join(PLUGIN_SCRIPTS, name)}"`

// The exact command that resolves each id of a refusal: the call that writes a section again
// (the prompt of a dispatch, the suite run, the developer's record), the ledger ruling with the
// developer's reason left to fill, and the run. `null` for a section id no writer owns: a stray
// file to remove. A waiting doc edit gives two: `verify.mjs doc-edit`, and the ledger ruling on
// doc-edit that records the developer's decline; both null without one.
export function resolutionCommands(root, change, { redispatch = [], needsRuling = [], rerun = false, docEdit = false }) {
  const at = `--change ${change} --root "${root}"`
  const writer = (id) => {
    if (REQUIRED_SECTIONS.includes(id)) return `${script('dispatch.mjs')} prompt --role verify --check ${id} ${at}`
    if (id === 'test-record') return `${script('verify.mjs')} run --suite ${at}`
    if (id === DEVELOPER_ID) return `${script('verify.mjs')} developer --text-file <file> --verdict <pass|warn|fail|not-run> --summary "<text>" ${at}`
    return null
  }
  return {
    redispatchCommands: redispatch.map((id) => ({ id, command: writer(id) })),
    rulingCommands: needsRuling.map((id) => ({ id, command: `${script('ledger.mjs')} ruling --check ${id} --reason "<the developer's reason, in their words>" ${at}` })),
    rerunCommand: rerun ? `${script('verify.mjs')} run ${at}` : null,
    docEditCommand: docEdit ? `${script('verify.mjs')} doc-edit --message "<type(scope): description>" ${at}` : null,
    declineCommand: docEdit ? `${script('ledger.mjs')} ruling --check doc-edit --reason "<the developer's reason, in their words>" ${at}` : null
  }
}

export function computeVerdict(rootArg, { change }) {
  const root = resolve(rootArg)
  const dir = verifyDir(root, change)
  const runFile = join(dir, 'run.json')
  if (!existsSync(runFile)) throw new Error(`no ${relOutput(change, 'run.json')}; run verify.mjs run first`)
  const run = JSON.parse(readFileSync(runFile, 'utf8'))
  const since = run.started ?? run.at ?? null
  const sections = new Map(run.checks.map((c) => [c.id, c]))
  const accepted = new Map()
  const refusals = []
  const redispatch = new Set()
  const needsRuling = []
  let rerun = false
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json') && !NOT_SECTIONS.includes(f)).sort()) {
    const id = file.slice(0, -'.json'.length)
    const section = attempt(() => JSON.parse(readFileSync(join(dir, file), 'utf8')))
    if (section === null) {
      refusals.push(`${file} is not valid JSON`)
      redispatch.add(id)
      continue
    }
    if (sections.has(id) && !REPLACEABLE.includes(id)) {
      refusals.push(`${file}: ${id} is a script check; only ${REPLACEABLE.join(', ')} may be replaced by a section`)
      redispatch.add(id)
      continue
    }
    const errors = validSection(section, id, root)
    const unbacked = errors.length === 0 && REQUIRED_SECTIONS.includes(id) ? unbackedSection(root, change, id, section, since) : null
    if (unbacked) errors.push(unbacked)
    if (errors.length > 0) {
      refusals.push(`${file}: ${errors.join('; ')}`)
      redispatch.add(id)
    } else {
      sections.set(id, { id, title: section.title, verdict: section.verdict, summary: section.summary, output: section.output })
      accepted.set(id, section)
    }
  }
  for (const c of run.checks) {
    if (sections.get(c.id) === c && !existsSync(resolve(root, c.output))) {
      refusals.push(`${c.id}: its output file ${c.output} does not exist`)
      rerun = true
    }
  }
  const developer = existsSync(join(dir, `${DEVELOPER_ID}.json`))
  for (const id of REQUIRED_SECTIONS) {
    if (!sections.has(id) && !redispatch.has(id)) {
      const why = id === 'c4' && developer ? 'since the developer section was recorded, so it reads that section' : 'its section'
      refusals.push(`${id}.json is missing: the verify ${id} dispatch has not written ${why}`)
      redispatch.add(id)
    }
  }
  const records = readRecords(root, change)
  const rulings = checkRulings(records)
  // A doc edit of c4 waits for verify.mjs doc-edit or the developer's decline; a decline shows on
  // c4 and counts as a warning.
  const docEdits = accepted.has('c4') ? docEditState(root, change, accepted.get('c4'), records, rulings, since) : { state: 'none' }
  if (docEdits.state === 'waiting') refusals.push(`c4 has ${docEdits.count} doc edit(s) to apply: run verify.mjs doc-edit, or record the developer's decline as a ruling on doc-edit`)
  if (docEdits.state === 'declined') {
    const c = sections.get('c4')
    const reason = docEdits.ruling.reason
    sections.set('c4', { ...c, verdict: c.verdict === 'pass' ? 'warn' : c.verdict, summary: `${c.summary}; doc edits declined by the developer: ${reason}`, declined: reason })
  }
  const ignoredRulings = []
  const checks = [...sections.values()].map((c) => {
    const ruling = rulings.get(c.id)
    const display = DISPLAY[c.verdict]
    if (!ruling || (c.verdict !== 'fail' && c.verdict !== 'not-run')) return { ...c, display }
    if (UNACCEPTABLE.includes(c.id)) {
      ignoredRulings.push({ id: ruling.id, check: c.id, reason: `${c.id} cannot be accepted by a ruling` })
      return { ...c, display }
    }
    return { ...c, accepted: ruling.reason, ruling: ruling.id, display: `${display}, accepted by the developer: ${ruling.reason}` }
  })
  for (const c of checks) {
    if (c.verdict === 'not-run' && !c.accepted) {
      refusals.push(`${c.id} was not run and has no ruling: ${c.summary}`)
      needsRuling.push(c.id)
    }
  }
  if (refusals.length > 0) {
    const ids = { redispatch: [...redispatch], needsRuling, rerun, docEdit: docEdits.state === 'waiting' }
    return { ok: false, error: 'the record cannot be given a verdict', refusals, ...ids, ...resolutionCommands(root, change, ids), checks, ignoredRulings }
  }
  const failing = checks.filter((c) => c.verdict === 'fail' && !c.accepted)
  const warned = checks.some((c) => c.verdict === 'warn' || c.accepted)
  const verdict = failing.length > 0 ? 'FAIL' : warned ? 'PASS WITH WARNINGS' : 'PASS'
  return { ok: verdict !== 'FAIL', verdict, line: `Verdict: ${verdict}`, failing: failing.map((c) => c.id), checks, ignoredRulings }
}

// ---------------------------------------------------------------- report

const listOrNone = (items) => (items.length === 0 ? ' none' : `\n${items.map((i) => `- ${i}`).join('\n')}`)

// The report the command prints, from a computeVerdict result: failing, warnings, accepted and
// the next step; on a refusal, the refusals and what resolves them.
export function renderReport(result, { change, commit = null } = {}) {
  const record = `${CHANGES_DIR}/${change}/verify.md`
  if (result.ok === false && result.refusals) {
    return [
      '## Verification: no verdict yet',
      '',
      `**Change:** ${change}`,
      '',
      `Refusals:${listOrNone(result.refusals)}`,
      `Re-dispatch:${listOrNone((result.redispatchCommands ?? []).map((c) => `${c.id}: ${c.command ?? `no writer owns it; remove its section file from .superpowers/sdd/${change}/verify/`}`))}`,
      `Needs a ruling:${listOrNone((result.rulingCommands ?? []).map((c) => `${c.id}: ${c.command}`))}`,
      ...(result.docEditCommand ? [`Doc edits to apply: ${result.docEditCommand}`, `Or, on the developer's decline: ${result.declineCommand}`] : []),
      ...(result.rerunCommand ? [`Re-run (a check output file is gone): ${result.rerunCommand}`] : []),
      '',
      `Next step: run each re-dispatch command and dispatch the prompt it writes, ${result.docEditCommand ? "run the doc-edit command, or the decline command on the developer's decline, " : ''}ask the developer for each ruling, then compute the verdict again.`
    ].join('\n')
  }
  const failing = result.checks.filter((c) => c.verdict === 'fail' && !c.accepted)
  const warned = result.checks.filter((c) => c.verdict === 'warn')
  const accepted = result.checks.filter((c) => c.accepted)
  return [
    `## Verification ${result.verdict}`,
    '',
    `**Change:** ${change}`,
    `**Record:** ${record}, ${commit ? `commit ${commit}` : 'not committed yet'}`,
    '',
    `Failing:${listOrNone(failing.map((c) => `${c.id}: ${c.summary}`))}`,
    `Warnings:${listOrNone(warned.map((c) => `${c.id}: ${c.summary}`))}`,
    `Accepted by the developer:${listOrNone(accepted.map((c) => `${c.id}: ${c.accepted}`))}`,
    '',
    `Next step: ${nextStep(result)}`
  ].join('\n')
}

function nextStep(result) {
  if (result.verdict !== 'FAIL') return "/adf:review, which reads the record's Verdict line."
  return `fix what each failing check names (${result.failing.join(', ')}): the artifact, the code through a new apply round, or the plan with the developer's approval; then run /adf:verify again.`
}

// ---------------------------------------------------------------- the developer section

// What was run with the developer and what it showed: `<verify>/developer.txt`, verbatim, and
// its section `<verify>/developer.json`. The verdict is the one agreed with the developer.
// A c4 section written before it judged what was exercised without it, so it is removed, and the
// verdict re-dispatches c4, whose prompt names developer.txt: `stale` lists what was removed.
export function writeDeveloper(rootArg, { change, text, verdict, summary }) {
  const root = resolve(rootArg)
  if (!existsSync(changeDir(root, change))) throw new Error(`no change "${change}" in ${root}/${CHANGES_DIR}`)
  if (typeof text !== 'string' || !text.trim()) throw new Error('the developer text is empty; write what was run and what it showed')
  if (!VERDICTS.includes(verdict)) throw new Error(`--verdict must be one of ${VERDICTS.join(', ')}`)
  const dir = verifyDir(root, change)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${DEVELOPER_ID}.txt`), text.endsWith('\n') ? text : `${text}\n`)
  const firstLine = text.split('\n').map((l) => l.trim()).find(Boolean)
  const section = {
    id: DEVELOPER_ID,
    title: 'Checks run with the developer',
    verdict,
    summary: summary?.trim() || firstLine,
    output: relOutput(change, `${DEVELOPER_ID}.txt`)
  }
  writeFileSync(join(dir, `${DEVELOPER_ID}.json`), `${JSON.stringify(section, null, 2)}\n`)
  const c4 = join(dir, 'c4.json')
  const stale = existsSync(c4) ? ['c4'] : []
  rmSync(c4, { force: true })
  return { ok: true, file: relOutput(change, `${DEVELOPER_ID}.json`), ...section, stale }
}

// ---------------------------------------------------------------- stale-skill candidates

const rawGit = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 })

const GENERIC_NAMES = /^(?:index\.[a-z]+|readme\.md|skill\.md|changelog\.md|mod\.rs|__init__\.py)$/i
const DECLARATION = /\b(?:function\*?|class|interface|type|enum|const|let|var|def|func|fn|struct|trait|module)\s+([A-Za-z_$][\w$]*)/g
const FLAG = /(?<![\w-])(--[a-z][a-z0-9-]{2,})(?![\w-])/g
const ROUTE = /['"`](\/[A-Za-z0-9_:{}.-]*[A-Za-z][A-Za-z0-9_:{}.\-/]*)['"`]/g
const ROUTE_DECORATOR = /@(?:Get|Post|Put|Patch|Delete|All|Controller)\(\s*['"]([^'"]+)['"]/g
const PACKAGE_KEY = /^\s*"([^"]+)"\s*:\s*"/
const LINE_PATH = /(?:\.{0,2}\/)?[\w.@~-]+(?:\/[\w.@*~-]+)*\/?/g
const escapeWord = (t) => new RegExp(`(?<![\\w$])${escapeRe(t)}(?![\\w$])`)

// The terms the range's diff changed: the files it touched (the change's own directory left
// out), and, from the changed lines of every file that is not Markdown, the names it declares,
// the command-line flags only one side carries, package.json keys, and route strings.
export function changedTerms(diffText, files, change) {
  const prefix = changePrefix(change)
  const paths = files.filter((f) => !f.startsWith(prefix))
  const symbols = new Set()
  const flags = { '+': new Set(), '-': new Set() }
  const commands = new Set()
  const routes = new Set()
  let file = null
  for (const line of diffText.split('\n')) {
    const head = /^(?:\+\+\+|---) (?:[ab]\/(.*)|\/dev\/null)$/.exec(line)
    if (head) {
      if (head[1]) file = head[1]
      continue
    }
    if (!/^[+-]/.test(line) || !file || file.startsWith(prefix) || /\.md$/i.test(file)) continue
    const side = line[0]
    const body = line.slice(1)
    for (const m of body.matchAll(DECLARATION)) if (m[1].length >= 4) symbols.add(m[1])
    for (const m of body.matchAll(FLAG)) flags[side].add(m[1])
    for (const m of body.matchAll(ROUTE)) if (m[1].length >= 3) routes.add(m[1])
    for (const m of body.matchAll(ROUTE_DECORATOR)) routes.add(m[1])
    if (/(?:^|\/)package\.json$/.test(file)) {
      const key = PACKAGE_KEY.exec(body)
      if (key) commands.add(key[1])
    }
  }
  for (const flag of flags['+']) if (!flags['-'].has(flag)) commands.add(flag)
  for (const flag of flags['-']) if (!flags['+'].has(flag)) commands.add(flag)
  return { paths, symbols: [...symbols].sort(), commands: [...commands].sort(), routes: [...routes].sort() }
}

function pathMatches(token, file) {
  const t = token.replace(/^\.\//, '')
  if (!t || t === '/' || t.startsWith('../')) return false
  if (t.endsWith('/')) return file.startsWith(t) || file.includes(`/${t}`)
  if (file === t || file.endsWith(`/${t}`)) return true
  if (t.includes('/') && (file.startsWith(`${t}/`) || file.includes(`/${t}/`))) return true
  const name = file.slice(file.lastIndexOf('/') + 1)
  return !t.includes('/') && t === name && !GENERIC_NAMES.test(name)
}

// The lines of one skill file that name a changed term, each with what it matched.
export function candidateLines(text, terms) {
  const out = []
  const symbolRes = terms.symbols.map((s) => [s, escapeWord(s)])
  const commandRes = terms.commands.map((c) => [c, c.startsWith('--') ? new RegExp(`(?<![\\w-])${escapeRe(c)}(?![\\w-])`) : escapeWord(c)])
  text.split('\n').forEach((line, i) => {
    const matches = []
    const tokens = [...line.matchAll(LINE_PATH)].map((m) => m[0]).filter((t) => t.includes('/') || /\.[A-Za-z0-9]{1,6}$/.test(t))
    for (const file of terms.paths) if (tokens.some((t) => pathMatches(t, file))) matches.push({ kind: 'path', term: file })
    for (const [s, re] of symbolRes) if (re.test(line)) matches.push({ kind: 'symbol', term: s })
    for (const [c, re] of commandRes) if (re.test(line)) matches.push({ kind: 'command', term: c })
    for (const r of terms.routes) if (line.includes(r)) matches.push({ kind: 'route', term: r })
    if (matches.length > 0) out.push({ line: i + 1, text: line, matches })
  })
  return out
}

// For each host skill (`.claude/skills/*/SKILL.md` and the README.md beside it), the lines that
// name a path, symbol, command or route the range's diff changed: the input of `verify c8`,
// which judges each candidate. The listing is written to `<verify>/c8-candidates.txt`, the file
// the agent reads, and as `<verify>/c8-candidates.json` { range, candidates: [{ file, line, text }] },
// the list its reply is checked against (lib/verify-reply.mjs).
export function skillCandidates(rootArg, { change }) {
  const root = resolve(rootArg)
  if (!existsSync(changeDir(root, change))) throw new Error(`no change "${change}" in ${root}/${CHANGES_DIR}`)
  const git = gitIn(root)
  const base = resolveBase(root, change, git)
  if (base.error) throw new Error(`no commit range: ${base.error}`)
  const range = `${base.ref}..HEAD`
  const files = rawGit(root, 'diff', '--no-renames', '--name-only', range).split('\n').filter(Boolean)
  const terms = changedTerms(rawGit(root, 'diff', '--no-renames', '--no-color', '-U0', range), files, change)
  const skillsRoot = join(root, SKILLS_DIR)
  const skillFiles = existsSync(skillsRoot)
    ? readdirSync(skillsRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
        .flatMap((name) => ['SKILL.md', 'README.md'].map((f) => `${SKILLS_DIR}${name}/${f}`))
        .filter((f) => existsSync(join(root, f)))
    : []
  const skills = skillFiles.map((file) => ({ file, candidates: candidateLines(readFileSync(join(root, file), 'utf8'), terms) }))
  const counts = Object.fromEntries(Object.entries(terms).map(([k, v]) => [k, v.length]))
  const lines = [
    `range ${range}; changed files: ${files.length}; terms: ${Object.entries(counts).map(([k, n]) => `${k} ${n}`).join(', ')}`,
    `skill files read: ${skillFiles.length === 0 ? 'none' : skillFiles.length}`
  ]
  for (const s of skills) {
    lines.push('', `${s.file}: ${s.candidates.length === 0 ? 'no candidate line' : `${s.candidates.length} candidate line(s)`}`)
    for (const c of s.candidates) lines.push(`  ${c.line}: ${c.text.trim()}`, `      [${c.matches.map((m) => `${m.kind} ${m.term}`).join('; ')}]`)
  }
  const outDir = verifyDir(root, change)
  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'c8-candidates.txt'), `${lines.join('\n')}\n`)
  const listed = skills.flatMap((s) => s.candidates.map((c) => ({ file: s.file, line: c.line, text: c.text })))
  writeFileSync(join(outDir, C8_CANDIDATES), `${JSON.stringify({ range, candidates: listed }, null, 2)}\n`)
  return {
    ok: true,
    range,
    terms: counts,
    skillFiles: skillFiles.length,
    candidates: skills.reduce((n, s) => n + s.candidates.length, 0),
    skills: skills.filter((s) => s.candidates.length > 0),
    output: relOutput(change, 'c8-candidates.txt')
  }
}

// ---------------------------------------------------------------- an approved skill edit

const CONVENTIONAL = /^[a-z]+(?:\([^()\s][^()]*\))?!?: \S/

// `git status --porcelain=v1 -z`: every staged, changed or untracked path, both ends of a rename.
function changedPaths(root) {
  const parts = rawGit(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all').split('\0')
  const paths = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (!entry) continue
    paths.push(entry.slice(3))
    if (/[RC]/.test(entry.slice(0, 2))) paths.push(parts[++i])
  }
  return paths
}

// The patch of a c8 output file: from its first `diff --git` line to the end, the place the c8
// rule puts it, so the output file itself can be passed.
export function patchOf(text) {
  const at = String(text ?? '').search(/^diff --git /m)
  if (at < 0) throw new Error('the diff file holds no `diff --git` patch; pass the c8 output file or a file holding the approved part of its diff')
  const patch = text.slice(at)
  return patch.endsWith('\n') ? patch : `${patch}\n`
}

export const gitApply = (root, args, patch) => execFileSync('git', ['apply', ...args, '-'], { cwd: root, input: patch, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })

// The files of a patch from `git apply --numstat -z`: [{ paths, binary }], `paths` both ends of a
// rename, `binary` true when git counts `-` lines for it.
function patchFiles(root, patch) {
  const parts = gitApply(root, ['--numstat', '-z'], patch).split('\0')
  const files = []
  for (let i = 0; i < parts.length; i++) {
    if (!parts[i]) continue
    const [added, deleted, path] = parts[i].split('\t')
    files.push({ paths: (path ? [path] : [parts[++i], parts[++i]]).filter(Boolean), binary: added === '-' && deleted === '-' })
  }
  return files
}

// The paths a patch touches, both ends of a rename, from `git apply --numstat -z`.
export const patchPaths = (root, patch) => patchFiles(root, patch).flatMap((f) => f.paths)

// A patch as git apply takes it: a final newline added when missing.
export const patchText = (patch) => (patch.endsWith('\n') ? patch : `${patch}\n`)

// The doc-drift patches of a c4 reply, joined in finding order: the text of `<verify>/c4.diff`.
export const c4Patches = (reply) => reply.findings.filter((f) => f.patch !== undefined).map((f) => patchText(f.patch)).join('')

// The guard of a doc edit, shared by the c4 reply checker (lib/verify-reply.mjs) and docEdit:
// { paths, errors }, the paths the patch edits relative to <root> and what refuses them. A doc
// edit changes the text of committed files and nothing else:
// - each path is a tracked file by its exact name: git's pathspec matches case by case, so `ADF/x`
//   never stands for `adf/x` on a file system that ignores case, and a new file is not tracked;
// - no path's first segment starts with a dot: agent, hook, permission and CI configuration
//   (`.claude/`, `.github/`, `.husky/`, a root dotfile) take no doc edit;
// - under adf/ only the change's own design.md: the specs are archive's, the records the scripts';
// - no file is binary, and `git apply --summary` prints nothing: no creation, deletion, rename,
//   copy or mode change.
// Throws when git apply cannot read the patch.
export function docPatchGuard(root, change, patch) {
  const files = patchFiles(root, patch)
  const paths = [...new Set(files.flatMap((f) => f.paths).map((p) => relative(root, resolve(root, p)).split('\\').join('/')))]
  const dotted = (p) => p.split('/')[0].startsWith('.')
  const asked = paths.filter((p) => !dotted(p))
  const tracked = new Set(asked.length ? rawGit(root, '--literal-pathspecs', 'ls-files', '-z', '--', ...asked).split('\0') : [])
  const design = `${changePrefix(change)}design.md`
  const errors = []
  for (const p of paths) {
    if (dotted(p)) errors.push(`it edits ${p}, whose first segment starts with a dot: a doc edit never touches agent, hook, permission or CI configuration`)
    else if (p.startsWith(`${ROOT}/`) && p !== design) errors.push(`it edits ${p}, under ${ROOT}/: of ${ROOT}/ only the change's design.md takes a doc edit`)
    else if (!tracked.has(p)) errors.push(`it edits ${p}, which is no tracked file by that exact name: a doc edit changes the text of a committed file`)
  }
  for (const f of files) if (f.binary) errors.push(`it edits ${f.paths.join(', ')} as a binary file: a doc edit changes text`)
  const summary = gitApply(root, ['--summary'], patch).split('\n').map((l) => l.trim()).filter(Boolean)
  if (summary.length) errors.push(`it does more than edit text (git apply --summary: ${summary.join('; ')}): a doc edit creates, deletes, renames, copies and changes the mode of no file`)
  return { paths, errors }
}

// Whether a patch applies cleanly in <root>, changing nothing: null when it does, else git's reason.
export function applyCheck(root, patch) {
  try {
    gitApply(root, ['--check'], patch)
    return null
  } catch (error) {
    return String(error.stderr || error.message).trim()
  }
}

// Applies the approved diff with `git apply`: refused when a path of it lies outside
// `.claude/skills/`, when the tree already holds a change (the commit would take it too), and
// when the patch does not apply cleanly; nothing is written then.
function applySkillDiff(root, diffText) {
  const patch = patchOf(diffText)
  let paths
  try {
    paths = patchPaths(root, patch)
  } catch (error) {
    throw new Error(`git apply cannot read the diff: ${String(error.stderr || error.message).trim()}`)
  }
  const outside = paths.filter((p) => !p.startsWith(SKILLS_DIR))
  if (outside.length > 0) throw new Error(`the diff touches paths outside ${SKILLS_DIR}: ${outside.join(', ')}; a skill edit changes only skill files`)
  if (paths.length === 0) throw new Error('the diff changes no file')
  const dirty = changedPaths(root)
  if (dirty.length > 0) throw new Error(`the tree already holds changes (${dirty.join(', ')}); commit or remove them before applying the skill edit`)
  try {
    gitApply(root, ['--check'], patch)
  } catch (error) {
    throw new Error(`the diff does not apply cleanly, and nothing was changed: ${String(error.stderr || error.message).trim()}`)
  }
  gitApply(root, [], patch)
}

// Commits an approved skill edit on its own, records its sha in the ledger and runs the checks
// again. With `diff`, the text of the c8 agent's proposed diff, it is applied first
// (applySkillDiff). With none, a clean tree takes `<verify>/c8.diff`, the CONFIRMED patches of the
// accepted c8 reply, when it exists; a tree that holds the edit already is committed as it is.
// Refused when any staged, changed or untracked path lies outside `.claude/skills/`.
export function skillEdit(rootArg, { change, message, diff: diffArg = null, tracks = 'tasks.md', env = process.env, now }) {
  const root = resolve(rootArg)
  if (!existsSync(changeDir(root, change))) throw new Error(`no change "${change}" in ${root}/${CHANGES_DIR}`)
  if (typeof message !== 'string' || !CONVENTIONAL.test(message)) throw new Error('the message must be a Conventional Commit: type(scope): description')
  const c8Diff = join(verifyDir(root, change), C8_DIFF)
  const diff = diffArg ?? (changedPaths(root).length === 0 && existsSync(c8Diff) ? readFileSync(c8Diff, 'utf8') : null)
  if (diff !== null) applySkillDiff(root, diff)
  const paths = changedPaths(root)
  const outside = paths.filter((p) => !p.startsWith(SKILLS_DIR))
  if (outside.length > 0) throw new Error(`paths outside ${SKILLS_DIR} are changed: ${outside.join(', ')}; a skill edit commits only skill files`)
  if (paths.length === 0) throw new Error(`nothing is changed under ${SKILLS_DIR}; apply the approved edit first`)
  const committed = commitPaths(root, { only: paths, message })
  const { record } = appendRecord(root, change, 'skill-edit', { sha: committed.commit, message }, { env })
  const run = runChecks(root, { change, tracks, env, ...(now ? { now } : {}) })
  return { ok: true, commit: committed.commit, files: committed.files, record: record.id, diff: diffArg === null && diff !== null ? relOutput(change, C8_DIFF) : null, run }
}

// ---------------------------------------------------------------- the doc edits of verify c4

// Applies `<verify>/c4.diff`, the doc-drift patches of the accepted c4 reply, all or none, commits
// their files alone with the orchestrator's message, writes the ledger's scripted `doc-edit`
// record (the sha, the c4 reply the section names, the committed files) and runs the checks
// again; the CLI runs the suite after it on a stale record. No approval is asked: the edit is doc
// text or a comment, and review round 1 reads the commit. The section, the reply and c4.diff lie
// in a directory any agent can write, so none is trusted. Refused, writing nothing: when the c4
// section lists no doc edit or is not the section of the last accepted c4 reply of the session;
// when a doc-edit record already names that reply; when c4.diff is missing or is not that reply's
// patches joined; when the guard (docPatchGuard) refuses a path; when the tree already holds a
// change (the commit would take it too); and when the diff no longer applies. When the commit
// fails, nothing is committed and the patch is reversed; the error names the state.
export function docEdit(rootArg, { change, message, tracks = 'tasks.md', env = process.env, now }) {
  const root = resolve(rootArg)
  if (!existsSync(changeDir(root, change))) throw new Error(`no change "${change}" in ${root}/${CHANGES_DIR}`)
  if (typeof message !== 'string' || !CONVENTIONAL.test(message)) throw new Error('the message must be a Conventional Commit: type(scope): description')
  const dir = verifyDir(root, change)
  const run = attempt(() => JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')))
  if (!run) throw new Error(`no ${relOutput(change, 'run.json')}; run verify.mjs run first`)
  const section = attempt(() => JSON.parse(readFileSync(join(dir, 'c4.json'), 'utf8')))
  if (!(section?.result?.fix?.length > 0)) throw new Error('the c4 section lists no doc edit to apply')
  const unbacked = unbackedSection(root, change, 'c4', section, run.started ?? run.at ?? null)
  if (unbacked) throw new Error(`the c4 section is not backed by the accepted reply: ${unbacked}`)
  const done = docEditsOf(readRecords(root, change)).find((d) => resolve(root, d.reply) === resolve(root, section.reply))
  if (done) throw new Error(`the doc edits of ${section.reply} are already committed in ${done.sha.slice(0, 7)}`)
  const reply = attempt(() => JSON.parse(readFileSync(resolve(root, section.reply), 'utf8')))
  if (!Array.isArray(reply?.findings)) throw new Error(`the c4 reply ${section.reply} cannot be read; dispatch verify c4 again`)
  const diffFile = join(dir, C4_DIFF)
  if (!existsSync(diffFile)) throw new Error(`no ${relOutput(change, C4_DIFF)}: record the verify c4 reply with dispatch.mjs reply, which writes it`)
  const diff = readFileSync(diffFile, 'utf8')
  if (diff === '' || diff !== c4Patches(reply)) throw new Error(`${relOutput(change, C4_DIFF)} is not the joined patches of the c4 reply ${section.reply}; record the reply again with dispatch.mjs reply, which writes it`)
  let guard
  try {
    guard = docPatchGuard(root, change, diff)
  } catch (error) {
    throw new Error(`git apply cannot read ${relOutput(change, C4_DIFF)}, and nothing was changed: ${String(error.stderr || error.message).trim()}`)
  }
  if (guard.errors.length > 0) throw new Error(`the doc edits are refused, and nothing was changed: ${guard.errors.join('; ')}`)
  const dirty = changedPaths(root)
  if (dirty.length > 0) throw new Error(`the tree already holds changes (${dirty.join(', ')}); commit or remove them before applying the doc edits`)
  const failed = applyCheck(root, diff)
  if (failed) throw new Error(`the doc edits no longer apply, and nothing was changed: ${failed}`)
  const head = rawGit(root, 'rev-parse', 'HEAD').trim()
  gitApply(root, [], diff)
  let committed
  try {
    committed = commitPaths(root, { only: guard.paths, message })
  } catch (error) {
    const moved = attempt(() => rawGit(root, 'rev-parse', 'HEAD').trim()) !== head
    if (moved) throw new Error(`HEAD moved from ${head.slice(0, 7)} during the doc-edit commit, but the commit step failed: ${error.message}; no doc-edit record was written: check the commit before verify runs again`)
    throw new Error(`the doc edits were not committed, and ${reverseDocEdit(root, diff, guard.paths)}. The commit failed: ${error.message}`)
  }
  let record
  try {
    record = appendScripted(root, change, 'doc-edit', { sha: committed.commit, reply: section.reply, files: committed.files.join(',') }, { env, ...(now ? { now } : {}) }).record
  } catch (error) {
    throw new Error(`the doc edits are committed in ${committed.commit.slice(0, 7)}, but the ledger's doc-edit record was not written: ${error.message}; until it is, out-of-plan names the commit's files`)
  }
  const result = runChecks(root, { change, tracks, env, ...(now ? { now } : {}) })
  return { ok: true, commit: committed.commit, files: committed.files, record: record.id, diff: relOutput(change, C4_DIFF), run: result }
}

// Takes back a doc edit that nothing committed: unstages its paths and reverses its patch. The
// state, for the error: the tree as it was, or the files that still hold the edit.
function reverseDocEdit(root, diff, paths) {
  try {
    rawGit(root, '--literal-pathspecs', 'restore', '--staged', '--', ...paths)
    gitApply(root, ['-R'], diff)
    return 'the patch was reversed: the tree is as it was'
  } catch (error) {
    return `the patch could not be reversed (${String(error.stderr || error.message).trim()}): ${paths.join(', ')} still hold the doc edits; restore them before verify runs again`
  }
}

// ---------------------------------------------------------------- the record

export const TEMPLATE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'schema', 'templates', 'verify.md')
export const recordPath = (change) => `${CHANGES_DIR}/${change}/verify.md`

// Each heading of the template and the check id whose section fills it.
const HEADING_IDS = {
  'Structural validation': 'validation',
  'Task completion': 'tasks',
  'Delta spec sync state': 'deltas',
  'Spec base snapshot': 'specs-base',
  'Design and specs coherence': 'c4',
  'Implementation signal': 'tree',
  'Apply test record': 'test-record',
  'No leftover worktrees': 'worktrees',
  'Stale skills': 'c8',
  'Out-of-plan commits': 'out-of-plan'
}
const OTHER_HEADINGS = ['Checks run with the developer', 'Exercised and not exercised', 'Rulings', 'Next step']
const DISPATCHED_BY = { c4: 'verify c4', c8: 'verify c8', 'test-record': 'verify.mjs run --suite', developer: 'verify.mjs developer' }

const fenced = (text) => fenceText(text, 'text')

// `**<name>:** <value>`: a list goes below the label, an empty list is `none`, and an absent
// value is the fallback.
const labelled = (name, value, fallback) => {
  if (Array.isArray(value)) return value.length === 0 ? `**${name}:** none` : `**${name}:**\n\n${value.map((v) => `- ${v}`).join('\n')}`
  return `**${name}:** ${typeof value === 'string' && value.trim() ? value.trim() : fallback}`
}

function stamp(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// The bullets under one `## ` heading of a Markdown text.
function bulletsUnder(text, heading) {
  const lines = String(text ?? '').split('\n')
  const at = lines.findIndex((l) => l.trim() === `## ${heading}`)
  if (at < 0) return []
  const out = []
  for (const line of lines.slice(at + 1)) {
    if (/^#{1,2}\s/.test(line)) break
    const m = /^-\s+(.*)$/.exec(line)
    if (m) out.push(m[1])
  }
  return out
}

// Renders `adf/changes/<change>/verify.md` from the template, run.json, the sections and
// their verbatim output files, the c4 and c8 replies (lib/reply-render.mjs, the JSON a section
// names in `reply`), the verdict, the rulings, the approved skill edits and the doc edits, deciding nothing; refuses when the verdict refuses or HEAD moved since the run. The record's last line
// is the verdict's `line`, checked after writing. With `commit`, the record is committed alone.
export function assemble(rootArg, { change, commit = false, template = TEMPLATE, now = new Date().toISOString() }) {
  const root = resolve(rootArg)
  const dir = verifyDir(root, change)
  const result = computeVerdict(root, { change })
  if (result.ok === false && result.refusals) {
    return { ...result, error: `the record cannot be assembled: ${result.error}`, report: renderReport(result, { change }) }
  }
  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'))
  const git = gitIn(root)
  const head = git('rev-parse', 'HEAD')
  if (run.head !== head) throw new Error(`HEAD is ${head.slice(0, 7)}, but the checks ran at ${String(run.head).slice(0, 7)}; run verify.mjs run again`)
  const templateText = readFileSync(template, 'utf8')
  const title = templateText.split('\n').find((l) => /^# /.test(l)) ?? '# Verification Report'
  const headings = [...templateText.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim())
  const unknown = headings.filter((h) => !(h in HEADING_IDS) && !OTHER_HEADINGS.includes(h))
  if (unknown.length > 0) throw new Error(`the template has section(s) assemble does not know: ${unknown.join(', ')}`)
  const templated = new Set(headings.map((h) => HEADING_IDS[h]).filter(Boolean))
  const byId = new Map(result.checks.map((c) => [c.id, c]))
  const extra = (id) => attempt(() => JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8'))) ?? {}
  const output = (c) => readFileSync(resolve(root, c.output), 'utf8')
  const records = readRecords(root, change)
  const rulings = records.filter((r) => r.kind === 'ruling' && typeof r.check === 'string')
  const skillEdits = records.filter((r) => r.kind === 'skill-edit')
  const placed = new Set()
  const sectionOf = (c, fields = [], { verbatim = true } = {}) => {
    placed.add(c.id)
    return [`**Result:** ${c.display}: ${c.summary}`, ...fields.flatMap((f) => ['', f]), ...(verbatim ? ['', fenced(output(c))] : [])]
  }
  // A judgement section is rendered from its reply, not pasted: computeVerdict accepted it only
  // as the section of a recorded valid reply.
  const replyOf = (id) => {
    const section = extra(id)
    return { reply: JSON.parse(readFileSync(resolve(root, section.reply), 'utf8')), result: section.result }
  }
  const c4 = byId.has('c4') ? replyOf('c4') : null
  const c4l = c4 ? c4Lines(c4.reply, c4.result) : null
  // The doc edits of the verify session: each doc-edit commit since the session started, with its
  // files (a c4 dispatched again after it, as after verify.mjs developer, has no patch left), and
  // the developer's decline the verdict counted; or none. The refusal still reads the current
  // reply (docEditState).
  const since = run.started ?? run.at ?? null
  const docEditLine = (c) => {
    const applied = docEditsOf(records.filter((r) => r.kind === 'doc-edit' && (since === null || String(r.at ?? '') >= since)))
    const declined = c.declined ? `declined by the developer: ${c.declined} (${checkRulings(records).get('doc-edit').id})` : null
    if (applied.length === 0 && declined) return `**Doc edits:** ${declined}`
    return labelled('Doc edits', [...applied.map((d) => `\`${d.sha}\`: ${d.files.join(', ')}`), ...(declined ? [declined] : [])])
  }
  const renderers = {
    c4: (c) => sectionOf(c, [
      `**Case:** ${c4.reply.case}`,
      labelled('Findings', c4l.findings),
      labelled('Hand-edited capability prose', c4l.proseEdits),
      c4l.removalAccounting.length ? labelled('Removal accounting', c4l.removalAccounting) : '**Removal accounting:** N/A: no REMOVED or RENAMED requirement',
      docEditLine(c)
    ], { verbatim: false }),
    'test-record': (c) => {
      const rerun = existsSync(join(dir, 'test-record.json'))
      const section = rerun ? extra('test-record') : {}
      const recordFile = join(changeDir(root, change), RECORD_FILE)
      const preExisting = rerun ? section.preExisting ?? [] : bulletsUnder(existsSync(recordFile) ? readFileSync(recordFile, 'utf8') : '', 'Pre-existing failures, separate work')
      const warnings = rerun ? section.countWarnings ?? [] : run.checks.find((x) => x.id === 'test-record')?.countWarnings ?? []
      return sectionOf(c, [
        `**Scope that ran:** ${rerun ? 'the whole suite, re-run by suite.mjs: the record was stale' : `the record cited, not re-run: ${changePrefix(change)}${RECORD_FILE}`}`,
        labelled('Pre-existing failures, separate work', preExisting, 'none'),
        labelled('Test count warnings', warnings, 'none')
      ])
    },
    c8: (c) => {
      const { reply } = replyOf('c8')
      const l = c8Lines(reply)
      return sectionOf(c, [
        labelled('CONFIRMED', l.confirmed),
        labelled('PLAUSIBLE', l.plausible),
        labelled('Not contradicted', l.none),
        `**Proposed edits:**${l.patch ? `\n\n${fenceText(l.patch, 'diff')}` : ' none'}`,
        labelled('Approved skill edits', skillEdits.map((r) => `\`${r.sha}\`${r.message ? ` ${r.message}` : ''}`), 'none'),
        labelled('Declined edits', rulings.filter((r) => r.check === 'c8').map((r) => `${r.reason} (${r.id})`), 'none')
      ], { verbatim: false })
    }
  }
  const verifier = [
    attempt(() => git('config', 'user.name')) || 'unknown',
    'checks by verify.mjs run',
    ...result.checks.filter((c) => DISPATCHED_BY[c.id] && existsSync(join(dir, `${c.id}.json`))).map((c) => `${c.id} by ${DISPATCHED_BY[c.id]}`)
  ].join('; ')
  const out = [
    title,
    '',
    `**Change:** \`${change}\``,
    `**Verified at:** \`${stamp(now)}\``,
    `**Verifier:** ${verifier}`,
    `**Range:** \`${run.base}..${head}\``
  ]
  for (const heading of headings) {
    let body
    const id = HEADING_IDS[heading]
    if (id) {
      const c = byId.get(id)
      if (!c) throw new Error(`no ${id} section to fill "${heading}"`)
      body = (renderers[id] ?? sectionOf)(c)
    } else if (heading === 'Checks run with the developer') {
      // A section the template does not name is placed before the developer's, under its title.
      for (const c of result.checks) {
        if (placed.has(c.id) || c.id === DEVELOPER_ID || templated.has(c.id)) continue
        out.push('', `## ${c.title}`, '', ...sectionOf(c))
      }
      const dev = byId.get(DEVELOPER_ID)
      body = dev ? sectionOf(dev) : ['none']
    } else if (heading === 'Exercised and not exercised') {
      body = c4l && c4l.exercised.length ? c4l.exercised.map((v) => `- ${v}`) : ['none']
    } else if (heading === 'Rulings') {
      const lines = rulings.map((r) => `- \`${r.check}\`: ${r.reason} (${r.id})`)
      for (const i of result.ignoredRulings) lines.push(`- \`${i.check}\`: ignored (${i.id}): ${i.reason}`)
      body = lines.length ? lines : ['none']
    } else {
      body = [result.verdict === 'FAIL' ? `Fix what each failing check names, then run verify again:\n\n${result.checks.filter((c) => c.verdict === 'fail' && !c.accepted).map((c) => `- \`${c.id}\`: ${c.summary}`).join('\n')}` : "`/adf:review`, which reads this record's Verdict line."]
    }
    out.push('', `## ${heading}`, '', ...body)
  }
  out.push('', result.line, '')
  const file = recordPath(change)
  writeFileSync(join(root, file), out.join('\n'))
  const last = readFileSync(join(root, file), 'utf8').trimEnd().split('\n').at(-1)
  if (last !== result.line) throw new Error(`the record's last line is "${last}", not "${result.line}"`)
  const committed = commit ? commitPaths(root, { only: [file], message: `docs(${COMMIT_SCOPE}): verify ${change}` }) : null
  const sha = committed?.commit ?? null
  return { ok: true, file, verdict: result.verdict, line: result.line, commit: sha, report: renderReport(result, { change, commit: sha }) }
}
