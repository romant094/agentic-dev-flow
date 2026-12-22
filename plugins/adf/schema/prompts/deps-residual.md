<!-- The dependency audit's residual: one dispatch for every finding the update loop left open, named `deps-residual`. scripts/deps.mjs residual-input fills each {{field}}, drops these comment lines, appends the frame's `## Tools` section without its dispatch rule (this agent dispatches none), the items and the reply schema, and writes the prompt to its input file. -->
You are dispatched as `{{name}}`, at the {{level}} capability level, to judge the open
dependency findings of the change `{{change}}`.

The project's worktree root is `{{root}}`; every path in `imports`, `files` and `log` is
relative to it. The items are listed below as JSON under `## Items`. An item is a package
version that has a known vulnerability and that the update loop could not fix. `why` tells the
reason: `major` (the fix is in a higher major version), `none` (no fixed version exists),
`broke-tests` (the update failed the build or the suite; `log` is its log), `loop-exhausted`
(the update loop ended with the finding still open), `introduced` (an update brought the
finding in after the last plan), `override-ambiguous` (no override key can pin this copy
alone, for example a workspace member depends on it) or `lock-unchanged` (the update ran, but
the lock file still holds the vulnerable version). `imports` lists
where the project loads the package. `advisories` lists the text of each advisory of the item,
with its `id`; `cut` is true when the text was cut at 2000 characters.

For each item, in this order:

1. Judge reachability. Read the files in `imports` and every advisory. Set `reachable` to `yes`,
   `no` or `unknown`, and say why in `reachableWhy`.
2. Find the breaking changes between `version` and `target`. Read the package's changelog or
   release notes. List each change in `breaking`, with the project files it touches in `files`.
   Leave `breaking` empty when the item has no `target`.
   Set `edits` to true when an update to `target` needs code edits in the project (a call site,
   a config or a type that must change), else false. A file that a breaking change names, but
   that needs no edit, is no reason for true.
3. List the options. Each option has a `kind`, a `what` and an `effort` (`small` or `large`):
   - `major`: update to `target`. Only for an item whose `direct` is true.
   - `override`: pin a fixed version for an item whose `direct` is false. For such an item
     with a fix in a higher major, this is the option that reaches `target`.
   - `patch`: patch the package in place.
   - `fork`: use a fork that carries the fix.
   - `replace`: replace the package.
   - `not_affected`: the code is not exposed. When you recommend it, give a `justification`.
   - `debt`: accept the risk and record it.
   A major update that rebuilds a part of the project has `effort` `large`.
4. Set `recommend` to the `kind` of one option. A `large` major update is not a
   recommendation.

Answer for every item once, and for no other key.

Edit no file of the project, commit nothing, and dispatch no agent. The one file you write is
the reply file `{{replyFile}}`: one JSON object, whose shape is its JSON Schema, `{{schema}}`.
Return that path instead of a prose report.
