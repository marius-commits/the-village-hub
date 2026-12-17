// Holiday dates for the public booking forms, as YYYY-MM-DD (South African calendar).
//
// From 19 December 2026 to 3 January 2027 desks and private offices stay open
// for self-service (book online, open the door with the Village app). Only
// boardrooms and the Saturday open-floor event room are closed.
//
// Spacebring stores closed days as recurring MM-DD. 19-31 December and
// 1-3 January will recur each year on those rooms until someone takes
// them off.
//
// South African public holidays close the desks and the boardrooms (online
// booking) like a weekend. The list is computed in assets/vh-holidays.js,
// which the booking pages load too, so both sides agree.

const Holidays = require('../../assets/vh-holidays.js');

const BOARDROOM_RANGES = [
  { from: '2026-12-19', to: '2027-01-03' },
];

const LIMITED_SERVICE = { from: '2026-12-19', to: '2027-01-03' };
const VILLAGE_APP = 'https://members.villagehub.co.za';

function inRange(dateStr, range) {
  return typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)
    && dateStr >= range.from && dateStr <= range.to;
}

function holidayName(dateStr) {
  return Holidays.name(dateStr);
}

function isDeskClosedDate(dateStr) {
  return Boolean(holidayName(dateStr));
}

function inBoardroomClosure(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  return BOARDROOM_RANGES.some(r => dateStr >= r.from && dateStr <= r.to);
}

function isBoardroomClosedDate(dateStr) {
  return inBoardroomClosure(dateStr) || Boolean(holidayName(dateStr));
}

// Kept for older call sites; means "this date cannot be booked on this form"
// only when the caller is a boardroom. Prefer the specific helpers.
function isClosedDate(dateStr) {
  return isBoardroomClosedDate(dateStr);
}

function closedMessage(dateStr) {
  if (dateStr && !inBoardroomClosure(dateStr) && holidayName(dateStr)) {
    return 'That day is a public holiday (' + holidayName(dateStr) + ') and the boardrooms are closed. Please choose another date, or WhatsApp us on 063 260 3513.';
  }
  return 'Boardrooms are closed from 19 December to 3 January. Desks stay open for self-service access. Please choose another date, or WhatsApp us on 063 260 3513.';
}

function deskClosedMessage(dateStr) {
  return 'That day is a public holiday (' + (holidayName(dateStr) || 'public holiday') + ') and the coworking floor is closed. Please choose another day, or WhatsApp us on 063 260 3513.';
}

function isLimitedServiceDate(dateStr) {
  return inRange(dateStr, LIMITED_SERVICE);
}

function limitedServiceDoorNote() {
  return 'From 19 December to 3 January the floor is self-service. Download the Village app at ' + VILLAGE_APP + ' so you can open the door once your booking is confirmed.';
}

function weekendDoorNote() {
  return 'Weekends are self-service: there is no front desk. Download the Village app at ' + VILLAGE_APP + ' so you can open the door once your booking is confirmed.';
}

module.exports = {
  weekendDoorNote,
  BOARDROOM_RANGES, LIMITED_SERVICE, VILLAGE_APP,
  holidayName, inBoardroomClosure, isDeskClosedDate, isBoardroomClosedDate, isClosedDate, closedMessage, deskClosedMessage,
  isLimitedServiceDate, limitedServiceDoorNote,
};
