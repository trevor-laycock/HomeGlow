import { describe, expect, it } from 'vitest';
import { canChangeRepeat, getRepeatChoices, getRepeatForm, getRepeatPayload } from './eventRepeat.js';

const weekly = { is_recurring: true, repeat: 'weekly', repeat_until: '2027-03-30' };

describe('eventRepeat', () => {
  it('starts new events without a repeat, and existing ones with theirs', () => {
    expect(getRepeatForm(null)).toEqual({ scope: 'one', repeat: 'never', repeat_until: '' });
    expect(getRepeatForm(weekly)).toEqual({ scope: 'one', repeat: 'weekly', repeat_until: '2027-03-30' });
  });

  it('never sends a repeat when only one date is changed', () => {
    expect(canChangeRepeat(weekly, 'one')).toBe(false);
    expect(getRepeatPayload(weekly, getRepeatForm(weekly))).toEqual({ scope: 'one' });
  });

  it('sends the repeat for several dates, and for events that did not repeat', () => {
    expect(getRepeatPayload(weekly, { scope: 'all', repeat: 'daily', repeat_until: '' }))
      .toEqual({ scope: 'all', repeat: 'daily', repeat_until: null });
    expect(getRepeatPayload(null, { scope: 'one', repeat: 'weekly', repeat_until: '2027-04-01' }))
      .toEqual({ scope: 'one', repeat: 'weekly', repeat_until: '2027-04-01' });
  });

  it('forgets the last date when the event stops repeating', () => {
    expect(getRepeatPayload(weekly, { scope: 'all', repeat: 'never', repeat_until: '2027-03-30' }).repeat_until).toBe(null);
  });

  it('offers "custom" only for an event that already has a custom repeat', () => {
    expect(getRepeatChoices(weekly)).not.toContain('custom');
    expect(getRepeatChoices({ repeat: 'custom' })).toContain('custom');
  });
});
