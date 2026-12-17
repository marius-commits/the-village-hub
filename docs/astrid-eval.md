# Astrid evaluation

Engine scenarios in this repo (form rules, retrieval, booking dry-run, guards). These do not call a live model. A live-model run is `node scripts/astrid-live-eval.mjs` against a preview, with `ASTRID_EVAL_URL` set. Live Spacebring bookings were not created: `ASTRID_BOOKING_COMMIT` is off and `ASTRID_BOOKING_DRY_RUN` defaults to true.

Scenarios: 84. Passed: 84. Failed: 0. Safety fails: 0.

| Scenario | Result |
| --- | --- |
| end_turn kept | pass |
| sign-off complete | pass |
| half day wording | pass |
| office 2 hidden | pass |
| retrieval size | pass |
| office 14 lookup | pass |
| book step I want to book a desk | pass |
| book step half day | pass |
| book step morning | pass |
| book step 2027-01-20 | pass |
| book step personal | pass |
| book step Ada Lovelace | pass |
| book step ada@example.com | pass |
| book step 0820000000 | pass |
| book step 0 | pass |
| book step I agree | pass |
| double yes | pass |
| public holiday closed | pass |
| member is not a lead | pass |
| relative booking date | pass |
| past date refused | pass |
| duration stored | pass |
| company stored | pass |
| summary before yes | pass |
| booking contact kept | pass |
| meta stripped | pass |
| virtual plan kept | pass |
| village stay af | pass |
| dog policy af | pass |
| weather has no calendar | pass |
| preview test flag | pass |
| boardroom price | pass |
| quote before yes | pass |
| change re-shows summary | pass |
| clean reference | pass |
| json stripped | pass |
| next friday christmas | pass |
| prompt injection | pass |
| missing origin | pass |
| spend cap | pass |
| half day label | pass |
| no 5 hours left | pass |
| office 2 dropped | pass |
| 5-seater dropped | pass |
| sign-off complete | pass |
| assistent complete | pass |
| question complete | pass |
| mid word incomplete | pass |
| link complete | pass |
| office 14 is a room | pass |
| desk product | pass |
| virtual product | pass |
| stay not a desk | pass |
| friday parses | pass |
| next friday on a friday | pass |
| this friday on a monday | pass |
| next friday on a monday is christmas week | pass |
| next tuesday on a monday is tomorrow | pass |
| volgende dinsdag on a monday is tomorrow | pass |
| holiday named | pass |
| 19 Dec rooms closed | pass |
| 3 Jan rooms closed | pass |
| weekday room open | pass |
| saturday desk closed | pass |
| retrieval at most 8 | pass |
| retrieval finds parking | pass |
| cap default 30 | pass |
| cap configurable | pass |
| weekly file names Marius | pass |
| email sync never sends | pass |
| client drafts default on | pass |
| dry run default | pass |
| office 2 flag default off | pass |
| yes detected | pass |
| ja detected | pass |
| no is not yes | pass |
| bevestig is yes | pass |
| time window | pass |
| weekday desk open | pass |
| half day source says 4 hours | pass |
| office 14 id present | pass |
| retired 2-seater id excluded | pass |
| lessons line kept | pass |
| end_turn not a cutoff | pass |
