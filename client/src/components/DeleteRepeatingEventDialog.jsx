import React from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Stack } from '@mui/material';
import { useTranslation } from 'react-i18next';
import { SCOPES } from '../utils/eventRepeat.js';

// Asks which dates of a repeating event to delete. `event` is null while the
// dialog is closed.
const DeleteRepeatingEventDialog = ({ event, onClose, onDelete }) => {
  const { t } = useTranslation(['calendar', 'common']);

  return (
    <Dialog open={Boolean(event)} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>{t('calendar:repeat.deleteTitle', { title: event?.title })}</DialogTitle>
      <DialogContent>
        <Stack spacing={1}>
          {SCOPES.map((scope) => (
            <Button key={scope} variant="outlined" color="error" size="large" onClick={() => onDelete(event, scope)}>
              {t(`calendar:repeat.scope.${scope}`)}
            </Button>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common:actions.cancel')}</Button>
      </DialogActions>
    </Dialog>
  );
};

export default DeleteRepeatingEventDialog;
