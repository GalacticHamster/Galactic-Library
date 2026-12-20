import test from 'node:test';
import assert from 'node:assert/strict';
import '../shared/purchase-snapshot.js';
import '../shared/purchase-sync.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createStorageMessageHandler } from '../src/background/storage-messages.js';
import { createStorageClient, createBackup } from '../src/lib/storage.js';
import { applyMutationDelta, MUTATION_DELTA_FORMAT } from '../src/lib/mutation-delta.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { equalDatabaseData } from '../src/lib/data-equality.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { VALIDATION_CERTIFICATE_KEY } from '../src/lib/validation-certificate.js';
import { bindBackupRestore } from '../src/ui/backup-restore.js';

function makeArea(initial = {}, { onSet = null } = {}) {
  const values = structuredClone(initial);
  return {
    values,
    async get(defaults) {
      const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults);
      return Object.fromEntries(keys.map(k => [k, structuredClone(values[k] ?? (typeof defaults === 'object' && defaults && !Array.isArray(defaults) ? defaults[k] : undefined))]));
    },
    async set(updates) {
      if (onSet) await onSet(updates, values);
      Object.assign(values, structuredClone(updates));
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete values[k];
    }
  };
}

function seedDb(label = 'Seed') {
  const db = createEmptyDatabase();
  const rows = [
    { provider: 'humble', providerItemId: 'hb-1', title: `${label} Shadow Atlas™ — Vol. 1 日本語`, mediaType: 'book', ownership: 'owned', metadata: { authors: ['Example Author'] } },
    { provider: 'kobo', providerItemId: 'kb-1', title: `${label} Northern Signal`, mediaType: 'book', ownership: 'unknown', metadata: { authors: ['Example Author'] } },
    { provider: 'steam', providerItemId: '42', title: `${label} Iron Horizon`, mediaType: 'game', ownership: 'owned', metadata: {} }
  ];
  for (const r of rows) {
    const n = normalizeProviderItem(r);
    db.providerItems[n.id] = n;
  }
  return validateDatabase(db);
}

function makeBridge(writer) {
  const runtime = { id: 'a'.repeat(32), getURL: () => 'chrome-extension://' + 'a'.repeat(32) + '/' };
  const handler = createStorageMessageHandler(writer, runtime);
  const messages = [];
  const sendMessage = (message) => new Promise((resolve) => {
    const reqBytes = new TextEncoder().encode(JSON.stringify(message)).length;
    handler(message, { id: runtime.id, url: runtime.getURL() + 'options.html' }, (response) => {
      const resBytes = new TextEncoder().encode(JSON.stringify(response)).length;
      messages.push({ operation: message.operation, responseMode: message.responseMode ?? 'full', reqBytes, resBytes });
      resolve(response);
    });
  });
  return {
    messages,
    full: createStorageClient(sendMessage),
    compact: createStorageClient(sendMessage, { responseMode: 'delta' })
  };
}

