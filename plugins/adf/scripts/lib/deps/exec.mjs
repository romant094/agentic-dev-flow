// Commands of the dependency audit: each one runs through `step`, which keeps its full output in
// a log file, and the records the audit writes.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { commitPaths } from '../commit.mjs'
import { sddDir } from '../dispatch.mjs'
import { CHANGES_DIR } from '../layout.mjs'
import { readDebtRoot } from '../registry.mjs'

export const depsSdd = (root, change) => join(sddDir(root, change), 'deps')
export const recordsDir = (root, change) => join(root, CHANGES_DIR, change, 'deps')
export const logsDir = (root, change) => join(recordsDir(root, change), 'logs')

export const defaultRunner = (command, { cwd }) => spawnSync(command, { cwd, shell: true, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 })

const TAIL = 40

// Runs one command, writes its full output to logsDir/<name>.log and returns the step record.
// With `keepStdout` the record also holds the stdout text, for a command whose output is data.
export function step(root, change, name, command, { cwd = root, runner = defaultRunner, keepStdout = false } = {}) {
  const result = runner(command, { cwd })
  const status = typeof result.status === 'number' ? result.status : 1
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `${result.error.message}\n` : ''}`
  const file = join(logsDir(root, change), `${name}.log`)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  const tail = status === 0 ? [] : text.replace(/\n$/, '').split('\n').slice(-TAIL)
  const record = { name, command, status, log: relative(root, file), tail }
  return keepStdout ? { ...record, stdout: result.stdout ?? '' } : record
}

export function writeRecord(root, change, file, value) {
  const path = join(recordsDir(root, change), file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

export function readRecord(root, change, file) {
  try {
    return JSON.parse(readFileSync(join(recordsDir(root, change), file), 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

// The files yarn Plug'n'Play writes beside the lock file; an update commits them with it.
export const PNP_FILES = ['.yarn/cache', '.pnp.cjs', '.pnp.loader.mjs']

// The paths of the list that git reports as changed, deleted or new.
export function changedPaths(root, paths) {
  return paths.filter((path) => {
    const out = spawnSync('git', ['status', '--porcelain', '--untracked-files=all', '--', path], { cwd: root, encoding: 'utf8' })
    return out.status === 0 && out.stdout.trim() !== ''
  })
}

// Commits every record of the audit, deps.md and the debt store the report wrote to; the logs are
// ignored. No commit when nothing changed: { ok, commit }.
export function commitRecords(root, change) {
  const debtRoot = readDebtRoot(root)
  const paths = changedPaths(root, [join(CHANGES_DIR, change, 'deps'), join(CHANGES_DIR, change, 'deps.md'), ...(debtRoot === null ? [] : [debtRoot])])
  if (paths.length === 0) return { ok: true, commit: null }
  return { ok: true, commit: commitPaths(root, { only: paths, message: `docs(adf): record the dependency audit of ${change}` }).commit }
}
