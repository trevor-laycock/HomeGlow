// The "Apple iCloud Calendar (editable)" calendar type.
//
// Reads an iCloud calendar and saves changes back to it over CalDAV. The
// read-only "Apple" type lives in appleCalDAV.js and is not affected by this.
//
// How a change stays safe: iCloud gives each event file a version (its ETag).
// HomeGlow remembers the version it showed, and every save says "only if it is
// still this version". If someone changed the event on their phone meanwhile,
// iCloud refuses the save and nothing is overwritten.

const axios = require('axios');
const {
  ICLOUD_XML_MESSAGE, buildAuthHeader, describeCollection, parseMultistatusResponses, findProp, nodeText,
} = require('./appleCalDAV');
const CalendarEditError = require('../utils/calendarEditError');
const {
  listEventDates, buildNewEventFile, editEventFile, deleteFromEventFile,
} = require('../utils/calendarEventFile');
const {
  editAllDates, editLaterDates, deleteLaterDates, checkCanDeleteAllDates,
} = require('../utils/repeatingSeries');

const REQUEST_TIMEOUT_MS = 30000;
// The same range as every other calendar type: about 13 months each way.
const SYNC_RANGE_MS = 13 * 30 * 24 * 60 * 60 * 1000;

const CHANGED_ELSEWHERE = 'This event was changed on another device. Close this and open the event again to see the latest version.';

// `account` is always { calendarUrl, appleId, appPassword }.

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

async function listEvents(account) {
  const windowStart = new Date(Date.now() - SYNC_RANGE_MS);
  const windowEnd = new Date(Date.now() + SYNC_RANGE_MS);

  const response = await send(account, {
    method: 'REPORT',
    url: account.calendarUrl,
    headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
    data: ICLOUD_XML_MESSAGE.CALENDAR_QUERY(toCalDavTime(windowStart), toCalDavTime(windowEnd)),
  });

  const events = [];
  for (const file of readEventFiles(response.data, account.calendarUrl)) {
    try {
      for (const event of listEventDates(file.icsText, windowStart, windowEnd)) {
        // Remembered so a later edit knows which file to change, and which
        // version of it was on screen.
        event.raw.fileUrl = file.url;
        event.raw.version = file.version;
        events.push(event);
      }
    } catch (error) {
      // One unreadable event shouldn't hide the rest of the calendar.
      console.warn('Skipped an iCloud event that could not be read:', error.message);
    }
  }

  if (events.length === 0) await refuseSubscribedCalendar(account);
  return events;
}

// A subscribed calendar always looks empty here, because its events are kept
// somewhere else. Without this check it would just stay empty for no reason.
async function refuseSubscribedCalendar({ calendarUrl, appleId, appPassword }) {
  const { subscribed } = await describeCollection(calendarUrl, appleId, appPassword);
  if (subscribed) {
    throw new CalendarEditError(400, 'You only subscribe to this calendar, so it can\'t be edited. Use the type "Apple iCloud Calendar" instead.');
  }
}

function readEventFiles(xmlBody, calendarUrl) {
  return parseMultistatusResponses(xmlBody)
    .map((response) => ({
      url: eventFileUrl(nodeText(response.href), calendarUrl),
      version: nodeText(findProp(response, 'getetag')),
      icsText: nodeText(findProp(response, 'calendar-data')),
    }))
    .filter((file) => file.icsText);
}

// Always stays on the calendar's own server, so the password can't be sent
// anywhere else.
function eventFileUrl(href, calendarUrl) {
  const { pathname } = new URL(href, calendarUrl);
  return new URL(pathname, calendarUrl).href;
}

