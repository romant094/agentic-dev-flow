// commit.mjs against real git repositories: a host on develop with one change in its own worktree.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setBranches } from '../lib/branches.mjs'
import { commitPaths, normalizePath, Refusal } from '../lib/commit.mjs'
import { setSetting } from '../lib/settings.mjs'
import { ignoreLocalDirs } from '../lib/host-files.mjs'
import { initRegistry } from '../lib/registry.mjs'
import { create, gitIn } from '../lib/workspace.mjs'
import { run, UsageError } from '../commit.mjs'

const CLI = fileURLToPath(new URL('../commit.mjs', import.meta.url))
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()

function host() {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), 'adf-commit-'))), 'host')
  execFileSync('git', ['init', '-q', '-b', 'develop', root])
  git(root, 'config', 'user.email', 't@example.com')
  git(root, 'config', 'user.name', 'T')
  writeFileSync(join(root, 'a.txt'), 'a\n')
  initRegistry(root, '1.2')
  setBranches(root, { integration: 'develop', protected: ['release'] })
  ignoreLocalDirs(root)
  git(root, 'add', '.')
  git(root, 'commit', '-q', '-m', 'init')
  const { root: change } = create(root, { change: 'add-x', branch: 'feat/add-x', base: 'integration' })
  return { root, change }
}

function writeChange(change) {
  const dir = join(change, 'adf', 'changes', 'add-x')
  mkdirSync(join(dir, 'specs', 'cap'), { recursive: true })
  writeFileSync(join(dir, 'proposal.md'), 'p\n')
  writeFileSync(join(dir, 'specs', 'cap', 'spec.md'), 's\n')
}

test('commits only the named paths, with the message unchanged', () => {
  const { change } = host()
  writeChange(change)
  writeFileSync(join(change, 'a.txt'), 'changed but not named\n')
  const message = 'docs(adf): propose add-x'
  const out = commitPaths(change, { only: ['adf/changes/add-x'], message })
  assert.equal(out.ok, true)
  assert.equal(out.commit, git(change, 'rev-parse', 'HEAD'))
  assert.equal(out.branch, 'feat/add-x')
  assert.deepEqual(out.files.sort(), ['adf/changes/add-x/proposal.md', 'adf/changes/add-x/specs/cap/spec.md'])
  assert.equal(git(change, 'log', '-1', '--format=%B'), message, 'no trailer is appended')
  assert.equal(git(change, 'status', '--porcelain', '--', 'a.txt'), 'M a.txt', 'an unnamed change stays uncommitted')
})

test('an absolute path inside the root and a tracked file both commit', () => {
  const { change } = host()
  writeFileSync(join(change, 'a.txt'), 'b\n')
  const out = commitPaths(change, { only: [join(change, 'a.txt')], message: 'chore: a' })
  assert.deepEqual(out.files, ['a.txt'])
})

test('another staged file refuses, and nothing new is staged', () => {
  const { change } = host()
  writeChange(change)
  writeFileSync(join(change, 'b.txt'), 'b\n')
  git(change, 'add', 'b.txt')
  const head = git(change, 'rev-parse', 'HEAD')
  assert.throws(() => commitPaths(change, { only: ['adf/changes/add-x'], message: 'm' }), (e) => e instanceof Refusal && /b\.txt/.test(e.message))
  assert.equal(git(change, 'rev-parse', 'HEAD'), head)
  assert.equal(git(change, 'diff', '--cached', '--name-only'), 'b.txt')
})

test('the main checkout, a protected branch and a detached HEAD refuse', () => {
  const { root, change } = host()
  writeFileSync(join(root, 'a.txt'), 'b\n')
  assert.throws(() => commitPaths(root, { only: ['a.txt'], message: 'm' }), /is the main checkout/)

  writeFileSync(join(change, 'a.txt'), 'b\n')
  setBranches(change, { integration: 'develop', protected: ['feat/add-x'] })
  assert.throws(() => commitPaths(change, { only: ['a.txt'], message: 'm' }), /feat\/add-x is protected/)
  setBranches(change, { integration: 'develop', protected: [] })

  git(change, 'checkout', '-q', '--detach')
  assert.throws(() => commitPaths(change, { only: ['a.txt'], message: 'm' }), /HEAD is detached/)
})

