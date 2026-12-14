// The isolated install of a change worktree: the worktree gets its own node_modules, so an update
// never writes through a link into the main checkout.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { depsOf, readSettings } from '../settings.mjs'
import { Refusal } from './baseline.mjs'
import { depsSdd, step } from './exec.mjs'
import { chooseManager, COMMANDS } from './manager.mjs'

// The workspace directories from package.json `workspaces` (array or { packages }); a trailing
// `*` stands for one path segment.
function workspaceDirs(root) {
  let patterns
  try {
    const field = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).workspaces
    patterns = Array.isArray(field) ? field : (field?.packages ?? [])
  } catch {
    return []
  }
  const dirs = []
  for (const pattern of patterns) {
    const parts = pattern.split('/').filter(Boolean)
    if (parts.at(-1) === '*') {
      const parent = join(root, ...parts.slice(0, -1))
      if (existsSync(parent)) for (const e of readdirSync(parent, { withFileTypes: true })) if (e.isDirectory()) dirs.push(join(parent, e.name))
    } else if (existsSync(join(root, ...parts))) {
      dirs.push(join(root, ...parts))
    }
  }
  return dirs
}

const present = (path) => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

// Refuses the main checkout: a command that installs or updates runs only in a change worktree,
// whose git directory is not the common one.
export function refuseMain(root) {
  const read = (flag) => spawnSync('git', ['rev-parse', '--path-format=absolute', flag], { cwd: root, encoding: 'utf8' })
  const dir = read('--git-dir')
  const common = read('--git-common-dir')
  if (dir.status !== 0 || common.status !== 0) return
  if (realpathSync(dir.stdout.trim()) === realpathSync(common.stdout.trim())) throw new Refusal(`${root} is the main checkout; deps.mjs installs and updates only in the change's worktree, so pass that worktree as --root`)
}

export function isolate(root, change, { runner } = {}) {
  refuseMain(root)
  const chosen = chooseManager(root, depsOf(readSettings(root)).packageManager)
  if (!chosen.manager) return { ok: false, removed: [], report: chosen.refusal ?? chosen.ask.question }
  // A stale record must not outlive a failed re-isolate.
  rmSync(join(depsSdd(root, change), 'isolated.json'), { force: true })
  const removed = []
  for (const dir of [root, ...workspaceDirs(root)]) {
    const path = join(dir, 'node_modules')
    if (!present(path)) continue
    // rmSync takes the path with lstat semantics: a link is unlinked, its target stays.
    rmSync(path, { recursive: true, force: true })
    removed.push(path.slice(root.length + 1))
  }
  const install = step(root, change, 'install', COMMANDS[chosen.manager].ci, { cwd: root, runner })
  if (install.status !== 0) return { ok: false, removed, install, report: `the clean install failed: exit ${install.status}, log ${install.log}` }
  const dir = depsSdd(root, change)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'isolated.json'), `${JSON.stringify({ at: new Date().toISOString(), manager: chosen.manager, status: install.status }, null, 2)}\n`)
  return { ok: true, removed, install }
}
