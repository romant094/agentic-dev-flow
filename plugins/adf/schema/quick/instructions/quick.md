Write `quick.md`, the main file of a quick change. A quick change is a small, local fix. It
can change behaviour when its delta spec records the new one. Keep every section short.

Follow the template. Write these sections, in this order:

- **Goal**: one or two sentences. State what is wrong or missing and what the change achieves.
- **Scope**: what the change covers and what it leaves out. Name each tracker key or debt id the
  change takes, as a whole word. End it with the line `**Behaviour:** unchanged` or
  `**Behaviour:** changed`. It is `changed` when the system does something else after the fix
  than its specs say or its users rely on. The `quick-behaviour` gate then needs a delta spec and
  the developer's yes in the ledger.
- **Plan**: one to three numbered steps (`1.`, `2.`, `3.`). Each step holds a `**Files:**` line
  that names at least one file, then the action and the check. The `quick-plan` gate refuses
  more than three steps and a step with no file.
- **Summary**: leave it empty now. The end of the change fills it: what was wrong, what changed,
  the tests run and the review's result. Name the behaviour that changed and the requirements the delta
  spec touches.

If the work needs more than three steps, or a behaviour change that the delta spec's rules refuse,
stop. Propose the change in full with `/adf:propose` instead.
