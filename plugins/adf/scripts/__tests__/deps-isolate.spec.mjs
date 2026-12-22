// Covers isolate.mjs and baseline.mjs through the deps.mjs commands.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { run } from '../deps.mjs'
import { commitIn, host } from './git-host.mjs'

const PKG = JSON.stringify({ name: 'h', workspaces: ['packages/*'] })
const write = (path, text) => (mkdirSync(join(path, '..'), { recursive: true }), writeFileSync(path, text))

function setup() {
  const h = host()
  commitIn(h.root, 'package.json', PKG, 'pkg')
  commitIn(h.root, 'package-lock.json', '{}\n', 'lock')
  write(join(h.root, 'node_modules/pkg-a/index.js'), 'a1')
  write(join(h.root, 'packages/w/node_modules/pkg-b/index.js'), 'b1')
  return h
}
const stub = (statuses = {}) => {
  const calls = []
  const runner = (command, { cwd }) => {
    calls.push({ command, cwd })
    if (command === 'npm ci') write(join(cwd, 'node_modules/.installed'), 'x')
    return { status: statuses[command] ?? 0, stdout: `ran ${command}\n`, stderr: '' }
  }
  return { calls, runner }
}

describe('deps.mjs isolate', () => {
  it("isolate leaves the main checkout's node_modules as it was", async () => {
    const { root, change } = setup()
    const wt = change
    commitIn(wt, 'package.json', PKG, 'pkg')
    commitIn(wt, 'package-lock.json', '{}\n', 'lock')
    symlinkSync(join(root, 'node_modules'), join(wt, 'node_modules'))
    mkdirSync(join(wt, 'packages/w/node_modules'), { recursive: true })
    symlinkSync(join(root, 'packages/w/node_modules/pkg-b'), join(wt, 'packages/w/node_modules/pkg-b'))
    const { calls, runner } = stub()
    const out = await run(['isolate', '--change', 'add-x', '--root', wt], { runner })
    assert.equal(out.ok, true)
    assert.equal(readFileSync(join(root, 'node_modules/pkg-a/index.js'), 'utf8'), 'a1')
    assert.equal(readFileSync(join(root, 'packages/w/node_modules/pkg-b/index.js'), 'utf8'), 'b1')
    assert.equal(lstatSync(join(wt, 'node_modules')).isDirectory(), true)
    assert.equal(existsSync(join(wt, 'node_modules/.installed')), true)
    assert.equal(existsSync(join(root, 'node_modules/.installed')), false)
    assert.deepEqual(calls, [{ command: 'npm ci', cwd: wt }])
    assert.equal(existsSync(join(wt, '.superpowers/sdd/add-x/deps/isolated.json')), true)
  })

  it('isolate reports a failed install with its log and writes no isolated.json', async () => {
    const { change } = setup()
    commitIn(change, 'package.json', PKG, 'pkg')
    commitIn(change, 'package-lock.json', '{}\n', 'lock')
    const { runner } = stub({ 'npm ci': 1 })
    const out = await run(['isolate', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, false)
    assert.match(out.report, /adf\/changes\/add-x\/deps\/logs\/install\.log/)
    assert.equal(existsSync(join(change, '.superpowers/sdd/add-x/deps/isolated.json')), false)
  })
})

describe('deps.mjs in the main checkout', () => {
  it('isolate, apply, stage and unstage refuse the main checkout and touch nothing', async () => {
    const { root } = setup()
    write(join(root, '.superpowers/sdd/add-x/deps/isolated.json'), '{}')
    const { calls, runner } = stub()
    for (const argv of [['isolate'], ['apply', '--round', '1'], ['apply', '--rulings'], ['stage'], ['unstage']]) {
      const out = await run([...argv, '--change', 'add-x', '--root', root], { runner })
      assert.equal(out.ok, false, argv.join(' '))
      assert.match(out.refusal, /main checkout/, argv.join(' '))
    }
    assert.deepEqual(calls, [])
    assert.equal(readFileSync(join(root, 'node_modules/pkg-a/index.js'), 'utf8'), 'a1')
  })
})

// A `git` that fails on `--path-format`, as git before 2.31 does, and is the real git otherwise.
function oldGit() {
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const dir = mkdtempSync(join(tmpdir(), 'adf-oldgit-'))
  writeFileSync(join(dir, 'git'), `#!/bin/sh\nfor a in "$@"; do case "$a" in --path-format*) echo "error: unknown option" >&2; exit 129;; esac; done\nexec '${real}' "$@"\n`)
  chmodSync(join(dir, 'git'), 0o755)
  return dir
}

async function withPath(dir, fn) {
  const before = process.env.PATH
  process.env.PATH = `${dir}:${before}`
  try {
    return await fn()
  } finally {
    process.env.PATH = before
  }
}

describe('deps.mjs in the main checkout, with git before 2.31 or no git', () => {
  it('the main checkout is refused with a git that has no --path-format, and a worktree is not', async () => {
    const { root, change } = setup()
    commitIn(change, 'package.json', PKG, 'pkg')
    commitIn(change, 'package-lock.json', '{}\n', 'lock')
    const { calls, runner } = stub()
    await withPath(oldGit(), async () => {
      const main = await run(['isolate', '--change', 'add-x', '--root', root], { runner })
      assert.equal(main.ok, false)
      assert.match(main.refusal, /main checkout/)
      assert.deepEqual(calls, [])
      assert.equal((await run(['isolate', '--change', 'add-x', '--root', change], { runner })).ok, true)
    })
  })

  it('a root that git cannot read is refused, not passed', async () => {
    const root = mkdtempSync(join(tmpdir(), 'adf-nogit-'))
    writeFileSync(join(root, 'package.json'), PKG)
    writeFileSync(join(root, 'package-lock.json'), '{}\n')
    const { calls, runner } = stub()
    const out = await run(['isolate', '--change', 'add-x', '--root', root], { runner })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /git could not tell whether .* is the main checkout/)
    assert.deepEqual(calls, [])
  })
})

