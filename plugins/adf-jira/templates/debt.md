The description adf-jira writes on the issue that mirrors a group of debt entries, in Jira wiki
markup. /adf-jira:sync-debt renders it from the debt tree, and renders it again when an entry
joins or leaves the group.

To change it, copy this file into the host project and name the copy in the registry config:
`"debtTemplate": "<path in the host>"`. Keep the one section. Its marker line is
`<!-- description -->`; this preface, above the marker, is not rendered.

Values: the lines between the entries block's opening and closing marker lines (a hash or a
slash before the name entries, in double braces, each on its own line) repeat once per entry
of the group, in tree order. Inside them {{id}}, {{title}}, {{anchors}} (comma-separated),
{{class}} and {{block}} are that entry's. {{root}}, the debt tree's directory, may stand
anywhere. The first non-blank line above the entries block and the last non-blank line below
it mark the block that sync-debt owns in the issue's description: a rerun replaces only that
block, so a person's text above or below it stays. A template without these two lines is
refused. The last line must be unique: no other line of the template may render as it, or the
template is refused. Changing the template's first or last line orphans the blocks already in
Jira: a rerun finds no marker of the old block, and drifts the row or appends a second block.
Edit those lines by hand in each issue first. A description of the one-entry template that sync-debt wrote before this
template is replaced whole.

<!-- description -->
h3. Technical debt
{{#entries}}
* {{id}}: {{title}}
** Anchors: {{anchors}}
** Class: {{class}}
{{/entries}}

Mirrored from the technical debt tree {{root}}: each entry above is a row there that carries this issue's key.
