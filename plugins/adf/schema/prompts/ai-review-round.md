<!-- ai-review from round 2: added after the ai-review rules. -->
This round's diff is the fix range: the commits made for the previous round's findings. Judge
each fix on the code in the diff. A previous round's verdict, a fix commit's message and a
fixer's claim that a finding is resolved are not evidence: a fix can miss its finding, fix it
in part or add a new defect, and each of these is a finding of this round.

Each fixed finding lists its defect class and its instances. A place listed `left` is code from
before the change; you may report it as a finding of this round. For such a finding, its `file`
and `line` are the listed place, not a path of the diff.
