// The replies of the verify dispatches, `verify c4` and `verify c8`: one JSON object under
// schema/verify-c4.schema.json or verify-c8.schema.json, checked by script against what the script
// itself lists, recorded through the shared attempts log (lib/attempts.mjs recordReply), and turned
// into the section `<verify>/<id>.json` that `verify.mjs verdict` reads. The reply states no
// verdict: the script computes it.
//
//   verify c4   the script lists the commits of the range that edit a capability's spec.md, with
//               each edit's position against `## Requirements` (proseEditsIn), and the REMOVED and
//               RENAMED requirements of the deltas (lib/sweep.mjs sweepInputs). The reply's
//               `proseEdits` and `removalAccounting` must answer each listed entry exactly once,
//               and its `case` must be the one the change's files give. An `exercised` entry
//               nothing exercised may cite, as `untestable`, the line that records why no test
//               can cover its path: a committed file of the prompt's Files in scope (c4Scope), by
//               its path relative to <root>, and a line of it. A path something exercised cites
//               none. A `doc-drift` finding may carry `patch`, the fix of its stale side: it edits
//               only the text of files its `where` names (each path relative to <root>), each a
//               tracked file by its exact name, no dot path, none under adf/ but the change's own
//               design.md (lib/verify.mjs docPatchGuard), and passes `git apply --check` in
//               <root>, alone and joined with the others; no other kind carries a patch.
//               fail: a finding of a FAIL_KIND, an edit at or below `## Requirements`, a removal
//               with no Code Disposition, one the code contradicts, one whose old path is still
//               reachable, or a path of a new mechanism nothing exercised whose reply cites no
//               line that records why no test can;
//               warn: a finding of a WARN_KIND other than a doc-drift with a patch, an edit with
//               no stated reason, a path of a new mechanism nothing exercised with that line cited;
//               pass: anything else.
//               A doc-drift with a patch goes to the list `fix`, not to `warn`: a doc edit that
//               verify.mjs doc-edit applies before the record, which the verdict waits for. The
//               patches are joined into `<verify>/c4.diff`, the diff that command applies.
//   verify c8   each candidate line of `<verify>/c8-candidates.json` (verify.mjs prompts writes it
//               with the .txt the agent reads) is answered exactly once; a CONFIRMED item carries a
//               patch that touches its skill file, stays under .claude/skills/ and passes
//               `git apply --check` in <root>, alone and joined with the others; no other item
//               carries a patch. The patches are joined into `<verify>/c8.diff`, the default diff
//               of `verify.mjs skill-edit`.
//               fail: a CONFIRMED item; warn: a PLAUSIBLE item; pass: anything else. A developer's
//               ruling on c8 (a declined edit) is applied by the verdict, as for every check.
//
// The retry of a refused reply follows the shared rule; its count starts again with each verify
// session, at `started` in run.json (lib/verify.mjs runChecks).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { attemptsFile, missingReply, readLog, recordReply, runSince, standing } from './attempts.mjs'
import { changeDir } from './changes.mjs'
import { DispatchError, parseName, VERIFY_CHECKS } from './dispatch.mjs'
import { parseReply, readSchema, validateJson } from './json-schema.mjs'
import { sweepInputs } from './sweep.mjs'
import { applyCheck, C4_DIFF, c4Patches, C8_CANDIDATES, C8_DIFF, docPatchGuard, patchPaths, patchText, resolveBase, SKILLS_DIR, verifyDir } from './verify.mjs'
import { gitIn } from './workspace.mjs'
import { SPECS_DIR } from './layout.mjs'

export const SCHEMA_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'schema')
export const TITLES = { c4: 'Design and specs coherence', c8: 'Stale skills' }
export const schemaPath = (check) => join(SCHEMA_DIR, `verify-${check}.schema.json`)
export const FAIL_KINDS = ['exec-contradiction', 'prose-edit-below-requirements', 'disposition-contradicted', 'disposition-missing', 'old-path-reachable']
// Drift between two documents is a warning (schema/instructions/verify.md, verify c4): a decision
// no requirement traces, and a requirement that contradicts a decision, are drift between the
// design and the specs.
export const WARN_KINDS = ['doc-drift', 'prose-edit-unstated', 'decision-untraced', 'requirement-contradicts-decision']

