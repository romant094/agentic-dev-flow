// The residual of the audit: the findings the update loop could not close. One read-only agent
// judges them (`deps-residual`), the developer rules on each, and `applyRulings` carries the
// rulings out through the same batch runner as the loop.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { commitPaths } from '../commit.mjs'
import { dispatchFields, DEPS_ROLES, withPreamble } from '../dispatch.mjs'
import { parseReply, readSchema, validateJson } from '../json-schema.mjs'
import { CHANGES_DIR, ROOT } from '../layout.mjs'
import { renderSkeleton } from '../scope.mjs'
import { depsOf, getSetting, readSettings } from '../settings.mjs'
import { applyBatch, updateEntries } from './apply.mjs'
import { closedIn, parseLock, readLock } from './lock.mjs'
import { Refusal } from './baseline.mjs'
import { changedPaths, depsSdd, PNP_FILES, readRecord, recordsDir, step, writeRecord } from './exec.mjs'
import { refuseMain } from './isolate.mjs'
import { chooseManager, COMMANDS, LOCKFILES } from './manager.mjs'
import { lastPlanRound, lastScanRound, rulingSites } from './sites.mjs'
import { OPEN_STATES, openState, rulingRecord, rulingRuns } from './status.mjs'

const SCHEMA_DIR = join(import.meta.dirname, '..', '..', '..', 'schema')
export const RESIDUAL_SCHEMA = join(SCHEMA_DIR, DEPS_ROLES['deps-residual'].schema)
const PROMPT = join(SCHEMA_DIR, 'prompts', 'deps-residual.md')
export const RESIDUAL_NAME = 'deps-residual'
export const KINDS = ['major', 'override', 'patch', 'fork', 'replace', 'not_affected', 'debt']
const MAX_IMPORTS = 30
const MAX_ADVISORY = 2000

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')

