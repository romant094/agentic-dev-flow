// The affected tests of a project whose packages each run their own tests: `affectedTestsCommand`
// as a map of directories to commands. A directory is a path relative to the project root, `.`
// for the root itself, or a pattern whose `*` stands for one directory name, such as `packages/*`.
// The map is the project's own, so nothing here knows a language or a package manager; only
// `dependentsOf` reads package.json, and it finds nothing in a project without one.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const segments = (dir) => (dir === '.' ? [] : dir.split('/'))

// Whether a key of the map is a directory of the project: no absolute path, no `.` or `..` part,
// no empty part, and `*` only as a whole part.
export const isDirectoryKey = (key) =>
  key === '.' || (key !== '' && !/[\\`]|^[A-Za-z]:/.test(key) && key.split('/').every((s) => s === '*' || (s !== '' && s !== '.' && s !== '..' && !s.includes('*'))))

// How exact a key is: more parts first, then a named part over `*`, from the left.
function moreExact(a, b) {
  const [x, y] = [segments(a), segments(b)]
  if (x.length !== y.length) return y.length - x.length
  const at = x.findIndex((s, i) => (s === '*') !== (y[i] === '*'))
  return at === -1 ? 0 : x[at] === '*' ? 1 : -1
}

const matches = (parts, key) => {
  const own = segments(key)
  return parts.length > own.length && own.every((s, i) => s === '*' || s === parts[i])
}

// The files by the directory whose command tests them, each file in the most exact one:
// { runs: [{ dir, template, files }], uncovered: [file] }, `files` relative to `dir`, `dir` a real
// directory with every `*` filled in, the runs in the order of their directories.
export function placeFiles(map, files) {
  const keys = Object.keys(map).sort(moreExact)
  const runs = new Map()
  const uncovered = []
  for (const file of files) {
    const parts = file.split('/')
    const key = keys.find((k) => matches(parts, k))
    if (key === undefined) {
      uncovered.push(file)
      continue
    }
    const depth = segments(key).length
    const dir = depth === 0 ? '.' : parts.slice(0, depth).join('/')
    if (!runs.has(dir)) runs.set(dir, { dir, template: map[key], files: [] })
    runs.get(dir).files.push(parts.slice(depth).join('/'))
  }
  return { runs: [...runs.values()].sort((a, b) => (a.dir < b.dir ? -1 : 1)), uncovered }
}

// The `workspaces` globs of the root package.json (npm, yarn and bun), the keys that can be one.
function workspaces(root) {
  try {
    const { workspaces: w } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    return (Array.isArray(w) ? w : (w?.packages ?? [])).map((g) => g.replace(/^\.\//, '').replace(/\/$/, '')).filter(isDirectoryKey)
  } catch {
    return []
  }
}

// The directories of the checkout that the keys name.
function directories(root, keys) {
  const expand = (base, [head, ...rest]) => {
    if (head === undefined) return [base]
    if (head !== '*') return expand([...base, head], rest)
    const at = join(root, ...base)
    if (!existsSync(at)) return []
    return readdirSync(at, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules').flatMap((e) => expand([...base, e.name], rest))
  }
  return [...new Set(keys.flatMap((key) => expand([], segments(key))).map((parts) => parts.join('/') || '.'))]
}

function manifest(root, dir) {
  try {
    const json = JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'))
    const needs = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'].flatMap((k) => Object.keys(json[k] ?? {}))
    return typeof json.name === 'string' ? { dir, name: json.name, needs: new Set(needs) } : null
  } catch {
    return null
  }
}

// The packages that depend, directly or through another one, on a package that changed, and whose
// tests did not run: they may break and nothing proved them. A package is a directory of the map
// or of the root's `workspaces`; `ran` are the directories that ran, `uncovered` the changed files
// no directory of the map took, whose package changed too.
export function dependentsOf(root, map, ran, uncovered = []) {
  const packages = directories(root, [...Object.keys(map), ...workspaces(root)]).map((dir) => manifest(root, dir)).filter(Boolean)
  const holds = (dir, file) => dir !== '.' && file.startsWith(`${dir}/`)
  const changed = new Set([...ran, ...packages.filter((p) => uncovered.some((f) => holds(p.dir, f))).map((p) => p.dir)])
  const reached = new Set(changed)
  let grew = true
  while (grew) {
    const names = packages.filter((p) => reached.has(p.dir)).map((p) => p.name)
    const next = packages.filter((p) => !reached.has(p.dir) && names.some((n) => p.needs.has(n)))
    for (const p of next) reached.add(p.dir)
    grew = next.length > 0
  }
  return [...reached].filter((dir) => !changed.has(dir)).sort()
}
