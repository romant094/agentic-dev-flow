// The scan of one round: osv-scanner over the lock file, KEV and EPSS, the runtime scope, and the
// class, gate and priority of each finding. The model decides none of them.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSchema, validateJson } from '../json-schema.mjs'
import { depsOf, readSettings } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { epssMap, kevSet } from './enrich.mjs'
import { step, writeRecord } from './exec.mjs'
import { chooseManager, COMMANDS, LOCKFILES } from './manager.mjs'

const SCHEMA = join(import.meta.dirname, '..', '..', '..', 'schema', 'deps', 'scan.schema.json')
export const YARN_NOTE = 'scope: yarn reads every package as runtime'
// GIT ranges hold commit hashes, which the version compare cannot read.
const RANGE_TYPES = ['SEMVER', 'ECOSYSTEM']
const HIGH = 7
const MEDIUM = 4
const MAX_ADVISORY = 2000

// The summary and details of each advisory of a group, summary first, one blank line between
// the parts, cut at MAX_ADVISORY; null when OSV gives none.
const advisoryOf = (members) => {
  const parts = members.flatMap((v) => [v.summary, v.details]).filter((t) => typeof t === 'string' && t.trim() !== '')
  return parts.length === 0 ? null : parts.join('\n\n').slice(0, MAX_ADVISORY)
}

// One finding per package and group of the osv-scanner JSON.
export function parseOsv(json) {
  const found = new Map()
  for (const result of json.results ?? []) {
    for (const pkg of result.packages ?? []) {
      const { name, version, ecosystem } = pkg.package
      const vulns = pkg.vulnerabilities ?? []
      const groups = pkg.groups ?? vulns.map((v) => ({ ids: [v.id], max_severity: '' }))
      for (const group of groups) {
        const key = `${name}@${version}#${group.ids[0]}`
        if (found.has(key)) continue
        const members = vulns.filter((v) => group.ids.includes(v.id))
        const aliases = [...new Set([...group.ids, ...(group.aliases ?? []), ...members.flatMap((v) => v.aliases ?? [])])]
        found.set(key, {
          key,
          package: name,
          version,
          ecosystem,
          ids: group.ids,
          cves: aliases.filter((a) => a.startsWith('CVE-')),
          mal: group.ids.some((id) => id.startsWith('MAL-')),
          cvss: group.max_severity === '' || group.max_severity === undefined ? null : Number(group.max_severity),
          advisory: advisoryOf(members),
          devGroup: (pkg.dependency_groups ?? []).includes('dev'),
          affected: group.ids.map((id) => ({
            id,
            ranges: (members.find((v) => v.id === id)?.affected ?? [])
              .filter((a) => a.package?.name === name)
              .flatMap((a) => a.ranges ?? [])
              .filter((r) => RANGE_TYPES.includes(r.type))
              .map((r) => ({ type: r.type, events: r.events }))
          }))
        })
      }
    }
  }
  return [...found.values()]
}

// The settings rule of a finding: the active one, and the expired ones that name it.
function rulesFor(f, rules, today) {
  const hits = [
    ...(rules.exclude ?? []).filter((e) => e.package === f.package).map((e) => ({ kind: 'exclude', key: e.package, reason: e.reason, until: e.until })),
    ...(rules.accept ?? []).filter((e) => f.ids.includes(e.id)).map((e) => ({ kind: 'accept', key: e.id, reason: e.reason, until: e.until }))
  ]
  return { active: hits.find((h) => h.until >= today) ?? null, expired: hits.filter((h) => h.until < today) }
}

// { scope, kev, epss, gate, class, priority, rule? }. `kev` is a Set of CVE ids, `epss` a Map.
export function classify(f, { scope, kev = new Set(), epss = new Map(), rules = {}, today }) {
  const inKev = f.cves.some((c) => kev.has(c))
  const scores = f.cves.filter((c) => epss.has(c)).map((c) => epss.get(c))
  const score = scores.length > 0 ? Math.max(...scores) : null
  let cls
  if (inKev) cls = 'kev'
  else if (f.mal) cls = 'malicious'
  else if (scope === 'dev') cls = 'dev'
  else if (f.cvss === null || f.cvss >= HIGH) cls = 'runtime-high'
  else cls = f.cvss >= MEDIUM ? 'runtime-medium' : 'runtime-low'
  let priority
  if (cls === 'kev') priority = 0
  else if (cls === 'malicious') priority = 1
  else if (score !== null && score >= 0.1) priority = 2
  else priority = Math.round(3 + (10 - (f.cvss ?? 10)))
  let gate = ['kev', 'malicious', 'runtime-high'].includes(cls)
  const { active } = rulesFor(f, rules, today)
  const out = { scope, kev: inKev, epss: score, gate, class: cls, priority }
  if (active) {
    out.gate = false
    out.rule = { kind: active.kind, reason: active.reason, until: active.until }
  }
  return out
}

