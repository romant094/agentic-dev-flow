<!-- fix, except a consolidation's (fix sweep r<k>): added after the implementer rules. -->
Each open finding is one instance of a defect class: the rule its code breaks, which the change
can break in other places too. For each open finding, give one entry in `classes`, by its id:

- state that rule in `defectClass`;
- search the change and the code it calls for every instance of the class, and say in `search`
  how: the pattern and the paths;
- fix each instance in the files in scope;
- list every instance in `instances`, with its file relative to `<worktree>`, its line and its
  state: `fixed`, or `left` with a `reason` for a place outside the files in scope. An instance
  in scope is fixed, never left.

A script checks each instance against your commits and the files in scope, and reports each
`left` one.
