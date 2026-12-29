// Reads and edits a single calendar "event file".
//
// iCloud keeps every event in its own small .ics file. A repeating event is
// still one file, which holds:
//   - the main event, with its repeat rule ("every Tuesday")
//   - skipped dates (EXDATE), for dates that were deleted
//   - a separate copy for each date that was changed on its own
//
// Nothing in here talks to the network. Every function takes the file's text
// and returns either plain event objects or the new text to save.
//
// Changes to several dates of a repeating event are in repeatingSeries.js.

const crypto = require('crypto');
const ICAL = require('ical.js');
const CalendarEditError = require('./calendarEditError');
const { describeRepeat, setRepeat, addHouseholdTimeZone } = require('./repeatRule');

// Stops a broken repeat rule from looping forever. High enough for an event
// that has repeated every day for more than 50 years.
const MAX_DATES_TO_CHECK = 20000;

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

// Splits a file into its main event and the dates that were changed on their
// own. `mainEvent` is null when someone was invited to single dates only.
function openEventFile(icsText) {
  const calendar = new ICAL.Component(ICAL.parse(icsText));
  const allEvents = calendar.getAllSubcomponents('vevent').map((component) => new ICAL.Event(component));

  const mainEvent = allEvents.find((event) => !event.isRecurrenceException()) || null;
  const changedDates = allEvents.filter((event) => event.isRecurrenceException());

  if (mainEvent) {
    for (const changedDate of changedDates) {
      matchMainEventTimeZone(changedDate, mainEvent);
      mainEvent.relateException(changedDate);
    }
  }

  return { calendar, mainEvent, changedDates };
}

// ical.js pairs a changed date with its series by comparing times as text, so
// both have to be written in the same time zone.
function matchMainEventTimeZone(changedDate, mainEvent) {
  const seriesZone = mainEvent.startDate.zone;
  const originalTime = changedDate.recurrenceId;
  if (originalTime.isDate || originalTime.zone.tzid === seriesZone.tzid) return;
  changedDate.recurrenceId = originalTime.convertToZone(seriesZone);
}

// Lists every date of the file's event between two times, as HomeGlow events.
function listEventDates(icsText, windowStart, windowEnd) {
  const file = openEventFile(icsText);
  const repeat = file.mainEvent ? describeRepeat(file.mainEvent) : { repeat: null, until: null };

  return findEventDates(file, windowStart, windowEnd).map((event) => {
    event.raw.repeat = repeat.repeat;
    event.raw.repeatUntil = repeat.until;
    return event;
  });
}

function findEventDates({ mainEvent, changedDates }, windowStart, windowEnd) {
  if (!mainEvent) {
    return changedDates
      .filter((event) => isInWindow(event, windowStart, windowEnd))
      .map((event) => toHomeGlowEvent(event, event.startDate, event.endDate, event.recurrenceId));
  }

  if (!mainEvent.isRecurring()) {
    return isInWindow(mainEvent, windowStart, windowEnd)
      ? [toHomeGlowEvent(mainEvent, mainEvent.startDate, mainEvent.endDate, null)]
      : [];
  }

  const dates = [];
  for (const occurrence of eachOccurrence(mainEvent)) {
    if (occurrence.recurrenceId.toJSDate() > windowEnd) break;
    if (!isInWindow(occurrence, windowStart, windowEnd)) continue;
    dates.push(toHomeGlowEvent(
      occurrence.item, occurrence.startDate, occurrence.endDate, occurrence.recurrenceId,
    ));
  }
  return dates;
}

// Walks through a repeating event one date at a time, skipping deleted dates.
// Each result has: recurrenceId (the original date), startDate, endDate, and
// item (the main event, or the separate copy if that date was changed).
function* eachOccurrence(mainEvent) {
  const dates = mainEvent.iterator();
  for (let checked = 0; checked < MAX_DATES_TO_CHECK; checked++) {
    const date = dates.next();
    if (!date) return;
    yield mainEvent.getOccurrenceDetails(date);
  }
}

function isInWindow({ startDate, endDate }, windowStart, windowEnd) {
  return endDate.toJSDate() >= windowStart && startDate.toJSDate() <= windowEnd;
}

function toHomeGlowEvent(event, startDate, endDate, recurrenceId) {
  const allDay = startDate.isDate;
  // `occurrence` names one date of a repeating event, and is null otherwise.
  const occurrence = recurrenceId ? recurrenceId.toString() : null;

  return {
    // All dates of a repeating event share a uid, so the date is added to
    // give each one its own id.
    uid: occurrence ? `${event.uid}_${occurrence}` : event.uid,
    title: event.summary || 'Untitled Event',
    start: startDate.toJSDate(),
    end: allDay ? lastDayOf(startDate, endDate) : endDate.toJSDate(),
    description: event.description || null,
    location: event.location || null,
    all_day: allDay,
    raw: {
      occurrence,
      hasGuests: event.component.hasProperty('attendee'),
    },
  };
}

