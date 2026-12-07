import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ENV = join(dirname(fileURLToPath(import.meta.url)), '..', 'env.mjs')

test('os.tmpdir() and the TMPDIR, TMP and TEMP variables name one adf-test dir of this process', () => {
  for (const name of ['TMPDIR', 'TMP', 'TEMP']) assert.equal(process.env[name], tmpdir())
  assert.match(basename(tmpdir()), /^adf-test-/)
  assert.equal(existsSync(tmpdir()), true)
})

test('a process that loads env.mjs removes its temp dir and what it wrote there on exit, also on a throw', () => {
  const run = (ending) => {
    const code = `const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const sub = path.join(os.tmpdir(), 'sub'); fs.mkdirSync(sub); fs.writeFileSync(path.join(sub, 'f.txt'), 'x')
fs.writeSync(1, os.tmpdir()); ${ending}`
    return spawnSync(process.execPath, ['--import', pathToFileURL(ENV).href, '-e', code], { encoding: 'utf8' })
  }
  const thrown = run("throw new Error('boom')")
  assert.equal(thrown.status, 1)
  assert.ok(thrown.stdout.startsWith(tmpdir()))
  assert.notEqual(thrown.stdout, tmpdir())
  assert.equal(existsSync(thrown.stdout), false)
  const exited = run('process.exit(0)')
  assert.equal(exited.status, 0)
  assert.ok(exited.stdout.startsWith(tmpdir()))
  assert.equal(existsSync(exited.stdout), false)
})
