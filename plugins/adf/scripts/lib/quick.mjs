// The quick task's candidates: the large-item filter, and the estimate, which is one read-only
// `quick-estimate` agent over every candidate that is left. Both run in the main checkout before
// the change's worktree exists. The scope is the one `scope.mjs gather` wrote (lib/scope.mjs);
// the estimate's verdicts for the tracker issues go through scope.mjs `answer`, so `scope.mjs
// start` reads them as it reads a checked item's.
//
// State: <main>/.superpowers/sdd/<change>/quick/ (gitignored): estimate-input.md, the prompt
// with its candidates and the reply schema; replies/estimate.json, the agent's reply; and
// estimate.json, the reply once it passed the check. The change's own worktree keeps the same
// directory for tests.json, the last run of the affected tests command (`tests`). marks.json holds
// the time `estimate-input` ran, `{ estimate }`: the change's ledger does not exist yet, and
// `propose.mjs create --schema quick` writes the `estimate` session record at that time.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dependentsOf, placeFiles } from './affected-tests.mjs'
import { changeMeta, CHANGES_DIR } from './changes.mjs'
import { FILES, quote } from './commit.mjs'
import { dispatchFields, QUICK_ROLES, sddDir, withPreamble } from './dispatch.mjs'
import { SETTINGS_FILE } from './layout.mjs'
import { getSetting } from './settings.mjs'
import { mainCheckout } from './installed.mjs'
import { parseReply, readSchema, validateJson } from './json-schema.mjs'
import { readRecords } from './ledger.mjs'
import { baseRef } from './plan-symbols.mjs'
import { quickBehaviour } from './schema.mjs'
import { deltaCapabilities } from './specs.mjs'
import { answer, readScope, Refusal, renderSkeleton, scopeKeys, select, writeScope } from './scope.mjs'

export { Refusal }

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
export const ESTIMATE_SCHEMA = join(PLUGIN_ROOT, 'schema', QUICK_ROLES['quick-estimate'].schema)
const PROMPT = join(PLUGIN_ROOT, 'schema', 'prompts', 'quick-estimate.md')
export const MAX_FILES = 3
export const ESTIMATE_NAME = 'quick-estimate'
const CHANGE = /^[a-z0-9]+(-[a-z0-9]+)*$/

const refuse = (message, extra) => {
  throw new Refusal(message, extra)
}

export const quickDir = (main, change) => join(sddDir(main, change), 'quick')
export const MARKS_FILE = 'marks.json'

// The time `estimate-input` ran for the change, or null before it did.
export function estimateMark(main, change) {
  try {
    const at = JSON.parse(readFileSync(join(quickDir(main, change), MARKS_FILE), 'utf8')).estimate
    return typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? at : null
  } catch {
    return null
  }
}

function load(root, change) {
  if (!CHANGE.test(change ?? '')) refuse(`"${change ?? ''}" is not a kebab-case change name`)
  const main = mainCheckout(root)
  const scope = readScope(main, change)
  if (!scope) refuse(`${change} has no scope yet; run scope.mjs gather --change ${change} first`)
  return { main, scope }
}

// The distinct files of a debt entry's anchors, each `path:line` or a bare path.
const anchorFiles = (item) => new Set((item.anchors ?? []).map((a) => a.split(':')[0].trim()).filter(Boolean))

// Why a candidate is too large for a quick task, or null: a tracker epic or story; a debt entry
// that is not a defect; a debt entry anchored in more than MAX_FILES files.
function largeReason(item) {
  if (item.source === 'tracker') return item.kind === 'epic' || item.kind === 'story' ? `kind ${item.kind}` : null
  if (item.class !== 'defect') return `class ${item.class}`
  const files = anchorFiles(item).size
  return files > MAX_FILES ? `${files} files` : null
}

// The scope's items that are too large, in scope order: [{ key, reason }]. An excluded item is
// no candidate.
export const largeItems = (scope) => scope.items.filter((i) => i.state !== 'excluded').flatMap((i) => {
  const reason = largeReason(i)
  return reason === null ? [] : [{ key: i.key, reason }]
})

const candidatesOf = (scope) => scope.items.filter((i) => i.state !== 'excluded')

