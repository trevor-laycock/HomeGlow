// Changes to several dates of a repeating event at once: "all dates", or "this
// and later dates". Changing a single date is in calendarEventFile.js, which
// also explains how a repeating event is stored.
//
// `occurrence` is always the date the person opened in the editor.

const crypto = require('crypto');
const ICAL = require('ical.js');
const CalendarEditError = require('./calendarEditError');
const {
  describeRepeat, setRepeat, setLastDay, getRule, getLastDate, toDayText,
} = require('./repeatRule');
const {
  openEventFile, findOccurrence, hasAnyDatesLeft, addSkippedDate,
  applyDetails, applyTexts, readNewTimes, toZone, refuseIfItHasGuests, requireKnownTimeZone,
} = require('./calendarEventFile');

// ---------------------------------------------------------------------------
// All dates
// ---------------------------------------------------------------------------

// Applies the editor's values to every date. Moving the opened date from
// Tuesday 9:00 to Wednesday 10:00 moves the whole series by 25 hours.
function editAllDates(icsText, occurrence, details) {
  const file = openSeries(icsText);
  const { mainEvent } = file;
  const opened = findOccurrence(file, occurrence);
  const oldStart = mainEvent.startDate;
  const oldLastDate = getLastDate(mainEvent);

  const oldRepeat = describeRepeat(mainEvent);
  const repeat = details.repeat || oldRepeat.repeat;
  const until = details.repeat ? details.repeat_until || null : oldRepeat.until;

  if (repeat === 'never') {
    // Keep the date that was open in the editor as an ordinary event.
    forgetSingleDateChanges(file);
    setRepeat(mainEvent, 'never');
    applyDetails(mainEvent, details);
    return file.calendar.toString();
  }

  // Changes to single dates belong to the old pattern, so they can't be
  // carried over to a new one.
  const hasNewPattern = repeat !== oldRepeat.repeat;
  if (hasNewPattern) forgetSingleDateChanges(file);

  const switchesAllDay = Boolean(details.all_day) !== mainEvent.startDate.isDate;
  if (switchesAllDay) {
    switchAllDay(file, opened, details);
  } else {
    moveSeries(file, opened, details);
    if (!hasNewPattern) moveRule(mainEvent, oldStart, oldLastDate, oldRepeat);
  }
  applyTexts(mainEvent, details);

  if (hasNewPattern || until !== oldRepeat.until || switchesAllDay) {
    setRepeat(mainEvent, repeat, until);
    forgetSingleDateChanges(file, (date) => isAfterLastDate(date, mainEvent));
  }

  const newText = file.calendar.toString();
  if (!hasAnyDatesLeft(newText)) throw new CalendarEditError(400, 'No dates would be left. Delete the event instead.');
  return newText;
}

function moveSeries(file, opened, details) {
  const { mainEvent, changedDates } = file;
  const newTimes = readNewTimes(mainEvent, details);
  const startShift = newTimes.start.subtractDate(asShownOnDisplay(opened.startDate));
  const endShift = newTimes.end.subtractDate(asShownOnDisplay(opened.endDate));

  const { startDate: oldStart, endDate: oldEnd } = mainEvent;
  mainEvent.startDate = shifted(oldStart, startShift);
  mainEvent.endDate = shifted(oldEnd, endShift);
  if (startShift.toSeconds() === 0 && endShift.toSeconds() === 0) return;

  // Deleted and individually changed dates refer to the original times, so
  // they have to move along or they would no longer match.
  const skippedDates = readSkippedDates(mainEvent);
  mainEvent.component.removeAllProperties('exdate');
  for (const date of skippedDates) addSkippedDate(mainEvent, shifted(date, startShift));

  for (const changedDate of changedDates) {
    const wasMovedByHand = changedDate.startDate.compare(changedDate.recurrenceId) !== 0;
    changedDate.recurrenceId = shifted(changedDate.recurrenceId, startShift);
    if (wasMovedByHand) continue;
    const { startDate, endDate } = changedDate;
    changedDate.startDate = shifted(startDate, startShift);
    changedDate.endDate = shifted(endDate, endShift);
  }
}

