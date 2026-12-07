#!/usr/bin/env node
// CLI over lib/plan-symbols-repo.mjs: checks that what a change's plan.md names exists in the
// host repository, in the worktree and at the fork point of the change's base. Prints one JSON
// object on stdout, { ok, findings, error? }.
//
//   plan-symbols.mjs <change-name> [--root <dir>] [--phase propose|apply]
//
// --root names the host repository (default: `git rev-parse --show-toplevel` of the cwd); the
// plan is <root>/adf/changes/<change-name>/plan.md. At both phases the fork point is the merge
// base of HEAD and the change's base, read from the change's metadata; a change with no base is
// refused. A path, a Consumes symbol or a Modify identifier that is in the worktree but not at
// the fork point is `not-at-base`, and the finding names the base ref and the fork point. It is
// exempt when the change made it: an earlier task creates the path, or a done task's Files name
// it or a file that holds the symbol or identifier; an earlier task's Produces exempts a
// Consumes symbol only. At --phase propose a Modify identifier its file lacks is
// `content-missing`, a warning that never fails the check. --phase apply skips ticked tasks and
// exempts what the branch already did since the fork point. At either phase the Create lines of
// a ticked task are not checked: the task made the file.
//
// Exit codes: 0 no finding but warnings, 1 a finding that is not a warning, 2 usage error, no
// plan.md, no base, or the check could not run.
import { isMain } from './lib/main.mjs'
import { runPlanSymbols } from './lib/plan-symbols-repo.mjs'

export const run = runPlanSymbols

if (isMain(import.meta.url)) {
  const { code, result } = await run(process.argv.slice(2))
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  process.exitCode = code
}
