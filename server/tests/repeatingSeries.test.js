process.env.TZ = 'America/Denver';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  listEventDates, buildNewEventFile, editEventFile, deleteFromEventFile,
} = require('../utils/calendarEventFile');
const { editAllDates, editLaterDates, deleteLaterDates } = require('../utils/repeatingSeries');

const WINDOW = [new Date('2027-01-01T00:00:00Z'), new Date('2027-12-31T00:00:00Z')];
const list = (icsText) => listEventDates(icsText, ...WINDOW);
const local = (date) => `${date.getMonth() + 1}/${date.getDate()} ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
const starts = (icsText) => list(icsText).map((event) => local(event.start));
const titles = (icsText) => list(icsText).map((event) => event.title);
const occurrenceOf = (icsText, index) => list(icsText)[index].raw.occurrence;

const timed = (title, day, start, end, extra = {}) => ({
  title, start: `2027-${day}T${start}`, end: `2027-${day}T${end}`, all_day: false, ...extra,
});
const newSeries = (extra = {}) => buildNewEventFile(
  timed('Soccer', '03-02', '09:00', '10:00', { repeat: 'weekly', repeat_until: '2027-03-30', ...extra }),
).icsText;
// Tuesdays March 2, 9, 16, 23 and 30. The clocks change on March 14.
const SOCCER = newSeries();
const withRule = (rule) => SOCCER.replace(/RRULE:.*/, `RRULE:${rule}`);
const withAlert = (icsText) => icsText.replace('END:VEVENT', 'BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT');

test('a new repeating event stays at the same local time when the clocks change', () => {
  assert.deepEqual(starts(SOCCER), ['3/2 9:00', '3/9 9:00', '3/16 9:00', '3/23 9:00', '3/30 9:00']);
  assert.match(SOCCER, /DTSTART;TZID=America\/Denver:20270302T090000/);
  assert.match(SOCCER, /BEGIN:VTIMEZONE/);
});

test('every choice in the editor repeats as named, and reads back the same', () => {
  const secondDates = { daily: '3/3 9:00', weekly: '3/9 9:00', biweekly: '3/16 9:00', monthly: '4/2 9:00', yearly: undefined };
  for (const [repeat, secondDate] of Object.entries(secondDates)) {
    const icsText = newSeries({ repeat, repeat_until: null });
    assert.equal(starts(icsText)[1], secondDate, repeat);
    assert.deepEqual([list(icsText)[0].raw.repeat, list(icsText)[0].raw.repeatUntil], [repeat, null]);
  }
});

test('rules written by Apple are recognized, and unusual ones are called custom', () => {
  const nameOf = (rule) => list(withRule(rule))[0].raw.repeat;
  assert.equal(nameOf('FREQ=WEEKLY;INTERVAL=1;BYDAY=TU;WKST=SU'), 'weekly');
  assert.equal(nameOf('FREQ=MONTHLY;BYMONTHDAY=2'), 'monthly');
  assert.equal(nameOf('FREQ=WEEKLY;BYDAY=TU,TH'), 'custom');
  assert.equal(nameOf('FREQ=MONTHLY;BYDAY=1TU'), 'custom');
  assert.equal(list(withRule('FREQ=WEEKLY;COUNT=3'))[0].raw.repeatUntil, '2027-03-16');
});

test('a single event can be made repeating', () => {
  const { icsText } = buildNewEventFile(timed('Class', '03-02', '09:00', '10:00'));
  assert.equal(list(icsText).length, 1);
  const repeating = editEventFile(icsText, null, timed('Class', '03-02', '09:00', '10:00', { repeat: 'weekly', repeat_until: '2027-03-16' }));
  assert.deepEqual(starts(repeating), ['3/2 9:00', '3/9 9:00', '3/16 9:00']);
});

test('all dates: a new title and time apply to every date, whichever one was opened', () => {
  const edited = editAllDates(SOCCER, occurrenceOf(SOCCER, 2), timed('Practice', '03-16', '11:00', '12:30'));
  assert.deepEqual(starts(edited), ['3/2 11:00', '3/9 11:00', '3/16 11:00', '3/23 11:00', '3/30 11:00']);
  assert.deepEqual(new Set(titles(edited)), new Set(['Practice']));
  assert.equal(local(list(edited)[0].end), '3/2 12:30');
});

test('all dates: moving to another day moves the whole series, also with an Apple weekday rule', () => {
  const appleRule = withRule('FREQ=WEEKLY;BYDAY=TU;COUNT=3');
  const edited = editAllDates(appleRule, occurrenceOf(appleRule, 1), timed('Soccer', '03-11', '09:00', '10:00'));
  assert.deepEqual(starts(edited), ['3/4 9:00', '3/11 9:00', '3/18 9:00']);
});

test('all dates: the last date only moves when the day changes, not the time', () => {
  const lastDateAfter = (day, start, end) => {
    const edited = editAllDates(SOCCER, occurrenceOf(SOCCER, 0), timed('Soccer', day, start, end));
    return [list(edited).length, list(edited)[0].raw.repeatUntil];
  };
  assert.deepEqual(lastDateAfter('03-02', '15:00', '16:00'), [5, '2027-03-30']);
  assert.deepEqual(lastDateAfter('03-02', '00:30', '01:00'), [5, '2027-03-30']);
  assert.deepEqual(lastDateAfter('03-04', '23:00', '23:30'), [5, '2027-04-01']);
  assert.deepEqual(lastDateAfter('03-01', '09:00', '10:00'), [5, '2027-03-29']);
});

test('all dates: deleted and individually changed dates move along', () => {
  const skipped = deleteFromEventFile(SOCCER, occurrenceOf(SOCCER, 1));
  const renamed = editEventFile(skipped, occurrenceOf(skipped, 1), timed('Final', '03-16', '09:00', '10:00'));
  const edited = editAllDates(renamed, occurrenceOf(renamed, 0), timed('Soccer', '03-02', '14:00', '15:00'));

  assert.deepEqual(starts(edited), ['3/2 14:00', '3/16 14:00', '3/23 14:00', '3/30 14:00']);
  assert.deepEqual(titles(edited), ['Soccer', 'Final', 'Soccer', 'Soccer']);
});

test('all dates: a date that was moved by hand stays where it was put', () => {
  const moved = editEventFile(SOCCER, occurrenceOf(SOCCER, 1), timed('Soccer', '03-10', '18:00', '19:00'));
  const edited = editAllDates(moved, occurrenceOf(moved, 0), timed('Soccer', '03-02', '14:00', '15:00'));
  assert.deepEqual(starts(edited), ['3/2 14:00', '3/10 18:00', '3/16 14:00', '3/23 14:00', '3/30 14:00']);
});

test('all dates: the repeat and last date can be changed, or repeating stopped', () => {
  const opened = occurrenceOf(SOCCER, 2);
  const change = (extra) => editAllDates(SOCCER, opened, timed('Soccer', '03-16', '09:00', '10:00', extra));

  assert.deepEqual(starts(change({ repeat: 'biweekly', repeat_until: '2027-04-13' })), ['3/2 9:00', '3/16 9:00', '3/30 9:00', '4/13 9:00']);
  assert.equal(starts(change({ repeat: 'weekly', repeat_until: '2027-03-16' })).length, 3);
  assert.equal(starts(change({ repeat: 'weekly', repeat_until: null })).length, 44, 'no last date repeats forever');
  assert.deepEqual(starts(change({ repeat: 'never' })), ['3/16 9:00'], 'keeps the date that was open');
});

test('this and later dates: the series is split, and both parts keep their alert', () => {
  const series = withAlert(SOCCER);
  const { earlierText, laterText, laterUid } = editLaterDates(series, occurrenceOf(series, 2), timed('Practice', '03-16', '11:00', '12:00'));

  assert.deepEqual(starts(earlierText), ['3/2 9:00', '3/9 9:00']);
  assert.deepEqual(starts(laterText), ['3/16 11:00', '3/23 11:00', '3/30 11:00']);
  assert.deepEqual(new Set(titles(laterText)), new Set(['Practice']));
  assert.ok(list(laterText)[0].uid.startsWith(laterUid));
  assert.ok(earlierText.includes('BEGIN:VALARM') && laterText.includes('BEGIN:VALARM'));
});

test('this and later dates: counts, deleted dates and changed dates end up in the right part', () => {
  const counted = withRule('FREQ=WEEKLY;COUNT=5');
  const skipped = deleteFromEventFile(counted, occurrenceOf(counted, 3));
  const renamed = editEventFile(skipped, occurrenceOf(skipped, 1), timed('Early one', '03-09', '09:00', '10:00'));
  const { earlierText, laterText } = editLaterDates(renamed, occurrenceOf(renamed, 2), timed('Later', '03-16', '09:00', '10:00'));

  assert.deepEqual(titles(earlierText), ['Soccer', 'Early one']);
  assert.deepEqual(starts(laterText), ['3/16 9:00', '3/30 9:00']);
});

test('this and later dates, from the first date, changes the series without splitting it', () => {
  const { earlierText, laterText } = editLaterDates(SOCCER, occurrenceOf(SOCCER, 0), timed('Practice', '03-02', '09:00', '10:00'));
  assert.equal(earlierText, null);
  assert.equal(list(laterText).length, 5);
});

test('deleting this and later dates keeps the earlier ones', () => {
  assert.deepEqual(starts(deleteLaterDates(SOCCER, occurrenceOf(SOCCER, 3))), ['3/2 9:00', '3/9 9:00', '3/16 9:00']);
  assert.equal(deleteLaterDates(SOCCER, occurrenceOf(SOCCER, 0)), null);
});

test('deleted later dates do not come back when the time is moved earlier', () => {
  const earlier = deleteLaterDates(SOCCER, occurrenceOf(SOCCER, 2));
  assert.equal(list(earlier)[0].raw.repeatUntil, '2027-03-09');
  const moved = editAllDates(earlier, occurrenceOf(earlier, 0), timed('Soccer', '03-02', '06:00', '07:00'));
  assert.deepEqual(starts(moved), ['3/2 6:00', '3/9 6:00']);

  // The same series, ended by another app one second before the next date.
  const endedByOtherApp = withRule('FREQ=WEEKLY;UNTIL=20270316T145959Z');
  const movedToo = editAllDates(endedByOtherApp, occurrenceOf(endedByOtherApp, 0), timed('Soccer', '03-02', '06:00', '07:00'));
  assert.deepEqual(starts(movedToo), ['3/2 6:00', '3/9 6:00']);
});

test('renaming a series from the night the clocks change does not move it', () => {
  const nightly = buildNewEventFile(timed('Backup', '03-13', '02:30', '02:45', { repeat: 'daily', repeat_until: '2027-03-16' })).icsText;
  const shown = list(nightly)[1];
  assert.notEqual(local(shown.start), '3/14 2:30', 'that time does not exist');

  const unchangedTimes = { start: shown.start.toISOString(), end: shown.end.toISOString() };
  const renamed = editAllDates(nightly, shown.raw.occurrence, { title: 'Nightly', all_day: false, ...unchangedTimes });
  assert.deepEqual(starts(renamed), starts(nightly));
});

test('all-day series can be created, moved, split and switched to timed', () => {
  const allDay = (start, end, extra = {}) => ({ title: 'Camp', start, end, all_day: true, ...extra });
  const { icsText } = buildNewEventFile(allDay('2027-03-02', '2027-03-02', { repeat: 'daily', repeat_until: '2027-03-05' }));
  assert.deepEqual(starts(icsText), ['3/2 0:00', '3/3 0:00', '3/4 0:00', '3/5 0:00']);

  const { earlierText, laterText } = editLaterDates(icsText, occurrenceOf(icsText, 2), allDay('2027-03-05', '2027-03-05'));
  assert.deepEqual([starts(earlierText), starts(laterText)], [['3/2 0:00', '3/3 0:00'], ['3/5 0:00', '3/6 0:00']]);

  const switched = editAllDates(icsText, occurrenceOf(icsText, 1), timed('Camp', '03-03', '08:00', '09:00'));
  assert.deepEqual(starts(switched), ['3/2 8:00', '3/3 8:00', '3/4 8:00', '3/5 8:00']);
});

test('a custom repeat is kept when only the title or time changes, but not moved to another day', () => {
  const custom = withRule('FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20270312T065959Z');
  const edited = editAllDates(custom, occurrenceOf(custom, 0), timed('Gym', '03-02', '10:00', '11:00', { repeat: 'custom', repeat_until: '2027-03-11' }));
  assert.deepEqual(starts(edited), ['3/2 10:00', '3/4 10:00', '3/9 10:00', '3/11 10:00']);
  assert.throws(() => editAllDates(custom, occurrenceOf(custom, 0), timed('Gym', '03-03', '09:00', '10:00')), { status: 422 });

  const weekly = editAllDates(custom, occurrenceOf(custom, 0), timed('Gym', '03-03', '09:00', '10:00', { repeat: 'weekly', repeat_until: '2027-03-17' }));
  assert.deepEqual(starts(weekly), ['3/3 9:00', '3/10 9:00', '3/17 9:00'], 'choosing a new pattern allows it');
});

test('impossible or unsafe changes are refused', () => {
  const details = timed('x', '03-02', '09:00', '10:00');
  assert.throws(() => newSeries({ repeat_until: '2027-03-01' }), { status: 400 });
  assert.throws(() => newSeries({ repeat: 'sometimes' }), { status: 400 });

  const withGuests = SOCCER.replace('END:VEVENT', 'ATTENDEE:mailto:guest@example.com\r\nEND:VEVENT');
  assert.throws(() => editAllDates(withGuests, occurrenceOf(withGuests, 0), details), { status: 403 });

  const { icsText } = buildNewEventFile(details);
  assert.throws(() => editAllDates(icsText, '2027-03-02T09:00:00', details), { status: 409 });
});
