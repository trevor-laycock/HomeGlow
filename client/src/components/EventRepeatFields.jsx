import React from 'react';
import { Alert, Box, FormControl, InputLabel, MenuItem, Select, TextField } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { SCOPES, canChangeRepeat, getRepeatChoices } from '../utils/eventRepeat.js';

// The part of the event editor about repeating: which dates to change (only
// for an event that already repeats), how often it repeats, and until when.
// `event` is the event being edited, or null for a new one.
const EventRepeatFields = ({ event, form, onChange }) => {
  const { t } = useTranslation('calendar');
  const isSeries = Boolean(event?.is_recurring);
  const patternChanged = isSeries && form.repeat !== event.repeat;

  return (
    <Box sx={{ mb: 2 }}>
      {isSeries && (
        <FormControl fullWidth sx={{ mb: 2 }}>
          <InputLabel id="event-scope-label">{t('repeat.applyTo')}</InputLabel>
          <Select
            labelId="event-scope-label"
            label={t('repeat.applyTo')}
            value={form.scope}
            onChange={(e) => onChange({ scope: e.target.value })}
          >
            {SCOPES.map((scope) => (
              <MenuItem key={scope} value={scope}>{t(`repeat.scope.${scope}`)}</MenuItem>
            ))}
          </Select>
        </FormControl>
      )}

      {canChangeRepeat(event, form.scope) && (
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 }}>
          <FormControl fullWidth>
            <InputLabel id="event-repeat-label">{t('repeat.label')}</InputLabel>
            <Select
              labelId="event-repeat-label"
              label={t('repeat.label')}
              value={form.repeat}
              onChange={(e) => onChange({ repeat: e.target.value })}
            >
              {getRepeatChoices(event).map((repeat) => (
                <MenuItem key={repeat} value={repeat}>{t(`repeat.choice.${repeat}`)}</MenuItem>
              ))}
            </Select>
          </FormControl>

          {form.repeat !== 'never' && (
            <TextField
              type="date"
              label={t('repeat.lastDate')}
              helperText={t('repeat.lastDateHelp')}
              value={form.repeat_until}
              onChange={(e) => onChange({ repeat_until: e.target.value })}
              slotProps={{ inputLabel: { shrink: true } }}
            />
          )}
        </Box>
      )}

      {patternChanged && form.scope !== 'one' && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          {form.repeat === 'never' ? t(`repeat.stopWarning.${form.scope}`) : t('repeat.changeWarning')}
        </Alert>
      )}
    </Box>
  );
};

export default EventRepeatFields;