// '2026-12-28T16:00:00.000Z' -> '20261228T160000Z'
function toCalDavTime(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

async function createEvent(account, details) {
  const { uid, icsText } = buildNewEventFile(details);
  await saveNewFile(account, uid, icsText);
  return { id: uid };
}

// `target` is the event's remembered { fileUrl, occurrence }, and
// `shownVersion` the version that was on screen when the person started.
//
// For a repeating event, `scope` says which dates to change:
//   'one'   - only the date that was opened (the default)
//   'later' - that date and all later ones
//   'all'   - every date
async function updateEvent(account, target, shownVersion, details) {
  const { fileUrl, occurrence } = target;
  const scope = readScope(target, details.scope);
  const icsText = await openFile(account, fileUrl, shownVersion);

  if (scope === 'later') {
    const { earlierText, laterText, laterUid } = editLaterDates(icsText, occurrence, details);
    if (earlierText) {
      const newFileUrl = await saveNewFile(account, laterUid, laterText);
      await shortenOldSeries(account, fileUrl, shownVersion, earlierText, newFileUrl);
    } else {
      await saveFile(account, fileUrl, laterText, { 'If-Match': shownVersion });
    }
    return;
  }

  const newText = scope === 'all'
    ? editAllDates(icsText, occurrence, details)
    : editEventFile(icsText, occurrence, details);
  await saveFile(account, fileUrl, newText, { 'If-Match': shownVersion });
}

async function deleteEvent(account, target, shownVersion, requestedScope) {
  const { fileUrl, occurrence } = target;
  const scope = readScope(target, requestedScope);
  const icsText = await openFile(account, fileUrl, shownVersion);

  let remainingText = null;
  if (scope === 'one') remainingText = deleteFromEventFile(icsText, occurrence);
  if (scope === 'later') remainingText = deleteLaterDates(icsText, occurrence);
  if (scope === 'all') checkCanDeleteAllDates(icsText);

  if (remainingText) {
    await saveFile(account, fileUrl, remainingText, { 'If-Match': shownVersion });
  } else {
    await deleteFile(account, fileUrl, { 'If-Match': shownVersion });
  }
}

function readScope({ occurrence }, scope = 'one') {
  if (!['one', 'later', 'all'].includes(scope)) {
    throw new CalendarEditError(400, 'Choose which dates to change.');
  }
  // An event that doesn't repeat only has one date.
  return occurrence ? scope : 'one';
}

// The later dates were just saved as a new series, so no date is ever missing.
// If iCloud refuses to shorten the old series, the new one is removed again.
// If the connection failed, the old series may have been shortened after all.
// Then the new one is kept: dates that show twice are better than lost dates.
async function shortenOldSeries(account, fileUrl, shownVersion, earlierText, newFileUrl) {
  try {
    await saveFile(account, fileUrl, earlierText, { 'If-Match': shownVersion });
  } catch (error) {
    const wasRefused = error.status < 500;
    if (wasRefused) await deleteFile(account, newFileUrl);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Files on the calendar server
// ---------------------------------------------------------------------------

// A save without a known version could overwrite someone else's change, so it
// stops here. Whether the version is still current is checked by iCloud itself,
// through the If-Match header on the save.
async function openFile(account, fileUrl, shownVersion) {
  if (!shownVersion) {
    throw new CalendarEditError(409, 'Refresh the calendar and try again.');
  }
  const response = await send(account, { method: 'GET', url: fileUrl });
  return response.data;
}

// Saves a new event file and returns its address. "If-None-Match: *" means:
// only if there is no such file yet.
async function saveNewFile(account, uid, icsText) {
  const folder = account.calendarUrl.endsWith('/') ? account.calendarUrl : `${account.calendarUrl}/`;
  const fileUrl = `${folder}${uid}.ics`;
  await saveFile(account, fileUrl, icsText, { 'If-None-Match': '*' });
  return fileUrl;
}

async function deleteFile(account, fileUrl, onlyIf = {}) {
  await send(account, { method: 'DELETE', url: fileUrl, headers: onlyIf });
}

async function saveFile(account, fileUrl, icsText, onlyIf) {
  await send(account, {
    method: 'PUT',
    url: fileUrl,
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', ...onlyIf },
    data: icsText,
  });
}

// ---------------------------------------------------------------------------
// Talking to iCloud
// ---------------------------------------------------------------------------

async function send(account, request) {
  const response = await axios({
    timeout: REQUEST_TIMEOUT_MS,
    responseType: 'text',
    // Keep the reply as plain text; axios would otherwise try to read it as JSON.
    transformResponse: [(data) => data],
    validateStatus: () => true,
    ...request,
    headers: {
      Authorization: buildAuthHeader(account.appleId, account.appPassword),
      ...request.headers,
    },
  }).catch((error) => {
    console.warn('Could not reach iCloud:', error.message);
    throw new CalendarEditError(503, 'iCloud could not be reached. Check the calendar before trying again, because the change may have been saved.');
  });

  if (response.status >= 200 && response.status < 300) return response;
  throw new CalendarEditError(...explainFailure(response.status));
}

// Turns iCloud's status code into [status for the display, message to show].
function explainFailure(status) {
  switch (status) {
    case 401:
      return [400, 'iCloud did not accept the Apple ID or app-specific password.'];
    case 403:
      return [403, 'iCloud does not allow changes to this calendar. It may be shared with you as view-only.'];
    case 404:
    case 410:
      return [409, 'This event no longer exists in iCloud.'];
    case 409:
    case 412:
      return [409, CHANGED_ELSEWHERE];
    default:
      return [502, `iCloud returned an error (HTTP ${status}). Please try again later.`];
  }
}

module.exports = { listEvents, createEvent, updateEvent, deleteEvent };