test('F-P1-06 chunked worker-side backup restore streams UTF-8 safely with bounded IPC messages and atomic commit', async () => {
  const initial = seedDb('Initial');
  const backupDb = seedDb('Restored');
  const backupJson = JSON.stringify(createBackup(backupDb, { comicCoverageStarts: {} }));
  // Use a tiny chunk size (256 chars) so multi-byte UTF-8 chars straddle boundaries across many chunks.
  const area = makeArea({
    [DATABASE_STORAGE_KEY]: structuredClone(initial),
    galacticPurchaseSync: {
      humble: { id: crypto.randomUUID(), peerId: 'b'.repeat(32), localId: initial.providers.humble.activeProfileId, remoteId: crypto.randomUUID(), confirmed: true, remoteConfirmed: true, pending: false, status: 'synced', epoch: 1 }
    }
  });
  const certArea = makeArea();
  const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true, certificateArea: certArea });
  await writer.getQueryDatabase();
  const { messages, full } = makeBridge(writer);

  // Exercise bindBackupRestore with chunkedRestore + Blob.stream() + TextDecoderStream.
  const blob = new Blob([backupJson], { type: 'application/json' });
  const listeners = {};
  const input = {
    files: [blob],
    disabled: false,
    value: 'backup.json',
    addEventListener(type, fn) { listeners[type] = fn; }
  };
  const status = { textContent: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, classList: { add() {}, remove() {} } };
  let refreshed = false;
  bindBackupRestore({
    input,
    status,
    chunkedRestore: {
      begin: full.beginBackupRestore,
      append: full.appendBackupRestoreChunk,
      validate: full.validateBackupRestore,
      commit: full.commitBackupRestore,
      abort: full.abortBackupRestore,
      getDigest: full.getLibraryRevisionDigest,
      chunkBytes: 256
    },
    refresh: async () => { refreshed = true; },
    prompt: () => ({ result: Promise.resolve(true), cancel() {} }),
    paint: async () => {}
  });

  await listeners.change();
  assert.equal(refreshed, true);
  assert.equal(status.textContent, 'Backup restored.');
  // Authoritative storage matches restored backup including multi-byte UTF-8 title.
  assert.ok(equalDatabaseData(area.values[DATABASE_STORAGE_KEY], backupDb));
  const restoredHumble = Object.values(area.values[DATABASE_STORAGE_KEY].providerItems).find(i => i.provider === 'humble');
  assert.match(restoredHumble.title, /Restored Shadow Atlas™ — Vol\. 1 日本語/u);
  // Previous companion relationship retired because backup had a different Humble profile ID.
  assert.equal(area.values.galacticPurchaseSync?.humble, undefined);
  // Every single IPC message stayed strictly bounded (< 1 KiB for 256-char chunks).
  assert.ok(messages.filter(m => m.operation === 'appendBackupRestoreChunk').length > 5);
  for (const m of messages) {
    assert.ok(m.reqBytes < 1024, `request too large for ${m.operation}: ${m.reqBytes} B`);
    assert.ok(m.resBytes < 1024, `response too large for ${m.operation}: ${m.resBytes} B`);
  }
  await new Promise(r => setTimeout(r, 20));
  assert.ok(certArea.values[VALIDATION_CERTIFICATE_KEY], 'restored database must issue fresh validation certificate');
});

test('F-P1-06 chunked restore enforces stale-digest guard, malformed/out-of-order rejection, cancel cleanup, worker restart and storage failure recovery', async () => {
  const initial = seedDb('Initial');
  const backupDb = seedDb('Incoming');
  const backupJson = JSON.stringify(createBackup(backupDb));

  let failWrite = false;
  const area = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(initial) }, {
    async onSet(updates) { if (failWrite && updates[DATABASE_STORAGE_KEY]) throw new Error('QuotaExceededError'); }
  });
  const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
  const { full } = makeBridge(writer);

  // 1. Out-of-order chunk rejected without touching DB.
  const s1 = await full.beginBackupRestore({ totalBytes: 100, chunkCount: 2 });
  await assert.rejects(full.appendBackupRestoreChunk(s1.restoreToken, 1, 'bad'), /out of order/i);
  await full.abortBackupRestore(s1.restoreToken);

  // 2. Malformed JSON fails validation cleanly without touching DB.
  const s2 = await full.beginBackupRestore({ totalBytes: 10 });
  await full.appendBackupRestoreChunk(s2.restoreToken, 0, '{not json');
  await assert.rejects(full.validateBackupRestore(s2.restoreToken));
  assert.ok(equalDatabaseData(area.values[DATABASE_STORAGE_KEY], initial));

  // 3. Stale expectedDigest guard rejects commit if library changed during review.
  const before = await full.getLibraryRevisionDigest();
  const s3 = await full.beginBackupRestore({ totalBytes: backupJson.length });
  await full.appendBackupRestoreChunk(s3.restoreToken, 0, backupJson);
  await full.validateBackupRestore(s3.restoreToken);
  await full.saveOwnershipPolicy({ allOwned: true });
  await assert.rejects(full.commitBackupRestore(s3.restoreToken, { expectedDigest: before.digest }), /saved library changed/i);
  assert.equal(area.values[DATABASE_STORAGE_KEY].ownershipPolicy.allOwned, true);

  // 4. Simulated worker restart loses staged session and rejects commit safely.
  const s4 = await full.beginBackupRestore({ totalBytes: backupJson.length });
  await full.appendBackupRestoreChunk(s4.restoreToken, 0, backupJson);
  const restartedWriter = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
  await assert.rejects(restartedWriter.commitBackupRestore(s4.restoreToken), /expired or worker restarted/i);
  assert.equal(area.values[DATABASE_STORAGE_KEY].ownershipPolicy.allOwned, true);

  // 5. Failed storage write preserves prior DB and allows a clean subsequent retry.
  const s5 = await full.beginBackupRestore({ totalBytes: backupJson.length });
  await full.appendBackupRestoreChunk(s5.restoreToken, 0, backupJson);
  await full.validateBackupRestore(s5.restoreToken);
  failWrite = true;
  await assert.rejects(full.commitBackupRestore(s5.restoreToken), /QuotaExceededError/);
  assert.equal(area.values[DATABASE_STORAGE_KEY].ownershipPolicy.allOwned, true);
  failWrite = false;
  const s6 = await full.beginBackupRestore({ totalBytes: backupJson.length });
  await full.appendBackupRestoreChunk(s6.restoreToken, 0, backupJson);
  const committed = await full.commitBackupRestore(s6.restoreToken);
  assert.equal(committed.restored, true);
  assert.equal(committed.itemCount, 3);
  assert.ok(equalDatabaseData(area.values[DATABASE_STORAGE_KEY], backupDb));
});