test('a failed or empty branch read refuses; it never passes the protected-branch guard', () => {
  const { change } = host()
  writeFileSync(join(change, 'a.txt'), 'b\n')
  const real = gitIn(change)
  const failing = (...args) => {
    if (args[0] === 'branch') throw Object.assign(new Error('fatal'), { stderr: 'fatal: not a git repository' })
    return real(...args)
  }
  assert.throws(() => commitPaths(change, { only: ['a.txt'], message: 'm' }, { git: failing }), /failed to read the current branch/)
  const empty = (...args) => (args[0] === 'branch' ? '' : real(...args))
  assert.throws(() => commitPaths(change, { only: ['a.txt'], message: 'm' }, { git: empty }), /HEAD is detached/)
  const notRepo = realpathSync(mkdtempSync(join(tmpdir(), 'adf-commit-none-')))
  assert.throws(() => commitPaths(notRepo, { only: ['a.txt'], message: 'm' }), /failed to read the top level/)
})

test('nothing to commit, an empty message and paths outside the root refuse', () => {
  const { change } = host()
  assert.throws(() => commitPaths(change, { only: ['a.txt'], message: 'm' }), /nothing to commit/)
  assert.throws(() => commitPaths(change, { only: ['a.txt'], message: ' ' }), /message is empty/)
  assert.throws(() => commitPaths(change, { only: [], message: 'm' }), /no path/)
  assert.throws(() => normalizePath(change, '../x'), /outside/)
  assert.throws(() => normalizePath(change, '.'), /whole repository/)
  assert.equal(normalizePath(change, './adf/changes/'), 'adf/changes')
})

test('a registry with no branch policy refuses: the protected list is unknown', () => {
  const { change } = host()
  writeFileSync(join(change, 'a.txt'), 'b\n')
  rmSync(join(change, '.claude', 'adf-extensions.json'))
  assert.throws(() => commitPaths(change, { only: ['a.txt'], message: 'm' }), /run \/adf:init/)
})

test('the CLI parses repeated --only and refuses a wrong call as a usage error', () => {
  assert.throws(() => run(['--only', 'a']), UsageError)
  assert.throws(() => run(['--message', 'm']), UsageError)
  assert.throws(() => run(['--only', 'a', '--message', 'm', 'extra']), UsageError)
  assert.throws(() => run(['--root', 'a', '--root', 'b', '--only', 'a', '--message', 'm']), UsageError)
})

test('the CLI prints one JSON object and exits 0, 1 on a refusal, 2 on a usage error', () => {
  const { root, change } = host()
  writeChange(change)
  writeFileSync(join(change, 'a.txt'), 'b\n')
  const call = (...args) => {
    const r = spawnSync('node', [CLI, ...args], { encoding: 'utf8' })
    return { code: r.status, out: JSON.parse(r.stdout) }
  }
  const done = call('--root', change, '--only', 'adf/changes/add-x', '--only', 'a.txt', '--message', 'm')
  assert.equal(done.code, 0)
  assert.equal(done.out.files.length, 3)
  const refused = call('--root', root, '--only', 'a.txt', '--message', 'm')
  assert.equal(refused.code, 1)
  assert.match(refused.out.error, /main checkout/)
  const usage = call('--root', change)
  assert.equal(usage.code, 2)
  assert.ok(usage.out.usage)
})

// ---------------------------------------------------------------- the host's git hooks

// A pre-commit hook in the common git directory, which every worktree of the host runs.
function hook(root, body) {
  const file = join(root, '.git', 'hooks', 'pre-commit')
  mkdirSync(join(root, '.git', 'hooks'), { recursive: true })
  writeFileSync(file, `#!/bin/sh\n${body}\n`)
  chmodSync(file, 0o755)
}

test('the host\'s pre-commit hook runs: a staged file it rewrites is committed as rewritten, and the files are the commit\'s', () => {
  const { root, change } = host()
  hook(root, "printf 'formatted\\n' > a.txt\ngit add a.txt\nprintf 'by the hook\\n' > hook.log\ngit add hook.log")
  writeFileSync(join(change, 'a.txt'), 'unformatted\n')
  const out = commitPaths(change, { only: ['a.txt'], message: 'chore: a' })
  assert.equal(out.ok, true)
  assert.equal(git(change, 'show', 'HEAD:a.txt'), 'formatted')
  assert.deepEqual(out.files.sort(), ['a.txt', 'hook.log'], 'what the hook added is reported, read from the commit')
  assert.equal(git(change, 'log', '-1', '--format=%B'), 'chore: a')
})

test('a pre-commit hook that exits 1 refuses the step with its output, and nothing is committed', () => {
  const { root, change } = host()
  hook(root, "echo 'check failed: a.txt is not formatted'\nexit 1")
  writeFileSync(join(change, 'a.txt'), 'b\n')
  const head = git(change, 'rev-parse', 'HEAD')
  assert.throws(() => commitPaths(change, { only: ['a.txt'], message: 'm' }), (e) => e instanceof Refusal && /git failed to make the commit \(check failed: a\.txt is not formatted\)/.test(e.message))
  assert.equal(git(change, 'rev-parse', 'HEAD'), head)
})

