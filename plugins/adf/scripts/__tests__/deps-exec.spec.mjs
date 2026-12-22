import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { readRecord, step, writeRecord } from '../lib/deps/exec.mjs'
import { host } from './git-host.mjs'

const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

describe('deps exec.mjs step', () => {
  it('keeps the full output in the log and returns the last 40 lines on a failure', () => {
    const { change } = host()
    const runner = () => ({ status: 2, stdout: lines(100), stderr: '' })
    const result = step(change, 'add-x', 'build', 'npm run build', { runner })
    assert.equal(result.status, 2)
    assert.equal(result.log, 'adf/changes/add-x/deps/logs/build.log')
    assert.equal(readFileSync(join(change, result.log), 'utf8'), lines(100))
    assert.equal(result.tail.length, 40)
    assert.equal(result.tail.at(-1), 'line 100')
  })

  it('returns no tail on success and passes the command and cwd to the runner', () => {
    const { change } = host()
    const calls = []
    const runner = (command, { cwd }) => (calls.push({ command, cwd }), { status: 0, stdout: 'ok\n', stderr: '' })
    const result = step(change, 'add-x', 'tests', 'npm test', { runner })
    assert.deepEqual(result.tail, [])
    assert.deepEqual(calls, [{ command: 'npm test', cwd: change }])
  })

  it('a step with a time limit passes it to the runner, and a timeout is a recorded failure (F2)', () => {
    const { change } = host()
    const seen = []
    const runner = (command, options) => (seen.push(options.timeout), { status: null, signal: 'SIGTERM', stdout: '', stderr: '', error: Object.assign(new Error('spawnSync /bin/sh ETIMEDOUT'), { code: 'ETIMEDOUT' }) })
    const result = step(change, 'add-x', 'r1-versions-x', 'npm view x versions --json', { runner, timeoutMs: 30000 })
    assert.deepEqual(seen, [30000])
    assert.deepEqual([result.status, result.timedOut], [1, true])
    assert.match(readFileSync(join(change, result.log), 'utf8'), /timed out after 30 s/)
    const plain = step(change, 'add-x', 'b', 'true', { runner: (command, options) => (seen.push(options.timeout), { status: 0, stdout: '', stderr: '' }) })
    assert.deepEqual([seen.at(-1), 'timedOut' in plain], [undefined, false])
  })

  it('the default runner stops a command at its time limit (F2)', () => {
    const { change } = host()
    const result = step(change, 'add-x', 'slow', 'node -e "setTimeout(() => {}, 5000)"', { timeoutMs: 300 })
    assert.deepEqual([result.status, result.timedOut], [1, true])
  })

  it('writes and reads a JSON record, and reads null when it is absent', () => {
    const { change } = host()
    assert.equal(readRecord(change, 'add-x', 'r.json'), null)
    writeRecord(change, 'add-x', 'r.json', { a: 1 })
    assert.equal(readFileSync(join(change, 'adf/changes/add-x/deps/r.json'), 'utf8'), '{\n  "a": 1\n}\n')
    assert.deepEqual(readRecord(change, 'add-x', 'r.json'), { a: 1 })
    assert.equal(existsSync(join(change, 'adf/changes/add-x/deps')), true)
  })
})