describe('deps.mjs isolate, a re-run', () => {
  it('a failed re-isolate leaves no stale isolated.json', async () => {
    const { change } = setup()
    commitIn(change, 'package.json', PKG, 'pkg')
    commitIn(change, 'package-lock.json', '{}\n', 'lock')
    const record = join(change, '.superpowers/sdd/add-x/deps/isolated.json')
    write(record, '{}')
    const out = await run(['isolate', '--change', 'add-x', '--root', change], { runner: stub({ 'npm ci': 1 }).runner })
    assert.equal(out.ok, false)
    assert.equal(existsSync(record), false)
  })
})

describe('deps.mjs baseline and tests', () => {
  function isolated(settings = {}) {
    const h = setup()
    commitIn(h.change, 'package.json', PKG, 'pkg')
    commitIn(h.change, 'package-lock.json', '{}\n', 'lock')
    commitIn(h.change, 'adf/settings.json', JSON.stringify({ wholeSuiteCommand: 'npm test', deps: { buildCommand: 'npm run build' }, ...settings }), 'settings')
    write(join(h.change, '.superpowers/sdd/add-x/deps/isolated.json'), '{}')
    return h
  }

  it('baseline refuses a failing build and writes no scan', async () => {
    const { change } = isolated()
    const { calls, runner } = stub({ 'npm run build': 1 })
    const out = await run(['baseline', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, false)
    assert.match(out.report, /^the project fails before any update: baseline-build exit 1, log adf\/changes\/add-x\/deps\/logs\/baseline-build\.log; fix the project first$/)
    assert.equal(existsSync(join(change, 'adf/changes/add-x/deps/scan-r1.json')), false)
    assert.equal(calls.some((c) => c.command === 'npm test'), false)
  })

  it('baseline records the build and the suite when both pass', async () => {
    const { change } = isolated()
    const { runner } = stub()
    const out = await run(['baseline', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, true)
    const record = JSON.parse(readFileSync(join(change, 'adf/changes/add-x/deps/baseline.json'), 'utf8'))
    assert.match(record.commit, /^[0-9a-f]{40}$/)
    assert.equal(record.build.status, 0)
    assert.equal(record.build.log, 'adf/changes/add-x/deps/logs/baseline-build.log')
    assert.equal(record.tests.log, 'adf/changes/add-x/deps/logs/baseline-tests.log')
    assert.equal(record.tests.command, 'npm test')
  })

  it('baseline refuses without isolate', async () => {
    const { change } = setup()
    const out = await run(['baseline', '--change', 'add-x', '--root', change], { runner: stub().runner })
    assert.equal(out.ok, false)
    assert.match(out.refusal, /isolate/)
  })

  it('tests writes the record review-state reads', async () => {
    const { change } = isolated()
    const { runner } = stub({ 'npm test': 3 })
    const out = await run(['tests', '--change', 'add-x', '--root', change], { runner })
    assert.equal(out.ok, false)
    const record = JSON.parse(readFileSync(join(change, '.superpowers/sdd/add-x/deps/tests.json'), 'utf8'))
    assert.equal(record.command, 'npm run build && npm test')
    assert.equal(record.status, 3)
    assert.match(record.output, /ran npm test/)
  })
})
