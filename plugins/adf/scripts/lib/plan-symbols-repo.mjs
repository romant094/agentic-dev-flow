// The plan symbol check bound to a host repository on disk: lib/plan-symbols.mjs keeps every
// check pure, with its I/O injected; this module injects the files and git of <root>. The
// plan-symbols CLI and preflight's apply check both call it.
//
// At both phases it resolves the change's base ref and the fork point, `git merge-base <ref>
// HEAD`; the base readers look at that commit, and --phase apply diffs the branch from it.
//
// runPlanSymbols(argv) takes the CLI's arguments and returns { code, result }: code 0 no
// finding but warnings, 1 a finding that is not a warning, 2 a usage error, no plan.md, no
// base, no fork point, or a check that could not run.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { readChangeMeta } from './changes.mjs'
import { baseRef, checkPlanSymbols, isError, parseArgs, parseNameStatus } from './plan-symbols.mjs'
import { CHANGES_DIR } from './layout.mjs'

export const USAGE = 'usage: plan-symbols.mjs <change-name> [--root <dir>] [--phase propose|apply]  (outside a git repository, --root is required)'

// A file read at the fork point can be large (a lock file).
const git = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28 })

export async function runPlanSymbols(argv) {
  const fail = (error) => ({ code: 2, result: { ok: false, findings: [], error } })
  const parsed = parseArgs(argv, () => git(['rev-parse', '--show-toplevel']).trim())
  if (!parsed) return fail(USAGE)
  const { changeName, phase, root } = parsed
  if (!existsSync(root)) return fail(`repository ${root} does not exist`)
  const dir = `${CHANGES_DIR}/${changeName}`
  if (!existsSync(resolve(root, dir, 'plan.md'))) return fail(`${dir}/plan.md does not exist`)

  const inRoot = (args) => git(['-C', root, ...args])
  // No or unreadable metadata: baseRef reports the missing base.
  const meta = readChangeMeta(root, resolve(root, dir))
  let ref
  try {
    ref = baseRef(meta, (name) => {
      try {
        inRoot(['rev-parse', '--verify', '--quiet', name])
        return true
      } catch {
        return false
      }
    })
  } catch (error) {
    return fail(error.message)
  }
  let fork
  try {
    fork = inRoot(['merge-base', ref, 'HEAD']).trim()
  } catch (error) {
    return fail(`cannot find the fork point of ${ref} and HEAD: ${error.message.trim()}`)
  }

  // The files `git grep -w` finds a symbol in: the worktree's tracked files, or a commit's (each
  // name then starts with `<commit>:`). The plans name every symbol they consume, so the change
  // records are excluded.
  const grepAt = (symbol, ...commit) => {
    try {
      const out = inRoot(['grep', '-w', '-l', '-z', '-F', '-e', symbol, ...commit, '--', '.', `:!${CHANGES_DIR}`, ':!.superpowers'])
      return out.split('\0').filter(Boolean)
    } catch (e) {
      if (e.status === 1) return []
      throw e
    }
  }
  const at = (f) => resolve(root, f)
  try {
    const findings = await checkPlanSymbols({
      changeName,
      phase,
      forkPoint: { ref, sha: fork },
      read: (f) => readFileSync(at(f), 'utf8'),
      exists: (f) => existsSync(at(f)),
      lineCount: (f) => {
        const text = readFileSync(at(f), 'utf8')
        return text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
      },
      grep: async (symbol) => grepAt(symbol),
      branchChanges: async () => parseNameStatus(inRoot(['diff', '--name-status', `${fork}..HEAD`])),
      // A file's text at the fork point, a tree's listing, or null when the path is not there.
      baseRead: async (f) => {
        const object = `${fork}:${f.replace(/\/+$/, '')}`
        try {
          inRoot(['cat-file', '-e', object])
        } catch {
          return null
        }
        return inRoot(['cat-file', '-p', object])
      },
      baseGrep: async (symbol) => grepAt(symbol, fork).length > 0
    })
    return { code: findings.some(isError) ? 1 : 0, result: { ok: !findings.some(isError), findings } }
  } catch (error) {
    return fail(error.message.trim())
  }
}
