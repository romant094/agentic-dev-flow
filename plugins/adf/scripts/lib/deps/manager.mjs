// The package manager of a project and its commands.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const LOCKFILES = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock' }

// `set` takes the entry's name and target, and `{ workspaceRoot }` when the root holds a pnpm
// workspace: pnpm refuses `add` there without -w, and refuses -w outside a workspace. Only the root
// manifest declares a direct entry, so npm and yarn Berry add at the root as they are.
export const COMMANDS = {
  npm: { ci: 'npm ci', install: 'npm install', refresh: (n) => `npm update ${n}`, set: (n, v) => `npm install ${n}@^${v}`, prodList: null },
  pnpm: { ci: 'pnpm install --frozen-lockfile', install: 'pnpm install', refresh: (n) => `pnpm update -r ${n} --depth Infinity`, set: (n, v, { workspaceRoot = false } = {}) => `pnpm add${workspaceRoot ? ' -w' : ''} ${n}@^${v}`, prodList: 'pnpm list --prod --depth Infinity --json -r' },
  yarn: { ci: 'yarn install --immutable', install: 'yarn install', refresh: (n) => `yarn up -R ${n}`, set: (n, v) => `yarn add ${n}@^${v}`, prodList: null }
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
