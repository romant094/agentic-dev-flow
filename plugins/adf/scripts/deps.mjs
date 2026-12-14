#!/usr/bin/env node
// CLI of the dependency audit (/adf:deps-audit). Prints one JSON object on stdout; exit 0 when
// ok, 1 on a refusal or a result with ok false, 2 on a usage error. --root is any checkout of
// the host (default: the current directory).
//
//   deps.mjs check [--root <dir>]
//       the package manager, the tools and the settings the audit needs:
//       { ok, manager, source, stale, tools, missing, expired, ask?, refusal? }
//   deps.mjs isolate --change <c> --root <worktree>
//       removes every node_modules of the worktree and runs the clean install: { ok, removed, install }
//   deps.mjs baseline --change <c> --root <worktree>
//       the build and the whole suite before any update: { ok, commit, build, tests, report? }
//   deps.mjs tests --change <c> --root <worktree>
//       the build and the whole suite at HEAD, for review-state: { ok, command, commit, status, output }
//   deps.mjs settings --set '<json patch>' [--commit] [--root <dir>]
//       merges the patch over the `deps` settings key; --commit commits the settings file alone:
//       { ok, deps, commit? }
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { commitPaths } from './lib/commit.mjs'
import { baseline, Refusal, tests } from './lib/deps/baseline.mjs'
import { check } from './lib/deps/check.mjs'
import { isolate } from './lib/deps/isolate.mjs'
import { isMain } from './lib/main.mjs'
import { depsOf, readSettings, recordDeps, setMessage, SETTINGS_FILE } from './lib/settings.mjs'

export const USAGE = `usage:
  deps.mjs check [--root <dir>]
  deps.mjs isolate --change <name> --root <worktree>
  deps.mjs baseline --change <name> --root <worktree>
  deps.mjs tests --change <name> --root <worktree>
  deps.mjs settings --set <json patch> [--commit] [--root <dir>]`

export class UsageError extends Error {}

const OPTIONS = {
  change: { type: 'string' },
  root: { type: 'string' },
  round: { type: 'string' },
  file: { type: 'string' },
  set: { type: 'string' },
  rulings: { type: 'string' },
  commit: { type: 'boolean' }
}
const TAKES = { check: [], settings: ['set', 'commit'], isolate: ['change'], baseline: ['change'], tests: ['change'] }
const usage = (message) => {
  throw new UsageError(`${message}\n${USAGE}`)
}

export async function run(argv, { cwd = process.cwd(), which, today, runner } = {}) {
  let parsed
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: true })
  } catch (error) {
    throw new UsageError(`${error.message}\n${USAGE}`)
  }
  const { values, positionals } = parsed
  const [command, ...extra] = positionals
  if (!Object.hasOwn(TAKES, command ?? '') || extra.length > 0) throw new UsageError(USAGE)
  const stray = Object.keys(values).filter((k) => k !== 'root' && !TAKES[command].includes(k))
  if (stray.length > 0) usage(`${command} takes no --${stray[0]}`)
  const root = resolve(cwd, values.root ?? '.')
  switch (command) {
    case 'check':
      return check(root, { settings: readSettings(root), which, today })
    case 'isolate':
    case 'baseline':
    case 'tests': {
      if (!values.change) usage(`${command} needs --change <name>`)
      const action = { isolate, baseline, tests }[command]
      try {
        return action(root, values.change, { runner })
      } catch (error) {
        if (error instanceof Refusal) return { ok: false, refusal: error.message }
        throw error
      }
    }
    default: {
      if (values.set === undefined) usage('settings needs --set <json patch>')
      let patch
      try {
        patch = JSON.parse(values.set)
      } catch {
        usage(`--set must be JSON, such as '{"maxRounds":2}'; got ${values.set}`)
      }
      if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) usage('--set must be a JSON object')
      recordDeps(root, patch)
      const out = { ok: true, deps: depsOf(readSettings(root)) }
      if (!values.commit) return out
      return { ...out, commit: commitPaths(root, { only: [SETTINGS_FILE], message: setMessage('deps') }).commit }
    }
  }
}

if (isMain(import.meta.url)) {
  try {
    const result = await run(process.argv.slice(2))
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    process.exitCode = result.ok ? 0 : 1
  } catch (error) {
    const isUsage = error instanceof UsageError
    process.stdout.write(`${JSON.stringify({ ok: false, error: error.message, ...(isUsage ? { usage: USAGE } : {}) })}\n`)
    process.exitCode = isUsage ? 2 : 1
  }
}
