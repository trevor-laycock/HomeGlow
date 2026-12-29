process.env.TZ = 'America/Denver';

const test = require('node:test');
const assert = require('node:assert/strict');
const editableAppleCalendar = require('../services/editableAppleCalendar');
const { startFakeCalDavServer } = require('./helpers/fakeCalDavServer');

const tomorrow = (hour) => {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(hour, 0, 0, 0);
  return date;
};
const utc = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
const details = (title, start = 9, end = 10) => ({ title, start: tomorrow(start).toISOString(), end: tomorrow(end).toISOString(), all_day: false });

const icsFile = (title, ...extraLines) => [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', 'BEGIN:VEVENT', 'UID:phone-event', 'DTSTAMP:20261101T000000Z',
  `SUMMARY:${title}`, `DTSTART:${utc(tomorrow(9))}`, `DTEND:${utc(tomorrow(10))}`, ...extraLines, 'END:VEVENT', 'END:VCALENDAR',
].join('\r\n');

// Starts a fresh calendar for one test, and stops it afterwards.
async function withCalendar(t) {
  const server = await startFakeCalDavServer();
  t.after(server.stop);
  const account = { calendarUrl: server.calendarUrl, appleId: 'me@icloud.com', appPassword: 'app-password' };
  const titles = async () => (await editableAppleCalendar.listEvents(account)).map((event) => event.title);
  return { server, account, titles };
}

test('creates, edits and deletes an event', async (t) => {
  const { server, account, titles } = await withCalendar(t);

  await editableAppleCalendar.createEvent(account, details('Dentist'));
  let [event] = await editableAppleCalendar.listEvents(account);
  assert.equal(event.title, 'Dentist');

  await editableAppleCalendar.updateEvent(account, event.raw, event.raw.version, details('Checkup', 11, 12));
  [event] = await editableAppleCalendar.listEvents(account);
  assert.equal(event.title, 'Checkup');
  assert.equal(event.start.getTime(), tomorrow(11).getTime());

  await editableAppleCalendar.deleteEvent(account, event.raw, event.raw.version);
  assert.deepEqual(await titles(), []);
  assert.equal(server.files.size, 0);
});

test('never overwrites or deletes a newer version made on a phone', async (t) => {
  const { server, account, titles } = await withCalendar(t);
  server.putFromPhone('event', icsFile('Original'));
  const [shown] = await editableAppleCalendar.listEvents(account);

  server.putFromPhone('event', icsFile('Changed on phone'));

  await assert.rejects(editableAppleCalendar.updateEvent(account, shown.raw, shown.raw.version, details('From the wall')), { status: 409 });
  await assert.rejects(editableAppleCalendar.deleteEvent(account, shown.raw, shown.raw.version), { status: 409 });
  await assert.rejects(editableAppleCalendar.updateEvent(account, shown.raw, undefined, details('No version')), { status: 409 });
  assert.deepEqual(await titles(), ['Changed on phone']);
});

test('deleting one date of a repeating event keeps the others', async (t) => {
  const { server, account } = await withCalendar(t);
  server.putFromPhone('event', icsFile('Soccer', 'RRULE:FREQ=WEEKLY;COUNT=3'));

  const dates = await editableAppleCalendar.listEvents(account);
  assert.equal(dates.length, 3);
  await editableAppleCalendar.deleteEvent(account, dates[1].raw, dates[1].raw.version);

  const left = await editableAppleCalendar.listEvents(account);
  assert.deepEqual(left.map((event) => event.uid), [dates[0].uid, dates[2].uid]);
});

test('changing this and later dates makes a second series', async (t) => {
  const { server, account, titles } = await withCalendar(t);
  server.putFromPhone('event', icsFile('Soccer', 'RRULE:FREQ=DAILY;COUNT=4'));
  const dates = await editableAppleCalendar.listEvents(account);

  const changes = { ...details('Practice'), start: dates[2].start.toISOString(), end: dates[2].end.toISOString(), scope: 'later' };
  await editableAppleCalendar.updateEvent(account, dates[2].raw, dates[2].raw.version, changes);

  assert.deepEqual((await titles()).sort(), ['Practice', 'Practice', 'Soccer', 'Soccer']);
  assert.equal(server.files.size, 2);
});

test('a refused split leaves nothing behind', async (t) => {
  const { server, account, titles } = await withCalendar(t);
  server.putFromPhone('event', icsFile('Soccer', 'RRULE:FREQ=DAILY;COUNT=4'));
  const dates = await editableAppleCalendar.listEvents(account);
  server.putFromPhone('event', icsFile('Phone', 'RRULE:FREQ=DAILY;COUNT=4'));

  const changes = { ...details('Practice'), start: dates[2].start.toISOString(), end: dates[2].end.toISOString(), scope: 'later' };
  await assert.rejects(editableAppleCalendar.updateEvent(account, dates[2].raw, dates[2].raw.version, changes), { status: 409 });
  assert.deepEqual(await titles(), ['Phone', 'Phone', 'Phone', 'Phone']);
});

test('a connection that drops during a split never loses dates', async (t) => {
  const { server, account, titles } = await withCalendar(t);
  t.mock.method(console, 'warn', () => {});
  server.putFromPhone('event', icsFile('Soccer', 'RRULE:FREQ=DAILY;COUNT=4'));
  const dates = await editableAppleCalendar.listEvents(account);

  server.dropNextUpdate();
  const changes = { ...details('Practice'), start: dates[2].start.toISOString(), end: dates[2].end.toISOString(), scope: 'later' };
  await assert.rejects(editableAppleCalendar.updateEvent(account, dates[2].raw, dates[2].raw.version, changes), { status: 503 });

  assert.deepEqual((await titles()).sort(), ['Practice', 'Practice', 'Soccer', 'Soccer']);
});

test('deleting later dates or all dates', async (t) => {
  const { server, account, titles } = await withCalendar(t);
  server.putFromPhone('event', icsFile('Soccer', 'RRULE:FREQ=DAILY;COUNT=4'));

  let dates = await editableAppleCalendar.listEvents(account);
  await assert.rejects(editableAppleCalendar.deleteEvent(account, dates[1].raw, dates[1].raw.version, 'everything'), { status: 400 });
  await editableAppleCalendar.deleteEvent(account, dates[2].raw, dates[2].raw.version, 'later');
  assert.equal((await titles()).length, 2);

  dates = await editableAppleCalendar.listEvents(account);
  await editableAppleCalendar.deleteEvent(account, dates[1].raw, dates[1].raw.version, 'all');
  assert.equal(server.files.size, 0);
});

test('one unreadable event does not hide the rest', async (t) => {
  const { server, titles } = await withCalendar(t);
  t.mock.method(console, 'warn', () => {});
  server.putFromPhone('broken', 'BEGIN:VCALENDAR\nnot a calendar');
  server.putFromPhone('event', icsFile('Dentist'));
  assert.deepEqual(await titles(), ['Dentist']);
});

test('an empty calendar is fine, but a subscribed one is refused', async (t) => {
  const { server, account, titles } = await withCalendar(t);
  assert.deepEqual(await titles(), []);
  server.makeSubscribed();
  await assert.rejects(titles(), /only subscribe/);
});

test('a wrong password gives a clear message', async (t) => {
  const { account } = await withCalendar(t);
  await assert.rejects(
    editableAppleCalendar.listEvents({ ...account, appPassword: 'wrong' }),
    /did not accept the Apple ID or app-specific password/,
  );
});
