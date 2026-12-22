// The plan of one round: the fix each finding gets (Rulings 7 and 8, Ru3), from the scan record
// and the lock file. A transitive site goes refresh, parent, override, then major or none; the
// kinds the earlier plans tried decide the next one. The registry is read for the published
// versions of a site's package, for its safe target, and of each root ancestor, for a parent
// bump; OSV is read for every known advisory of a site's package (N1).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { readSchema, validateJson } from '../json-schema.mjs'
import { readSettings, depsOf } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { logsDir, NETWORK_TIMEOUT_MS, readRecord, step, writeRecord } from './exec.mjs'
import { overrideKeys, parseLock, pnpmRoot, readLock, readText } from './lock.mjs'
import { COMMANDS, LOCKFILES, parseVersions } from './manager.mjs'
import { affects, compare, kindOf, lowestFixed, parse } from './semver.mjs'

const SCHEMA = join(import.meta.dirname, '..', '..', '..', 'schema', 'deps', 'plan.schema.json')
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']
const CLASS_ORDER = ['kev', 'malicious', 'runtime-high', 'runtime-medium', 'runtime-low', 'dev']
const LOOP = new Set(['refresh', 'bump', 'parent', 'override'])
const TRANSITIVE = new Set(['refresh', 'parent', 'override'])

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

// The lowest fix of one finding and the advisory that sets it: the highest fix over its
// advisories, null when one has no fix. { version, advisory } or null.
function fixDetail(finding) {
  if (!parse(finding.version) || (finding.affected ?? []).length === 0) return null
  let best = null
  for (const entry of finding.affected) {
    const fix = fixOf(finding.version, entry)
    if (fix === null) return null
    if (best === null || compare(fix, best.version) > 0) best = { version: fix, advisory: entry.id ?? finding.ids?.[0] ?? finding.key }
  }
  return best
}

// The lowest fix of one finding: the highest fix over its advisories, null when one has no fix.
// The plan raises it to the lowest safe version (safeTarget).
export const targetOf = (finding) => fixDetail(finding)?.version ?? null

// The lowest fix of a site (the findings of one package version) and the advisory that sets it:
// the highest fix over its findings, null when one has none (F7).
export function siteFix(list) {
  const fixes = list.map(fixDetail)
  if (fixes.includes(null)) return null
  return fixes.reduce((a, b) => (compare(b.version, a.version) > 0 ? b : a))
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
    return pnpmRoot(text.split(/\r?\n/))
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

// The OSV query of every advisory of one npm package (https://google.github.io/osv.dev/post-v1-query/):
// a POST from Node's own fetch, with no shell and no curl (F2, F3), limited to 30 s like the KEV
// and EPSS requests. An answer with `next_page_token` has more pages: the next request sends it
// as `page_token`, up to OSV_PAGES requests (F8).
export const OSV_QUERY_URL = 'https://api.osv.dev/v1/query'
export const OSV_PAGES = 10
export const osvRequest = (name, pageToken = null) => ({ package: { name, ecosystem: 'npm' }, ...(pageToken ? { page_token: pageToken } : {}) })
const defaultFetcher = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(NETWORK_TIMEOUT_MS) })

// Every advisory OSV knows for a package: { vulns, failed }. Each request and its answer go to
// the log `logName` in the change's logs, like a step's output.
export async function osvAdvisories(root, change, logName, name, { fetcher = defaultFetcher } = {}) {
  const file = join(logsDir(root, change), `${logName}.log`)
  const log = relative(root, file)
  const parts = []
  const write = () => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, parts.join(''))
  }
  const vulns = []
  let token = null
  for (let page = 1; page <= OSV_PAGES; page += 1) {
    const body = JSON.stringify(osvRequest(name, token))
    parts.push(`POST ${OSV_QUERY_URL}\n${body}\n`)
    let text
    try {
      const response = await fetcher(OSV_QUERY_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
      text = await response.text()
      parts.push(`HTTP ${response.status}\n${text}\n`)
      if (!response.ok) {
        write()
        return { vulns: [], failed: `the OSV query for ${name} (${OSV_QUERY_URL}): HTTP ${response.status}, log ${log}` }
      }
    } catch (error) {
      parts.push(`${error?.name ?? 'Error'}: ${error?.message ?? error}\n`)
      write()
      return { vulns: [], failed: `the OSV query for ${name} (${OSV_QUERY_URL}): ${error?.name ?? 'Error'}: ${error?.message ?? error}, log ${log}` }
    }
    let answer
    try {
      answer = JSON.parse(text)
    } catch {
      write()
      return { vulns: [], failed: `OSV gave no JSON for ${name}, log ${log}` }
    }
    vulns.push(...(Array.isArray(answer?.vulns) ? answer.vulns : []))
    token = typeof answer?.next_page_token === 'string' && answer.next_page_token !== '' ? answer.next_page_token : null
    if (token === null) {
      write()
      return { vulns, failed: null }
    }
  }
  write()
  return { vulns: [], failed: `OSV gave more than ${OSV_PAGES} pages for ${name}, log ${log}` }
}

