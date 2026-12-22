// What the review round of a dependency audit reads besides the diff: the updated packages with
// the versions the lock file holds, the changelog range of each, the lock file changes that no plan
// names, and what to check. `report` reads the same installed versions (Ru7).
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveRange } from '../review.mjs'
import { depsOf, readSettings } from '../settings.mjs'
import { depsSdd, readRecord, recordsDir } from './exec.mjs'
import { parseLock, readText } from './lock.mjs'
import { chooseManager, LOCKFILES } from './manager.mjs'
import { compare, parse } from './semver.mjs'
import { rulingRecord, rulingRuns } from './status.mjs'

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
const safeGit = (root, ...args) => {
  try {
    return git(root, ...args)
  } catch {
    return null
  }
}

const byVersion = (a, b) => (parse(a) !== null && parse(b) !== null ? compare(a, b) : a.localeCompare(b))

// The plan entries of every round, the latest entry of a key winning.
function entriesByKey(root, change) {
  const byKey = new Map()
  let files = []
  try {
    files = readdirSync(recordsDir(root, change))
  } catch {
    return byKey
  }
  const rounds = files.map((f) => /^plan-r(\d+)\.json$/.exec(f)).filter(Boolean).sort((a, b) => Number(a[1]) - Number(b[1]))
  for (const [file] of rounds) for (const e of readRecord(root, change, file)?.entries ?? []) byKey.set(e.key, e)
  return byKey
}

// The applied fixes, in the order of the records: every loop round, then every `apply --rulings`
// run (Ru5). [{ key, entry, kind }]: the latest plan entry of the key or null, and the kind that
// was carried out: the ruling's kind for a ruled update, else the plan's.
export function appliedFixes(root, change) {
  let files = []
  try {
    files = readdirSync(recordsDir(root, change))
  } catch {
    return []
  }
  const entries = entriesByKey(root, change)
  const rulings = new Map((readRecord(root, change, 'decisions.json')?.rulings ?? []).map((r) => [r.key, r.kind]))
  const rounds = files.filter((f) => /^apply-r\d+\.json$/.test(f)).sort((a, b) => Number(/\d+/.exec(a)[0]) - Number(/\d+/.exec(b)[0]))
  const out = new Map()
  const add = (file, ruled) => {
    for (const key of readRecord(root, change, file)?.good ?? []) {
      const entry = entries.get(key) ?? null
      out.set(key, { key, entry, kind: (ruled ? rulings.get(key) : null) ?? entry?.kind ?? null })
    }
  }
  for (const file of rounds) add(file, false)
  for (const n of rulingRuns(root, change)) add(rulingRecord(n), true)
  return [...out.values()]
}

const baseOf = (root, change) => {
  try {
    return resolveRange(root, { change }).base
  } catch {
    return null
  }
}

// Ru7: the versions the lock file holds now. `now` is the lock in the worktree (null with no lock
// file), `before` the lock at the change's base (null when there is none). `to(name, from)`: the
// versions of `name` that the base did not hold, else every version now but `from`; null with no
// lock file, [] when the package is gone.
export function installedView(root, change, manager) {
  const text = readText(join(root, LOCKFILES[manager]))
  const now = text === null ? null : parseLock(manager, text)
  const base = baseOf(root, change)
  const baseText = base === null ? null : safeGit(root, 'show', `${base}:${LOCKFILES[manager]}`)
  const before = baseText === null ? null : parseLock(manager, baseText)
  return {
    now,
    before,
    base,
    to(name, from) {
      if (now === null) return null
      const all = [...now.versions(name)].sort(byVersion)
      const fresh = before === null ? [] : all.filter((v) => !before.versions(name).has(v))
      return fresh.length > 0 ? fresh : all.filter((v) => v !== from)
    }
  }
}

// The packages a fix updated: [{ name, from, to, planned }]: the site's package, then each parent
// of a parent bump. `to` is the installed versions, or null with no lock file.
export function updatedPackages(view, fix) {
  const e = fix.entry
  if (e === null) return []
  const site = { name: e.package, from: e.version, to: view.to(e.package, e.version), planned: e.target ?? null }
  const parents = (e.parents ?? []).map((p) => ({ name: p.package, from: p.version, to: view.to(p.package, p.version), planned: p.target ?? null }))
  return [site, ...parents]
}

const toText = (p) => (p.to === null ? (p.planned ?? 'no target') : p.to.length === 0 ? 'none installed' : p.to.join(', '))

// One fix as text: `<name> <from> -> <to> (<kind>[; planned <target>][: <parent> <from> -> <to>])`,
// with `arrow` and `quote` for markdown.
export function fixText(view, fix, { arrow = '->', quote = (n) => n } = {}) {
  const [site, ...parents] = updatedPackages(view, fix)
  if (site === undefined) return null
  const differs = site.to !== null && site.planned !== null && fix.kind !== 'parent' && !(site.to.length === 1 && site.to[0] === site.planned)
  const planned = site.to === null ? '; planned, no lock file read' : differs ? `; planned ${site.planned}` : ''
  const through = parents.length > 0 ? `: ${parents.map((p) => `${quote(p.name)} ${p.from} ${arrow} ${toText(p)}`).join(', ')}` : ''
  return `${quote(site.name)} ${site.from} ${arrow} ${toText(site)} (${fix.kind ?? 'update'}${planned}${through})`
}

