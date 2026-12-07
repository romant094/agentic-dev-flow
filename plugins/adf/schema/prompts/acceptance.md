<!-- review of a task: added after the reviewer rules; the Acceptance field holds the task's items from the plan (lib/plan.mjs acceptanceItems). -->
The Acceptance field numbers the task's acceptance items from 1.
Answer each item once in `acceptance`, by its number. Its `test` names the test that exercises
the item: `file` is the test file's path relative to `<worktree>`, and `name` is the test's
title as the file writes it. `test` is null when no test of the task exercises the item. A test
that runs the code without checking the item does not exercise it.

A script checks each test you name and turns each null into a finding, so do not report a
missing test as a finding of your own. With no Acceptance field, `acceptance` is an empty list.
