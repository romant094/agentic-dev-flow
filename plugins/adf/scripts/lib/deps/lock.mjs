// The lock file of a project as data: every installed copy of a package, the copies that depend on
// it and the root dependencies that lead to it. The plan reads it to choose an override key and a
// parent bump, and `apply` reads it to prove that an update reached the lock (Ruling Ru2).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOCKFILES } from './manager.mjs'
import { compare, parse } from './semver.mjs'

export const readText = (path) => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

// The versions of a pnpm lock block: its dependency sections at `indent`, each name two spaces
// deeper, as `name: version` or as `name:` with a `version:` line under it. The peer suffix is
// cut: `(...)` from lockfile v6 on, `_<peer>@<version>` in v5. A semver version has no `_`.
export function pnpmBlock(lines, from, indent) {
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

// The dependencies of the root importer of a pnpm lock file: `importers: .:` or, in a lock file
// of one project, the top-level sections.
export function pnpmRoot(lines) {
  const importers = lines.findIndex((l) => /^importers:\s*$/.test(l))
  if (importers === -1) return pnpmBlock(lines, 0, 0)
  const dot = lines.findIndex((l, k) => k > importers && /^ {2}(['"]?)\.\1:\s*$/.test(l))
  return dot === -1 ? new Map() : pnpmBlock(lines, dot + 1, 4)
}

const addTo = (map, key, value) => map.set(key, new Set([...(map.get(key) ?? []), value]))

// The graph questions every parser answers, from its root dependencies ([{ package, version,
// node }]), the children of a node and the name and version of a node:
// - ancestors(name, version): the root dependencies whose subtree holds that copy;
// - rootVersion(name): the version of the copy the root itself depends on, or null.
// Each parser also gives dependents(name, version), the nodes that resolve `name` to that copy,
// and resolvedBy(dependent, name, before), the versions of `name` that node resolves to now
// (none when it is gone or no longer depends on it).
function graphOf(rootsOf, children, info) {
  return {
    ancestors(name, version) {
      const roots = rootsOf().filter((r) => r.package !== name)
      return ancestorsIn(roots, children, (node) => info(node)?.name === name && info(node)?.version === version)
    },
    rootVersion: (name) => rootsOf().find((r) => r.package === name)?.version ?? null
  }
}

// Depth-first from each root dependency: the root dependencies whose subtree holds the node `goal`.
function ancestorsIn(roots, children, isGoal) {
  const out = []
  for (const { package: name, version, node } of roots) {
    const seen = new Set()
    const stack = [node]
    let found = false
    while (stack.length > 0 && !found) {
      const at = stack.pop()
      if (at === null || at === undefined || seen.has(at)) continue
      seen.add(at)
      if (at !== node && isGoal(at)) found = true
      else stack.push(...children(at))
    }
    if (found) out.push({ package: name, version })
  }
  return out
}

// npm package-lock.json, lockfile v1 to v3. Nodes are the install paths of `packages`.
function npmLock(text) {
  let lock
  try {
    lock = JSON.parse(text)
  } catch {
    lock = {}
  }
  let packages = lock?.packages
  if (packages === undefined || packages === null) {
    // Lockfile v1: a nested `dependencies` tree whose `requires` are the dependencies.
    packages = { '': { dependencies: {} } }
    const walk = (deps, prefix) => {
      for (const [name, meta] of Object.entries(deps ?? {})) {
        const path = `${prefix}node_modules/${name}`
        packages[path] = { version: meta?.version, dependencies: meta?.requires ?? {} }
        if (prefix === '') packages[''].dependencies[name] = meta?.version
        walk(meta?.dependencies, `${path}/`)
      }
    }
    walk(lock?.dependencies, '')
  }
  const nameOf = (path) => /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(path)?.[1] ?? null
  const follow = (path) => (packages[path]?.link && typeof packages[path].resolved === 'string' ? packages[path].resolved : path)
  const depNames = (path) => {
    const meta = packages[path] ?? {}
    const fields = ['dependencies', 'optionalDependencies', 'peerDependencies', ...(path === '' ? ['devDependencies'] : [])]
    return [...new Set(fields.flatMap((f) => Object.keys(meta[f] ?? {})))]
  }
  // Node's lookup: <from>/node_modules/<dep>, then each parent install path up to the root.
  const resolve = (from, dep) => {
    let base = from
    for (;;) {
      const candidate = `${base === '' ? '' : `${base}/`}node_modules/${dep}`
      if (packages[candidate]) return follow(candidate)
      if (base === '') return null
      const up = base.replace(/\/?node_modules\/(?:@[^/]+\/)?[^/]+$/, '')
      base = up === base ? '' : up
    }
  }
  const versions = new Map()
  for (const [path, meta] of Object.entries(packages)) {
    const name = nameOf(path)
    if (name && typeof meta?.version === 'string') addTo(versions, name, meta.version)
  }
  return {
    versions: (name) => versions.get(name) ?? new Set(),
    names: () => [...versions.keys()],
    // The copies that resolve `name` to `version`: [{ package, version }], or null when the root
    // or a path with no package name (a workspace member) is one of them.
    parents(name, version) {
      const out = new Map()
      for (const path of Object.keys(packages)) {
        if (packages[path]?.link || !depNames(path).includes(name)) continue
        const to = resolve(path, name)
        if (to === null || packages[to]?.version !== version) continue
        const parent = nameOf(path)
        if (path === '' || parent === null) return null
        out.set(`${parent}@${packages[path].version}`, { package: parent, version: packages[path].version })
      }
      return [...out.values()]
    },
    dependents: (name, version) =>
      Object.keys(packages)
        .filter((path) => !packages[path]?.link && depNames(path).includes(name) && packages[resolve(path, name)]?.version === version)
        .map((path) => ({ at: path, package: nameOf(path), version: packages[path]?.version })),
    // npm keeps the install path of a dependent across its update.
    resolvedBy(dependent, name) {
      if (!packages[dependent.at] || packages[dependent.at].link || !depNames(dependent.at).includes(name)) return []
      const to = resolve(dependent.at, name)
      return to === null || typeof packages[to]?.version !== 'string' ? [] : [packages[to].version]
    },
    ...graphOf(
      () => depNames('').map((d) => ({ package: d, node: resolve('', d) })).filter((r) => r.node !== null).map((r) => ({ ...r, version: packages[r.node]?.version })),
      (path) => depNames(path).map((d) => resolve(path, d)),
      (path) => ({ name: nameOf(path), version: packages[path]?.version })
    ),
    descriptors: () => []
  }
}

const splitId = (id) => {
  const at = id.lastIndexOf('@')
  return at > 0 ? { name: id.slice(0, at), version: id.slice(at + 1) } : null
}

// The versions of a dependent to look at in the new lock: its own version when the lock still
// holds it, else the versions of that package that the old lock did not hold (its update).
function sameOrNew(dependent, before, versionsOf) {
  const now = [...new Set(versionsOf(dependent.package))]
  if (now.includes(dependent.version)) return [dependent.version]
  const old = before?.versions(dependent.package) ?? new Set()
  return now.filter((v) => !old.has(v))
}

// The name and version of a pnpm package key: `/name@1.0.0(peer@1)` (v6), `name@1.0.0` (v9) or
// `/name/1.0.0_peer@1` (v5).
function pnpmKey(raw) {
  const key = raw.replace(/^['"]|['"]$/g, '').replace(/^\//, '').split('(')[0]
  const at = key.lastIndexOf('@')
  if (at > 0) return { name: key.slice(0, at), version: key.slice(at + 1).split('_')[0] }
  const slash = key.lastIndexOf('/')
  return slash > 0 ? { name: key.slice(0, slash), version: key.slice(slash + 1).split('_')[0] } : null
}

// pnpm-lock.yaml: the nodes are `name@version`, from `packages:` and, from v9 on, `snapshots:`.
function pnpmLock(text) {
  const lines = text.split(/\r?\n/)
  const edges = new Map()
  const versions = new Map()
  let section = false
  for (let k = 0; k < lines.length; k += 1) {
    const line = lines[k]
    if (/^\S/.test(line)) {
      section = /^(packages|snapshots):\s*$/.test(line)
      continue
    }
    if (!section) continue
    const m = /^ {2}(\S.*):\s*$/.exec(line)
    if (!m) continue
    const node = pnpmKey(m[1])
    if (node === null) continue
    addTo(versions, node.name, node.version)
    const id = `${node.name}@${node.version}`
    edges.set(id, new Map([...(edges.get(id) ?? []), ...pnpmBlock(lines, k + 1, 4)]))
  }
  const root = pnpmRoot(lines)
  return {
    versions: (name) => versions.get(name) ?? new Set(),
    names: () => [...versions.keys()],
    parents: () => null,
    dependents: (name, version) => [
      ...(root.get(name) === version ? [{ at: '.', package: null, version: null }] : []),
      ...[...edges].filter(([, deps]) => deps.get(name) === version).map(([id]) => ({ at: id, package: splitId(id)?.name ?? null, version: splitId(id)?.version ?? null }))
    ],
    resolvedBy(dependent, name, before) {
      if (dependent.at === '.') return root.has(name) ? [root.get(name)] : []
      return sameOrNew(dependent, before, (n) => [...edges.keys()].filter((id) => splitId(id).name === n).map((id) => splitId(id).version)).flatMap((v) => {
        const to = edges.get(`${dependent.package}@${v}`)?.get(name)
        return to === undefined ? [] : [to]
      })
    },
    ...graphOf(
      () => [...root].map(([d, v]) => ({ package: d, version: v, node: `${d}@${v}` })),
      (id) => [...(edges.get(id) ?? [])].map(([d, v]) => `${d}@${v}`),
      (id) => splitId(id)
    ),
    descriptors: () => []
  }
}

const descriptorName = (descriptor) => /^(@?[^@]+)@/.exec(descriptor)?.[1] ?? null

// Yarn Berry yarn.lock: each block has one or more descriptors (`name@npm:^1.0.0`), a version and
// its dependencies as descriptors. The root workspace is the block `<name>@workspace:.`.
function yarnLock(text) {
  const blocks = []
  let block = null
  let inDeps = false
  for (const line of text.split(/\r?\n/)) {
    if (/^\S.*:$/.test(line) && !line.startsWith('#')) {
      const descriptors = line.slice(0, -1).split(',').map((k) => k.trim().replace(/^"|"$/g, '')).filter(Boolean)
      block = { descriptors, name: descriptorName(descriptors[0] ?? ''), version: null, deps: [] }
      if (block.name !== null) blocks.push(block)
      inDeps = false
      continue
    }
    if (block === null) continue
    const version = /^ {2}version:\s*"?([^"\s]+)"?\s*$/.exec(line)
    if (version) block.version = version[1]
    if (/^ {2}\S/.test(line)) {
      inDeps = /^ {2}dependencies:\s*$/.test(line)
      continue
    }
    const dep = inDeps ? /^ {4}"?(.+?)"?:\s*"?([^"]+)"?\s*$/.exec(line) : null
    if (dep) block.deps.push(`${dep[1]}@${dep[2]}`)
  }
  const byDescriptor = new Map(blocks.flatMap((b) => b.descriptors.map((d) => [d, b])))
  const versions = new Map()
  for (const b of blocks) if (b.version !== null) for (const d of b.descriptors) addTo(versions, descriptorName(d), b.version)
  const rootBlock = blocks.find((b) => b.descriptors.some((d) => d.endsWith('@workspace:.'))) ?? null
  const isCopy = (b, name, version) => b.name === name && b.version === version
  return {
    versions: (name) => versions.get(name) ?? new Set(),
    names: () => [...versions.keys()],
    parents: () => null,
    dependents: (name, version) => blocks.filter((b) => b.deps.some((d) => isCopy(byDescriptor.get(d) ?? {}, name, version))).map((b) => ({ at: b.descriptors[0], package: b.name, version: b.version })),
    resolvedBy(dependent, name, before) {
      const versionsOf = (n) => blocks.filter((b) => b.name === n).map((b) => b.version)
      return sameOrNew(dependent, before, versionsOf).flatMap((v) =>
        blocks.filter((b) => b.name === dependent.package && b.version === v).flatMap((b) => b.deps.filter((d) => descriptorName(d) === name).map((d) => byDescriptor.get(d)?.version).filter((x) => typeof x === 'string'))
      )
    },
    ...graphOf(
      () => (rootBlock?.deps ?? []).map((d) => byDescriptor.get(d)).filter(Boolean).map((b) => ({ package: b.name, version: b.version, node: b })),
      (b) => b.deps.map((d) => byDescriptor.get(d)),
      (b) => ({ name: b.name, version: b.version })
    ),
    // The descriptors of the blocks that resolve `name` to `version`.
    descriptors: (name, version) => blocks.filter((b) => isCopy(b, name, version)).flatMap((b) => b.descriptors)
  }
}

export function parseLock(manager, text) {
  if (manager === 'pnpm') return pnpmLock(text ?? '')
  if (manager === 'yarn') return yarnLock(text ?? '')
  return npmLock(text ?? '')
}

export const readLock = (root, manager) => parseLock(manager, readText(join(root, LOCKFILES[manager])))

// The override keys of a site, as paths inside the manager's override field, or null when no key
// moves that copy alone (Ruling Ru1, each form checked by a real run):
// - one installed version: the bare name. npm 10.9.8 ignores a `name@version` key over an
//   existing lock (P2), and a yarn resolution by name moves every copy.
// - pnpm: `name@version`; pnpm 8.15.8 moves only that copy over an existing lock.
// - npm, more versions: `{ "<parent>@<version>": { "<name>": target } }` for each copy that
//   resolves to the site; null when the root itself depends on it.
// - yarn, more versions: the descriptors of the site's lock block, `name@npm:<range>`.
export function overrideKeys(manager, lock, name, version) {
  if (manager === 'pnpm') return [[`${name}@${version}`]]
  if (lock.versions(name).size <= 1) return [[name]]
  if (manager === 'yarn') {
    const descriptors = lock.descriptors(name, version)
    return descriptors.length > 0 ? descriptors.map((d) => [d]) : null
  }
  const parents = lock.parents(name, version)
  return parents !== null && parents.length > 0 ? parents.map((p) => [`${p.package}@${p.version}`, name]) : null
}

// Ruling Ru2: an update closed its site when the installed version at the site is the target or
// newer, judged per site:
// - a direct site: the copy the root depends on (npm top level, pnpm root importer, yarn root
//   workspace). A transitive copy of the same version that shared it is its own site.
// - a transitive site: the lock no longer holds the version, and each dependent that resolved to
//   the site in `before` now resolves to the target or newer, or is gone. Copies of the package
//   that belong to other sites do not count; a site that moved to an older copy is open.
// `before` must hold the site, else nothing is proven.
export function closedIn(before, after, { package: name, version, target, direct = false }) {
  if (!before.versions(name).has(version)) return false
  const atTarget = (v) => target === null || target === undefined || parse(target) === null || (parse(v) !== null && compare(v, target) >= 0)
  if (direct === true) {
    const now = after.rootVersion(name)
    return before.rootVersion(name) === version && now !== null && atTarget(now)
  }
  if (after.versions(name).has(version)) return false
  return before.dependents(name, version).every((d) => after.resolvedBy(d, name, before).every(atTarget))
}
