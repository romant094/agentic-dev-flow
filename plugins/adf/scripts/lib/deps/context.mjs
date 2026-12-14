// What the review round of a dependency audit reads besides the diff: the updated packages, the
// lock file changes that no plan names, and what to check.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveRange } from '../review.mjs'
import { depsSdd, readRecord, recordsDir } from './exec.mjs'
import { LOCKFILES } from './manager.mjs'

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const safeGit = (root, ...args) => {
  try {
    return git(root, ...args)
  } catch {
    return null
  }
}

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

// The applied site keys, with the record each came from.
function appliedKeys(root, change) {
  const keys = []
  let files = []
  try {
    files = readdirSync(recordsDir(root, change))
  } catch {
    return keys
  }
  const applies = files.filter((f) => /^apply-r\d+\.json$/.test(f)).sort((a, b) => Number(/\d+/.exec(a)[0]) - Number(/\d+/.exec(b)[0]))
  for (const file of [...applies, 'apply-rulings.json']) for (const key of readRecord(root, change, file)?.good ?? []) if (!keys.includes(key)) keys.push(key)
  return keys
}

// package name -> set of versions, from the `packages` of a package-lock.json text.
function npmVersions(text) {
  const out = new Map()
  let packages = {}
  try {
    packages = JSON.parse(text).packages ?? {}
  } catch {
    return out
  }
  for (const [path, meta] of Object.entries(packages)) {
    if (path === '' || typeof meta?.version !== 'string') continue
    const name = path.split('node_modules/').pop()
    if (!out.has(name)) out.set(name, new Set())
    out.get(name).add(meta.version)
  }
  return out
}

// The packages whose versions differ between two lock texts, as `name: old -> new`.
function npmChanges(before, after) {
  const a = npmVersions(before)
  const b = npmVersions(after)
  const lines = []
  for (const name of [...new Set([...a.keys(), ...b.keys()])].sort()) {
    const was = [...(a.get(name) ?? [])].sort()
    const now = [...(b.get(name) ?? [])].sort()
    if (was.join() !== now.join()) lines.push({ name, text: `${name}: ${was.join(', ') || 'none'} -> ${now.join(', ') || 'none'}` })
  }
  return lines
}

// The changed lines of a pnpm or yarn lock diff that name a version, one per package line.
function textChanges(diff) {
  const lines = []
  for (const line of diff.split('\n')) {
    if (!/^[+-](?![+-]{2})/.test(line)) continue
    if (!/version|@\d|\d+\.\d+\.\d+/.test(line)) continue
    const name = /^[+-]\s*['"]?\/?((?:@[^/@'"\s]+\/)?[^@/'":\s]+)/.exec(line)?.[1] ?? null
    lines.push({ name, text: line })
  }
  return lines
}

export function reviewContext(root, change) {
  const entries = entriesByKey(root, change)
  const applied = appliedKeys(root, change)
  const named = new Set([...entries.values()].map((e) => e.package))
  const updated = applied.map((key) => {
    const e = entries.get(key)
    return e ? `- \`${e.package}\` ${e.version} → ${e.target ?? 'no target'} (${e.kind})` : `- \`${key}\` (no plan entry)`
  })
  const { base } = resolveRange(root, { change })
  const changed = (safeGit(root, 'diff', '--name-only', base, 'HEAD') ?? '').split('\n').filter(Boolean)
  const unplanned = []
  for (const [manager, lock] of Object.entries(LOCKFILES)) {
    if (!changed.includes(lock)) continue
    if (manager === 'npm') {
      const found = npmChanges(safeGit(root, 'show', `${base}:${lock}`) ?? '{}', safeGit(root, 'show', `HEAD:${lock}`) ?? '{}')
      unplanned.push(...found.filter((c) => !named.has(c.name)).map((c) => `- ${c.text}`))
    } else {
      const found = textChanges(safeGit(root, 'diff', '-U0', base, 'HEAD', '--', lock) ?? '')
      unplanned.push(...found.filter((c) => !c.name || !named.has(c.name)).map((c) => `    ${c.text}`))
    }
  }
  const manualBlock = unplanned.some((l) => l.startsWith('    '))
  return [
    '## Dependency changes',
    '',
    ...(updated.length ? updated : ['- none applied']),
    '',
    '## Not planned',
    '',
    ...(unplanned.length === 0 ? ['- none'] : manualBlock ? ['The lock file diff lines that name a version and no plan entry names:', '', '```', ...unplanned.map((l) => l.slice(4)), '```'] : unplanned),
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
