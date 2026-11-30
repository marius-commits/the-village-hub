// Days The Village Hub is closed, as YYYY-MM-DD (South African calendar).
//
// Spacebring stores closed days as recurring MM-DD. The location and the desk
// and room resources already had 1-18 January. Marius asked to close
// 19 December 2026 to 3 January 2027 inclusive, and not to remove the
// existing January list. Honouring both means the public site refuses
// 19 December through 18 January.
//
// 19-31 December is stored as MM-DD in Spacebring, so it will recur each year
// until someone takes those dates off. The website list below is dated so a
// later year can be edited without surprise.

const RANGES = [
  // Honour the existing Spacebring January close, plus the December start
  // Marius approved on 30 Nov 2026.
  { from: '2026-12-19', to: '2027-01-18' },
];

function isClosedDate(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  return RANGES.some(r => dateStr >= r.from && dateStr <= r.to);
}

function closedMessage() {
  return 'The Village Hub is closed on that day. Please choose another date, or WhatsApp us on 063 260 3513.';
}

module.exports = { RANGES, isClosedDate, closedMessage };
