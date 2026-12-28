process.env.TZ = 'America/Denver';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  listEventDates, buildNewEventFile, editEventFile, deleteFromEventFile,
} = require('../utils/calendarEventFile');

const DENVER = `BEGIN:VTIMEZONE
TZID:America/Denver
BEGIN:STANDARD
DTSTART:20071104T020000
RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU
TZOFFSETFROM:-0600
TZOFFSETTO:-0700
TZNAME:MST
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:20070311T020000
RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU
TZOFFSETFROM:-0700
TZOFFSETTO:-0600
TZNAME:MDT
END:DAYLIGHT
END:VTIMEZONE`;

const file = (...events) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', DENVER, ...events, 'END:VCALENDAR'].join('\n');

const vevent = (...lines) => ['BEGIN:VEVENT', 'UID:event-1', 'DTSTAMP:20261101T000000Z', ...lines, 'END:VEVENT'].join('\n');

const ALERT = ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER:-PT15M', 'END:VALARM'].join('\n');

// Every Tuesday at 9:00 for five weeks, from March 2 2027. The clocks change
// on March 14, in the middle of it.
const WEEKLY = file(vevent(
  'SUMMARY:Soccer',
  'DTSTART;TZID=America/Denver:20270302T090000',
  'DTEND;TZID=America/Denver:20270302T100000',
  'RRULE:FREQ=WEEKLY;COUNT=5',
  'X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC',
  ALERT,
));

const SINGLE = file(vevent(
  'SUMMARY:Dentist',
  'LOCATION:Main Street',
  'DTSTART;TZID=America/Denver:20270302T090000',
  'DTEND;TZID=America/Denver:20270302T100000',
  ALERT,
));