// The ids of the OSV advisories that hold a version of the package: its explicit versions or one
// of its ranges. A withdrawn advisory holds none.
export function holdersOf(vulns, name, version) {
  const holds = (a) => (a.versions ?? []).includes(version) || (a.ranges ?? []).some((r) => r.type !== 'GIT' && affects(version, r.events ?? []))
  return vulns.filter((v) => !v.withdrawn && (v.affected ?? []).some((a) => a.package?.ecosystem === 'npm' && a.package?.name === name && holds(a))).map((v) => v.id)
}

// Whether an OSV advisory list holds a version of the package.
export const affectedBy = (vulns, name, version) => holdersOf(vulns, name, version).length > 0

// The lowest safe version (N1): the lowest published release at or above `lowest` (the fix of
// every advisory of the site) that no known advisory of the package holds. `versions` and
// `vulns` are what the registry and OSV gave. { target, failed, unsafeBy }: `unsafeBy` lists the
// advisories that hold a release passed over (F7). With no such version, the target stays
// `lowest`, `failed` says why and `check` is `unsafe`: an answer, not a failed query.
export function safeVersion(name, lowest, { versions, vulns }) {
  const candidates = versions.filter((v) => parse(v)?.pre.length === 0 && compare(v, lowest) >= 0).sort(compare)
  const unsafe = new Set()
  for (const v of candidates) {
    const ids = holdersOf(vulns, name, v)
    if (ids.length === 0) return { target: v, failed: null, unsafeBy: [...unsafe].sort() }
    for (const id of ids) unsafe.add(id)
  }
  return { target: lowest, failed: `no published version of ${name} from ${lowest} up is outside every known advisory`, unsafeBy: [], check: 'unsafe' }
}