// 2:30 doesn't exist on the night the clocks go forward, so the display showed
// a different time. Comparing with what was shown avoids mistaking that for a
// change.
function asShownOnDisplay(time) {
  return time.isDate ? time : toZone(time.toJSDate(), time.zone);
}

// Makes the repeat rule fit the new start of the series.
function moveRule(mainEvent, oldStart, oldLastDate, oldRepeat) {
  const shift = mainEvent.startDate.subtractDate(oldStart);
  if (shift.toSeconds() === 0) return;

  // "Weekly, on Tuesday" is wrong once the event is on Wednesday.
  const rule = getRule(mainEvent);
  const isOnNewDay = dayOnly(mainEvent.startDate).compare(dayOnly(oldStart)) !== 0;
  if (isOnNewDay && Object.keys(rule.parts).length > 0) {
    if (oldRepeat.repeat === 'custom') {
      throw new CalendarEditError(422, 'This event has a custom repeat. To move it to another day, choose a new repeat or use Apple Calendar.');
    }
    rule.parts = {};
  }
  mainEvent.component.updatePropertyWithValue('rrule', rule);

  if (rule.until) setLastDay(mainEvent, toDayText(shifted(oldLastDate, shift)));
}

// Changes a timed series into an all-day one, or back. The first date keeps
// its distance in days from the date that was opened.
function switchAllDay({ mainEvent, changedDates }, opened, details) {
  if (changedDates.length > 0 || mainEvent.component.hasProperty('exdate')) {
    throw new CalendarEditError(422, 'Some dates of this event were changed or deleted on their own. To switch "All day", use Apple Calendar.');
  }
  if (details.repeat === 'custom') {
    throw new CalendarEditError(422, 'This event has a custom repeat. To switch "All day", choose a new repeat or use Apple Calendar.');
  }

  const daysSinceFirstDate = dayOnly(mainEvent.startDate).subtractDate(dayOnly(opened.startDate));
  const newTimes = readNewTimes(mainEvent, details);
  mainEvent.startDate = shifted(newTimes.start, daysSinceFirstDate);
  mainEvent.endDate = shifted(newTimes.end, daysSinceFirstDate);
}

// ---------------------------------------------------------------------------
// This and later dates
// ---------------------------------------------------------------------------

// Splits a series in two at the opened date, and edits only the later part.
// The later part becomes an event of its own, with the id `laterUid`.
// `earlierText` is null when there are no earlier dates, and nothing is split.
function editLaterDates(icsText, occurrence, details) {
  const earlierText = deleteLaterDates(icsText, occurrence);
  if (!earlierText) return { earlierText: null, laterText: editAllDates(icsText, occurrence, details) };

  const later = copyLaterDates(icsText, occurrence);
  return {
    earlierText,
    laterText: editAllDates(later.icsText, occurrence, details),
    laterUid: later.uid,
  };
}

// Ends a series before the opened date. Returns null when no dates are left,
// and the whole file should be deleted.
function deleteLaterDates(icsText, occurrence) {
  const file = openSeries(icsText);
  const { mainEvent } = file;
  const splitDate = findOccurrence(file, occurrence).recurrenceId;

  forgetSingleDateChanges(file, (date) => date.compare(splitDate) >= 0);
  endSeriesBefore(mainEvent, splitDate);

  const newText = file.calendar.toString();
  return hasAnyDatesLeft(newText) ? newText : null;
}

function endSeriesBefore(mainEvent, splitDate) {
  const rule = getRule(mainEvent);
  rule.count = null;
  rule.until = justBefore(splitDate);
  mainEvent.component.updatePropertyWithValue('rrule', rule);

  // Then end on the last remaining day instead. Otherwise the removed date
  // would come back if the series is moved to an earlier time later on.
  const exactEnd = rule.until;
  if (exactEnd.compare(mainEvent.startDate) < 0) return;
  setLastDay(mainEvent, toDayText(getLastDate(mainEvent)));
  if (getRule(mainEvent).until.compare(splitDate) < 0) return;

  // Both dates fall on the same day, so only the exact time separates them.
  rule.until = exactEnd;
  mainEvent.component.updatePropertyWithValue('rrule', rule);
}