const WINDOW = [new Date('2027-01-01T00:00:00Z'), new Date('2027-12-31T00:00:00Z')];
const list = (icsText) => listEventDates(icsText, ...WINDOW);
const local = (date) => `${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
const summary = (icsText) => list(icsText).map((event) => `${event.title} ${local(event.start)}`);
const occurrenceOf = (icsText, index) => list(icsText)[index].raw.occurrence;

const timed = (title, start, end) => ({ title, start, end, all_day: false });

test('lists every date of a repeating event, at the same local time after the clocks change', () => {
  assert.deepEqual(summary(WEEKLY), [
    'Soccer 3/2 9:00', 'Soccer 3/9 9:00', 'Soccer 3/16 9:00', 'Soccer 3/23 9:00', 'Soccer 3/30 9:00',
  ]);
  assert.equal(new Set(list(WEEKLY).map((event) => event.uid)).size, 5, 'each date has its own id');
});

test('an event that repeats forever only lists dates in the window', () => {
  const forever = WEEKLY.replace(';COUNT=5', '');
  assert.equal(list(forever).length, 44);
});

test('editing one date leaves the other dates alone, and keeps its alert', () => {
  const edited = editEventFile(WEEKLY, occurrenceOf(WEEKLY, 2), timed('Late soccer', '2027-03-16T11:00', '2027-03-16T12:00'));

  assert.deepEqual(summary(edited), [
    'Soccer 3/2 9:00', 'Soccer 3/9 9:00', 'Late soccer 3/16 11:00', 'Soccer 3/23 9:00', 'Soccer 3/30 9:00',
  ]);
  assert.equal(edited.match(/BEGIN:VALARM/g).length, 2);
  assert.match(edited, /RECURRENCE-ID;TZID=America\/Denver:20270316T090000/);
});

test('editing the same date twice replaces the first edit', () => {
  const once = editEventFile(WEEKLY, occurrenceOf(WEEKLY, 1), timed('First', '2027-03-09T11:00', '2027-03-09T12:00'));
  const twice = editEventFile(once, occurrenceOf(once, 1), timed('Second', '2027-03-09T13:00', '2027-03-09T14:00'));

  assert.equal(list(twice).length, 5);
  assert.equal(list(twice)[1].title, 'Second');
  assert.equal(twice.match(/BEGIN:VEVENT/g).length, 2);
});

test('deleting one date keeps the rest, also after that date was edited', () => {
  assert.equal(summary(deleteFromEventFile(WEEKLY, occurrenceOf(WEEKLY, 1))).length, 4);

  const edited = editEventFile(WEEKLY, occurrenceOf(WEEKLY, 1), timed('Late', '2027-03-09T11:00', '2027-03-09T12:00'));
  assert.deepEqual(summary(deleteFromEventFile(edited, occurrenceOf(edited, 1))), [
    'Soccer 3/2 9:00', 'Soccer 3/16 9:00', 'Soccer 3/23 9:00', 'Soccer 3/30 9:00',
  ]);
});

test('deleting the last remaining date deletes the whole file', () => {
  const oneDate = WEEKLY.replace('COUNT=5', 'COUNT=1');
  assert.equal(deleteFromEventFile(oneDate, occurrenceOf(oneDate, 0)), null);
});

test('editing a single event keeps its time zone, alert and everything not shown in the editor', () => {
  const withExtras = SINGLE.replace('LOCATION:', 'X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC\nURL:https://example.com/\nLOCATION:');
  const edited = editEventFile(withExtras, null, timed('Checkup', '2027-03-02T14:00', '2027-03-02T15:00'));

  assert.deepEqual(summary(edited), ['Checkup 3/2 14:00']);
  for (const kept of ['DTSTART;TZID=America/Denver:20270302T140000', 'BEGIN:VALARM', 'X-APPLE-TRAVEL-ADVISORY-BEHAVIOR:AUTOMATIC', 'URL:https://example.com/']) {
    assert.ok(edited.includes(kept), kept);
  }
  assert.ok(!edited.includes('LOCATION'), 'a cleared field is removed');
});

test('an event stored with a duration can be edited', () => {
  const withDuration = SINGLE.replace('DTEND;TZID=America/Denver:20270302T100000', 'DURATION:PT1H');
  const edited = editEventFile(withDuration, null, timed('Dentist', '2027-03-02T09:00', '2027-03-02T11:00'));
  assert.equal(local(list(edited)[0].end), '3/2 11:00');
  assert.ok(!edited.includes('DURATION'));
});

test('all-day events use the first and last day, and can be switched to timed and back', () => {
  const allDay = editEventFile(SINGLE, null, { title: 'Trip', start: '2027-03-02', end: '2027-03-04', all_day: true });
  assert.match(allDay, /DTSTART;VALUE=DATE:20270302/);
  assert.match(allDay, /DTEND;VALUE=DATE:20270305/, 'the file ends on the day after');
  assert.deepEqual([local(list(allDay)[0].start), local(list(allDay)[0].end)], ['3/2 0:00', '3/4 0:00']);

  const timedAgain = editEventFile(allDay, null, timed('Trip', '2027-03-02T09:00', '2027-03-02T10:00'));
  assert.deepEqual(summary(timedAgain), ['Trip 3/2 9:00']);
});

test('one date of a repeating all-day event can be deleted', () => {
  const daily = file(vevent('SUMMARY:Camp', 'DTSTART;VALUE=DATE:20270302', 'DTEND;VALUE=DATE:20270303', 'RRULE:FREQ=DAILY;COUNT=3'));
  assert.deepEqual(summary(deleteFromEventFile(daily, occurrenceOf(daily, 1))), ['Camp 3/2 0:00', 'Camp 3/4 0:00']);
});

test('a new event reads back as it was entered', () => {
  const { icsText } = buildNewEventFile({
    title: 'Dinner, with friends; 7pm', location: 'Home', description: 'Bring\ndessert', start: '2027-07-01T19:00', end: '2027-07-01T21:00', all_day: false,
  });
  const [event] = list(icsText);
  assert.equal(event.title, 'Dinner, with friends; 7pm');
  assert.equal(event.description, 'Bring\ndessert');
  assert.equal(local(event.start), '7/1 19:00');
});

test('a changed date written in UTC still replaces its original date', () => {
  const changed = vevent('SUMMARY:Moved', 'RECURRENCE-ID:20270309T160000Z', 'DTSTART:20270309T180000Z', 'DTEND:20270309T190000Z');
  const mixed = WEEKLY.replace('END:VCALENDAR', `${changed}\nEND:VCALENDAR`);
  assert.equal(list(mixed).length, 5);
  assert.equal(list(mixed)[1].title, 'Moved');
});

test('invitations to single dates: deleting one keeps the others', () => {
  const invitation = (day) => vevent(`SUMMARY:Invite ${day}`, `RECURRENCE-ID:202703${day}T160000Z`, `DTSTART:202703${day}T160000Z`, `DTEND:202703${day}T170000Z`);
  const invitations = file(invitation('02'), invitation('09'));
  assert.deepEqual(summary(deleteFromEventFile(invitations, occurrenceOf(invitations, 0))), ['Invite 09 3/9 9:00']);
});

test('anything unclear is refused instead of guessed', () => {
  const details = timed('x', '2027-03-02T09:00', '2027-03-02T10:00');

  assert.throws(() => deleteFromEventFile(WEEKLY, null), { status: 409 }, 'a whole series without naming a date');
  assert.throws(() => editEventFile(WEEKLY, null, details), { status: 409 });
  assert.throws(() => deleteFromEventFile(WEEKLY, '2027-03-03T09:00:00'), { status: 409 }, 'a date not in the series');

  const withGuests = SINGLE.replace('LOCATION:', 'ATTENDEE:mailto:guest@example.com\nLOCATION:');
  assert.throws(() => editEventFile(withGuests, null, details), { status: 403 });
  assert.throws(() => deleteFromEventFile(withGuests, null), { status: 403 });

  const unknownZone = WEEKLY.replace(DENVER, '').replaceAll('America/Denver', 'Custom Zone');
  assert.throws(() => deleteFromEventFile(unknownZone, occurrenceOf(unknownZone, 1)), { status: 422 });
});

test('impossible times are refused', () => {
  assert.throws(() => buildNewEventFile(timed('x', '2027-03-02T10:00', '2027-03-02T09:00')), { status: 400 });
  assert.throws(() => buildNewEventFile(timed('x', '', '')), { status: 400 });
  assert.throws(() => buildNewEventFile({ title: 'x', start: '2027-03-02', end: '2027-03-01', all_day: true }), { status: 400 });
});
