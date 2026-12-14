// A job held for the booking confirmation must not send its own email or WhatsApp.
// The confirmation carries the code. After 30 minutes, or once the confirmation
// releases the hold, this function may send the code itself.
export function heldForConfirmation(job, now = Date.now()) {
  const delivery = job && job.delivery;
  if (!delivery || delivery.hold_for_confirmation !== true || delivery.released === true) return false;
  const since = new Date(job.finished_at || job.updated_at || 0).getTime();
  if (!Number.isFinite(since)) return false;
  return (now - since) / 60000 < 30;
}
