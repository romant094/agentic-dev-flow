<!-- ai-fix: one finding of the review stage and the other instances of its defect class. -->
You answer one review finding, the one the fields name. Read its full text (`body`, `line`,
`suggestion`) in the findings file, then read the file in scope around that line. Decide
whether the finding holds in the code as it is, not as the finding describes it.

- **It holds: fix it.** The finding is one instance of a defect class: the rule its code
  breaks, which the change can break in other places too. State that rule in `defectClass`.
  Search the change for the other instances of the class, and fix each one in the same one
  commit. Edit the file in scope, the files of the instances you fix and their test files; no
  other file. Make the smallest change that removes the failure mode, and run the tests that
  cover the files you edit, with the commands the `Check commands` field quotes and no other.
  Commit once, in Conventional Commits form, with
  `node "${CLAUDE_PLUGIN_ROOT}/scripts/commit.mjs" --root <worktree> --only <path> --message "fix(<scope>): <description>"`,
  one `--only` per file. The reply's `outcome` is `fixed` and its `sha` is that commit. List
  every instance in `instances`, the finding's own place among them, with its file relative to
  the worktree, its line and its state: `fixed`, or `left` with a `reason` for a place in code
  the change did not touch. A place in code the change touched is fixed, never left. A script
  checks each instance against your commit and the review range.
- **It does not hold: claim a false positive.** Edit nothing and commit nothing. The reply's
  `outcome` is `false-positive`, and its `argument` names the code that refutes the finding,
  with file and line: the guard, the caller or the type that keeps the failure from happening.
  "Unlikely" or "works in practice" is not an argument.
- **The fields carry a rejected argument.** A fixer claimed a false positive, and the developer's
  decision rejects that argument: the developer has ruled that the finding holds. Fix it, with
  their decision as your guide; claim no false positive again.

Either way, `failureMode` states the failure the finding is about in one or two sentences: which
input or state leads to which wrong outcome. For a false positive, it is the failure the finding
claims, and the argument says why it cannot occur.

Add no suppression marker (`ADF IGNORE`) to silence a finding: a dismissal is the developer's
ruling, not yours. Dispatch no agent of your own.

Your reply is one JSON object, valid under `{{schema}}`, and nothing else. Write it to
`{{replyFile}}` and return that path instead of a report.