const attempt = (fn) => {
  try {
    return fn()
  } catch {
    return null
  }
}
const readOr = (path) => attempt(() => readFileSync(path, 'utf8'))
const rawGit = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 })
const short = (sha) => sha.slice(0, 7)
const REQUIREMENTS = /^##\s+Requirements\s*$/i
const SPEC_FILE = new RegExp(`^${SPECS_DIR}/([^/]+)/spec\\.md$`)

// ---------------------------------------------------------------- what the script lists

// Where one commit's edit of a capability spec lies: `below` when a hunk touches the
// `## Requirements` heading or anything after it, when the commit adds or deletes the file, or
// when it removes the heading; `above` otherwise.
function editPosition(root, sha, file) {
  const post = attempt(() => rawGit(root, 'show', `${sha}:${file}`))
  const pre = attempt(() => rawGit(root, 'show', `${sha}^:${file}`))
  if (post === null || pre === null) return 'below'
  const header = post.split('\n').findIndex((l) => REQUIREMENTS.test(l)) + 1
  if (header === 0) return pre.split('\n').some((l) => REQUIREMENTS.test(l)) ? 'below' : 'above'
  const diff = rawGit(root, 'diff', '--no-color', '--no-ext-diff', '-U0', `${sha}^`, sha, '--', file)
  for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1])
    const count = m[2] === undefined ? 1 : Number(m[2])
    // A pure deletion (+c,0) removed lines after new line c.
    const last = count === 0 ? start : start + count - 1
    if (last >= header) return 'below'
  }
  return 'above'
}

// The commits of the change's range that edit `adf/specs/<capability>/spec.md`, oldest
// first: [{ capability, commit, file, position: above | below }].
export function proseEditsIn(root, change) {
  const git = gitIn(root)
  const base = resolveBase(root, change, git)
  if (base.error) throw new Error(`no commit range: ${base.error}`)
  const log = rawGit(root, 'log', '--no-renames', '--name-only', '--format=%x1e%H', `${base.ref}..HEAD`, '--', SPECS_DIR)
  const out = []
  for (const chunk of log.split('\x1e').map((c) => c.trim()).filter(Boolean).reverse()) {
    const [sha, ...files] = chunk.split('\n').map((l) => l.trim())
    for (const file of files) {
      const m = SPEC_FILE.exec(file)
      if (m) out.push({ capability: m[1], commit: sha, file, position: editPosition(root, sha, file) })
    }
  }
  return out
}

// The REMOVED and RENAMED requirements of the change's deltas, keyed as the sweep keys them
// (a RENAMED requirement by its TO name): [{ op, requirement, from?, spec, codeDisposition }].
export function removalsOf(root, change) {
  return sweepInputs(root, change).removedOrRenamed.map((r) => ({
    op: r.op,
    requirement: r.requirement ?? r.from,
    ...(r.from ? { from: r.from } : {}),
    spec: r.spec,
    codeDisposition: r.codeDisposition
  }))
}

function hasMarkdown(dir) {
  if (!existsSync(dir)) return false
  return readdirSync(dir, { withFileTypes: true }).some((e) => (e.isDirectory() ? hasMarkdown(join(dir, e.name)) : e.name.endsWith('.md')))
}

// The case c4 covers, from the change's files: null when neither a design nor a delta exists,
// where either reading stands.
export function c4Case(root, change) {
  const dir = changeDir(root, change)
  const design = existsSync(join(dir, 'design.md'))
  const deltas = hasMarkdown(join(dir, 'specs'))
  if (design && deltas) return 'both'
  if (design) return 'no-deltas'
  if (deltas) return 'no-design'
  return null
}

// The Files in scope of the c4 prompt, absolute: the change's design.md, specs/, tasks.md and
// plan.md, and <verify>/developer.txt when it exists, since the checks run with the developer are
// recorded runs. An `untestable` reply cites a line of one of these files.
export function c4Scope(root, change) {
  const dir = changeDir(root, change)
  const developer = join(verifyDir(root, change), 'developer.txt')
  return [join(dir, 'design.md'), join(dir, 'specs'), join(dir, 'tasks.md'), join(dir, 'plan.md'), ...(existsSync(developer) ? [developer] : [])]
}

