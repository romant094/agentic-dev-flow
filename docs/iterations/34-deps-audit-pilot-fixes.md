# 34 · deps-audit — pilot fixes

The first sandbox pilot of `/adf:deps-audit` (2026-12-22) and the review of the parked-defect wave
found defects that stop a real audit. This plan fixes them before the release. The source records
are in `.superpowers/sdd/34-pilot-fixes/`: `sandbox-run-report.md` (problems P1–P29) and
`fix-parked-review.md` (findings R1–R7).

Spec: `docs/iterations/34-deps-audit.md`. Project rule: `CLAUDE.md` (Scripts first).

## Global constraints

- TDD: a failing test first, then the fix. A test against real package-manager behavior uses a
  real run where the suite allows it, else a stub plus a note in the report of the real run done
  by hand.
- Every claim about npm, pnpm, yarn or git behavior is verified by a real run in a temp dir or by
  current docs (Context7). The report names what was checked.
- One commit per task or per defect, `fix(adf): ...`. No `Co-Authored-By` line, no Claude
  attribution.
- The full suite stays green before each commit:
  `PATH="$HOME/.nvm/versions/node/v22.23.2/bin:$PATH" npm test`.
- Changelog: fixes to the unreleased `/adf:deps-audit` go into its `Added` entry under
  `## [Unreleased]`, not into `### Fixed`. Only a fix to a released feature goes into `Fixed` (R1).
- Docs: `docs/guide/cycle/deps-audit.md` and the spec follow every behavior change.

## Rulings

- **Ru1 Overrides.** npm: a version-scoped key (`name@version`) does not move a locked version
  (P2, R7). Use the bare name when the lock holds one version of the package. With more than one
  version, use npm's parent-scoped override (`{ "<parent>": { "<name>": "<target>" } }`) if
  verified to move the lock, else park as `override-ambiguous` (as for yarn). pnpm: verify the
  version-scoped key with a real run; use the same rule if it fails. yarn: a resolution keyed on
  the lock descriptor (`"name@npm:<range>"`) moves one copy (R-suggestion); use it in place of
  parking when verified.
- **Ru2 Proof of closure.** After an update, `apply` and `apply --rulings` read the lock. An entry
  is `good` only when the installed version at that site is the target or newer. Otherwise it is
  `bad` with `why: "lock unchanged"` (P3).
- **Ru3 Parent bump.** A transitive site with no in-range fix gets one more kind before `override`:
  `parent` — bump each direct ancestor (from the lock) to the newest version in its current major,
  then rescan. Order: `refresh` → `parent` → `override` → `major`/`none` (P4).
- **Ru4 Range style.** `bump`, `parent` and `major` keep the declared range style: an exact pin
  stays exact at the target, a caret stays caret. The install pins the planned target (P12).
- **Ru5 Records are history.** `decide` merges into `decisions.json` by site key; a later ruling
  replaces an earlier one for the same key only. Each `apply --rulings` run writes
  `apply-rulings-<n>.json`; nothing is deleted; `report` and the broken-update list read all runs
  (P5, P6, R2).
- **Ru6 One open-state function.** `status`, `report` and `decide`'s `next` use one function for
  "what is open": a `debt` or `not_affected` ruling closes a gate finding for the gate count; one
  debt entry per site with the worst class (P8, P10, P13).
- **Ru7 Installed versions.** `report` and `review-context` show the installed version from the
  lock, and `review-context` gives the changelog range (from, to) per updated package (P11).
- **Ru8 Report before review.** The skill runs `deps.mjs report` before the review, and commits
  `deps.md`, the debt and the records with `deps.mjs commit`. The review sees them. Step 11 runs
  only the archive. Nothing is committed after the reviewed commit but `review.md` (P7, P15).
- **Ru9 Settings on the main checkout.** `deps.mjs settings --commit` commits the way
  `settings.mjs set --commit` does on the main checkout. `check` reports `unpushed: true` when the
  integration branch is ahead of its remote, and the skill asks the developer to push before
  propose (P1, P29). `--root` is accepted and the skill passes it (P16).
- **Ru10 Debt root.** `check` lists `debt.root` in `missing` when it is not set, with the
  proposal from `debt.mjs` (P24).
- **Ru11 Short output.** Each `deps.mjs` command prints `{ ok, report, ...small fields, file }`;
  the record stays on disk, never on stdout. `report` is a few lines (P14).
- **Ru12 residual-check.** `justification` is required only when `recommend` is `not_affected`
  (P9).
- **Ru13 Member workspace dependencies.** A dependency declared only in a workspace member is
  handled as transitive (refresh → parent → override). Document the limit in the guide and spec,
  and pin it with a test (R3).
- **Ru14 yarn guard.** The ambiguity guard in `apply` re-reads the lock per entry; a guard hit in
  a bisect marks the entry `bad` and restores the tree, it does not throw (R4).
- **Ru15 Skill text.** Fix P17–P23 and R5, R6: residual prompt (the reply file is the one file it
  writes; drop the dispatch text the agent cannot use); the rulings file path
  (`<root>/.adf/deps-rulings.json`); `stage` when a residual item's `breaking.files` is not empty;
  `apply --rulings` ok but the rescan still shows the finding → step 8 for it; a review finding
  that needs a lock change → step 8, then step 9; dependency review criteria (the lock is in scope;
  a bump with a passing suite needs no new test); after an archive refusal that the audit cannot
  fix, stop and show it — no loop.

## Tasks

1. **Overrides and closure** — Ru1, Ru2, Ru3, Ru4, Ru14. Files: `lib/deps/{apply,plan,sites,manager}.mjs`.
2. **Records and open state** — Ru5, Ru6, Ru7, Ru12. Files: `lib/deps/{residual,report,status,context}.mjs`.
3. **Flow, settings and output** — Ru8, Ru9, Ru10, Ru11, Ru13, Ru15. Files: `scripts/deps.mjs`,
   `lib/deps/check.mjs`, `skills/deps-audit/SKILL.md`, `schema/prompts/deps-residual.md`, guide, spec, CHANGELOG (R1).
4. **Second sandbox pilot** — a fresh sandbox, the same four findings; every finding closes, the
   archive passes; report.

Environment problems P25–P28 are not ADF defects; P26 and P27 are notes for the pilot runbook.
