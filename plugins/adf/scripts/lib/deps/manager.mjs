// The package manager of a project and its commands.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { satisfies } from './semver.mjs'

export const LOCKFILES = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' }

// `set(name, target, { workspaceRoot, style })` installs the target itself and keeps the declared
// range style (Ruling Ru4, P12): `style` is `exact`, `caret` or `tilde` (rangeStyle). pnpm refuses
// `add` at a workspace root without -w, and refuses -w outside a workspace. Only the root manifest
// declares a direct entry, so npm and yarn Berry add at the root as they are. Yarn Berry saves a
// version as an exact pin and resolves a range to its newest version, so a caret or a tilde is
// added as a range and its descriptor is then set to the target. Each form was checked by a real
// run (npm 10.9.8, pnpm 8.15.8, yarn 4.5.0); each keeps a devDependency where it is.
// `style: 'keep'` (another range that the target satisfies, with `range`): yarn sets the lock
// descriptor of that range to the target; npm and pnpm take the caret command, and `apply` then
// writes the range back and runs the install, which keeps the target in the lock (real runs).
const PREFIX = { npm: { exact: ' --save-exact', caret: '', tilde: ' --save-prefix=~' } }
PREFIX.pnpm = PREFIX.npm
const quote = (text) => `'${text.replace(/'/g, "'\\''")}'`
const yarnSet = (n, v, style, range) => {
  if (style === 'keep') return `yarn set resolution ${quote(`${n}@npm:${range}`)} npm:${v}`
  if (style === 'exact') return `yarn add ${n}@${v}`
  const pinned = `${style === 'tilde' ? '~' : '^'}${v}`
  return `yarn add ${n}@${pinned} && yarn set resolution ${n}@npm:${pinned} npm:${v}`
}
export const COMMANDS = {
  npm: { ci: 'npm ci', install: 'npm install', refresh: (n) => `npm update ${n}`, set: (n, v, { style = 'caret' } = {}) => `npm install${PREFIX.npm[style] ?? ''} ${n}@${v}`, versions: (n) => `npm view ${n} versions --json`, prodList: null },
  pnpm: { ci: 'pnpm install --frozen-lockfile', install: 'pnpm install', refresh: (n) => `pnpm update -r ${n} --depth Infinity`, set: (n, v, { workspaceRoot = false, style = 'caret' } = {}) => `pnpm add${workspaceRoot ? ' -w' : ''}${PREFIX.pnpm[style] ?? ''} ${n}@${v}`, versions: (n) => `pnpm view ${n} versions --json`, prodList: 'pnpm list --prod --depth Infinity --json -r' },
  yarn: { ci: 'yarn install --immutable', install: 'yarn install', refresh: (n) => `yarn up -R ${n}`, set: (n, v, { style = 'caret', range } = {}) => yarnSet(n, v, style, range), versions: (n) => `yarn npm info ${n} --fields versions --json`, prodList: null }
}

const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies']

// The style of the range that the root manifest declares for a package (Ru4, review finding 8):
// `exact` for a version (`1.2.3`, `=1.2.3`), `caret` for `^`, `tilde` for `~`; any other range
// is `keep` when `target` satisfies it (the range stays, the lock moves), else `caret`.
export function rangeStyle(pkg, name, target) {
  const range = DEP_FIELDS.map((f) => pkg?.[f]?.[name]).find((r) => typeof r === 'string')
  if (range === undefined) return 'caret'
  const text = range.trim()
  if (/^=?v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/.test(text)) return 'exact'
  if (text.startsWith('^')) return 'caret'
  if (text.startsWith('~')) return 'tilde'
  return target !== undefined && satisfies(target, text) ? 'keep' : 'caret'
}

// The declared range of a package in the root manifest, and its field.
export function declaredRange(pkg, name) {
  const field = DEP_FIELDS.find((f) => typeof pkg?.[f]?.[name] === 'string')
  return field ? { field, range: pkg[field][name] } : null
}

// The versions in the output of a `versions` command: npm and pnpm print a JSON array, or one
// string for a package with one version; yarn prints { name, versions }.
export function parseVersions(text) {
  try {
    const value = JSON.parse(text)
    if (typeof value === 'string') return [value]
    const list = Array.isArray(value) ? value : value?.versions
    return Array.isArray(list) ? list.filter((v) => typeof v === 'string') : []
  } catch {
    return []
  }
}

// The field of package.json that holds the overrides, as a path.
export const OVERRIDE_FIELD = { npm: ['overrides'], pnpm: ['pnpm', 'overrides'], yarn: ['resolutions'] }

const MANAGERS = Object.keys(LOCKFILES)

function packageField(root) {
  try {
    const field = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).packageManager
    return typeof field === 'string' ? field : null
  } catch {
    return null
  }
}

// { manager, source, stale } | { ask: { question, options } } | { refusal }
export function chooseManager(root, settingsManager) {
  const present = MANAGERS.filter((m) => existsSync(join(root, LOCKFILES[m])))
  const stale = (manager) => present.filter((m) => m !== manager).map((m) => LOCKFILES[m])
  if (settingsManager) return { manager: settingsManager, source: 'settings', stale: stale(settingsManager) }
  const field = packageField(root)
  if (field !== null) {
    const name = field.split('@')[0]
    if (!MANAGERS.includes(name)) return { refusal: `packageManager "${field}" is not npm, pnpm or yarn` }
    return { manager: name, source: 'corepack', stale: stale(name) }
  }
  if (present.length === 0) return { refusal: "no lock file at the root: run the package manager's install once and commit the lock file" }
  if (present.length > 1) return { ask: { question: `The root holds the lock files ${present.map((m) => LOCKFILES[m]).join(' and ')}. Which package manager does the project use?`, options: present } }
  return { manager: present[0], source: 'lockfile', stale: [] }
}