// What the c4 prompt names and its reply is checked against.
export function c4Inputs(root, change) {
  return { case: c4Case(root, change), proseEdits: proseEditsIn(root, change), removals: removalsOf(root, change), scope: c4Scope(root, change) }
}

export const candidatesFile = (root, change) => join(verifyDir(root, change), C8_CANDIDATES)

// The candidate lines verify.mjs prompts listed: [{ file, line, text }].
export function c8Inputs(root, change) {
  const file = candidatesFile(root, change)
  const text = readOr(file)
  if (text === null) throw new DispatchError(`no ${file}: run verify.mjs prompts (or skill-candidates) first`)
  return { candidates: JSON.parse(text).candidates }
}

// ---------------------------------------------------------------- check and compute

// Whether `path` lies under the directory `dir`.
const under = (dir, path) => {
  const rel = relative(dir, path)
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}
// The lines of a file; a final newline ends the last line.
const lineCount = (text) => (text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0))

// The errors of the `untestable` citations of `exercised`. A path is given relative to <root>, so
// the committed record names no host path, and is compared in its normal form (`./a.md` is
// `a.md`). It must be an existing, committed file that is an entry of the Files in scope or lies
// under one (specs/), and the line must be within it. A context with no scope lists no file.
function untestableErrors(exercised, { root, scope = [] }) {
  const errors = []
  const listed = scope.map((entry) => relative(root, entry))
  exercised.forEach((e, i) => {
    if (!e.untestable) return
    const path = `$.exercised[${i}].untestable`
    if (e.exercisedBy !== null) return errors.push(`${path}: ${e.path} was exercised, so it records no reason`)
    const { file, line } = e.untestable.where
    const abs = resolve(root, file)
    if (isAbsolute(file)) return errors.push(`${path}.where.file: an absolute path is refused; give it relative to the root, as ${rel(root, abs)}`)
    const cited = relative(root, abs)
    const inScope = listed.some((entry) => cited === entry || under(entry, cited))
    if (!inScope || !attempt(() => statSync(abs).isFile())) return errors.push(`${path}.where.file: ${file} is not a file of the Files in scope`)
    // The record cites committed text: an untracked or modified file is not a record yet. A file
    // git ignores (developer.txt, under .superpowers/) has nothing to commit.
    if (rawGit(root, 'status', '--porcelain', '--untracked-files=all', '--', cited).trim()) {
      return errors.push(`${path}.where.file: ${file} has uncommitted changes; commit it, run verify.mjs run and dispatch verify c4 again`)
    }
    const lines = lineCount(readFileSync(abs, 'utf8'))
    if (line > lines) errors.push(`${path}.where.line: ${file} has ${lines} line(s), not ${line}`)
  })
  return errors
}

// The errors of one finding's patch, `at` the finding's place in the reply. Only a doc-drift
// carries one. The record renders the finding's `where`, so each file of it is given relative to
// <root>: an absolute one would put a host path in the record. Each path the patch edits is
// compared in its normal form relative to <root>, as the `where` files are (`./lib/a.mjs` is
// `lib/a.mjs`), and must be one of them. The guard verify.mjs doc-edit runs again
// (lib/verify.mjs docPatchGuard) refuses what a doc edit never touches: a dot path, a file under
// adf/ but the change's own design.md, a file not tracked by that exact name, a binary file, and a
// creation, deletion, rename, copy or mode change. The patch must apply in <root> as it stands.
function patchErrors(finding, at, { root, change }) {
  const path = `${at}.patch`
  if (finding.kind !== 'doc-drift') return [`${path}: only a doc-drift finding carries a patch`]
  const absolute = finding.where.flatMap((w, j) => (isAbsolute(w.file) ? [`${at}.where[${j}].file: an absolute path is refused; give it relative to the root, as ${rel(root, w.file)}`] : []))
  if (absolute.length) return absolute
  const patch = patchText(finding.patch)
  let guard
  try {
    guard = docPatchGuard(root, change, patch)
  } catch (error) {
    return [`${path}: git apply cannot read it: ${String(error.stderr || error.message).trim()}`]
  }
  const named = finding.where.map((w) => rel(root, resolve(root, w.file)))
  const errors = [
    ...guard.paths.filter((p) => !named.includes(p)).map((p) => `${path}: it edits ${p}, a file the finding's where does not name`),
    ...guard.errors.map((e) => `${path}: ${e}`)
  ]
  if (errors.length) return errors
  const failed = applyCheck(root, patch)
  return failed ? [`${path}: git apply --check refuses it in ${root}: ${failed}`] : []
}