// Where the worktree loads a package: [{ file, line }], cut at MAX_IMPORTS.
export function importSites(root, name) {
  const n = escapeRegex(name)
  const pattern = `(from ['"]${n}['"/]|require\\(['"]${n}['"/])`
  const out = spawnSync('git', ['grep', '-n', '-I', '-E', pattern], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (out.status !== 0) return []
  return out.stdout
    .split('\n')
    .map((l) => /^(.+?):(\d+):/.exec(l))
    .filter(Boolean)
    .map((m) => ({ file: m[1], line: Number(m[2]) }))
    .slice(0, MAX_IMPORTS)
}

// The sites that need a ruling (sites.mjs), each with its import sites and the text of every
// advisory of the site that the scan keeps (wave 3b): [{ id, text, cut? }], each text cut at
// MAX_ADVISORY characters, `cut: true` when it was.
export function residualItems(root, change) {
  const scan = readRecord(root, change, `scan-r${lastScanRound(root, change)}.json`)
  return rulingSites(root, change).map((site) => {
    const findings = (scan?.findings ?? []).filter((f) => site.keys.includes(f.key))
    const advisories = findings
      .filter((f) => typeof f.advisory === 'string' && f.advisory !== '')
      .map((f) => ({ id: f.ids?.[0] ?? String(f.key).split('#')[1] ?? f.key, text: f.advisory.slice(0, MAX_ADVISORY), ...(f.advisory.length > MAX_ADVISORY ? { cut: true } : {}) }))
    return { ...site, advisories, imports: importSites(root, site.package) }
  })
}

// The items that need a (new) ruling (Ru6): the agent judges only these.
function openItems(root, change) {
  const open = new Set(openState(root, change).sites.filter((s) => OPEN_STATES.has(s.state)).map((s) => s.key))
  return residualItems(root, change).filter((i) => open.has(i.key))
}

const needChange = (root, change) => {
  if (!existsSync(recordsDir(root, change))) throw new Refusal(`no deps records for ${change}: run deps.mjs scan and plan first`)
}

export function residualInput(root, change, { runtime = 'claude-code' } = {}) {
  needChange(root, change)
  const items = openItems(root, change)
  if (items.length === 0) return { ok: true, empty: true, items: 0, next: `nothing to judge: run deps.mjs status --change ${change} and resume at its step` }
  const levelModels = getSetting(root, 'levelModels')
  const dir = depsSdd(root, change)
  mkdirSync(join(dir, 'replies'), { recursive: true })
  const file = join(dir, 'residual-input.md')
  const replyFile = join(dir, 'replies', 'residual.json')
  const level = DEPS_ROLES[RESIDUAL_NAME].level
  const agent = dispatchFields(level, runtime, levelModels)
  // The agent dispatches none, so its Tools section carries no dispatch rule (P17).
  // N2: the prompt names the worktree root that the item paths are relative to.
  const prompt = renderSkeleton(PROMPT, { name: RESIDUAL_NAME, level, change, root, replyFile, schema: RESIDUAL_SCHEMA }, { dispatch: false })
  const text = `${prompt.trimEnd()}\n\n## Items\n\n\`\`\`json\n${JSON.stringify(items, null, 2)}\n\`\`\`\n\n## Reply schema\n\n\`\`\`json\n${readFileSync(RESIDUAL_SCHEMA, 'utf8').trimEnd()}\n\`\`\`\n`
  writeFileSync(file, withPreamble(text, agent.preamble))
  return { ok: true, file, name: RESIDUAL_NAME, ...agent.fields, worktree: root, replyFile, items: items.length, next: `dispatch ${RESIDUAL_NAME} read-only with ${file}; then deps.mjs residual-check --change ${change} --file ${replyFile}` }
}

// Why a kind cannot be carried out for an item, or null. A major update of a transitive package
// would add it as a direct dependency, and npm refuses an override of a direct one (EOVERRIDE).
function kindRefusal(item, kind) {
  if (kind === 'major' && item.direct === false) return `${item.key} is transitive: a major update would add it as a direct dependency; offer override with the major target, or replace or fork of its parent`
  if (kind === 'override' && item.direct === true) return `${item.key} is a direct dependency: npm refuses an override of it (EOVERRIDE); offer major`
  if (kind === 'override' && item.why === 'override-ambiguous') return `${item.key}: no override key pins this copy of ${item.package} alone (the root or a workspace member depends on it, or the lock file has no entry for it); offer replace, fork, patch or debt`
  return null
}

// The rules the schema cannot state, for a reply that passed it.
function checkReply(reply, items) {
  const errors = []
  const byKey = new Map(items.map((i) => [i.key, i]))
  const seen = new Set()
  for (const r of reply.items) {
    if (!byKey.has(r.key)) errors.push(`${r.key} is not an item; the items: ${[...byKey.keys()].join(', ')}`)
    else if (seen.has(r.key)) errors.push(`${r.key} is judged twice`)
    seen.add(r.key)
    const kinds = r.options.map((o) => o.kind)
    if (!kinds.includes(r.recommend)) errors.push(`${r.key} recommends ${r.recommend}, which is not one of its options (${kinds.join(', ')})`)
    if (r.options.some((o) => o.kind === 'major' && o.effort === 'large') && r.recommend === 'major') errors.push(`${r.key} recommends a large major update; it is a rebuild, so recommend another option`)
    // Ru12: only a not_affected recommendation needs the justification.
    if (r.recommend === 'not_affected' && r.justification === undefined) errors.push(`${r.key} recommends not_affected and gives no justification`)
    const item = byKey.get(r.key)
    for (const kind of new Set(kinds)) {
      const wrong = item ? kindRefusal(item, kind) : null
      if (wrong) errors.push(wrong)
    }
  }
  for (const key of byKey.keys()) if (!seen.has(key)) errors.push(`item ${key} is not judged`)
  return errors
}

export function residualCheck(root, change, { file }) {
  needChange(root, change)
  const fail = (errors) => ({ ok: false, errors, next: 'retry once with the errors; after a second refusal run decide with no recommendation' })
  let text
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return fail([`no reply file at ${file}`])
  }
  const parsed = parseReply(text)
  const errors = [...parsed.errors]
  if (parsed.reply !== null) {
    const schemaErrors = validateJson(readSchema(RESIDUAL_SCHEMA), parsed.reply)
    errors.push(...schemaErrors)
    if (schemaErrors.length === 0) errors.push(...checkReply(parsed.reply, openItems(root, change)))
  }
  if (errors.length > 0) return fail(errors)
  // Ru5: a later judgment replaces an earlier one for the same key only.
  const judged = new Map(parsed.reply.items.map((i) => [i.key, i]))
  const earlier = (readRecord(root, change, 'residual.json')?.items ?? []).filter((i) => !judged.has(i.key))
  writeRecord(root, change, 'residual.json', { ...parsed.reply, items: [...parsed.reply.items, ...earlier] })
  return { ok: true, items: parsed.reply.items, next: `show each item to the developer; record the rulings with deps.mjs decide --change ${change} --file <json>` }
}

