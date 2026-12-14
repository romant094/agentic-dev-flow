// The preconditions of an audit: the package manager, the tools, the settings the audit needs.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { depsOf } from '../settings.mjs'
import { chooseManager } from './manager.mjs'

const defaultWhich = (cmd) => {
  const r = spawnSync('command', ['-v', cmd], { shell: true, encoding: 'utf8' })
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null
}
const OSV_REFUSAL = 'osv-scanner is not on the PATH: install it with `go install github.com/google/osv-scanner/v2/cmd/osv-scanner@latest` or `brew install osv-scanner`'

function scripts(root) {
  try {
    return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts ?? {}
  } catch {
    return {}
  }
}

export function check(root, { settings, which = defaultWhich, today = new Date().toISOString().slice(0, 10) }) {
  const deps = depsOf(settings)
  const chosen = chooseManager(root, deps.packageManager)
  const osvScanner = which('osv-scanner')
  const refusals = []
  if (chosen.refusal) refusals.push(chosen.refusal)
  if (!osvScanner) refusals.push(OSV_REFUSAL)
  const manager = chosen.manager ?? null
  const missing = []
  if (manager) {
    const own = scripts(root)
    if (!settings.wholeSuiteCommand && own.test) missing.push({ key: 'wholeSuiteCommand', proposal: manager === 'npm' ? 'npm test' : `${manager} run test` })
    if (!deps.buildCommand && own.build) missing.push({ key: 'deps.buildCommand', proposal: `${manager} run build` })
  }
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
    ...(chosen.ask ? { ask: chosen.ask } : {}),
    ...(refusals.length ? { refusal: refusals.join('; ') } : {})
  }
}