test('Phase 1C compact delta responses shrink IPC payloads and match authoritative DB identically while preserving full legacy mode', async () => {
  const initial = seedDb('Delta');
  const koboProfileId = initial.providers.kobo.activeProfileId;
  const book = Object.values(initial.providerItems).find(i => i.provider === 'humble');
  const koboBook = Object.values(initial.providerItems).find(i => i.provider === 'kobo');
  const area = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(initial) });
  const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
  await writer.getQueryDatabase();
  const { messages, full, compact } = makeBridge(writer);

  let uiDb = structuredClone(initial);
  const applyAndCheck = (label, response) => {
    assert.equal(response.format, MUTATION_DELTA_FORMAT, `${label}: must return compact delta format`);
    uiDb = applyMutationDelta(uiDb, response);
    assert.ok(equalDatabaseData(uiDb, area.values[DATABASE_STORAGE_KEY]), `${label}: applied delta must match authoritative DB`);
    const last = messages.at(-1);
    assert.ok(last.resBytes < 2048, `${label}: compact response must be < 2 KiB (got ${last.resBytes} B)`);
  };

  applyAndCheck('saveOwnershipPolicy', await compact.saveOwnershipPolicy({ allOwned: true }));
  applyAndCheck('saveKoboOwnershipAssumption', await compact.saveKoboOwnershipAssumption(koboProfileId, true));
  applyAndCheck('saveContentReview', await compact.saveContentReview(book.id, { entries: [{ series: 'Shadow Atlas', unitType: 'issue', number: '1', scope: 'full' }], statement: 'Verified', source: 'user-review' }));
  applyAndCheck('removeContentReview', await compact.removeContentReview(book.id));
  applyAndCheck('saveTitleAliases', await compact.saveTitleAliases(book.recordRef, ['Shadow Atlas Alias']));
  applyAndCheck('saveOwnershipReview', await compact.saveOwnershipReview(koboBook.recordRef, { ownership: 'owned', note: 'Receipt checked', evidenceDate: '2026-10-01', sourceUrl: '', expiresAt: null }, null));
  const revRef = uiDb.ownershipReviews[koboBook.recordRef].reviewRef;
  applyAndCheck('removeOwnershipReview', await compact.removeOwnershipReview(koboBook.recordRef, revRef));
  applyAndCheck('saveOwnershipCorrections', await compact.saveOwnershipCorrections([{ recordRef: koboBook.recordRef, provider: 'kobo', profileId: koboProfileId, expectedReviewRef: null }], { ownership: 'owned', note: 'Bulk check' }));
  applyAndCheck('saveReadingState', await compact.saveReadingState(koboBook.recordRef, { status: 'reading', progress: 50, downloaded: true, access: 'accessible' }, null));
  const readRev = uiDb.readingStates[koboBook.recordRef].revisionRef;
  applyAndCheck('removeReadingState', await compact.removeReadingState(koboBook.recordRef, readRev));
  const orderRes = await compact.saveReadingOrder(null, 'My Order', [book.recordRef], null);
  assert.ok(typeof orderRes.orderRef === 'string');
  applyAndCheck('saveReadingOrder', orderRes);
  const orderRev = uiDb.readingOrders[orderRes.orderRef].revisionRef;
  applyAndCheck('removeReadingOrder', await compact.removeReadingOrder(orderRes.orderRef, orderRev));
  applyAndCheck('removeCompanionFeed', await compact.removeCompanionFeed('a'.repeat(32) + ':profile'));

  // Legacy default client (no responseMode) still returns the full database!
  const legacy = await full.saveOwnershipPolicy({ allOwned: false });
  assert.equal(legacy.schemaVersion, initial.schemaVersion);
  assert.equal(legacy.ownershipPolicy.allOwned, false);
});