test('the commit disables no hook: no --no-verify, no -n', () => {
  const source = readFileSync(fileURLToPath(new URL('../lib/commit.mjs', import.meta.url)), 'utf8')
  assert.doesNotMatch(source, /--no-verify|'-n'/)
})

test('a pre-commit hook that formats and re-stages leaves the index and the tree at the commit (#1)', () => {
  const { root, change } = host()
  hook(root, "printf 'formatted\\n' > a.txt\ngit add a.txt")
  writeFileSync(join(change, 'a.txt'), 'unformatted\n')
  commitPaths(change, { only: ['a.txt'], message: 'chore: a' })
  assert.equal(git(change, 'show', 'HEAD:a.txt'), 'formatted')
  assert.equal(git(change, 'status', '--porcelain'), '', 'the index is not left ahead of HEAD')
})

test('a file staged under the given paths before the step is committed with them', () => {
  const { change } = host()
  writeChange(change)
  git(change, 'add', 'adf/changes/add-x/proposal.md')
  const out = commitPaths(change, { only: ['adf/changes/add-x'], message: 'm' })
  assert.deepEqual(out.files.sort(), ['adf/changes/add-x/proposal.md', 'adf/changes/add-x/specs/cap/spec.md'])
  assert.equal(git(change, 'status', '--porcelain'), '')
})

// ---------------------------------------------------------------- the settings' format command

const guide = (change, command) => setSetting(change, 'formatCommand', command)

test('the settings\' format command runs on the step\'s paths before the commit, and the commit holds its output (#2)', () => {
  const { change } = host()
  writeChange(change)
  guide(change, "perl -pi -e 's/^p$/formatted p/' {files}")
  writeFileSync(join(change, 'it\'s here.txt'), 'p\n')
  const out = commitPaths(change, { only: ['adf/changes/add-x/proposal.md', "it's here.txt"], message: 'm' })
  assert.deepEqual(out.files.sort(), ['adf/changes/add-x/proposal.md', "it's here.txt"])
  assert.equal(git(change, 'show', 'HEAD:adf/changes/add-x/proposal.md'), 'formatted p')
  assert.equal(git(change, 'show', "HEAD:it's here.txt"), 'formatted p', 'a path with a quote reaches the command as one argument')
  assert.equal(git(change, 'status', '--porcelain', '--', 'adf/changes/add-x/proposal.md', "it's here.txt"), '')
})

test('lock files and Yarn Plug\'n\'Play files are committed but never reach the format command', () => {
  const { change } = host()
  writeChange(change)
  const seen = join(mkdtempSync(join(tmpdir(), 'adf-seen-')), 'seen.txt')
  guide(change, `printf '%s\\n' {files} > '${seen}'`)
  const generated = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'packages/w/yarn.lock', '.pnp.cjs', '.pnp.loader.mjs', '.yarn/cache/a-1.zip', '.yarn/releases/yarn.cjs']
  for (const f of generated) {
    mkdirSync(join(change, f, '..'), { recursive: true })
    writeFileSync(join(change, f), 'x\n')
  }
  const out = commitPaths(change, { only: ['adf/changes/add-x/proposal.md', ...generated, '.yarn/cache'], message: 'm' })
  assert.equal(readFileSync(seen, 'utf8'), 'adf/changes/add-x/proposal.md\n')
  for (const f of generated) assert.ok(out.files.includes(f), `${f} is committed`)
})

test('a format command that exits non-zero refuses with its output, and nothing is staged or committed', () => {
  const { change } = host()
  writeChange(change)
  guide(change, "echo 'cannot format {files}'; exit 3")
  const head = git(change, 'rev-parse', 'HEAD')
  assert.throws(
    () => commitPaths(change, { only: ['adf/changes/add-x'], message: 'm' }),
    (e) => e instanceof Refusal && /the format command .*exited 3/.test(e.message) && /cannot format/.test(e.message)
  )
  assert.equal(git(change, 'rev-parse', 'HEAD'), head)
  assert.equal(git(change, 'diff', '--cached', '--name-only'), '')
})

test('settings with no format command commit the files as written', () => {
  const { change } = host()
  writeChange(change)
  guide(change, null)
  commitPaths(change, { only: ['adf/changes/add-x/proposal.md'], message: 'm' })
  assert.equal(git(change, 'show', 'HEAD:adf/changes/add-x/proposal.md'), 'p')
})