// The developer's rulings: { rulings: [{ key, kind, note }] }: every open key (Ru6) once, and any
// other residual key at most once. They merge into decisions.json by key (Ru5); each records
// `run`, the number of `apply --rulings` runs so far, so the next run carries it out.
export function decide(root, change, { file }) {
  needChange(root, change)
  let input
  try {
    input = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return { ok: false, errors: [`${file} is unreadable: ${error.message}`] }
  }
  if (input === null || !Array.isArray(input.rulings)) return { ok: false, errors: ['the file must hold { "rulings": [...] }'] }
  // A new ruling while an update is staged would not be carried out by the staged run.
  if (readStaged(root, change)) return { ok: false, errors: ['an update is staged; run apply --rulings or unstage first'] }
  const items = residualItems(root, change)
  const byKey = new Map(items.map((i) => [i.key, i]))
  const judged = new Map((readRecord(root, change, 'residual.json')?.items ?? []).map((i) => [i.key, i.options.map((o) => o.kind)]))
  const keys = new Set(items.map((i) => i.key))
  const state = openState(root, change)
  const open = state.sites.filter((s) => OPEN_STATES.has(s.state)).map((s) => s.key)
  const errors = []
  const seen = new Set()
  for (const r of input.rulings) {
    if (!keys.has(r?.key)) {
      errors.push(`${r?.key} is not a residual item; the items: ${[...keys].join(', ')}`)
      continue
    }
    if (seen.has(r.key)) errors.push(`${r.key} has two rulings`)
    seen.add(r.key)
    const allowed = judged.get(r.key) ?? KINDS
    if (!allowed.includes(r.kind)) errors.push(`${r.key}: kind ${r.kind} is not one of ${allowed.join(', ')}`)
    else if (kindRefusal(byKey.get(r.key), r.kind)) errors.push(kindRefusal(byKey.get(r.key), r.kind))
    if (typeof r.note !== 'string') errors.push(`${r.key}: note must be a string`)
  }
  for (const key of open) if (!seen.has(key)) errors.push(`${key} has no ruling`)
  if (errors.length > 0) return { ok: false, errors }
  const fresh = new Map(input.rulings.map(({ key, kind, note }) => [key, { key, kind, note, run: state.runs }]))
  const earlier = readRecord(root, change, 'decisions.json')?.rulings ?? []
  const rulings = [...earlier.map((r) => fresh.get(r.key) ?? r), ...[...fresh.values()].filter((r) => !earlier.some((e) => e.key === r.key))]
  writeRecord(root, change, 'decisions.json', { rulings })
  // Ru6: the next step comes from the same open state as status: apply --rulings only when a fix
  // ruling waits for a run. N1: stage first when a pending major or override ruling's item needs
  // code edits, by the agent's judgement (`edits`).
  const pending = openState(root, change).sites.filter((s) => s.state === 'pending')
  const edits = new Map((readRecord(root, change, 'residual.json')?.items ?? []).map((i) => [i.key, i.edits === true]))
  const staged = pending.filter((s) => STAGE_KINDS.has(s.ruling.kind) && edits.get(s.key)).map((s) => s.key)
  const apply = `deps.mjs apply --rulings --change ${change}`
  const next = staged.length > 0 ? `deps.mjs stage --change ${change} (the update of ${staged.join(', ')} needs code edits), then ${apply}` : pending.length > 0 ? apply : `no update to carry out: run deps.mjs status --change ${change} and resume at its step`
  return { ok: true, rulings: [...fresh.values()], next }
}

