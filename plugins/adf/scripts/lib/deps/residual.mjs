// The residual of the audit: the findings the update loop could not close. One read-only agent
// judges them (`deps-residual`), the developer rules on each, and `applyRulings` carries the
// rulings out through the same batch runner as the loop.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { commitPaths } from '../commit.mjs'
import { dispatchFields, DEPS_ROLES, withPreamble } from '../dispatch.mjs'
import { parseReply, readSchema, validateJson } from '../json-schema.mjs'
import { CHANGES_DIR } from '../layout.mjs'
import { renderSkeleton } from '../scope.mjs'
import { depsOf, getSetting, readSettings } from '../settings.mjs'
import { applyBatch } from './apply.mjs'
import { Refusal } from './baseline.mjs'
import { lastScanRound } from './status.mjs'
import { depsSdd, readRecord, recordsDir, step, writeRecord } from './exec.mjs'
import { chooseManager, LOCKFILES } from './manager.mjs'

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

// The number of the last plan record, or 0.
function lastRound(root, change) {
  const dir = recordsDir(root, change)
  if (!existsSync(dir)) return 0
  const rounds = readdirSync(dir).map((f) => /^plan-r(\d+)\.json$/.exec(f)).filter(Boolean).map((m) => Number(m[1]))
  return rounds.length === 0 ? 0 : Math.max(...rounds)
}

// The residual entries of the last plan, each with the ids of its findings and its import sites.
// The scan record keeps no advisory text, so `advisory` is the text it keeps, or null.
export function residualItems(root, change) {
  const round = lastRound(root, change)
  if (round === 0) return []
  const plan = readRecord(root, change, `plan-r${round}.json`)
  const scan = readRecord(root, change, `scan-r${round}.json`)
  return plan.residual.map((e) => {
    const findings = (scan?.findings ?? []).filter((f) => e.keys.includes(f.key))
    const ids = [...new Set(findings.flatMap((f) => f.ids))].sort()
    const text = findings.map((f) => f.advisory ?? null).find((a) => typeof a === 'string' && a !== '') ?? null
    const item = {
      key: e.key,
      keys: e.keys,
      package: e.package,
      version: e.version,
      target: e.target,
      kind: e.kind,
      why: e.broke ? 'broke-tests' : e.kind === 'major' ? 'major' : 'none',
      ...(e.broke ? { log: e.broke } : {}),
      ids,
      class: e.class,
      advisory: text === null ? null : text.slice(0, MAX_ADVISORY),
      imports: importSites(root, e.package)
    }
    return item
  })
}

const needChange = (root, change) => {
  if (!existsSync(recordsDir(root, change))) throw new Refusal(`no deps records for ${change}: run deps.mjs scan and plan first`)
}

export function residualInput(root, change, { runtime = 'claude-code' } = {}) {
  needChange(root, change)
  const items = residualItems(root, change)
  if (items.length === 0) return { ok: true, empty: true, items: 0, next: 'review-context' }
  const levelModels = getSetting(root, 'levelModels')
  const dir = depsSdd(root, change)
  mkdirSync(join(dir, 'replies'), { recursive: true })
  const file = join(dir, 'residual-input.md')
  const replyFile = join(dir, 'replies', 'residual.json')
  const level = DEPS_ROLES[RESIDUAL_NAME].level
  const agent = dispatchFields(level, runtime, levelModels)
  const prompt = renderSkeleton(PROMPT, { name: RESIDUAL_NAME, level, change, inputFile: file, replyFile, schema: RESIDUAL_SCHEMA })
  const text = `${prompt.trimEnd()}\n\n## Items\n\n\`\`\`json\n${JSON.stringify(items, null, 2)}\n\`\`\`\n\n## Reply schema\n\n\`\`\`json\n${readFileSync(RESIDUAL_SCHEMA, 'utf8').trimEnd()}\n\`\`\`\n`
  writeFileSync(file, withPreamble(text, agent.preamble))
  return { ok: true, file, name: RESIDUAL_NAME, ...agent.fields, worktree: root, replyFile, items: items.length, next: `dispatch ${RESIDUAL_NAME} read-only with ${file}; then deps.mjs residual-check --change ${change} --file ${replyFile}` }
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
    if (kinds.includes('not_affected') && r.justification === undefined) errors.push(`${r.key} has a not_affected option and no justification`)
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
    if (schemaErrors.length === 0) errors.push(...checkReply(parsed.reply, residualItems(root, change)))
  }
  if (errors.length > 0) return fail(errors)
  writeRecord(root, change, 'residual.json', parsed.reply)
  return { ok: true, items: parsed.reply.items, next: `show each item to the developer; record the rulings with deps.mjs decide --change ${change} --file <json>` }
}

