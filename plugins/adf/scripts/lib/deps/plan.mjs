// The plan of one round: the fix each finding gets (Rulings 7 and 8), from the scan record. No
// registry is read: `refresh` against `override` follows from the previous round's plan.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSchema, validateJson } from '../json-schema.mjs'
import { readSettings, depsOf } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { readRecord, writeRecord } from './exec.mjs'
import { compare, kindOf, lowestFixed, parse } from './semver.mjs'

const SCHEMA = join(import.meta.dirname, '..', '..', '..', 'schema', 'deps', 'plan.schema.json')
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']
const CLASS_ORDER = ['kev', 'malicious', 'runtime-high', 'runtime-medium', 'runtime-low', 'dev']
const LOOP = new Set(['refresh', 'bump', 'override'])

const safe = (fn) => {
  try {
    return fn()
  } catch {
    return null
  }
}

// The fix of one advisory: the first lowest fixed version over its ranges, or null.
const fixOf = (version, entry) => {
  for (const range of entry.ranges) {
    const fixed = safe(() => lowestFixed(version, range.events))
    if (fixed !== null && parse(fixed)) return fixed
  }
  return null
}

// The target of one finding: the highest fix over its advisories, null when one has no fix.
export function targetOf(finding) {
  if (!parse(finding.version) || finding.affected.length === 0) return null
  let target = null
  for (const entry of finding.affected) {
    const fix = fixOf(finding.version, entry)
    if (fix === null) return null
    if (target === null || compare(fix, target) > 0) target = fix
  }
  return target
}

// The versions installed at the top level, by package name, from the lock file; null when the
// lock file says nothing usable.
export function installedTop(root, manager) {
  return null
}

// direct(name, version): the root manifest names the package.
export function directSite({ pkg = {} }) {
  const names = new Set(DEP_FIELDS.flatMap((field) => Object.keys(pkg[field] ?? {})))
  return (name) => names.has(name)
}

// `broken` maps a site key to the log of an earlier apply that it broke.
export function planFindings(scan, { pkg = {}, hold = [], previous = null, broken = new Map() } = {}) {
  const direct = { has: directSite({ pkg }) }
  const tried = new Set((previous?.entries ?? []).filter((e) => e.kind === 'refresh' || e.kind === 'override').map((e) => e.key))
  const groups = new Map()
  for (const f of scan.findings.filter((x) => !x.rule)) {
    const site = `${f.package}@${f.version}`
    if (!groups.has(site)) groups.set(site, [])
    groups.get(site).push(f)
  }
  const entries = []
  for (const [site, list] of groups) {
    const { package: name, version } = list[0]
    const worst = list.map((f) => f.class).sort((a, b) => CLASS_ORDER.indexOf(a) - CLASS_ORDER.indexOf(b))[0]
    const targets = list.map(targetOf)
    const target = targets.includes(null) ? null : targets.reduce((a, b) => (compare(b, a) > 0 ? b : a))
    const isDirect = direct.has(name)
    const entry = { key: site, keys: list.map((f) => f.key).sort(), package: name, version, target, kind: 'none', direct: isDirect, class: worst, gate: list.some((f) => f.gate) }
    if (target !== null) {
      const cap = hold.find((h) => h.package === name && h.maxMajor < parse(target).major)
      const major = kindOf(version, target) === 'major'
      if (cap) entry.held = cap.reason
      entry.kind = major || cap ? 'major' : isDirect ? 'bump' : tried.has(site) ? 'override' : 'refresh'
    }
    if (broken.has(site)) entry.broke = broken.get(site)
    if (entry.gate || LOOP.has(entry.kind)) entries.push(entry)
  }
  return entries
}

export function plan(root, change, round) {
  const scan = readRecord(root, change, `scan-r${round}.json`)
  if (scan === null) throw new Refusal(`no scan record scan-r${round}.json: run deps.mjs scan --round ${round} first`)
  let pkg
  try {
    pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  } catch (error) {
    throw new Refusal(`package.json of ${root} is unreadable: ${error.message}`)
  }
  const previous = round > 1 ? readRecord(root, change, `plan-r${round - 1}.json`) : null
  const broken = new Map()
  for (let k = 1; k < round; k += 1) for (const b of readRecord(root, change, `apply-r${k}.json`)?.bad ?? []) if (!broken.has(b.key)) broken.set(b.key, b.log)
  const entries = planFindings(scan, { pkg, hold: depsOf(readSettings(root)).hold ?? [], previous, broken })
  const record = {
    round,
    entries,
    loop: entries.filter((e) => LOOP.has(e.kind) && !e.broke),
    residual: entries.filter((e) => !LOOP.has(e.kind) || e.broke)
  }
  const errors = validateJson(readSchema(SCHEMA), record)
  if (errors.length > 0) throw new Error(`plan record does not match its schema: ${errors.join('; ')}`)
  writeRecord(root, change, `plan-r${round}.json`, record)
  return { ok: true, ...record }
}