// Excludes each large candidate as `scope.mjs select --exclude` does. A key the developer named
// is never excluded: its item gets a flag line instead, once. A debt entry whose Tracker key the
// developer named mirrors that issue, so it counts as named too; its first flag says to take it
// with the issue, since archive resolves only a taken entry.
export function filter(root, change) {
  const { main, scope } = load(root, change)
  const named = new Set(scope.from?.keys ?? [])
  const mirrors = (item) => item.source === 'debt' && named.has(item.tracker)
  const large = new Map(largeItems(scope).map((l) => [l.key, l.reason]))
  const excluded = []
  const flagged = []
  const flag = (item, text) => {
    if (!item.flags.includes(text)) item.flags.push(text)
    flagged.push({ key: item.key, flag: text })
  }
  for (const item of candidatesOf(scope)) {
    if (mirrors(item)) flag(item, `${item.key} mirrors ${item.tracker}, a key you named; take it with ${item.tracker}`)
    if (!large.has(item.key)) continue
    const reason = large.get(item.key)
    if (named.has(item.key) || mirrors(item)) flag(item, `${item.key} looks too large for a quick task (${reason})`)
    else excluded.push({ key: item.key, reason })
  }
  if (flagged.length) writeScope(main, change, scope)
  if (excluded.length) select(root, change, { exclude: excluded.map(({ key, reason }) => ({ key, reason: `too large for a quick task (${reason})` })) })
  const left = candidatesOf(readScope(main, change)).map((i) => i.key)
  return { ok: true, change, step: 'filter', excluded, flagged, candidates: left, next: left.length ? `estimate-input: quick.mjs estimate-input --change ${change}` : 'no candidate is left for a quick task; take the rest to /adf:propose' }
}

// The estimate's input and prompt in one file: the prompt, each candidate with its file, and the
// reply schema. { ok, file, name, ... } with the dispatch fields.
export function estimateInput(root, change, { runtime = 'claude-code', now = new Date() } = {}) {
  const { main, scope } = load(root, change)
  const candidates = candidatesOf(scope)
  if (candidates.length === 0) refuse('no candidate is left to estimate')
  let levelModels
  try {
    levelModels = getSetting(main, 'levelModels')
  } catch (error) {
    refuse(error.message)
  }
  const dir = quickDir(main, change)
  mkdirSync(join(dir, 'replies'), { recursive: true })
  const file = join(dir, 'estimate-input.md')
  const replyFile = join(dir, 'replies', 'estimate.json')
  const level = QUICK_ROLES['quick-estimate'].level
  const agent = dispatchFields(level, runtime, levelModels)
  const prompt = renderSkeleton(PROMPT, { name: ESTIMATE_NAME, level, change, inputFile: file, replyFile, schema: ESTIMATE_SCHEMA })
  const abs = (rel) => join(main, rel)
  const lines = candidates.map((i) => {
    const where = i.source === 'tracker' ? `file ${i.file ? abs(i.file) : 'none'}` : `files ${(i.files ?? []).map(abs).join(', ') || 'none'}; anchors ${(i.anchors ?? []).join(', ')}`
    return `- \`${i.key}\` (${i.source}, ${i.kind}${i.class ? `, ${i.class}` : ''}): ${i.title}; ${where}${i.flags?.length ? `; flags: ${i.flags.join(' | ')}` : ''}`
  })
  const text = `${prompt.trimEnd()}\n\n## Candidates\n\n${lines.join('\n')}\n\n## Reply schema\n\n\`\`\`json\n${readFileSync(ESTIMATE_SCHEMA, 'utf8').trimEnd()}\n\`\`\`\n`
  writeFileSync(file, withPreamble(text, agent.preamble))
  writeFileSync(join(dir, MARKS_FILE), `${JSON.stringify({ estimate: now.toISOString() }, null, 2)}\n`)
  return { ok: true, change, step: 'estimate-input', file, name: ESTIMATE_NAME, ...agent.fields, worktree: main, replyFile, candidates: candidates.map((i) => i.key), next: `dispatch ${ESTIMATE_NAME} read-only with ${file}; then quick.mjs estimate-check --change ${change} --file ${replyFile}` }
}

// The rules the schema cannot state, for a reply that passed it. Returns the errors.
function checkEstimate(reply, candidates) {
  const errors = []
  const byKey = new Map(candidates.map((i) => [i.key, i]))
  const seen = new Set()
  reply.items.forEach((r, n) => {
    if (!byKey.has(r.key)) errors.push(`items[${n}] names ${r.key}, which is not a candidate; the candidates: ${[...byKey.keys()].join(', ')}`)
    else if (seen.has(r.key)) errors.push(`${r.key} is estimated twice`)
    seen.add(r.key)
  })
  for (const key of byKey.keys()) if (!seen.has(key)) errors.push(`candidate ${key} is not estimated`)
  for (const r of reply.items) {
    const item = byKey.get(r.key)
    if (!item) continue
    if (r.verdict === 'corrected' && (r.corrections ?? []).length === 0) errors.push(`${r.key} has the verdict corrected and lists no correction`)
    if (item.source === 'tracker' && r.fit === 'quick' && r.verdict === undefined) errors.push(`${r.key} is a tracker issue marked quick and has no verdict`)
  }
  return errors
}

