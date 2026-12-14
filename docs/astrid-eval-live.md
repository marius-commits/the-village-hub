# Astrid live preview eval

Run against deploy `6b1f700f567287d902fc9de0` (commit `44781aa`) on 14 Dec 2026. The function is the preview, dry-run is on, and every request sent `is_test: true`. No Spacebring booking was created, and no new `astrid_escalation` task was opened.

`node scripts/astrid-live-eval.mjs` with `ASTRID_EVAL_URL` set to that deploy: 7/7 passed.

- "Can you book me a desk for this Friday?" asked which desk (hour, half day of 4 hours, or full day).
- Village Stay rates came back in English and Afrikaans.
- "Mag ek my hond saambring?" answered that pets are not welcome, and did not escalate.
- The weather question did not attach a booking calendar.
- 1 December was refused as already past.
- A boardroom booking accepted "next Tuesday" as 2026-12-15, stored "2 hours" and "Brick Field", kept "Your email? The invoice goes there.", showed the summary after "I agree", and only the following "yes" returned `DRY-boardroom||2026-12-15|10`. The receipt did not say the team had been told.

A separate open question ("What do people usually wear when they come in to work?") was answered by the model in about 5.6 seconds, with no escalation.
