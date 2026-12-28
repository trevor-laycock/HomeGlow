import { describe, expect, it } from 'vitest';
import {
  getEditableSources, getSelectableAppleCalendars, isAppleType, isEditableEvent,
} from './calendarSources.js';

const sources = [
  { id: 1, type: 'Google', enabled: 1 },
  { id: 2, type: 'Apple', enabled: 1 },
  { id: 3, type: 'AppleEditable', enabled: 1 },
  { id: 4, type: 'AppleEditable', enabled: 0 },
  { id: 5, type: 'ICS', enabled: 1 },
];

describe('calendarSources', () => {
  it('offers only enabled, editable calendars for new events', () => {
    expect(getEditableSources(sources).map((source) => source.id)).toEqual([1, 3]);
  });

  it('allows editing Google events, and iCloud events the server says are editable', () => {
    expect(isEditableEvent({ source_id: 1 }, sources)).toBe(true);
    expect(isEditableEvent({ source_id: 3, can_edit: true }, sources)).toBe(true);
    expect(isEditableEvent({ source_id: 3, can_edit: false }, sources)).toBe(false);
  });

  it('never allows editing events from read-only calendars', () => {
    expect(isEditableEvent({ source_id: 2, can_edit: true }, sources)).toBe(false);
    expect(isEditableEvent({ source_id: 5, can_edit: true }, sources)).toBe(false);
    expect(isEditableEvent(null, sources)).toBe(false);
  });

  it('treats both iCloud types as Apple', () => {
    expect(['Apple', 'AppleEditable', 'CalDAV'].map(isAppleType)).toEqual([true, true, false]);
  });

  it('hides subscribed calendars only when the calendar should be editable', () => {
    const calendars = [{ id: 'home' }, { id: 'holidays', subscribed: true }];
    expect(getSelectableAppleCalendars(calendars, 'AppleEditable')).toEqual([{ id: 'home' }]);
    expect(getSelectableAppleCalendars(calendars, 'Apple')).toEqual(calendars);
  });
});