const pnpmNames = (node, names = new Set()) => {
  for (const [name, child] of Object.entries(node.dependencies ?? {})) {
    names.add(name)
    pnpmNames(child, names)
  }
  return names
}

// { has, note }: has(name) says a package is runtime; null when the osv-scanner groups decide (npm).
export function runtimeSet(root, { manager, mode, bundleStats, runner, change = '', round = 1 }) {
  if (mode === 'bundle') {
    if (!bundleStats) throw new Refusal('runtimeScope is bundle but deps.bundleStats is not set')
    const built = step(root, change, `r${round}-bundle`, bundleStats.command, { runner })
    if (built.status !== 0) throw new Refusal(`the bundle stats command failed: exit ${built.status}, log ${built.log}`)
    let text
    try {
      text = readFileSync(join(root, bundleStats.file), 'utf8')
    } catch {
      throw new Refusal(`the bundle stats file ${bundleStats.file} is missing after the command`)
    }
    return { has: (name) => text.includes(`node_modules/${name}/`), note: null }
  }
  if (manager === 'yarn') return { has: () => true, note: YARN_NOTE }
  if (manager === 'pnpm') {
    const listed = step(root, change, `r${round}-prod`, COMMANDS.pnpm.prodList, { runner, keepStdout: true })
    if (listed.status !== 0) throw new Refusal(`pnpm list failed: exit ${listed.status}, log ${listed.log}`)
    let tree
    try {
      tree = JSON.parse(listed.stdout)
    } catch {
      throw new Refusal(`pnpm list printed no JSON, log ${listed.log}`)
    }
    const names = new Set()
    for (const project of [].concat(tree)) pnpmNames(project, names)
    return { has: (name) => names.has(name), note: null }
  }
  return { has: null, note: null }
}

const today10 = () => new Date().toISOString().slice(0, 10)

export async function scan(root, change, round, { runner, fetcher, today = today10(), delayMs = 2000 } = {}) {
  const settings = readSettings(root)
  const deps = depsOf(settings)
  const chosen = chooseManager(root, deps.packageManager)
  if (chosen.refusal) throw new Refusal(chosen.refusal)
  if (chosen.ask) throw new Refusal(chosen.ask.question)
  const { manager, stale } = chosen
  const lockfile = LOCKFILES[manager]
  const ran = step(root, change, `r${round}-scan`, `osv-scanner scan source --lockfile=${lockfile} --format json`, { runner, keepStdout: true })
  if (ran.status > 1) throw new Refusal(`osv-scanner exit ${ran.status}, log ${ran.log}`)
  let json
  try {
    json = JSON.parse(ran.stdout)
  } catch {
    throw new Refusal(`osv-scanner printed no JSON, log ${ran.log}`)
  }
  const findings = parseOsv(json)
  const scope = runtimeSet(root, { manager, mode: deps.runtimeScope, bundleStats: deps.bundleStats, runner, change, round })
  const cves = [...new Set(findings.flatMap((f) => f.cves))].sort()
  const kev = await kevSet(fetcher, { delayMs })
  const epss = await epssMap(cves, fetcher, { delayMs })
  const rules = { exclude: deps.exclude, accept: deps.accept }
  const expired = new Map()
  const out = findings.map((f) => {
    for (const e of rulesFor(f, rules, today).expired) expired.set(`${e.kind}:${e.key}`, { kind: e.kind, key: e.key, until: e.until })
    const dev = scope.has ? !scope.has(f.package) : f.devGroup
    return { ...f, ...classify(f, { scope: dev ? 'dev' : 'runtime', kev: kev.value, epss: epss.value, rules, today }) }
  })
  out.sort((a, b) => a.priority - b.priority || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const record = {
    round,
    manager,
    lockfile,
    at: new Date().toISOString(),
    enrichment: { kev: kev.ok ? 'ok' : 'missing', epss: epss.ok ? 'ok' : 'missing' },
    notes: scope.note ? [scope.note] : [],
    expired: [...expired.values()],
    stale,
    findings: out
  }
  const errors = validateJson(readSchema(SCHEMA), record)
  if (errors.length > 0) throw new Error(`scan record does not match its schema: ${errors.join('; ')}`)
  writeRecord(root, change, `scan-r${round}.json`, record)
  return { ok: true, ...record }
}
