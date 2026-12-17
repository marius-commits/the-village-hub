// South African public holidays (Public Holidays Act 36 of 1994), shared by the
// booking pages (browser: window.VHHolidays) and the Netlify functions (require).
//   name('2026-12-16') -> 'Day of Reconciliation', or null on a normal day.
// Fixed dates, Good Friday and Family Day from Easter, and a holiday that falls
// on a Sunday moves to the Monday.
(function (root) {
  var FIXED = {
    '01-01': "New Year's Day", '03-21': 'Human Rights Day', '04-27': 'Freedom Day', '05-01': "Workers' Day",
    '06-16': 'Youth Day', '08-09': "National Women's Day", '09-24': 'Heritage Day', '12-16': 'Day of Reconciliation',
    '12-25': 'Christmas Day', '12-26': 'Day of Goodwill'
  };
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function addDays(date, n) { return new Date(Date.parse(date + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10); }
  function weekday(date) { return new Date(date + 'T12:00:00Z').getUTCDay(); }
  function easterSunday(y) { // anonymous Gregorian algorithm
    var a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
    var f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
    var i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
    var month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
    return y + '-' + pad(month) + '-' + pad(day);
  }
  function name(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return null;
    var easter = easterSunday(Number(date.slice(0, 4)));
    if (date === addDays(easter, -2)) return 'Good Friday';
    if (date === addDays(easter, 1)) return 'Family Day';
    if (FIXED[date.slice(5)]) return FIXED[date.slice(5)];
    var yesterday = addDays(date, -1);
    if (weekday(date) === 1 && FIXED[yesterday.slice(5)]) return FIXED[yesterday.slice(5)] + ' (observed)';
    return null;
  }
  var api = { name: name, isHoliday: function (d) { return Boolean(name(d)); }, easterSunday: easterSunday };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VHHolidays = api;
})(typeof window !== 'undefined' ? window : this);
