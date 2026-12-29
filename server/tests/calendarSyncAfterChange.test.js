const test = require('node:test');
const assert = require('node:assert/strict');
const CalendarSyncService = require('../services/calendarSync');

test('a change waits for a running sync, and then syncs again', async () => {
  const service = new CalendarSyncService(null, null);
  let syncedWhileBusy = null;
  service.syncSource = async (id) => { syncedWhileBusy = service.isSyncing.get(id); };

  service.isSyncing.set(1, true);
  setTimeout(() => service.isSyncing.set(1, false), 150);
  await service.syncAfterChange(1);

  assert.equal(syncedWhileBusy, false);
});