// Calendar files end an all-day event on the day after it, HomeGlow on its
// last day.
function lastDayOf(startDate, endDate) {
  const lastDay = endDate.clone();
  lastDay.adjust(-1, 0, 0, 0);
  return lastDay.compare(startDate) < 0 ? startDate.toJSDate() : lastDay.toJSDate();
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

// Builds the file for a brand new event.
function buildNewEventFile(details) {
  const calendar = new ICAL.Component('vcalendar');
  calendar.updatePropertyWithValue('version', '2.0');
  calendar.updatePropertyWithValue('prodid', '-//HomeGlow//Calendar//EN');

  const event = new ICAL.Event(new ICAL.Component('vevent'));
  calendar.addSubcomponent(event.component);
  event.uid = crypto.randomUUID().toUpperCase();
  applyDetails(event, details);

  return { uid: event.uid, icsText: calendar.toString() };
}

// Changes an event. For a repeating event, only the given date changes.
function editEventFile(icsText, occurrence, details) {
  const file = openEventFile(icsText);

  if (occurrence) {
    const event = findOrCreateChangedDate(file, occurrence);
    refuseIfItHasGuests(event);
    // One date can't repeat by itself.
    applyDetails(event, { ...details, repeat: undefined });
  } else {
    const event = requireSingleEvent(file);
    refuseIfItHasGuests(event);
    applyDetails(event, details);
  }

  return file.calendar.toString();
}

// Deletes an event. For a repeating event, only the given date is deleted.
// Returns the new file text, or null when nothing is left and the whole file
// should be deleted.
function deleteFromEventFile(icsText, occurrence) {
  const file = openEventFile(icsText);

  if (!occurrence) {
    refuseIfItHasGuests(requireSingleEvent(file));
    return null;
  }

  const { calendar, mainEvent, changedDates } = file;
  const found = findOccurrence(file, occurrence);
  refuseIfItHasGuests(found.item);

  const changedDate = changedDates.find((event) => event.recurrenceId.toString() === occurrence);
  if (changedDate) calendar.removeSubcomponent(changedDate.component);

  if (!mainEvent) return changedDates.length > 1 ? calendar.toString() : null;

  addSkippedDate(mainEvent, found.recurrenceId);
  const newText = calendar.toString();
  return hasAnyDatesLeft(newText) ? newText : null;
}

function requireSingleEvent({ mainEvent }) {
  if (!mainEvent || mainEvent.isRecurring()) {
    // Guessing here could change or delete a whole series by mistake.
    throw new CalendarEditError(409, 'This event now repeats. Refresh the calendar and try again.');
  }
  return mainEvent;
}

function refuseIfItHasGuests(event) {
  if (event.component.hasProperty('attendee')) {
    throw new CalendarEditError(403, 'This event has guests. Change it in Apple Calendar, so they are told about it properly.');
  }
}

// Finds one date of a repeating event, or stops if it is no longer there.
function findOccurrence({ mainEvent, changedDates }, occurrence) {
  if (!mainEvent) {
    const event = changedDates.find((candidate) => candidate.recurrenceId.toString() === occurrence);
    if (event) return { item: event, recurrenceId: event.recurrenceId };
  } else if (mainEvent.isRecurring()) {
    for (const candidate of eachOccurrence(mainEvent)) {
      if (candidate.recurrenceId.toString() === occurrence) return candidate;
    }
  }
  throw new CalendarEditError(409, 'That date is no longer in the repeating event. Refresh the calendar and try again.');
}

// A date that is changed on its own is stored as a copy of the main event.
// Copying keeps its alerts, link and notes.
function findOrCreateChangedDate(file, occurrence) {
  const found = findOccurrence(file, occurrence);
  if (found.item.isRecurrenceException()) return found.item;

  requireKnownTimeZone(file.mainEvent);
  const copy = new ICAL.Event(new ICAL.Component(structuredClone(file.mainEvent.component.toJSON())));
  for (const repeatProperty of ['rrule', 'rdate', 'exdate', 'exrule']) {
    copy.component.removeAllProperties(repeatProperty);
  }
  file.calendar.addSubcomponent(copy.component);

  copy.recurrenceId = found.recurrenceId;
  copy.startDate = found.startDate;
  copy.endDate = found.endDate;
  return copy;
}

function addSkippedDate(mainEvent, date) {
  requireKnownTimeZone(mainEvent);
  const skippedDate = new ICAL.Property('exdate');
  skippedDate.setValue(date);

  const timeZoneName = mainEvent.component.getFirstProperty('dtstart').getParameter('tzid');
  if (timeZoneName) skippedDate.setParameter('tzid', timeZoneName);

  mainEvent.component.addProperty(skippedDate);
}

function hasAnyDatesLeft(icsText) {
  const { mainEvent } = openEventFile(icsText);
  return !eachOccurrence(mainEvent).next().done;
}

// An event can name a time zone without the file describing it. Writing a date
// back would then lose the zone, and land on the wrong time.
function requireKnownTimeZone(event) {
  const timeZoneName = event.component.getFirstProperty('dtstart').getParameter('tzid');
  if (timeZoneName && event.startDate.zone.tzid !== timeZoneName) {
    throw new CalendarEditError(422, `HomeGlow does not know this event's time zone (${timeZoneName}). Change it in Apple Calendar.`);
  }
}

// Writes the values from HomeGlow's event editor onto an event. Everything
// the editor doesn't show, such as alerts, is left as it was.
function applyDetails(event, details) {
  const startsRepeating = Boolean(details.repeat) && details.repeat !== 'never';

  const { start, end } = readNewTimes(event, details, startsRepeating);
  event.startDate = start;
  event.endDate = end;
  if (startsRepeating) setRepeat(event, details.repeat, details.repeat_until);

  applyTexts(event, details);
}

function applyTexts(event, details) {
  setText(event, 'summary', details.title);
  setText(event, 'location', details.location);
  setText(event, 'description', details.description);

  event.component.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  event.sequence = (event.sequence || 0) + 1;
}

function setText(event, property, value) {
  if (value) event.component.updatePropertyWithValue(property, value);
  else event.component.removeAllProperties(property);
}

// The editor's start and end, in the time zone the event should be saved in.
function readNewTimes(event, details, startsRepeating = false) {
  const { start, end } = readEditorTimes(details);
  if (details.all_day) return { start, end };

  const zone = chooseTimeZone(event, startsRepeating);
  return { start: toZone(start, zone), end: toZone(end, zone) };
}

// An event stays in the time zone it already uses. Events without one are
// saved in UTC, which every device shows in its own local time. Repeating
// events use the household's zone, so they don't shift when the clocks change.
function chooseTimeZone(event, startsRepeating) {
  const oldStart = event.component.hasProperty('dtstart') ? event.startDate : null;
  const oldZone = oldStart && !oldStart.isDate ? oldStart.zone : ICAL.Timezone.utcTimezone;

  const isNewTimedSeries = startsRepeating || (event.isRecurring() && oldStart.isDate);
  const hasOwnZone = oldZone !== ICAL.Timezone.utcTimezone;
  return isNewTimedSeries && !hasOwnZone
    ? addHouseholdTimeZone(event.component.parent)
    : oldZone;
}

// A "floating" time has no zone at all: 9:00 is 9:00 wherever you are.
function toZone(date, zone) {
  if (zone === ICAL.Timezone.localTimezone) return ICAL.Time.fromJSDate(date, false);
  return ICAL.Time.fromJSDate(date, true).convertToZone(zone);
}

// Turns the editor's text values into dates, and checks that they make sense.
// Timed: '2026-12-28T09:00', in the household's time zone.
// All-day: '2026-12-28', where the end is the last day of the event.
function readEditorTimes({ start, end, all_day: allDay }) {
  if (allDay) {
    const firstDay = readDay(start);
    const dayAfter = readDay(end || start);
    if (dayAfter.compare(firstDay) < 0) throw new CalendarEditError(400, 'The end must be after the start.');
    dayAfter.adjust(1, 0, 0, 0);
    return { start: firstDay, end: dayAfter };
  }

  const startDate = new Date(start);
  const endDate = new Date(end);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw new CalendarEditError(400, 'A valid start and end are required.');
  }
  if (endDate < startDate) throw new CalendarEditError(400, 'The end must be after the start.');
  return { start: startDate, end: endDate };
}

function readDay(value) {
  const day = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new CalendarEditError(400, 'A valid start and end are required.');
  return ICAL.Time.fromDateString(day);
}

module.exports = {
  listEventDates,
  buildNewEventFile,
  editEventFile,
  deleteFromEventFile,
  // Shared with repeatingSeries.js.
  openEventFile,
  findOccurrence,
  hasAnyDatesLeft,
  addSkippedDate,
  applyDetails,
  applyTexts,
  readNewTimes,
  toZone,
  refuseIfItHasGuests,
  requireKnownTimeZone,
};