// The developer's rulings: { rulings: [{ key, kind, note }] }, every residual key once.
export function decide(root, change, { file }) {
  needChange(root, change)
  let input
  try {
    input = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    return { ok: false, errors: [`${file} is unreadable: ${error.message}`] }
  }
  if (input === null || !Array.isArray(input.rulings)) return { ok: false, errors: ['the file must hold { "rulings": [...] }'] }
  const items = residualItems(root, change)
  const judged = new Map((readRecord(root, change, 'residual.json')?.items ?? []).map((i) => [i.key, i.options.map((o) => o.kind)]))
  const keys = new Set(items.map((i) => i.key))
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
    if (typeof r.note !== 'string') errors.push(`${r.key}: note must be a string`)
  }
  for (const key of keys) if (!seen.has(key)) errors.push(`${key} has no ruling`)
  if (errors.length > 0) return { ok: false, errors }
  const rulings = input.rulings.map(({ key, kind, note }) => ({ key, kind, note }))
  writeRecord(root, change, 'decisions.json', { rulings })
  return { ok: true, rulings, next: `deps.mjs apply --rulings --change ${change}` }
}

const CODE_KINDS = new Set(['patch', 'fork', 'replace'])

export function applyRulings(root, change, { runner } = {}) {
  if (!existsSync(join(depsSdd(root, change), 'isolated.json'))) throw new Refusal('the worktree is not isolated: run deps.mjs isolate first')
  const decisions = readRecord(root, change, 'decisions.json')
  if (decisions === null) throw new Refusal('no decisions.json: run deps.mjs decide first')
  const items = new Map(residualItems(root, change).map((i) => [i.key, i]))
  const settings = readSettings(root)
  const manager = chooseManager(root, depsOf(settings).packageManager).manager
  const entries = []
  for (const r of decisions.rulings) {
    const item = items.get(r.key)
    if (!item || (r.kind !== 'major' && r.kind !== 'override')) continue
    if (item.target === null) throw new Refusal(`${r.key} has no target version: a ${r.kind} ruling needs one`)
    entries.push({ key: r.key, keys: item.keys, package: item.package, target: item.target, kind: r.kind })
  }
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
  const batch = touches ? applyBatch(root, change, 'rulings', entries, { runner, label: 'rulings-apply' }) : { steps: [], good: [], bad: [] }
  const record = { round: lastRound(root, change), rescanRound: lastScanRound(root, change) + 1, steps: batch.steps, good: batch.good, bad: batch.bad, commit: null }
  const broken = entries.length === 0 ? batch.steps.find((st) => st.status !== 0) : undefined
  const applied = new Set([...batch.good, ...decisions.rulings.filter((r) => CODE_KINDS.has(r.kind)).map((r) => r.key)])
  if (applied.size === 0 || broken || !touches) {
    writeRecord(root, change, 'apply-rulings.json', record)
    return { ok: batch.bad.length === 0 && !broken, ...record, ...(broken ? { refusal: `${broken.name} failed: log ${broken.log}` } : {}) }
  }
  const ids = [...new Set([...applied].flatMap((k) => items.get(k)?.ids ?? []))].sort()
  writeRecord(root, change, 'apply-rulings.json', record)
  const records = ['apply-rulings.json', 'decisions.json', 'residual.json'].filter((f) => existsSync(join(recordsDir(root, change), f)))
  const only = ['package.json', LOCKFILES[manager], ...records.map((f) => join(CHANGES_DIR, change, 'deps', f))]
  const made = commitPaths(root, { only, message: `fix(deps): apply the rulings for ${ids.join(', ')}` })
  return { ok: batch.bad.length === 0, ...record, commit: made.commit }
}
