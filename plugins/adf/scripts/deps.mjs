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
//   deps.mjs scan --change <c> --round <n> --root <worktree>
//       osv-scanner over the lock file, KEV and EPSS, the class and gate of each finding; writes
//       deps/scan-r<n>.json: { ok, round, manager, enrichment, notes, expired, findings } or a refusal
//   deps.mjs plan --change <c> --round <n> --root <worktree>
//       the fix of each scan finding (refresh, bump, parent, override, major, none); writes deps/plan-r<n>.json:
//       { ok, round, entries, loop, residual } or a refusal
//   deps.mjs apply --change <c> --round <n> --root <worktree>
//       the plan's loop entries in one batch, the build and the suite; a failure is restored and
//       bisected; one commit of the good ones; writes deps/apply-r<n>.json:
//       { ok, round, steps, good, bad, commit }
//   deps.mjs residual-input --change <c> --root <worktree>
//       the residual items of the last plan with their import sites, and the prompt of the read-only
//       `deps-residual` agent: { ok, file, name, replyFile, items } or { ok, empty, next }
//   deps.mjs residual-check --change <c> --file <reply json> --root <worktree>
//       checks the agent's reply and writes deps/residual.json: { ok, items } or { ok: false, errors }
//   deps.mjs decide --change <c> --file <json> --root <worktree>
//       records the developer's rulings, { rulings: [{ key, kind, note }] }, merged by key into
//       deps/decisions.json; every open key needs one: { ok, rulings, next }
//   deps.mjs apply --rulings --change <c> --root <worktree>
//       carries out the fix rulings no run carried out yet in one batch, the build and the suite;
//       writes deps/apply-rulings-<n>.json for run n.
//       With a staged update: the build and the suite on the working tree, and one commit of the
//       update and the session's edits
//   deps.mjs stage --change <c> --root <worktree>
//       the update of the major and override rulings with no build and no suite, so the session
//       can edit the code first; writes staged.json: { ok, keys, steps, next }
//   deps.mjs unstage --change <c> --root <worktree>
//       restores package.json and the lock file from staged.json and installs: { ok, keys, install }
//   deps.mjs converge --change <c> --round <n> --root <worktree>
//       compares scan-r<n> with scan-r<n+1>: { ok, next: round|residual|done, open, closed, introduced }
//   deps.mjs review-context --change <c> --root <worktree>
//       writes deps/review-context.md for the review round: { ok, file }
//   deps.mjs report --change <c> --root <worktree>
//       writes deps.md's Policy and Summary, vex.json for the not_affected rulings and the due-dated
//       debt in the ledger; refuses a gate finding with no ruling: { ok, gate, summary, vex, debts }
//   deps.mjs commit --change <c> --root <worktree>
//       commits every record under deps/ and deps.md (the logs are ignored); no commit when
//       nothing changed: { ok, commit }
//   deps.mjs status --change <c> --root <worktree>
//       where a resume starts, from the records: { ok, step, round, scanRound }
//   deps.mjs settings --set '<json patch>' [--commit] [--root <dir>]
//       merges the patch over the `deps` settings key; --commit commits the settings file alone:
//       { ok, deps, commit? }
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { commitPaths } from './lib/commit.mjs'
import { apply } from './lib/deps/apply.mjs'
import { baseline, Refusal, tests } from './lib/deps/baseline.mjs'
import { check } from './lib/deps/check.mjs'
import { writeReviewContext } from './lib/deps/context.mjs'
import { converge } from './lib/deps/converge.mjs'
import { commitRecords } from './lib/deps/exec.mjs'
import { isolate } from './lib/deps/isolate.mjs'
import { plan } from './lib/deps/plan.mjs'
import { report } from './lib/deps/report.mjs'
import { applyRulings, decide, residualCheck, residualInput, stage, unstage } from './lib/deps/residual.mjs'
import { scan } from './lib/deps/scan.mjs'
import { status } from './lib/deps/status.mjs'
import { isMain } from './lib/main.mjs'
import { detectRuntime } from './lib/runtime.mjs'
import { depsOf, readSettings, recordDeps, setMessage, SETTINGS_FILE } from './lib/settings.mjs'

export const USAGE = `usage:
  deps.mjs check [--root <dir>]
  deps.mjs isolate --change <name> --root <worktree>
  deps.mjs baseline --change <name> --root <worktree>
  deps.mjs tests --change <name> --root <worktree>
  deps.mjs scan --change <name> --round <n> --root <worktree>
  deps.mjs plan --change <name> --round <n> --root <worktree>
  deps.mjs apply --change <name> --round <n> --root <worktree>
  deps.mjs apply --rulings --change <name> --root <worktree>
  deps.mjs stage --change <name> --root <worktree>
  deps.mjs unstage --change <name> --root <worktree>
  deps.mjs residual-input --change <name> --root <worktree>
  deps.mjs residual-check --change <name> --file <reply json> --root <worktree>
  deps.mjs decide --change <name> --file <json> --root <worktree>
  deps.mjs converge --change <name> --round <n> --root <worktree>
  deps.mjs review-context --change <name> --root <worktree>
  deps.mjs report --change <name> --root <worktree>
  deps.mjs commit --change <name> --root <worktree>
  deps.mjs status --change <name> --root <worktree>
  deps.mjs settings --set <json patch> [--commit] [--root <dir>]`

