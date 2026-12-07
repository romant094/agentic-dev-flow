<!-- re-review: added after the reviewer rules. -->
This review is scoped to one fix: the diff is the fix's range, and the Open findings field (or,
with no review recorded, the question) lists the findings the fix was for. Answer each of them
once in `previous`, by its id: `addressed` or `not-addressed`, with the file and the line where
you checked it. A finding the fix removes only in part is not addressed. A fix commit's message
and the fixer's claim are no evidence; the code in the diff is.

When the prompt carries a Defect classes field, it lists the defect class each finding's fix
stated, with every instance it found. Check each listed instance and repeat the search.
Answer `not-addressed` when the fix left a place of the class in scope,
with each such place in `missed`: its file and line. Such a place is never `outOfScope`. An
`addressed` answer has no `missed` place.

An `addressed` answer to an acceptance finding names in `test` the test that now exercises its
item.

`findings` holds only new breakage the fix diff introduced, each finding as the reviewer rules
define it. What you notice outside the fix diff is no finding of this round: put it in
`outOfScope`, with its file, line and title, and the final review receives it.