// A package.json `repository` (a string or { url }) as an https URL, or null.
export function repositoryUrl(repository) {
  const raw = typeof repository === 'string' ? repository : typeof repository?.url === 'string' ? repository.url : null
  if (raw === null || raw.trim() === '') return null
  let url = raw.trim()
  const HOSTS = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' }
  const short = /^(github|gitlab|bitbucket):(.+)$/.exec(url)
  if (short) url = `https://${HOSTS[short[1]]}/${short[2]}`
  else if (/^[\w.-]+\/[\w.-]+$/.test(url)) url = `https://github.com/${url}`
  url = url
    .replace(/^git\+/, '')
    .replace(/^git:\/\//, 'https://')
    .replace(/^ssh:\/\/git@([^/:]+)[:/]/, 'https://$1/')
    .replace(/^git@([^:]+):/, 'https://$1/')
    .replace(/\.git(#.*)?$/, '')
  return url
}

// The repository URL of an installed package, from its package.json under node_modules (npm and
// pnpm, verified with npm 10.9.8 and pnpm 8.15.8 installs), or null (Yarn PnP keeps no
// node_modules). A copy at one of the `versions` wins.
function repositoryOf(root, name, versions) {
  const flat = name.replace('/', '+')
  const paths = [join(root, 'node_modules', name, 'package.json'), ...versions.map((v) => join(root, 'node_modules', '.pnpm', `${flat}@${v}`, 'node_modules', name, 'package.json')), join(root, 'node_modules', '.pnpm', 'node_modules', name, 'package.json')]
  let first = null
  for (const path of paths) {
    let meta
    try {
      meta = JSON.parse(readText(path) ?? 'null')
    } catch {
      meta = null
    }
    if (meta === null) continue
    const url = repositoryUrl(meta.repository)
    if (versions.includes(meta.version)) return url
    first ??= url
  }
  return first
}

// The packages whose versions differ between two parsed locks, as `name: old -> new`.
function lockChanges(before, after) {
  const lines = []
  for (const name of [...new Set([...before.names(), ...after.names()])].sort()) {
    const was = [...before.versions(name)].sort(byVersion)
    const now = [...after.versions(name)].sort(byVersion)
    if (was.join() !== now.join()) lines.push({ name, text: `${name}: ${was.join(', ') || 'none'} -> ${now.join(', ') || 'none'}` })
  }
  return lines
}

export function reviewContext(root, change) {
  const manager = chooseManager(root, depsOf(readSettings(root)).packageManager).manager ?? 'npm'
  const view = installedView(root, change, manager)
  const fixes = appliedFixes(root, change)
  const quote = (n) => `\`${n}\``
  const updated = fixes.map((fix) => (fix.entry ? `- ${fixText(view, fix, { arrow: '→', quote })}` : `- \`${fix.key}\` (no plan entry)`))
  // The changelog range of each updated package, once per package and start version.
  const ranges = new Map()
  for (const fix of fixes) {
    for (const p of updatedPackages(view, fix)) {
      const to = p.to === null ? (p.planned === null ? [] : [p.planned]) : p.to
      if (to.length === 0) continue
      ranges.set(`${p.name}@${p.from}`, { name: p.name, from: p.from, to: to.at(-1), versions: to })
    }
  }
  const rows = [...ranges.values()].sort((a, b) => a.name.localeCompare(b.name) || byVersion(a.from, b.from)).map((r) => `| \`${r.name}\` | ${r.from} | ${r.to} | ${repositoryOf(root, r.name, r.versions) ?? 'none'} |`)
  const changelog = rows.length === 0 ? [] : ['## Changelog ranges', '', 'Read the changelog or release notes of each package from the version after From up to To.', '', '| Package | From | To | Repository |', '|---|---|---|---|', ...rows, '']
  // The lock file changes between the base and HEAD that no plan entry names.
  const named = new Set(fixes.flatMap((f) => updatedPackages(view, f).map((p) => p.name)))
  for (const e of entriesByKey(root, change).values()) named.add(e.package)
  const lock = LOCKFILES[manager]
  const changed = view.base === null ? [] : (safeGit(root, 'diff', '--name-only', view.base, 'HEAD') ?? '').split('\n').filter(Boolean)
  const headText = safeGit(root, 'show', `HEAD:${lock}`)
  const unplanned = changed.includes(lock) && headText !== null ? lockChanges(view.before ?? parseLock(manager, ''), parseLock(manager, headText)).filter((c) => !named.has(c.name)).map((c) => `- ${c.text}`) : []
  return [
    '## Dependency changes',
    '',
    ...(updated.length ? updated : ['- none applied']),
    '',
    ...changelog,
    '## Not planned',
    '',
    ...(unplanned.length === 0 ? ['- none'] : unplanned),
    '',
    '## What to check',
    '',
    '- A behaviour change with no test: an updated package whose changelog or API changed and that no test covers.',
    '- An incomplete edit of a major update: a call site, a config or a type that still uses the old API.',
    '- An unplanned change: a package in the Not planned list that no finding needed.',
    ''
  ].join('\n')
}

// Writes the context to .superpowers/sdd/<change>/deps/review-context.md.
export function writeReviewContext(root, change) {
  const text = reviewContext(root, change)
  const file = join(depsSdd(root, change), 'review-context.md')
  mkdirSync(depsSdd(root, change), { recursive: true })
  writeFileSync(file, text)
  return { ok: true, file }
}
