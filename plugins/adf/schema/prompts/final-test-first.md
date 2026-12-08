<!-- final review in review mode final-only, when a test-first task was not proved by the flow (the Test-first proofs field marks it not run by the flow), added after final-only. -->
For each task that the Test-first proofs field marks as not run by the flow, prove that its new
test can fail. Run this command with the commit and the test of that entry:

`node "${CLAUDE_PLUGIN_ROOT}/scripts/tdd-proof.mjs" --worktree <root> --commit <commit> --test "<test>" --change <change> --root <root>`

The command makes its throwaway worktree from the change worktree, `<root>`, which stays after
the group worktrees are removed. A `--share <path>` links an untracked path of `<root>`, such as
`node_modules`. Add `--test-file <path>` when a test file of the commit does not look like a test
by its name.

Read the result as for a proof the flow ran, with one difference: the flow adds no finding for a
proof you run.

- `proof` false with `commitPasses` true: the test passes without the code of the task. That is
  a `critical` finding of category `tests` that names the test file of the task and the output
  files.
- `proof` false with `commitPasses` false: the commit fails in a clean tree, which says nothing
  about the test. Report it as a finding that names the output files.