// `broken` maps a site key to the log of an earlier apply that it broke; `unchanged` maps a site
// key to the kind whose update left the lock as it was (Ru2). `top` is installedTop, `lock` the
// parsed lock file (lock.mjs). `parentsOf(name, version)` gives the root ancestors of a site that
// have a newer version in their major: { parents: [{ package, version, target }], failed } (a bare
// list is read as no failure). A failed registry check is kept in the entry as `parentCheck:
// "failed"` with `parentCheckReason`, and the next round asks again before an override.
// `safeTarget(name, lowest)` gives the lowest safe version at or above a site's lowest fix:
// { target, failed, unsafeBy }. A raised target keeps the lowest fix and its advisory as
// `lowestFix: { version, advisory }` and the advisories that hold the releases passed over as
// `unsafeBy` (F7); a failed check keeps the lowest fix as the target, with `targetCheck:
// "failed"` and `targetCheckReason`.
export function judgeSites(scan, { pkg = {}, top = new Map(), manager = 'npm', hold = [], previous = null, broken = new Map(), unchanged = new Map(), lock = parseLock(manager, ''), parentsOf = () => [], safeTarget = (name, lowest) => ({ target: lowest, failed: null }) } = {}) {
  const findings = scan.findings.filter((x) => !x.rule)
  const isDirectSite = directSite({ pkg, top, manager, findings: scan.findings })
  const tried = new Map()
  // The sites whose last planned entry could not ask the registry: parent was not really tried.
  const recheck = new Set()
  for (const e of previous?.entries ?? []) {
    if (TRANSITIVE.has(e.kind)) tried.set(e.key, new Set([...(tried.get(e.key) ?? []), e.kind]))
    if (e.parentCheck === 'failed') recheck.add(e.key)
    else recheck.delete(e.key)
  }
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
    const fix = siteFix(list)
    const lowest = fix?.version ?? null
    const safe = lowest === null ? null : safeTarget(name, lowest)
    const target = safe === null ? null : safe.target
    const isDirect = isDirectSite(name, version)
    const entry = { key: site, keys: list.map((f) => f.key).sort(), package: name, version, target, kind: 'none', direct: isDirect, class: worst, gate: list.some((f) => f.gate) }
    // A raised target keeps its evidence (F7): the lowest fix with the advisory that sets it, and
    // the advisories that hold the releases passed over.
    if (safe !== null && target !== lowest) {
      entry.lowestFix = fix
      entry.unsafeBy = safe.unsafeBy ?? []
    }
    if (safe?.failed) {
      entry.targetCheck = safe.check ?? 'failed'
      entry.targetCheckReason = safe.failed
    }
    if (target !== null) {
      const cap = hold.find((h) => h.package === name && h.maxMajor < parse(target).major)
      const major = kindOf(version, target) === 'major'
      const kinds = tried.get(site) ?? new Set()
      if (cap) entry.held = cap.reason
      if (isDirect || cap) entry.kind = major || cap ? 'major' : 'bump'
      else {
        // A parent bump comes when no in-range fix is left: after a refresh, or for a major target;
        // and again when the last round could not ask the registry.
        const wanted = !kinds.has('parent') && (recheck.has(site) || (!kinds.has('override') && (major || kinds.has('refresh'))))
        const found = wanted ? parentsOf(name, version) : { parents: [], failed: null }
        const { parents, failed } = Array.isArray(found) ? { parents: found, failed: null } : found
        if (failed) {
          entry.parentCheck = 'failed'
          entry.parentCheckReason = failed
        }
        if (parents.length > 0) {
          entry.kind = 'parent'
          entry.parents = parents
        } else if (major) entry.kind = 'major'
        else entry.kind = kinds.size > 0 ? 'override' : 'refresh'
      }
    }
    // No override key moves this copy alone (lock.mjs overrideKeys).
    if (entry.kind === 'override' && overrideKeys(manager, lock, name, version) === null) entry.why = 'override-ambiguous'
    // The same update again would leave the lock as it is.
    if (unchanged.get(site) === entry.kind && !entry.why) entry.why = 'lock-unchanged'
    if (broken.has(site)) entry.broke = broken.get(site)
    entries.push(entry)
  }
  return entries
}

// A judged site that is no gate finding and has no patch or minor fix (major or none) needs no
// update and no ruling: the plan record keeps it under `skipped` (F1).
const kept = (entry) => entry.gate || LOOP.has(entry.kind)

// The plan entries: the judged sites in the gate or with an update kind.
export const planFindings = (scan, options) => judgeSites(scan, options).filter(kept)

const logName = (name) => name.replace(/[^A-Za-z0-9.-]/g, '-')

// The published versions of a package, from the registry: one `versions` step per package and
// round, logged as r<n>-versions-<name>, stopped after 30 s (F2). { list, failed }: `failed` names the command that failed
// and its log, else null.
function versionsReader(root, change, round, { manager, runner }) {
  const known = new Map()
  return (name) => {
    if (!known.has(name)) {
      const ran = step(root, change, `r${round}-versions-${logName(name)}`, COMMANDS[manager].versions(name), { runner, keepStdout: true, timeoutMs: NETWORK_TIMEOUT_MS })
      const why = ran.timedOut ? `timed out after ${NETWORK_TIMEOUT_MS / 1000} s` : `exit ${ran.status}`
      known.set(name, ran.status === 0 ? { list: parseVersions(ran.stdout), failed: null } : { list: [], failed: `${ran.command}: ${why}, log ${ran.log}` })
    }
    return known.get(name)
  }
}

// The lowest safe version of a site (N1), from the registry and OSV: the registry list and the
// OSV advisories of each package with a fix, read once per round before the plan, OSV logged as
// r<n>-osv-<name>. A failed or partial answer keeps the lowest fix.
async function targetFinder(root, change, round, names, { fetcher, versionsOf }) {
  const known = new Map()
  for (const name of names) {
    const published = versionsOf(name)
    if (published.failed) known.set(name, { failed: published.failed })
    else {
      const osv = await osvAdvisories(root, change, `r${round}-osv-${logName(name)}`, name, { fetcher })
      known.set(name, osv.failed ? { failed: osv.failed } : { versions: published.list, vulns: osv.vulns })
    }
  }
  return (name, lowest) => {
    const got = known.get(name)
    if (got === undefined) return { target: lowest, failed: `the plan did not read the registry and OSV for ${name}` }
    if (got.failed) return { target: lowest, failed: got.failed }
    return safeVersion(name, lowest, got)
  }
}