// Makes a new series out of the opened date and everything after it. Alerts,
// deleted dates and individually changed dates all come along.
function copyLaterDates(icsText, occurrence) {
  const file = openSeries(icsText);
  const { mainEvent } = file;
  const splitDate = findOccurrence(file, occurrence).recurrenceId.clone();

  forgetSingleDateChanges(file, (date) => date.compare(splitDate) < 0);

  const rule = getRule(mainEvent);
  if (rule.count) {
    rule.count -= countDatesBefore(splitDate, rule, mainEvent.startDate);
    mainEvent.component.updatePropertyWithValue('rrule', rule);
  }

  const { duration } = mainEvent;
  mainEvent.startDate = splitDate;
  mainEvent.endDate = shifted(splitDate, duration);

  const uid = crypto.randomUUID().toUpperCase();
  for (const event of [mainEvent, ...file.changedDates]) event.uid = uid;
  return { uid, icsText: file.calendar.toString() };
}

function countDatesBefore(splitDate, rule, firstDate) {
  const dates = rule.iterator(firstDate);
  let count = 0;
  for (let date = dates.next(); date && date.compare(splitDate) < 0; date = dates.next()) count++;
  return count;
}

// ---------------------------------------------------------------------------
// Deleting all dates
// ---------------------------------------------------------------------------

// Stops if the series may not be deleted from here.
function checkCanDeleteAllDates(icsText) {
  openSeries(icsText);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function openSeries(icsText) {
  const file = openEventFile(icsText);
  const { mainEvent, changedDates } = file;
  if (!mainEvent || !mainEvent.isRecurring()) {
    throw new CalendarEditError(409, 'This event no longer repeats. Refresh the calendar and try again.');
  }
  [mainEvent, ...changedDates].forEach(refuseIfItHasGuests);
  requireKnownTimeZone(mainEvent);

  const hasOneRule = mainEvent.component.getAllProperties('rrule').length === 1;
  if (!hasOneRule || mainEvent.component.hasProperty('rdate')) {
    throw new CalendarEditError(422, 'This event repeats on hand-picked dates. Change it in Apple Calendar.');
  }
  return file;
}

// Forgets that dates were deleted or changed on their own: all of them, or only
// those that `shouldForget` picks out.
function forgetSingleDateChanges(file, shouldForget = () => true) {
  const { calendar, mainEvent } = file;

  const skippedDates = readSkippedDates(mainEvent);
  mainEvent.component.removeAllProperties('exdate');
  skippedDates.filter((date) => !shouldForget(date)).forEach((date) => addSkippedDate(mainEvent, date));

  for (const changedDate of file.changedDates.filter((event) => shouldForget(event.recurrenceId))) {
    calendar.removeSubcomponent(changedDate.component);
  }
  file.changedDates = file.changedDates.filter((event) => !shouldForget(event.recurrenceId));
}

// Deleted dates, written in the same time zone as the series.
function readSkippedDates(mainEvent) {
  const { zone, isDate } = mainEvent.startDate;
  return mainEvent.component.getAllProperties('exdate')
    .flatMap((property) => property.getValues())
    .map((date) => (isDate || date.isDate ? date.clone() : date.convertToZone(zone)));
}

function isAfterLastDate(date, mainEvent) {
  const { until } = getRule(mainEvent);
  return Boolean(until) && date.compare(until) > 0;
}

function justBefore(date) {
  const before = date.clone();
  if (before.isDate) {
    before.adjust(-1, 0, 0, 0);
    return before;
  }
  before.adjust(0, 0, 0, -1);
  const hasNoZone = before.zone === ICAL.Timezone.localTimezone;
  return hasNoZone ? before : before.convertToZone(ICAL.Timezone.utcTimezone);
}

function shifted(time, duration) {
  const result = time.clone();
  result.addDuration(duration);
  return result;
}

function dayOnly(time) {
  return ICAL.Time.fromData({ year: time.year, month: time.month, day: time.day, isDate: true });
}

module.exports = {
  editAllDates, editLaterDates, deleteLaterDates, checkCanDeleteAllDates,
};
