# Astrid go-live (17 Dec 2026)

- PR 58 merged into main at 06:26 SAST. Production deploy 6b2364869ccaeb777711f0fd.
- Netlify production context only: `ASTRID_BOOKING_DRY_RUN=false`, `ASTRID_BOOKING_COMMIT=true` (set 06:35 SAST). Previews and branch deploys stay dry-run by default.
- Unchanged: `ASTRID_LIST_OFFICE2` (unset, so off), `ASTRID_DAILY_CAP_ZAR` (unset, so R30), `DESK_BOOKING`, `BOARDROOM_BOOKING`, `ASTRID_LOG_SECRET`.
- WhatsApp and email stay in suggest (draft) mode for Christel to review.
- Netlify reads function env vars at deploy time, so this commit redeploys production to apply the switch.

## Rollback
- Fastest: set `ASTRID_BOOKING_COMMIT=false` and `ASTRID_BOOKING_DRY_RUN=true` on production, then redeploy. The widget stays up; real bookings stop.
- Full: publish the deploy before Astrid (6b21356d44ab4a4d263dcb9a) in Netlify.

## Known follow-ups
- Wi-Fi complaint check misses "dropping", "disconnecting" and "can't work" wording, so those get a normal answer instead of a handover to Christel.
- Booking pages no longer grey out public holidays in the date picker (the server still refuses them).