export function estimateCheck(root, change, { file }) {
  const { main, scope } = load(root, change)
  const fail = (errors) => ({ ok: false, valid: false, change, errors, next: 'retry: send the errors to the same agent once; a second refusal stops, and the candidates go to /adf:propose' })
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return fail([`no reply file at ${file}`])
  }
  const parsed = parseReply(text)
  const errors = [...parsed.errors]
  if (parsed.reply !== null) {
    const schemaErrors = validateJson(readSchema(ESTIMATE_SCHEMA), parsed.reply)
    errors.push(...schemaErrors)
    if (schemaErrors.length === 0) errors.push(...checkEstimate(parsed.reply, candidatesOf(scope)))
  }
  if (errors.length) return fail(errors)
  const items = parsed.reply.items
  for (const r of items) {
    const item = scope.items.find((i) => i.key === r.key)
    if (item.source !== 'tracker' || r.verdict === undefined) continue
    // The check `answer` and `start` read: no question, the corrections as the verdict gave them.
    // A quick correction is one text: it is the correction's `now`, with no subject (`what`).
    item.check = { verdict: r.verdict, requirements: [], bug: null, corrections: (r.corrections ?? []).map((c) => ({ what: '', was: '', now: c })), questions: [], checked: [], reply: `.superpowers/sdd/${change}/quick/estimate.json` }
    item.verdict = null
  }
  writeScope(main, change, scope)
  for (const r of items) {
    const item = scope.items.find((i) => i.key === r.key)
    if (item.source === 'tracker' && r.verdict !== undefined) answer(root, change, { key: r.key, verdict: r.verdict, reason: r.verdict === 'obsolete' ? r.reason : null })
  }
  mkdirSync(quickDir(main, change), { recursive: true })
  writeFileSync(join(quickDir(main, change), 'estimate.json'), `${JSON.stringify({ items }, null, 2)}\n`)
  return { ok: true, valid: true, change, step: 'estimate-check', items, next: items.some((r) => r.fit === 'quick') ? 'show the estimate to the developer; take the quick items with scope.mjs select' : 'no candidate fits a quick task; take them to /adf:propose' }
}

// The check id of the developer's yes to a behaviour change, a `ruling --check` of the ledger.
export const BEHAVIOUR_RULING = 'quick-behaviour'

// The quick-behaviour gate: a quick.md that says `**Behaviour:** changed` needs a delta spec, so
// that the main specs follow the behaviour, and the developer's yes in the ledger.
// A change of schema version 1 is from before the line, so it may lack it.
// { ok, findings: [{ message }] }.
export function checkQuickBehaviour(root, change) {
  const file = join(root, CHANGES_DIR, change, 'quick.md')
  const behaviour = quickBehaviour(existsSync(file) ? readFileSync(file, 'utf8') : '')
  const findings = []
  const form = 'one line, `**Behaviour:** unchanged` or `**Behaviour:** changed`'
  if (behaviour === null) findings.push({ message: `the behaviour in quick.md must be ${form}` })
  if (behaviour === undefined && (changeMeta(root, change).schemaVersion ?? 1) >= 2) findings.push({ message: `quick.md has no "**Behaviour:**" line; end ## Scope with ${form}` })
  if (behaviour === 'changed') {
    if (deltaCapabilities(root, change).length === 0) findings.push({ message: 'the change changes behaviour and has no delta spec; write specs/<capability>/spec.md first' })
    if (!readRecords(root, change).some((r) => r.kind === 'ruling' && r.check === BEHAVIOUR_RULING)) {
      findings.push({ message: `the developer has not approved the behaviour change; ask, and on a yes run ledger.mjs ruling --change ${change} --check ${BEHAVIOUR_RULING} --reason "<the change they approved>"` })
    }
  }
  return { ok: findings.length === 0, findings }
}

// The commit type the estimate suggests for the change: the one `type` its taken or partial
// items carry, or null with none, with two that differ, or before the estimate. Only a
// suggestion: the developer confirms it.
export function estimatedType(main, change) {
  let items
  try {
    items = JSON.parse(readFileSync(join(quickDir(main, change), 'estimate.json'), 'utf8')).items ?? []
  } catch {
    return null
  }
  const taken = new Set(scopeKeys(readScope(main, change)))
  const types = new Set(items.filter((r) => taken.has(r.key) && r.type).map((r) => r.type))
  return types.size === 1 ? [...types][0] : null
}

// ---------------------------------------------------------------- the affected tests

const OUTPUT_TAIL = 4000