// Each listed key answered exactly once: the errors, with `path` the reply's array.
function answered(path, given, listed, describe) {
  const errors = []
  const seen = new Set()
  given.forEach((key, i) => {
    if (key === null) return
    if (!listed.includes(key)) errors.push(`${path}[${i}]: ${describe(key)} is not one the script listed`)
    else if (seen.has(key)) errors.push(`${path}[${i}]: ${describe(key)} is answered twice`)
    seen.add(key)
  })
  for (const key of listed) if (!seen.has(key)) errors.push(`${path}: ${describe(key)} is not answered`)
  return errors
}

const c4 = {
  check(reply, ctx) {
    const errors = []
    if (ctx.case !== null && reply.case !== ctx.case) errors.push(`$.case: the change's files give "${ctx.case}", not "${reply.case}"`)
    const patches = []
    reply.findings.forEach((f, i) => {
      if (f.kind === 'doc-drift' && f.where.length < 2) errors.push(`$.findings[${i}].where: a doc-drift names both sides, a file and a line on each`)
      if (f.patch === undefined) return
      const refused = patchErrors(f, `$.findings[${i}]`, ctx)
      errors.push(...refused)
      if (refused.length === 0) patches.push(patchText(f.patch))
    })
    if (errors.length === 0 && patches.length > 1) {
      const failed = applyCheck(ctx.root, patches.join(''))
      if (failed) errors.push(`$.findings: the doc-drift patches do not apply together (git apply --check: ${failed}); give the edits of one file as one patch`)
    }
    const full = (sha) => attempt(() => gitIn(ctx.root)('rev-parse', '--verify', '--quiet', `${sha}^{commit}`))
    const edits = reply.proseEdits.map((p, i) => {
      const sha = full(p.commit)
      if (!sha) errors.push(`$.proseEdits[${i}].commit: ${p.commit} is no commit`)
      return sha ? `${p.capability} ${sha}` : null
    })
    const listedEdits = ctx.proseEdits.map((p) => `${p.capability} ${p.commit}`)
    errors.push(...answered('$.proseEdits', edits, listedEdits, (k) => { const [cap, sha] = k.split(' '); return `the edit of ${cap} in ${short(sha)}` }))
    const removals = reply.removalAccounting.map((r) => `${r.op} ${r.requirement}`)
    errors.push(...answered('$.removalAccounting', removals, ctx.removals.map((r) => `${r.op} ${r.requirement}`), (k) => k))
    errors.push(...untestableErrors(reply.exercised, ctx))
    return errors
  },
  compute(reply, ctx) {
    const fail = []
    const warn = []
    const fix = []
    const where = (f) => f.where.map((w) => (Number.isInteger(w.line) ? `${w.file}:${w.line}` : w.file)).join(', ')
    for (const f of reply.findings) {
      if (FAIL_KINDS.includes(f.kind)) fail.push(`${f.kind} at ${where(f)}`)
      else if (f.kind === 'doc-drift' && f.patch !== undefined) fix.push(`${f.kind} at ${where(f)}`)
      else if (WARN_KINDS.includes(f.kind)) warn.push(`${f.kind} at ${where(f)}`)
    }
    const position = new Map(ctx.proseEdits.map((p) => [`${p.capability} ${p.commit}`, p.position]))
    const proseEdits = reply.proseEdits.map((p) => {
      const commit = gitIn(ctx.root)('rev-parse', `${p.commit}^{commit}`)
      return { capability: p.capability, commit, position: position.get(`${p.capability} ${commit}`), reason: p.reason }
    })
    for (const p of proseEdits) {
      if (p.position === 'below') fail.push(`an edit of ${p.capability} at or below ## Requirements in ${short(p.commit)}`)
      else if (p.reason === null) warn.push(`an edit of ${p.capability} in ${short(p.commit)} with no stated reason`)
    }
    const spec = new Map(ctx.removals.map((r) => [`${r.op} ${r.requirement}`, r]))
    for (const r of reply.removalAccounting) {
      const name = `${r.op} ${r.requirement}`
      if (r.disposition === null || spec.get(name)?.codeDisposition === null) fail.push(`${name} has no Code Disposition`)
      if (!r.holds) fail.push(`the code contradicts the disposition of ${name}`)
      if (r.oldPathReachable) fail.push(`the old path of ${name} is still reachable`)
    }
    for (const e of reply.exercised) {
      if (e.exercisedBy !== null) continue
      if (e.untestable) warn.push(`nothing exercised ${e.mechanism}: ${e.path}`)
      else fail.push(`nothing exercised ${e.mechanism}: ${e.path}, and no file records why no test can`)
    }
    const verdict = fail.length ? 'fail' : warn.length ? 'warn' : 'pass'
    return { check: 'c4', verdict, summary: summaryOf(fail, warn, reply.summary, fix), fail, warn, fix, proseEdits }
  }
}