const CODE_KINDS = new Set(['patch', 'fork', 'replace'])
// The kinds whose update `stage` makes, so the session can edit the code for it.
const STAGE_KINDS = new Set(['major', 'override'])
// The rulings no `apply --rulings` run has carried out yet (Ru5): the `pending` sites of the one
// open-state function (Ru6).
const pendingRulings = (root, change) => openState(root, change).sites.filter((s) => s.state === 'pending').map((s) => s.ruling)
// The kind each key of a run was carried out as (review 3): the report names it, not a later ruling.
const kindsOf = (rulings, keys) => Object.fromEntries(rulings.filter((r) => keys.includes(r.key)).map((r) => [r.key, r.kind]))
const nextRunRecord = (root, change) => rulingRecord(Math.max(0, ...rulingRuns(root, change)) + 1)

// The refusal for the rulings whose update failed or left the lock as it was (Ru2), or null.
const failedRulings = (bad) => (bad.length > 0 ? `the rulings failed: ${bad.map((b) => `${b.key} (${b.why ?? `log ${b.log}`})`).join(', ')}; rule on these keys again with deps.mjs decide` : null)
const STAGED = 'staged.json'

const stagedFile = (root, change) => join(depsSdd(root, change), STAGED)
const readStaged = (root, change) => (existsSync(stagedFile(root, change)) ? JSON.parse(readFileSync(stagedFile(root, change), 'utf8')) : null)

// The checks every rulings command shares: a change worktree, isolated, with rulings. Returns
// the rulings, the residual items by key, the settings and the manager.
function rulingsContext(root, change) {
  refuseMain(root)
  if (!existsSync(join(depsSdd(root, change), 'isolated.json'))) throw new Refusal('the worktree is not isolated: run deps.mjs isolate first')
  const decisions = readRecord(root, change, 'decisions.json')
  if (decisions === null) throw new Refusal('no decisions.json: run deps.mjs decide first')
  const settings = readSettings(root)
  const chosen = chooseManager(root, depsOf(settings).packageManager)
  if (!chosen.manager) throw new Refusal(chosen.refusal ?? chosen.ask.question)
  // Only the rulings no run has carried out yet run now.
  return { decisions: { ...decisions, rulings: pendingRulings(root, change) }, items: new Map(residualItems(root, change).map((i) => [i.key, i])), settings, manager: chosen.manager }
}

// The update entries of the major and override rulings.
function rulingEntries(decisions, items) {
  const entries = []
  for (const r of decisions.rulings) {
    const item = items.get(r.key)
    if (!item || (r.kind !== 'major' && r.kind !== 'override')) continue
    if (item.target === null) throw new Refusal(`${r.key} has no target version: a ${r.kind} ruling needs one`)
    const wrong = kindRefusal(item, r.kind)
    if (wrong) throw new Refusal(`${wrong}; run deps.mjs decide again`)
    entries.push({ key: r.key, keys: item.keys, package: item.package, version: item.version, target: item.target, kind: r.kind, direct: item.direct })
  }
  return entries
}

// The files the session changed: tracked changes and new files outside the flow's directory.
function sessionFiles(root) {
  const out = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: root, encoding: 'utf8' })
  if (out.status !== 0) throw new Refusal(`git status failed in ${root}: ${out.stderr.trim()}`)
  const parts = out.stdout.split('\0')
  const files = []
  for (let i = 0; i < parts.length; i += 1) {
    if (parts[i] === '') continue
    files.push(parts[i].slice(3))
    // A rename or a copy is followed by its old path.
    if (/^[RC]/.test(parts[i])) i += 1
  }
  return files.filter((f) => f !== '' && !f.startsWith(`${ROOT}/`))
}

const commitRulings = (root, change, { manager, applied, items, extra = [] }) => {
  const ids = [...new Set([...applied].flatMap((k) => items.get(k)?.ids ?? []))].sort()
  const records = [...rulingRuns(root, change).map(rulingRecord), 'decisions.json', 'residual.json'].filter((f) => existsSync(join(recordsDir(root, change), f)))
  const only = ['package.json', LOCKFILES[manager], ...changedPaths(root, PNP_FILES), ...extra, ...records.map((f) => join(CHANGES_DIR, change, 'deps', f))]
  // The subject names the advisories, or the ruled keys when their findings carry no id.
  const named = ids.length > 0 ? ids : [...applied].sort()
  if (named.length === 0) throw new Error('commitRulings needs at least one applied ruling')
  return commitPaths(root, { only, message: `fix(deps): apply the rulings for ${named.join(', ')}` }).commit
}

