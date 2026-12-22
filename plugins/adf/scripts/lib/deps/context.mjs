// What the review round of a dependency audit reads besides the diff: the updated packages with
// the versions the lock file holds, the changelog range of each, the lock file changes that no plan
// names, and what to check. `report` reads the same installed versions (Ru7).
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { resolveRange } from '../review.mjs'
import { depsOf, readSettings } from '../settings.mjs'
import { CHANGES_DIR } from '../layout.mjs'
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

// The finding keys of each site over every scan record: the entry of a site that no plan names
// (an `introduced` site, ruled and carried out).
function scanKeys(root, change, files) {
  const keys = new Map()
  const scans = files.filter((f) => /^scan-r\d+\.json$/.test(f))
  for (const file of scans) {
    for (const f of readRecord(root, change, file)?.findings ?? []) {
      const site = `${f.package}@${f.version}`
      keys.set(site, [...new Set([...(keys.get(site) ?? []), f.key])].sort())
    }
  }
  return keys
}

// The applied fixes, in the order of the records: every loop round, then every `apply --rulings`
// run (Ru5). A run's `good` updates and its `code` rulings (patch, fork, replace) count.
// [{ key, entry, kind }]: the latest plan entry of the key, else an entry made from the key and
// its scan findings; the kind that the run carried out (its `kinds`), else for an older run
// record the ruling's kind, else the plan's.
export function appliedFixes(root, change) {
  let files = []
  try {
    files = readdirSync(recordsDir(root, change))
  } catch {
    return []
  }
  const entries = entriesByKey(root, change)
  const rulings = new Map((readRecord(root, change, 'decisions.json')?.rulings ?? []).map((r) => [r.key, r.kind]))
  let keysOf = null
  const entryOf = (key) => {
    if (entries.has(key)) return entries.get(key)
    keysOf ??= scanKeys(root, change, files)
    const at = key.lastIndexOf('@')
    return { key, keys: keysOf.get(key) ?? [], package: key.slice(0, at), version: key.slice(at + 1), target: null }
  }
  const rounds = files.filter((f) => /^apply-r\d+\.json$/.test(f)).sort((a, b) => Number(/\d+/.exec(a)[0]) - Number(/\d+/.exec(b)[0]))
  const out = new Map()
  const add = (file, ruled) => {
    const record = readRecord(root, change, file) ?? {}
    for (const key of [...(record.good ?? []), ...(record.code ?? [])]) {
      const entry = entryOf(key)
      const kind = record.kinds?.[key] ?? (ruled ? rulings.get(key) : null) ?? entry.kind ?? null
      out.delete(key)
      out.set(key, { key, entry, kind })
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
// lock file, [] when no other version is there (`updatedPackages` tells "still at" from "gone").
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

// The packages a fix updated: [{ name, from, to, planned, still }]: the site's package, then each
// parent of a parent bump. `to` is the installed versions, or null with no lock file; `still` is
// true when the lock still holds `from`.
export function updatedPackages(view, fix) {
  const e = fix.entry
  if (e === null) return []
  const one = (name, from, planned) => ({ name, from, to: view.to(name, from), planned: planned ?? null, still: view.now?.versions(name).has(from) ?? false })
  return [one(e.package, e.version, e.target), ...(e.parents ?? []).map((p) => one(p.package, p.version, p.target))]
}

const toText = (p) => (p.to === null ? (p.planned ?? 'no target') : p.to.length > 0 ? p.to.join(', ') : p.still ? `still at ${p.from}` : 'none installed')
const UPDATE_KINDS = new Set(['refresh', 'bump', 'major', 'override'])

// One fix as text: `<name> <from> -> <to> (<kind>[; planned <target>][: <parent> <from> -> <to>])`,
// with `arrow` and `quote` for markdown.
export function fixText(view, fix, { arrow = '->', quote = (n) => n } = {}) {
  const [site, ...parents] = updatedPackages(view, fix)
  if (site === undefined) return null
  const differs = site.to !== null && site.planned !== null && UPDATE_KINDS.has(fix.kind) && !(site.to.length === 1 && site.to[0] === site.planned)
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

// The update records that applied something, in order: every loop round, then every `apply
// --rulings` run. [{ file, label, record }].
function updateRecords(root, change) {
  let files = []
  try {
    files = readdirSync(recordsDir(root, change))
  } catch {
    return []
  }
  const rounds = files.map((f) => /^apply-r(\d+)\.json$/.exec(f)).filter(Boolean).sort((a, b) => Number(a[1]) - Number(b[1])).map((m) => ({ file: m[0], label: `Round ${m[1]}` }))
  const runs = rulingRuns(root, change).map((n) => ({ file: rulingRecord(n), label: `Rulings run ${n}` }))
  return [...rounds, ...runs].map((u) => ({ ...u, record: readRecord(root, change, u.file) ?? {} })).filter((u) => (u.record.good ?? []).length + (u.record.code ?? []).length > 0)
}

// The commit of an update: the first commit that added its record, which `apply` and `apply
// --rulings` commit with the update. Null when no commit holds it.
function commitOf(root, change, file) {
  const path = join(CHANGES_DIR, change, 'deps', file)
  const out = safeGit(root, 'log', '--format=%H', '--diff-filter=A', '--reverse', 'HEAD', '--', path)
  return out?.split('\n').find(Boolean) ?? null
}

// What passed after an update, from the last passing build and suite steps of its record: the
// state the update left, since a failed try is restored (N4). It names only the steps that ran:
// with no build command, no build (wave 3b).
function passedText(record) {
  const last = (pattern) => (record.steps ?? []).filter((st) => st.status === 0 && pattern.test(st.name ?? '')).at(-1)
  const log = (st) => basename(st.log ?? `${st.name}.log`)
  const build = last(/-build$/)
  const tests = last(/-tests$/)
  if (build && tests) return `The build and the whole suite passed after it: ${log(build)}, ${log(tests)}.`
  if (tests) return `The whole suite passed after it: ${log(tests)}.`
  if (build) return `The build passed after it: ${log(build)}; no passing suite is recorded for it.`
  return 'No passing build or suite is recorded for it.'
}

export function reviewContext(root, change) {
  const manager = chooseManager(root, depsOf(readSettings(root)).packageManager).manager ?? 'npm'
  const view = installedView(root, change, manager)
  const fixes = appliedFixes(root, change)
  const quote = (n) => `\`${n}\``
  const updated = fixes.map((fix) => `- ${fixText(view, fix, { arrow: '→', quote })}`)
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
  // Each update with its commit, the build and suite that passed after it (N4), and the lock
  // changes of its commit beyond the packages it names (N3): a change an update made is no
  // unplanned change.
  const explained = new Set()
  const updates = updateRecords(root, change).map(({ file, label, record }) => {
    const sha = commitOf(root, change, file)
    const keys = [...(record.good ?? []), ...(record.code ?? [])]
    const own = new Set(fixes.filter((f) => keys.includes(f.key)).flatMap((f) => updatedPackages(view, f).map((p) => p.name)))
    const names = [...new Set(keys.map((k) => k.slice(0, k.lastIndexOf('@'))))]
    const parts = [`- ${label} (${file}, commit ${sha === null ? 'none' : sha.slice(0, 7)}): ${names.map(quote).join(', ')}.`]
    parts.push(passedText(record))
    if (sha !== null) {
      const beforeText = safeGit(root, 'show', `${sha}^:${lock}`)
      const afterText = safeGit(root, 'show', `${sha}:${lock}`)
      if (afterText !== null) {
        const other = lockChanges(parseLock(manager, beforeText ?? ''), parseLock(manager, afterText)).filter((c) => !own.has(c.name))
        for (const c of other) explained.add(c.name)
        if (other.length > 0) parts.push(`Its other lock changes: ${other.map((c) => c.text).join('; ')}.`)
      }
    }
    return parts.join(' ')
  })
  const changed = view.base === null ? [] : (safeGit(root, 'diff', '--name-only', view.base, 'HEAD') ?? '').split('\n').filter(Boolean)
  const headText = safeGit(root, 'show', `HEAD:${lock}`)
  const unplanned = changed.includes(lock) && headText !== null ? lockChanges(view.before ?? parseLock(manager, ''), parseLock(manager, headText)).filter((c) => !named.has(c.name) && !explained.has(c.name)).map((c) => `- ${c.text}`) : []
  return [
    '## Dependency changes',
    '',
    ...(updated.length ? updated : ['- none applied']),
    '',
    ...changelog,
    '## Updates',
    '',
    'Each update with its commit, the build and whole suite that passed after it, and the lock changes its commit made beyond the packages it names.',
    '',
    ...(updates.length ? updates : ['- none']),
    '',
    '## Not planned',
    '',
    ...(unplanned.length === 0 ? ['- none'] : unplanned),
    '',
    '## What to check',
    '',
    `- The lock file \`${lock}\` is part of this change, though the review filter leaves it out of the diff: the lists above are its changes. A finding about it names the lock file.`,
    '- A dependency update whose whole suite (and build, when the project has one) passed after it (the Updates list says so) needs no new test unless the change edited code: the existing suite is its test. Report a missing test only for a code edit, or for a behaviour change that the changelog names and no test covers.',
    '- A behaviour change with no test: an updated package whose changelog or API changed and that no test covers.',
    '- An incomplete edit of a major update: a call site, a config or a type that still uses the old API.',
    '- An unplanned change: a package in the Not planned list, which no update of the audit made.',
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
