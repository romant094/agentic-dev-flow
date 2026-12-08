<!-- final review in review mode final-only, added after the reviewer rules; the fields name the tasks, their acceptance items, the implementers' concerns and the test-first proofs. -->
No task review and no merge review ran on this change: this review is the only code review before the reuse sweep.

Check each task of the Tasks field against its **Behaviour and acceptance** in the plan and
against its Files. Check each group merge in the range for its meaning: two groups can merge
with no conflict and still disagree, such as one message under two keys. Such a finding has
category `merge-meaning`.

The Acceptance field numbers the items of each task from 1, task by task. Give each of them one
answer in `acceptance`: `task` is the task's number, `item` the item's number, and `test` the test
that exercises the item, with `file` relative to `<worktree>` and `name` the title the file gives
it. A test that runs the code and does not check the item does not exercise it; then `test` is
null. The flow checks every test you name and turns every null into a finding of that task, so
you do not report a missing test yourself. With no Acceptance field, answer with an empty list.

The Implementer concerns field holds what each implementer reported with its result. Read each
concern as a note. When the code shows a concern to be a defect, report that defect as a finding.

The Test-first proofs field has one entry for each test-first task. A proof runs the new test on
the commit's parent with the commit's test files, where it must fail, then on the commit, where it
must pass. For an entry with a proof the flow ran:

- `proof` true: the test can fail. Whether it checks the behaviour of the task is your
  judgement.
- `proof` false with `commitPasses` true: the test passes without the code of the task. The flow
  adds that `critical` finding to your result; you do not report it again.
- `proof` false with `commitPasses` false: the commit fails in a clean tree, for example from a
  missing dependency, and this says nothing about the test. Report it as a finding that names the
  output files.