// The summary a section shows: what fails, what warns and, for c4, the doc edits, which a pass
// would hide otherwise, then the reply's own text.
function summaryOf(fail, warn, text, fix = []) {
  const parts = []
  if (fail.length) parts.push(`fails: ${fail.join('; ')}`)
  if (warn.length) parts.push(`warns: ${warn.join('; ')}`)
  if (fix.length) parts.push(`doc edits: ${fix.join('; ')}`)
  return parts.length ? `${parts.join('. ')}. ${text}` : text
}

const c8 = {
  check(reply, ctx) {
    const errors = []
    const keys = reply.candidates.map((c) => `${c.file}:${c.line}`)
    errors.push(...answered('$.candidates', keys, ctx.candidates.map((c) => `${c.file}:${c.line}`), (k) => `the candidate ${k}`))
    const patches = []
    reply.candidates.forEach((c, i) => {
      const path = `$.candidates[${i}].patch`
      if (c.class !== 'CONFIRMED') {
        if (c.patch !== undefined) errors.push(`${path}: only a CONFIRMED item carries a patch`)
        return
      }
      const patch = patchText(c.patch)
      let paths
      try {
        paths = patchPaths(ctx.root, patch)
      } catch (error) {
        return errors.push(`${path}: git apply cannot read it: ${String(error.stderr || error.message).trim()}`)
      }
      const outside = paths.filter((p) => !p.startsWith(SKILLS_DIR))
      if (outside.length) return errors.push(`${path}: it touches paths outside ${SKILLS_DIR}: ${outside.join(', ')}`)
      if (!paths.includes(c.file)) errors.push(`${path}: it does not edit ${c.file}, the candidate's skill file`)
      const failed = applyCheck(ctx.root, patch)
      if (failed) errors.push(`${path}: git apply --check refuses it in ${ctx.root}: ${failed}`)
      patches.push(patch)
    })
    if (errors.length === 0 && patches.length > 1) {
      const failed = applyCheck(ctx.root, patches.join(''))
      if (failed) errors.push(`$.candidates: the CONFIRMED patches do not apply together (git apply --check: ${failed}); give the edits of one file as one patch`)
    }
    return errors
  },
  compute(reply) {
    const of = (cls) => reply.candidates.filter((c) => c.class === cls).map((c) => ({ file: c.file, line: c.line }))
    const confirmed = of('CONFIRMED')
    const plausible = of('PLAUSIBLE')
    const fail = confirmed.map((c) => `CONFIRMED ${c.file}:${c.line}`)
    const warn = plausible.map((c) => `PLAUSIBLE ${c.file}:${c.line}`)
    const verdict = fail.length ? 'fail' : warn.length ? 'warn' : 'pass'
    return { check: 'c8', verdict, summary: summaryOf(fail, warn, reply.summary), fail, warn, confirmed, plausible }
  }
}

const CHECKERS = { c4, c8 }

// What the checker of `check` reads besides the reply.
export function verifyContext(root, change, check) {
  return { root, change, ...(check === 'c4' ? c4Inputs(root, change) : c8Inputs(root, change)) }
}