// The root ancestors of a site with a newer version in their own major, from the lock file and the
// registry (versionsOf). Returns { parents, failed }: `failed` names the registry command that
// failed and its log, else null.
function parentFinder({ pkg, lock, versionsOf }) {
  const declared = new Set(DEP_FIELDS.flatMap((field) => Object.keys(pkg[field] ?? {})))
  return (name, version) => {
    const parents = []
    const failed = []
    for (const a of lock.ancestors(name, version).filter((x) => declared.has(x.package) && parse(x.version ?? '') !== null)) {
      const { list, failed: why } = versionsOf(a.package)
      if (why) failed.push(why)
      const same = list.filter((v) => parse(v)?.pre.length === 0 && compare(v, a.version) > 0 && kindOf(a.version, v) !== 'major')
      const target = same.reduce((x, y) => (x === null || compare(y, x) > 0 ? y : x), null)
      if (target !== null) parents.push({ package: a.package, version: a.version, target })
    }
    return { parents, failed: failed.length > 0 ? failed.join('; ') : null }
  }
}

export async function plan(root, change, round, { runner, fetcher } = {}) {
  const scan = readRecord(root, change, `scan-r${round}.json`)
  if (scan === null) throw new Refusal(`no scan record scan-r${round}.json: run deps.mjs scan --round ${round} first`)
  let pkg
  try {
    pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  } catch (error) {
    throw new Refusal(`package.json of ${root} is unreadable: ${error.message}`)
  }
  // Every kind an earlier plan tried for a site; the bad entries of every earlier apply.
  const roundsBefore = Array.from({ length: round - 1 }, (_, k) => k + 1)
  const previous = { entries: roundsBefore.flatMap((k) => { const r = readRecord(root, change, `plan-r${k}.json`); return [...(r?.entries ?? []), ...(r?.skipped ?? [])] }) }
  const broken = new Map()
  const unchanged = new Map()
  for (const k of roundsBefore) {
    const kinds = new Map((readRecord(root, change, `plan-r${k}.json`)?.entries ?? []).map((e) => [e.key, e.kind]))
    for (const b of readRecord(root, change, `apply-r${k}.json`)?.bad ?? []) {
      if (b.why === 'lock unchanged') unchanged.set(b.key, kinds.get(b.key))
      else if (!broken.has(b.key)) broken.set(b.key, b.log)
    }
  }
  const manager = scan.manager ?? 'npm'
  const lock = readLock(root, manager)
  const versionsOf = versionsReader(root, change, round, { manager, runner })
  const parentsOf = parentFinder({ pkg, lock, versionsOf })
  // The packages of the sites with a fix, in the order of the scan.
  const bySite = new Map()
  for (const f of scan.findings.filter((x) => !x.rule)) bySite.set(`${f.package}@${f.version}`, [...(bySite.get(`${f.package}@${f.version}`) ?? []), f])
  const names = [...new Set([...bySite.values()].filter((list) => siteFix(list) !== null).map((list) => list[0].package))]
  const safeTarget = await targetFinder(root, change, round, names, { fetcher, versionsOf })
  const judged = judgeSites(scan, { pkg, top: installedTop(root, manager), manager, lock, hold: depsOf(readSettings(root)).hold ?? [], previous, broken, unchanged, parentsOf, safeTarget })
  const entries = judged.filter(kept)
  const parked = (e) => !LOOP.has(e.kind) || e.broke || e.why
  const record = {
    round,
    entries,
    loop: entries.filter((e) => !parked(e)),
    residual: entries.filter(parked),
    skipped: judged.filter((e) => !kept(e))
  }
  const errors = validateJson(readSchema(SCHEMA), record)
  if (errors.length > 0) throw new Error(`plan record does not match its schema: ${errors.join('; ')}`)
  writeRecord(root, change, `plan-r${round}.json`, record)
  return { ok: true, ...record }
}
