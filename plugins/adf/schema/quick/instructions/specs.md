Write the delta spec of a quick change. Write one in these two cases only:

- The fix changes behaviour: `quick.md` says `**Behaviour:** changed`. The delta spec is then
  required, and it states the new behaviour.
- The fix changes no behaviour, and shows a gap in a main spec: a scenario or a requirement is
  missing for behaviour that is already intended. Name what shows that it is intended (the code,
  a test, a tracker issue or the developer's word) under `## Scope` of `quick.md`. When nothing
  shows it, ask the developer.

An `ADDED` requirement that states new behaviour is a behaviour change too: no gate can see that,
so say it in `quick.md`.

Write one file per capability, `specs/<capability>/spec.md` in the change directory. Never write
`adf/specs/`: archive merges the delta spec into it. The `quick-specs` gate holds these rules:

- `<capability>` is an existing directory of `adf/specs/`. A new capability is `/adf:propose`.
- **ADDED Requirements**: a requirement that the main spec lacks.
- **MODIFIED Requirements**: a requirement that the main spec holds, written in full. Copy the
  whole requirement from the main spec, then edit it. With the behaviour changed, edit its text
  and its scenarios as the fix needs. With the behaviour unchanged, only add scenarios: the text
  and the present scenarios stay as they are.
- **REMOVED Requirements** and **RENAMED Requirements** are refused.
- All the files together touch at most three requirements.

A change that does not fit these rules is not a quick task: propose it with `/adf:propose`.

The format:

- Each requirement: `### Requirement: <name>`, then its text with SHALL or MUST.
- Each requirement has at least one scenario: `#### Scenario: <name>`, with exactly four hashtags,
  then its `- **WHEN**` and `- **THEN**` lines.

`changes.mjs done specs` runs the gates and writes `specs-base.json`, the base of each modified
requirement. Run it again after every edit of the delta spec.
