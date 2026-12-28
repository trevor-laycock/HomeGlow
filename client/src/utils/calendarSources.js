// What each calendar type is called, and which ones can be edited.

export const APPLE_READ_ONLY = 'Apple';
export const APPLE_EDITABLE = 'AppleEditable';

const EDITABLE_TYPES = ['Google', APPLE_EDITABLE];

// Both iCloud types sign in and pick a calendar the same way.
export const isAppleType = (type) => type === APPLE_READ_ONLY || type === APPLE_EDITABLE;

// Calendars you can add events to.
export const getEditableSources = (sources) => (
  sources.filter((source) => source.enabled && EDITABLE_TYPES.includes(source.type))
);

// Every Google event can be edited. For iCloud the server decides, because
// events with guests have to be changed in Apple Calendar.
export const isEditableEvent = (event, sources) => {
  const source = sources.find((candidate) => candidate.id === event?.source_id);
  if (source?.type === 'Google') return true;
  return source?.type === APPLE_EDITABLE && event.can_edit === true;
};

// A subscribed calendar is only a link to someone else's, so it can't be edited.
export const getSelectableAppleCalendars = (calendars, type) => (
  type === APPLE_EDITABLE ? calendars.filter((calendar) => !calendar.subscribed) : calendars
);