const defaultRunner = (command, { cwd }) => spawnSync(command, { cwd, shell: true, encoding: 'utf8', windowsHide: true })

const gitOut = (root, ...args) => {
  const run = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (run.status !== 0) refuse(`git ${args.join(' ')} failed in ${root}: ${(run.stderr ?? '').trim() || 'no output'}`)
  return run.stdout
}

// The files the change changed: the commits since the merge base with the base branch, then the
// uncommitted tracked and untracked files, each once, those that still exist. The change's own
// directory, the settings and the state under .superpowers/ are not test input.
function changedFiles(root, change) {
  const hasRef = (name) => spawnSync('git', ['rev-parse', '--verify', '--quiet', name], { cwd: root }).status === 0
  const ref = baseRef(changeMeta(root, change), hasRef)
  const base = gitOut(root, 'merge-base', ref, 'HEAD').trim()
  const committed = gitOut(root, 'diff', '--name-only', '-z', `${base}..HEAD`).split('\0')
  const entries = gitOut(root, 'status', '--porcelain=v1', '-z', '-uall').split('\0')
  const dirty = []
  for (let n = 0; n < entries.length; n++) {
    const entry = entries[n]
    if (entry.length < 4) continue
    dirty.push(entry.slice(3))
    if (/[RC]/.test(entry.slice(0, 2))) n++ // a rename or copy names its source in the next entry
  }
  const own = `${CHANGES_DIR}/${change}/`
  const code = (p) => p && !p.startsWith(own) && p !== SETTINGS_FILE && !p.startsWith('.superpowers/')
  return [...new Set([...committed, ...dirty].filter(code))].filter((p) => existsSync(join(root, p)))
}

// Runs the settings' affected tests command in the change worktree on the files the change
// changed, `{files}` replaced by them, through the platform shell: the command is the developer's
// own line in the settings. A map of directories to commands (lib/affected-tests.mjs) runs each
// command in its directory, all of them even after a failure; the result then names the `runs`,
// the `uncovered` files, which no directory takes, and the `dependents`, the packages that depend
// on a changed one and did not run. No command runs nothing and waits for a proposal. The run is
// recorded in quick/tests.json with HEAD.
export function tests(root, change, { runner = defaultRunner } = {}) {
  if (!CHANGE.test(change ?? '')) refuse(`"${change ?? ''}" is not a kebab-case change name`)
  const top = resolve(root)
  let setting = null
  try {
    setting = getSetting(top, 'affectedTestsCommand')
  } catch (error) {
    refuse(error.message)
  }
  if (setting === null) {
    return { ok: true, change, step: 'tests', waiting: `the affected tests command: propose one from the project's test runner, and record it as affectedTestsCommand in ${SETTINGS_FILE} on the developer's yes` }
  }
  const changed = changedFiles(top, change)
  if (changed.length === 0) return { ok: true, change, step: 'tests', skipped: 'no changed files' }
  const commit = gitOut(top, 'rev-parse', 'HEAD').trim()
  const execute = (template, files, cwd) => {
    const command = template.replaceAll(FILES, files.map(quote).join(' '))
    const result = runner(command, { cwd })
    return { command, status: result.status ?? 1, output: `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? String(result.error.message) : ''}`.slice(-OUTPUT_TAIL) }
  }
  const record = (value) => {
    const dir = quickDir(top, change)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'tests.json'), `${JSON.stringify(value, null, 2)}\n`)
  }
  if (typeof setting === 'string') {
    const { command, status, output } = execute(setting, changed, top)
    record({ command, commit, status, output })
    return { ok: status === 0, change, step: 'tests', command, commit, status }
  }
  const { runs: placed, uncovered } = placeFiles(setting, changed)
  const runs = placed.map(({ dir, template, files }) => ({ dir, ...execute(template, files, join(top, dir)) }))
  const dependents = dependentsOf(top, setting, runs.map((r) => r.dir), uncovered)
  const failed = runs.filter((r) => r.status !== 0)
  // With no run there is no exit code: nothing was tested, and the review record says so.
  const status = runs.length === 0 ? null : (failed[0]?.status ?? 0)
  const command = runs.map((r) => `${r.dir}: ${r.command}`).join('; ') || 'none: no changed file is under a directory of affectedTestsCommand'
  const output = (failed.length > 0 ? failed : runs).map((r) => `== ${r.dir}\n${r.output}`).join('\n').slice(-OUTPUT_TAIL)
  record({ command, commit, status, output, runs, uncovered, dependents })
  return { ok: failed.length === 0, change, step: 'tests', command, commit, status, runs: runs.map(({ output: _, ...r }) => r), uncovered, dependents }
}
