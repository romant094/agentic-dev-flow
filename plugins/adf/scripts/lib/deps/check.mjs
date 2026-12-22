// The preconditions of an audit: the package manager, the tools, the settings the audit needs.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { readBranches } from '../branches.mjs'
import { DEBT_ROOT_PROPOSAL } from '../debt.mjs'
import { readDebtRoot, readRegistry } from '../registry.mjs'
import { depsOf } from '../settings.mjs'
import { chooseManager, LOCKFILES } from './manager.mjs'

const defaultWhich = (cmd) => {
  const r = spawnSync('command', ['-v', cmd], { shell: true, encoding: 'utf8' })
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null
}
const YARN_CLASSIC = 'yarn classic (v1) is not supported by /adf:deps-audit yet; use npm or pnpm, or Yarn Berry'
// The test script `npm init` writes: no command to propose.
const NPM_INIT_TEST = 'echo "Error: no test specified" && exit 1'
const OSV_REFUSAL = 'osv-scanner is not on the PATH: install it with `go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest` or `brew install osv-scanner`'

function scripts(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {}
  } catch {
    return {}
  }
}

// A yarn.lock of yarn classic says so in its header; a Berry lock file has `__metadata` instead.
// Whether the integration branch holds commits that its remote-tracking branch `origin/<it>` does
// not (no fetch). A new change forks from the remote branch, so those commits would be missing
// from it. False with no remote, no tracking branch or no branch policy.
function unpushedOf(root, integration) {
  if (!integration) return false
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  if (git('rev-parse', '--verify', '--quiet', `refs/remotes/origin/${integration}`).status !== 0) return false
  const ahead = git('rev-list', '--count', `refs/remotes/origin/${integration}..refs/heads/${integration}`)
  return ahead.status === 0 && Number(ahead.stdout.trim()) > 0
}

const yarnClassic = (root) => /^# yarn lockfile v1\s*$/m.test(readFileSync(join(root, LOCKFILES.yarn), 'utf8').split('\n').slice(0, 5).join('\n'))

export function check(root, { settings, which = defaultWhich, today = new Date().toISOString().slice(0, 10) }) {
  const deps = depsOf(settings)
  const chosen = chooseManager(root, deps.packageManager)
  const osvScanner = which('osv-scanner')
  const refusals = []
  if (chosen.refusal) refusals.push(chosen.refusal)
  if (!osvScanner) refusals.push(OSV_REFUSAL)
  const manager = chosen.manager ?? null
  if (manager && !existsSync(join(root, LOCKFILES[manager]))) refusals.push(`no ${LOCKFILES[manager]} at the root for ${manager}: run ${manager} install once and commit the lock file`)
  else if (manager === 'yarn' && yarnClassic(root)) refusals.push(YARN_CLASSIC)
  const missing = []
  if (manager) {
    const own = scripts(root)
    const proposable = own.test && own.test.trim() !== NPM_INIT_TEST
    if (!settings.wholeSuiteCommand) missing.push({ key: 'wholeSuiteCommand', proposal: proposable ? (manager === 'npm' ? 'npm test' : `${manager} run test`) : null })
    if (!deps.buildCommand && own.build) missing.push({ key: 'deps.buildCommand', proposal: `${manager} run build` })
  }
  // The report writes due-dated debt, and archive places it in the debt store.
  if (readRegistry(root) && readDebtRoot(root) === null) missing.push({ key: 'debt.root', proposal: DEBT_ROOT_PROPOSAL })
  const integration = readBranches(root)?.integration ?? null
  const expired = [
    ...deps.exclude.filter((e) => e.until < today).map((e) => ({ kind: 'exclude', key: e.package, until: e.until })),
    ...deps.accept.filter((e) => e.until < today).map((e) => ({ kind: 'accept', key: e.id, until: e.until }))
  ]
  return {
    ok: refusals.length === 0 && !chosen.ask,
    manager,
    source: chosen.source ?? null,
    stale: chosen.stale ?? [],
    tools: { osvScanner },
    missing,
    expired,
    integration,
    unpushed: unpushedOf(root, integration),
    ...(chosen.ask ? { ask: chosen.ask } : {}),
    ...(refusals.length ? { refusal: refusals.join('; ') } : {})
  }
}