// One reply's text checked as `verify <check>`: { valid, errors, result, fenced, reply }.
// `context` is the verifyContext, or a function giving it, called once the schema accepts the reply.
export function checkVerifyReply(check, text, context) {
  if (!Object.hasOwn(CHECKERS, check)) throw new DispatchError(`verify ${check} has no reply checker; known: ${Object.keys(CHECKERS).join(', ')}`)
  const parsed = parseReply(text)
  const refuse = (errors) => ({ valid: false, errors, result: null, fenced: parsed.fenced, reply: parsed.reply })
  if (parsed.errors.length) return refuse(parsed.errors)
  const errors = validateJson(readSchema(schemaPath(check)), parsed.reply)
  if (errors.length) return refuse(errors)
  const ctx = typeof context === 'function' ? context() : context
  const checked = CHECKERS[check].check(parsed.reply, ctx)
  if (checked.length) return refuse(checked)
  return { valid: true, errors: [], result: CHECKERS[check].compute(parsed.reply, ctx), fenced: parsed.fenced, reply: parsed.reply }
}

// ---------------------------------------------------------------- record

// The time the current verify session started (run.json `started`, its `at` for a run.json written
// before the field), or a refusal when no run is recorded.
export function sessionStart(root, change) {
  const text = readOr(join(verifyDir(root, change), 'run.json'))
  if (text === null) throw new DispatchError(`no ${join(verifyDir(root, change), 'run.json')}: run verify.mjs run first`)
  return runSince(root, change, 'verify')
}

const rel = (root, path) => relative(root, path).split('\\').join('/')

// `dispatch.mjs reply` for `verify c4` and `verify c8`: checks the reply, records its event, and on
// a valid one writes the section `<verify>/<id>.json` { id, title, verdict, summary, output, reply,
// result } (output and reply both the reply file, relative to <root>) and the reply's patches
// joined in their order: `<verify>/c8.diff` from the CONFIRMED items of c8, `<verify>/c4.diff` from
// the doc-drift findings of c4, removed when there is none. `result.diff` is that file relative to
// <root>, or null. Returns recordReply's result with `result` and `section`.
// A missing reply file keeps `prose`, read through `transcripts` (lib/attempts.mjs missingReply).
export function recordVerifyReply(rootArg, change, { name, file, resume = true, now = new Date().toISOString(), transcripts = {} }) {
  const root = resolve(rootArg)
  const parts = parseName(name)
  if (parts?.role !== 'verify' || !Object.hasOwn(VERIFY_CHECKS, parts.check)) throw new DispatchError(`"${name}" is not a verify dispatch name`)
  const { check } = parts
  const since = sessionStart(root, change)
  const path = resolve(root, file)
  const stopped = standing(readLog(attemptsFile(root, change)), name, { since }).next === 'stop'
  if (stopped) return recordReply(root, change, { name, file: path, since, now })
  const text = readOr(path)
  const checked = text === null ? { valid: false, result: null, ...missingReply(path, { name, repoPath: root, ...transcripts }) } : checkVerifyReply(check, text, () => verifyContext(root, change, check))
  const result = checked.valid ? checked.result : undefined
  const dir = verifyDir(root, change)
  const diff = join(dir, check === 'c8' ? C8_DIFF : C4_DIFF)
  // c4Patches gives the text verify.mjs doc-edit compares c4.diff with.
  const joined = !checked.valid ? '' : check === 'c8' ? checked.reply.candidates.filter((c) => c.class === 'CONFIRMED').map((c) => patchText(c.patch)).join('') : c4Patches(checked.reply)
  if (checked.valid) result.diff = joined ? rel(root, diff) : null
  const recorded = recordReply(root, change, { name, file: path, errors: checked.errors, result, prose: checked.prose, resume, since, now })
  if (!checked.valid) return recorded
  mkdirSync(dir, { recursive: true })
  if (joined) writeFileSync(diff, joined)
  else rmSync(diff, { force: true })
  const section = { id: check, title: TITLES[check], verdict: result.verdict, summary: result.summary, output: rel(root, path), reply: rel(root, path), result }
  const sectionFile = join(dir, `${check}.json`)
  writeFileSync(sectionFile, `${JSON.stringify(section, null, 2)}\n`)
  return { ...recorded, result, section: rel(root, sectionFile) }
}