export class UsageError extends Error {}

const OPTIONS = {
  change: { type: 'string' },
  root: { type: 'string' },
  round: { type: 'string' },
  file: { type: 'string' },
  set: { type: 'string' },
  rulings: { type: 'boolean' },
  commit: { type: 'boolean' }
}
const TAKES = { check: [], settings: ['set', 'commit'], isolate: ['change'], baseline: ['change'], tests: ['change'], scan: ['change', 'round'], plan: ['change', 'round'], apply: ['change', 'round', 'rulings'], 'residual-input': ['change'], 'residual-check': ['change', 'file'], decide: ['change', 'file'], stage: ['change'], unstage: ['change'], converge: ['change', 'round'], 'review-context': ['change'], report: ['change'], commit: ['change'], status: ['change'] }
const usage = (message) => {
  throw new UsageError(`${message}\n${USAGE}`)
}

export async function run(argv, { cwd = process.cwd(), env = process.env, runtime = detectRuntime({ env, scriptPath: fileURLToPath(import.meta.url) }), which, today, runner, fetcher, delayMs } = {}) {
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
    case 'scan': {
      if (!values.change) usage('scan needs --change <name>')
      const round = Number(values.round)
      if (!Number.isInteger(round) || round < 1) usage('scan needs --round <n>, a whole number from 1')
      try {
        return await scan(root, values.change, round, { runner, fetcher, today, delayMs })
      } catch (error) {
        if (error instanceof Refusal) return { ok: false, refusal: error.message }
        throw error
      }
    }
    case 'plan': {
      if (!values.change) usage('plan needs --change <name>')
      const round = Number(values.round)
      if (!Number.isInteger(round) || round < 1) usage('plan needs --round <n>, a whole number from 1')
      try {
        return plan(root, values.change, round, { runner })
      } catch (error) {
        if (error instanceof Refusal) return { ok: false, refusal: error.message }
        throw error
      }
    }
    case 'commit':
      if (!values.change) usage('commit needs --change <name>')
      return commitRecords(root, values.change)
    case 'status':
      if (!values.change) usage('status needs --change <name>')
      return status(root, values.change)
    case 'review-context':
      if (!values.change) usage('review-context needs --change <name>')
      return writeReviewContext(root, values.change)
    case 'report': {
      if (!values.change) usage('report needs --change <name>')
      try {
        return report(root, values.change, { env, ...(today ? { today } : {}) })
      } catch (error) {
        if (error instanceof Refusal) return { ok: false, refusal: error.message }
        throw error
      }
    }
    case 'stage':
    case 'unstage': {
      if (!values.change) usage(`${command} needs --change <name>`)
      try {
        return (command === 'stage' ? stage : unstage)(root, values.change, { runner })
      } catch (error) {
        if (error instanceof Refusal) return { ok: false, refusal: error.message }
        throw error
      }
    }
    case 'residual-input':
    case 'residual-check':
    case 'decide': {
      if (!values.change) usage(`${command} needs --change <name>`)
      if (command !== 'residual-input' && !values.file) usage(`${command} needs --file <json>`)
      try {
        if (command === 'residual-input') return residualInput(root, values.change, { runtime })
        if (command === 'residual-check') return residualCheck(root, values.change, { file: resolve(cwd, values.file) })
        return decide(root, values.change, { file: resolve(cwd, values.file) })
      } catch (error) {
        if (error instanceof Refusal) return { ok: false, refusal: error.message }
        throw error
      }
    }
    case 'apply':
    case 'converge': {
      if (!values.change) usage(`${command} needs --change <name>`)
      if (values.rulings) {
        if (command !== 'apply') usage('converge takes no --rulings')
        if (values.round !== undefined) usage('apply --rulings takes no --round')
        try {
          return applyRulings(root, values.change, { runner })
        } catch (error) {
          if (error instanceof Refusal) return { ok: false, refusal: error.message }
          throw error
        }
      }
      const round = Number(values.round)
      if (!Number.isInteger(round) || round < 1) usage(`${command} needs --round <n>, a whole number from 1`)
      try {
        if (command === 'apply') return apply(root, values.change, round, { runner })
        return converge(root, values.change, round, { maxRounds: depsOf(readSettings(root)).maxRounds })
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
