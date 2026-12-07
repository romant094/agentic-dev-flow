# Link table

The default link table of every `adf-jira` skill that relates two issues: `task`, `epic`,
`bulk`, `comment` and `sync-debt`. It holds for every project.

| Situation | Link |
|---|---|
| A blocks B | `Blocks`; the priority stays unchanged |
| A repeats B | `Duplicate`; A closes with the consolidation resolution of the project |
| The work of A is covered by B, or was fixed in B | `Relates`; A closes with the consolidation resolution of the project; the comment names B and the commit |
| Same topic, follow-up | `Relates` |
| Child of an epic | `parent` only, no link |

## Rules

- A relation is always a Jira link. An issue key in a comment never replaces a link. A comment
  may name the key in addition.
- Each name in the table maps to the `name` of a type in the `linkTypes` of `discovered.json`.
  When no type has that name, ask the developer which type to use. Record the mapping in
  `conventions.md`, so the question is not asked twice.
- The consolidation resolution comes from `conventions.md`. This plugin names none. When
  `conventions.md` records none, ask the developer and record the answer there.
- `apply-plan.mjs` refuses a plan whose link type is not in `linkTypes`.

## The link step

```json
{ "link": { "type": "<name>", "inwardIssue": "<KEY>", "outwardIssue": "<KEY>" } }
```

`type` is the `name` of a link type, as a plain string. In a row that creates an issue, a link
step may use `(new)` for the issue that the same row creates. A rerun of a plan posts no
duplicate link.

## Direction

- `inwardIssue` is the issue that the sentence starts with. "A blocks B": `inwardIssue` is A,
  `outwardIssue` is B.
- The plan summary prints `A <outward text> B`, with the `outward` text of the link type from
  `linkTypes`. Check that the line reads as the sentence.
- Read the first non-symmetric link on an instance back once, with
  `${CLAUDE_PLUGIN_ROOT}/scripts/read-issues.mjs`, to confirm the direction. Then record the
  confirmed direction in `conventions.md`.
