// The plan of one round: the fix each finding gets (Rulings 7 and 8), from the scan record. No
// registry is read: `refresh` against `override` follows from the previous round's plan.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSchema, validateJson } from '../json-schema.mjs'
import { readSettings, depsOf } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { readRecord, writeRecord } from './exec.mjs'
import { LOCKFILES } from './manager.mjs'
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

const readText = (path) => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

// The versions of a pnpm lock block: its dependency sections at `indent`, each name two spaces
// deeper, as `name: version` or as `name:` with a `version:` line under it. The peer suffix is
// cut: `(...)` from lockfile v6 on, `_<peer>@<version>` in v5. A semver version has no `_`.
function pnpmBlock(lines, from, indent) {
  const out = new Map()
  const clean = (v) => {
    const version = v.trim().replace(/^['"]|['"]$/g, '').split('(')[0]
    return /^\d/.test(version) ? version.split('_')[0] : version
  }
  let section = false
  let name = null
  for (let k = from; k < lines.length; k += 1) {
    const line = lines[k]
    if (line.trim() === '') continue
    const depth = line.length - line.trimStart().length
    const text = line.trim()
    if (depth < indent) break
    if (depth === indent) {
      section = /^(dependencies|devDependencies|optionalDependencies):\s*$/.test(text)
      if (!section && indent === 0) continue
      name = null
      continue
    }
    if (!section) continue
    if (depth === indent + 2) {
      const m = /^(['"]?)(.+?)\1:\s*(.*)$/.exec(text)
      name = m ? m[2] : null
      if (m && m[3] !== '') out.set(name, clean(m[3]))
    } else if (depth === indent + 4 && name) {
      const m = /^version:\s*(.+)$/.exec(text)
      if (m) out.set(name, clean(m[1]))
    }
  }
  return out
}

// The versions installed at the top level, by package name, from the lock file: npm's
// `node_modules/<name>` entries, pnpm's root importer. Null for yarn, whose lock file has no
// top level.
export function installedTop(root, manager) {
  if (manager === 'yarn') return null
  const top = new Map()
  if (manager === 'pnpm') {
    const text = readText(join(root, LOCKFILES.pnpm))
    if (text === null) return top
    const lines = text.split(/\r?\n/)
    const importers = lines.findIndex((l) => /^importers:\s*$/.test(l))
    if (importers === -1) return pnpmBlock(lines, 0, 0)
    const dot = lines.findIndex((l, k) => k > importers && /^ {2}(['"]?)\.\1:\s*$/.test(l))
    return dot === -1 ? top : pnpmBlock(lines, dot + 1, 4)
  }
  let lock
  try {
    lock = JSON.parse(readText(join(root, LOCKFILES.npm)) ?? '{}')
  } catch {
    return top
  }
  for (const [path, meta] of Object.entries(lock?.packages ?? {})) {
    const m = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(path)
    if (m && typeof meta?.version === 'string') top.set(m[1], meta.version)
  }
  for (const [name, meta] of Object.entries(lock?.dependencies ?? {})) if (!top.has(name) && typeof meta?.version === 'string') top.set(name, meta.version)
  return top
}

// The versions of each package that a Yarn Berry lock file holds, from every `name@<range>` key of
// a block and its `version:` line. Null for npm and pnpm, whose overrides name the version.
export function installedVersions(root, manager) {
  if (manager !== 'yarn') return null
  const out = new Map()
  let names = []
  for (const line of (readText(join(root, LOCKFILES.yarn)) ?? '').split(/\r?\n/)) {
    if (/^\S.*:$/.test(line) && !line.startsWith('#')) {
      names = [...new Set(line.slice(0, -1).split(',').map((k) => /^(@?[^@]+)@/.exec(k.trim().replace(/^"|"$/g, ''))?.[1]).filter(Boolean))]
      continue
    }
    const m = /^ {2}version:\s*"?([^"\s]+)"?\s*$/.exec(line)
    if (m) for (const name of names) out.set(name, new Set([...(out.get(name) ?? []), m[1]]))
  }
  return out
}

// A yarn resolution pins a package by name and moves every installed copy of it, so one name with
// a second installed version is ambiguous. The findings name the vulnerable versions; `installed`
// (installedVersions) adds the copies that are not vulnerable.
export function ambiguousOverride(name, { manager, findings, installed = null }) {
  if (manager !== 'yarn') return false
  const seen = new Set([...(installed?.get(name) ?? []), ...findings.filter((f) => f.package === name).map((f) => f.version)])
  return seen.size > 1
}

// The versions of each package among the findings of a scan.
const versionsOf = (findings) => {
  const out = new Map()
  for (const f of findings) out.set(f.package, new Set([...(out.get(f.package) ?? []), f.version]))
  return out
}

// direct(name, version): the root manifest names the package AND that version is the one at the
// top level. Yarn has no top level: a name the manifest names with one installed version among
// the findings.
export function directSite({ pkg = {}, top = new Map(), manager = 'npm', findings = [] }) {
  const names = new Set(DEP_FIELDS.flatMap((field) => Object.keys(pkg[field] ?? {})))
  const versions = versionsOf(findings)
  return (name, version) => {
    if (!names.has(name)) return false
    if (manager === 'yarn' || top === null) return (versions.get(name)?.size ?? 0) === 1
    return top.get(name) === version
  }
}

// `broken` maps a site key to the log of an earlier apply that it broke. `top` is installedTop.
export function planFindings(scan, { pkg = {}, top = new Map(), manager = 'npm', hold = [], previous = null, broken = new Map(), installed = null } = {}) {
  const findings = scan.findings.filter((x) => !x.rule)
  const isDirectSite = directSite({ pkg, top, manager, findings: scan.findings })
  const tried = new Set((previous?.entries ?? []).filter((e) => e.kind === 'refresh' || e.kind === 'override').map((e) => e.key))
  const groups = new Map()
  for (const f of findings) {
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
    const isDirect = isDirectSite(name, version)
    const entry = { key: site, keys: list.map((f) => f.key).sort(), package: name, version, target, kind: 'none', direct: isDirect, class: worst, gate: list.some((f) => f.gate) }
    if (target !== null) {
      const cap = hold.find((h) => h.package === name && h.maxMajor < parse(target).major)
      const major = kindOf(version, target) === 'major'
      if (cap) entry.held = cap.reason
      entry.kind = major || cap ? 'major' : isDirect ? 'bump' : tried.has(site) ? 'override' : 'refresh'
    }
    // Yarn resolutions pin a package by name: with two installed versions, one override would
    // move both (I6), the vulnerable one and a copy that is not.
    if (entry.kind === 'override' && ambiguousOverride(name, { manager, findings: scan.findings, installed })) entry.why = 'override-ambiguous'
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
  const manager = scan.manager ?? 'npm'
  const entries = planFindings(scan, { pkg, top: installedTop(root, manager), manager, installed: installedVersions(root, manager), hold: depsOf(readSettings(root)).hold ?? [], previous, broken })
  const parked = (e) => !LOOP.has(e.kind) || e.broke || e.why
  const record = {
    round,
    entries,
    loop: entries.filter((e) => !parked(e)),
    residual: entries.filter(parked)
  }
  const errors = validateJson(readSchema(SCHEMA), record)
  if (errors.length > 0) throw new Error(`plan record does not match its schema: ${errors.join('; ')}`)
  writeRecord(root, change, `plan-r${round}.json`, record)
  return { ok: true, ...record }
}
