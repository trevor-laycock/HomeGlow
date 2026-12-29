// The choices for repeating events, and what to send to the server for them.
// The server side is in server/utils/repeatRule.js and repeatingSeries.js.

export const REPEAT_CHOICES = ['never', 'daily', 'weekly', 'biweekly', 'monthly', 'yearly'];

// Which dates of a repeating event a change applies to.
export const SCOPES = ['one', 'later', 'all'];

// The form values for a new event, or for one opened in the editor.
export const getRepeatForm = (event) => ({
  scope: 'one',
  repeat: event?.repeat || 'never',
  repeat_until: event?.repeat_until || '',
});

// A pattern HomeGlow can't create, such as "every second Tuesday", is only
// offered for an event that already has it.
export const getRepeatChoices = (event) => (
  event?.repeat === 'custom' ? [...REPEAT_CHOICES, 'custom'] : REPEAT_CHOICES
);

// One date of a series can't have a repeat of its own.
export const canChangeRepeat = (event, scope) => !event?.is_recurring || scope !== 'one';

export const getRepeatPayload = (event, form) => {
  if (!canChangeRepeat(event, form.scope)) return { scope: 'one' };
  const repeats = form.repeat !== 'never';
  return {
    scope: form.scope,
    repeat: form.repeat,
    repeat_until: repeats && form.repeat_until ? form.repeat_until : null,
  };
};