// A staged update and the session's edits: the build and the suite on the working tree, and one
// commit of all of it. A failure leaves the tree as it is for the session to fix.
function applyStaged(root, change, staged, { decisions, items, settings, manager, runner }) {
  const steps = []
  const build = depsOf(settings).buildCommand ?? null
  for (const [name, command] of [['staged-build', build], ['staged-tests', settings.wholeSuiteCommand]]) {
    if (!command) continue
    const ran = step(root, change, name, command, { runner })
    steps.push(ran)
    if (ran.status !== 0) return { ok: false, steps, refusal: `${name} failed: exit ${ran.status}, log ${ran.log}; the staged update and the edits stay in the tree: fix the code and run deps.mjs apply --rulings again, or deps.mjs unstage` }
  }
  // Proof of closure (Ru2): the lock file now against the one staged.json saved.
  const before = parseLock(manager, staged.snapshot.lock)
  const after = readLock(root, manager)
  // Each staged key is a site: staged.json keeps its entry; an older staged.json falls back to
  // the residual item, then to the key itself (name@version, no target).
  const siteOf = (key) => staged.entries?.find((e) => e.key === key) ?? items.get(key) ?? { package: key.slice(0, key.lastIndexOf('@')), version: key.slice(key.lastIndexOf('@') + 1), target: null }
  const unchanged = staged.keys.filter((k) => !closedIn(before, after, siteOf(k)))
  if (unchanged.length > 0) {
    // No commit: the edits and the staged update stay in the tree for the developer. The run is
    // a record all the same; nothing changed, so it asks for no rescan.
    const bad = unchanged.map((key) => ({ key, why: 'lock unchanged' }))
    writeRecord(root, change, nextRunRecord(root, change), { round: lastPlanRound(root, change), rescanRound: null, steps, good: [], code: [], bad, kinds: kindsOf(decisions.rulings, unchanged), commit: null })
    return { ok: false, steps, good: [], bad, commit: null, refusal: `${failedRulings(bad)}; nothing is committed, and the staged update and the edits stay in the tree: run deps.mjs unstage, or fix the update and run deps.mjs apply --rulings again` }
  }
  const code = decisions.rulings.filter((r) => CODE_KINDS.has(r.kind)).map((r) => r.key)
  const record = { round: lastPlanRound(root, change), rescanRound: lastScanRound(root, change) + 1, steps, good: staged.keys, code, bad: [], kinds: kindsOf(decisions.rulings, [...staged.keys, ...code]), commit: null }
  writeRecord(root, change, nextRunRecord(root, change), record)
  const applied = new Set([...record.good, ...code])
  const commit = commitRulings(root, change, { manager, applied, items, extra: sessionFiles(root) })
  rmSync(stagedFile(root, change), { force: true })
  return { ok: true, ...record, commit }
}

