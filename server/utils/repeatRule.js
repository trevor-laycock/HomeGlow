// How often an event repeats, in the words the event editor uses.
//
// Calendar files store this as a rule such as "FREQ=WEEKLY;INTERVAL=2". The
// editor offers a short list of common choices. Anything else, such as "every
// second Tuesday", is called "custom": it is shown and kept, but can't be
// created in HomeGlow.

const ICAL = require('ical.js');
const { tzlib_get_ical_block: getTimeZoneDefinition } = require('timezones-ical-library');
const CalendarEditError = require('./calendarEditError');

const RULES = {
  daily: { freq: 'DAILY', interval: 1 },
  weekly: { freq: 'WEEKLY', interval: 1 },
  biweekly: { freq: 'WEEKLY', interval: 2 },
  monthly: { freq: 'MONTHLY', interval: 1 },
  yearly: { freq: 'YEARLY', interval: 1 },
};

const WEEKDAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

const getRule = (event) => event.component.getFirstPropertyValue('rrule');

// Describes an event's repeat rule as { repeat, until }. `until` is the last
// day as 'YYYY-MM-DD', or null when it repeats forever.
function describeRepeat(event) {
  if (!event.isRecurring()) return { repeat: 'never', until: null };
  const lastDate = getLastDate(event);
  return {
    repeat: nameOfRule(event, getRule(event)),
    until: lastDate ? toDayText(lastDate) : null,
  };
}

function nameOfRule(event, rule) {
  const hasExtraDates = event.component.hasProperty('rdate');
  const hasOneRule = event.component.getAllProperties('rrule').length === 1;
  if (hasExtraDates || !hasOneRule || !onlyRestatesStartDay(event, rule)) return 'custom';

  const name = Object.keys(RULES).find((key) => (
    RULES[key].freq === rule.freq && RULES[key].interval === rule.interval
  ));
  return name || 'custom';
}

// Apple often adds the start day to the rule: "weekly, on Tuesday" for an event
// that starts on a Tuesday. That is still simply "weekly".
function onlyRestatesStartDay(event, rule) {
  const { startDate } = event;
  const startDay = {
    BYDAY: rule.freq === 'WEEKLY' ? WEEKDAYS[startDate.dayOfWeek() - 1] : null,
    BYMONTHDAY: startDate.day,
    BYMONTH: rule.freq === 'YEARLY' ? startDate.month : null,
  };
  return Object.entries(rule.parts).every(([part, values]) => (
    values.length === 1 && values[0] === startDay[part]
  ));
}

// The last date the rule produces, or null when it repeats forever. The end
// stored in the rule can be later, or cut off in the middle of a day, so the
// dates themselves are what counts.
function getLastDate(event) {
  const rule = getRule(event);
  if (!rule || (!rule.until && !rule.count)) return null;

  let lastDate = event.startDate;
  const dates = rule.iterator(event.startDate);
  for (let date = dates.next(); date; date = dates.next()) lastDate = date.clone();
  return lastDate;
}

// 'YYYY-MM-DD' in the household's time zone.
function toDayText(time) {
  const date = time.toJSDate();
  const twoDigits = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

// Sets how often an event repeats, and optionally its last day.
function setRepeat(event, repeat, until) {
  if (repeat === 'never') {
    event.component.removeAllProperties('rrule');
    return;
  }

  const rule = repeat === 'custom' ? getRule(event) : RULES[repeat] && ICAL.Recur.fromData({ ...RULES[repeat] });
  if (!rule) throw new CalendarEditError(400, 'Choose how often the event repeats.');

  event.component.updatePropertyWithValue('rrule', rule);
  setLastDay(event, until);
}

// Sets the last day ('YYYY-MM-DD') of a repeating event. Without one, it
// repeats forever.
function setLastDay(event, until) {
  const rule = getRule(event);
  rule.count = null;
  rule.until = until ? endOfDay(until, event.startDate.isDate) : null;
  if (rule.until && rule.until.compare(event.startDate) < 0) {
    throw new CalendarEditError(400, 'The last date must be on or after the first date.');
  }
  event.component.updatePropertyWithValue('rrule', rule);
}

// The calendar format wants a plain day for all-day events, and an exact time
// in UTC for all others.
function endOfDay(dayText, isAllDay) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayText);
  if (!match) throw new CalendarEditError(400, 'The last date is not a valid date.');
  if (isAllDay) return ICAL.Time.fromDateString(dayText);

  const [year, month, day] = match.slice(1).map(Number);
  return ICAL.Time.fromJSDate(new Date(year, month - 1, day, 23, 59, 59), true);
}

// The household's time zone, described inside the calendar file. A repeating
// event needs this to stay at 9:00 when the clocks change; UTC would not.
function addHouseholdTimeZone(calendar) {
  const name = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [definition] = getTimeZoneDefinition(name) || [];
  if (!definition) return ICAL.Timezone.utcTimezone;

  const component = new ICAL.Component(ICAL.parse(definition));
  calendar.addSubcomponent(component);
  return new ICAL.Timezone(component);
}

module.exports = {
  describeRepeat, setRepeat, setLastDay, getRule, getLastDate, toDayText, addHouseholdTimeZone,
};
