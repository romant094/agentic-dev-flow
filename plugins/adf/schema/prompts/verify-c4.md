<!-- verbatim schema/instructions/verify.md -->
- Every design decision traces to a requirement or a scenario, and every requirement agrees
  with the decisions. Read every decision and requirement, not a sample, and open what a
  decision names: the command, script or skill it changes, including one a command hands
  control to. A row that cites only the file that agrees is no evidence.
- Drift between two documents is a warning, with file and line on both sides. A drift whose
  stale side the agent can fix carries that fix as a patch, which verify applies before the
  record. A contradiction between two executable surfaces (code, scripts, commands that run)
  fails.
- No delta specs: the check covers the design against the tasks. No design: it covers the specs
  against the implementation. The section says which case applied.
- A commit in the range that edits a capability's prose above `## Requirements` in
  `adf/specs/` is listed with the capabilities and the reason the change gives for it; an
  edit with no stated reason is a warning. An edit at or below `## Requirements` fails: only
  archive writes there.
- When a delta carries `REMOVED` or `RENAMED`: each such requirement's `**Code Disposition:**`
  is checked against the code, and the old path against reachability. A disposition the code
  contradicts, a missing one, or an old path still reachable fails. This is the verifier of the
  disposition apply's sweep recorded.
- New mechanisms: for each one the change adds, which of its paths a test or a recorded run
  exercised and which nothing exercised. A green gate never stands in for a path that ran. A
  path nothing exercised fails, unless a line of the change's files records why no test can
  cover it; with that line it is a warning.
<!-- /verbatim -->
The reply carries each issue as a finding of its kind, with a file and a line for each place it
names. A `doc-drift` finding carries `patch` only when you can write the fix of its stale side: a
unified diff that `git apply` accepts in `<root>`, with `diff --git a/<path> b/<path>` headers
whose paths are relative to `<root>`, each a file the finding's `where` names the same way; context
lines copied exactly; nothing after the last hunk; the edits of one file in one patch. A patch
changes only the text of committed files: it creates, deletes, renames and changes the mode of no
file. No patch edits a path whose first segment starts with a dot (`.claude/`, `.github/`, a root
dotfile), or a file under `adf/` except the change's own `design.md`. A drift you cannot fix that
way carries none.

`proseEdits` answers each entry of the Prose edits field once, with the reason the change gives, or
null when it gives none. `removalAccounting` answers each entry of the Removed or renamed field
once, by its operation and name: the disposition, null when there is none, whether the code holds
it, and whether the old path is still reachable. `exercised` gives one entry per path of a new
mechanism, with what exercised it, or null when nothing did. Each entry gives `untestable`, null
for a path something exercised. For a path nothing exercised, it gives the reason no test can cover
it and the `where` of the line that records it (a file of the Files in scope, by its path relative
to `<root>`, and a line number). It cites a committed file: a file with uncommitted changes is
refused. It gives null when no file records one. "By reading" is no reason. When the files in scope
name `developer.txt`, the checks run with the developer it records are recorded runs: a path one of
them exercised names that check.