export function applyRulings(root, change, { runner } = {}) {
  const context = rulingsContext(root, change)
  const { decisions, items, settings, manager } = context
  const staged = readStaged(root, change)
  if (staged) return applyStaged(root, change, staged, { ...context, runner })
  const entries = rulingEntries(decisions, items)
  const touches = entries.length > 0 || decisions.rulings.some((r) => CODE_KINDS.has(r.kind))
  if (touches) {
    // The session's code for a patch, fork or replace ruling is already committed: a failure here
    // is its own, not the update's.
    const build = depsOf(settings).buildCommand ?? null
    for (const [name, command] of [['rulings-build', build], ['rulings-tests', settings.wholeSuiteCommand]]) {
      if (!command) continue
      const base = step(root, change, name, command, { runner })
      if (base.status !== 0) throw new Refusal(`${name} failed at HEAD before any update: exit ${base.status}, log ${base.log}`)
    }
  }
  // No ruling to carry out (a debt or not_affected ruling, or every fix carried out already):
  // no record, no commit.
  if (!touches) return { ok: true, steps: [], good: [], bad: [], commit: null, next: `no ruling to carry out: run deps.mjs status --change ${change}` }
  const batch = applyBatch(root, change, 'rulings', entries, { runner, label: 'rulings-apply' })
  const broken = entries.length === 0 ? batch.steps.find((st) => st.status !== 0) : undefined
  const codeKeys = decisions.rulings.filter((r) => CODE_KINDS.has(r.kind)).map((r) => r.key)
  // A code ruling whose build or suite broke failed with it.
  const code = broken ? [] : codeKeys
  const bad = broken ? [...batch.bad, ...codeKeys.map((key) => ({ key, log: broken.log }))] : batch.bad
  const record = { round: lastPlanRound(root, change), rescanRound: lastScanRound(root, change) + 1, steps: batch.steps, good: batch.good, code, bad, kinds: kindsOf(decisions.rulings, [...batch.good, ...code, ...bad.map((b) => b.key)]), commit: null }
  const applied = new Set([...batch.good, ...code])
  // The rulings whose update failed go back to decide.
  const failed = failedRulings(batch.bad)
  writeRecord(root, change, nextRunRecord(root, change), record)
  if (applied.size === 0 || broken) {
    const refusal = broken ? `${broken.name} failed: log ${broken.log}` : failed
    return { ok: bad.length === 0, ...record, ...(refusal ? { refusal } : {}) }
  }
  const commit = commitRulings(root, change, { manager, applied, items })
  return { ok: batch.bad.length === 0, ...record, commit, ...(failed ? { refusal: failed } : {}) }
}

// The update of the major and override rulings, with no build and no suite, so the session can
// edit the code for it before apply --rulings: writes staged.json { at, keys, entries, snapshot }.
export function stage(root, change, { runner } = {}) {
  const { decisions, items, manager } = rulingsContext(root, change)
  if (readStaged(root, change)) throw new Refusal('an update is staged already: edit the code and run deps.mjs apply --rulings, or deps.mjs unstage')
  const entries = rulingEntries(decisions, items)
  if (entries.length === 0) throw new Refusal('no major or override ruling to stage')
  const snapshot = { pkg: readFileSync(join(root, 'package.json'), 'utf8'), lock: readFileSync(join(root, LOCKFILES[manager]), 'utf8') }
  const steps = []
  const run = (name, command) => {
    const ran = step(root, change, name, command, { runner })
    steps.push(ran)
    return ran
  }
  const failed = updateEntries(root, change, manager, 'stage', entries, run)
  if (failed !== null) {
    restore(root, manager, snapshot, run, 'stage-restore')
    return { ok: false, steps, refusal: `${failed.name} failed: exit ${failed.status}, log ${failed.log}; package.json and the lock file are restored` }
  }
  const keys = entries.map((e) => e.key)
  mkdirSync(depsSdd(root, change), { recursive: true })
  const sites = entries.map(({ key, package: name, version, target, direct }) => ({ key, package: name, version, target, direct }))
  writeFileSync(stagedFile(root, change), `${JSON.stringify({ at: new Date().toISOString(), keys, entries: sites, snapshot }, null, 2)}\n`)
  return { ok: true, keys, steps, next: `edit the code for the update, commit nothing, then deps.mjs apply --rulings --change ${change}` }
}

function restore(root, manager, snapshot, run, name) {
  writeFileSync(join(root, 'package.json'), snapshot.pkg)
  writeFileSync(join(root, LOCKFILES[manager]), snapshot.lock)
  const ran = run(name, COMMANDS[manager].ci)
  if (ran.status !== 0) throw new Refusal(`the clean install of the restored files failed: exit ${ran.status}, log ${ran.log}`)
  return ran
}

// Restores package.json and the lock file from staged.json and installs them. The session's code
// edits stay.
export function unstage(root, change, { runner } = {}) {
  refuseMain(root)
  const staged = readStaged(root, change)
  if (staged === null) throw new Refusal('nothing is staged: no staged.json')
  const { manager } = chooseManager(root, depsOf(readSettings(root)).packageManager)
  const install = restore(root, manager, staged.snapshot, (name, command) => step(root, change, name, command, { runner }), 'unstage-install')
  rmSync(stagedFile(root, change), { force: true })
  return { ok: true, keys: staged.keys, install }
}
