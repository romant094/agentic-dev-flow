// The build and the whole suite of a project, before any update (`baseline`) and at HEAD
// (`tests`).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { depsOf, readSettings } from '../settings.mjs'
import { depsSdd, step, writeRecord } from './exec.mjs'

export class Refusal extends Error {}

const head = (root) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()

function commands(root) {
  const settings = readSettings(root)
  const suite = settings.wholeSuiteCommand
  if (!suite) throw new Refusal('wholeSuiteCommand is not set: run deps.mjs check, then set it')
  return { build: depsOf(settings).buildCommand ?? null, suite }
}

// Build, then the suite when the build passed. A step that did not run is null.
function runBoth(root, change, prefix, { build, suite }, runner) {
  const built = build === null ? null : step(root, change, `${prefix}-build`, build, { runner })
  if (built !== null && built.status !== 0) return { build: built, tests: null }
  return { build: built, tests: step(root, change, `${prefix}-tests`, suite, { runner }) }
}

export function baseline(root, change, { runner } = {}) {
  if (!existsSync(join(depsSdd(root, change), 'isolated.json'))) throw new Refusal('the worktree is not isolated: run deps.mjs isolate first')
  const record = { commit: head(root), ...runBoth(root, change, 'baseline', commands(root), runner) }
  writeRecord(root, change, 'baseline.json', record)
  const failed = [record.build, record.tests].find((s) => s !== null && s.status !== 0)
  if (!failed) return { ok: true, ...record }
  return { ok: false, ...record, report: `the project fails before any update: ${failed.name} exit ${failed.status}, log ${failed.log}; fix the project first` }
}

// The record `review-state` reads: the build and the suite at HEAD.
export function tests(root, change, { runner } = {}) {
  const cmds = commands(root)
  const ran = runBoth(root, change, 'tests', cmds, runner)
  const failed = [ran.build, ran.tests].find((s) => s !== null && s.status !== 0)
  const record = {
    command: cmds.build === null ? cmds.suite : `${cmds.build} && ${cmds.suite}`,
    commit: head(root),
    status: failed ? failed.status : 0,
    output: failed ? failed.tail.join('\n') : ''
  }
  mkdirSync(depsSdd(root, change), { recursive: true })
  writeFileSync(join(depsSdd(root, change), 'tests.json'), `${JSON.stringify(record, null, 2)}\n`)
  return { ok: record.status === 0, ...record }
}
