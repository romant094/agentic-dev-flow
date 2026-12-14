// Commands of the dependency audit: each one runs through `step`, which keeps its full output in
// a log file, and the records the audit writes.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { sddDir } from '../dispatch.mjs'
import { CHANGES_DIR } from '../layout.mjs'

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
