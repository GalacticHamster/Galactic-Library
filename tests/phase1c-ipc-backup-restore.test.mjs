import test from 'node:test';
import assert from 'node:assert/strict';
import '../shared/purchase-snapshot.js';
import '../shared/purchase-sync.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createStorageMessageHandler } from '../src/background/storage-messages.js';
import { createStorageClient, createBackup, readCommittedLibraryView, exportBackupBlobFromClient } from '../src/lib/storage.js';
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

function makeBridge(writer, senderOverrides = {}) {
  const runtime = { id: 'a'.repeat(32), getURL: () => 'chrome-extension://' + 'a'.repeat(32) + '/' };
  const handler = createStorageMessageHandler(writer, runtime);
  const messages = [];
  const defaultSender = { id: runtime.id, tab: { id: 1 }, frameId: 0, documentId: 'doc-1', url: runtime.getURL() + 'options.html', ...senderOverrides };
  const sendMessage = (message) => new Promise((resolve) => {
    const reqBytes = new TextEncoder().encode(JSON.stringify(message)).length;
    handler(message, defaultSender, (response) => {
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

test('Phase 1C integrated acceptance: restore and chunked-read tokens enforce sender-context isolation and UTF-8 byte limits', async () => {
  const initial = seedDb('Isolation');
  const backupDb = seedDb('Target');
  const backupJson = JSON.stringify(createBackup(backupDb));
  const area = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(initial) });
  const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
  const tabA = makeBridge(writer, { tab: { id: 10 }, documentId: 'doc-A' });
  const tabB = makeBridge(writer, { tab: { id: 20 }, documentId: 'doc-B' });

  // 1. Restore session opened by tabA cannot be appended, validated, committed, or aborted by tabB.
  const session = await tabA.full.beginBackupRestore({ totalBytes: backupJson.length });
  await assert.rejects(tabB.full.appendBackupRestoreChunk(session.restoreToken, 0, backupJson), /belongs to another page context/i);
  await tabA.full.appendBackupRestoreChunk(session.restoreToken, 0, backupJson);
  await assert.rejects(tabB.full.validateBackupRestore(session.restoreToken), /belongs to another page context/i);
  await assert.rejects(tabB.full.commitBackupRestore(session.restoreToken), /belongs to another page context/i);
  await assert.rejects(tabB.full.abortBackupRestore(session.restoreToken), /belongs to another page context/i);
  // Original owner can still validate and abort cleanly.
  const preview = await tabA.full.validateBackupRestore(session.restoreToken);
  assert.equal(preview.itemCount, 3);
  await tabA.full.abortBackupRestore(session.restoreToken);

  // 2. Dense multi-byte UTF-8 chunk exceeding 4 MiB byte limit (even though char length < 4M) is rejected.
  const utf8Session = await tabA.full.beginBackupRestore({ totalBytes: 5 * 1024 * 1024 });
  const overLimitUtf8 = '😀'.repeat(1100000); // 2.2M UTF-16 code units, 4.4M UTF-8 bytes (> 4 MiB)
  assert.ok(overLimitUtf8.length < 4 * 1024 * 1024);
  await assert.rejects(tabA.full.appendBackupRestoreChunk(utf8Session.restoreToken, 0, overLimitUtf8), /exceeds its allowed size/i);
  await tabA.full.abortBackupRestore(utf8Session.restoreToken);

  // 3. bindBackupRestore streams dense multi-byte Unicode + emoji safely within strict UTF-8 byte bounds.
  const unicodeDb = seedDb('Unicode 😀📚 日本語');
  const unicodeJson = JSON.stringify(createBackup(unicodeDb));
  const blob = new Blob([unicodeJson], { type: 'application/json' });
  const listeners = {};
  const input = { files: [blob], disabled: false, value: 'unicode.json', addEventListener(t, fn) { listeners[t] = fn; } };
  const status = { textContent: '', setAttribute() {}, classList: { add() {}, remove() {} } };
  const encoder = new TextEncoder();
  const observedChunkBytes = [];
  bindBackupRestore({
    input,
    status,
    chunkedRestore: {
      begin: tabA.full.beginBackupRestore,
      append: async (token, index, chunk) => {
        observedChunkBytes.push(encoder.encode(chunk).length);
        return tabA.full.appendBackupRestoreChunk(token, index, chunk);
      },
      validate: tabA.full.validateBackupRestore,
      commit: tabA.full.commitBackupRestore,
      abort: tabA.full.abortBackupRestore,
      getDigest: tabA.full.getLibraryRevisionDigest,
      chunkBytes: 128
    },
    refresh: async () => {},
    prompt: () => ({ result: Promise.resolve(true), cancel() {} }),
    paint: async () => {}
  });
  await listeners.change();
  assert.equal(status.textContent, 'Backup restored.');
  assert.ok(observedChunkBytes.length > 5);
  assert.ok(observedChunkBytes.every(b => b <= 128), `every chunk must be <= 128 UTF-8 bytes, got max ${Math.max(...observedChunkBytes)}`);
  const restoredTitle = Object.values(area.values[DATABASE_STORAGE_KEY].providerItems).find(i => i.provider === 'humble').title;
  assert.match(restoredTitle, /Unicode 😀📚 日本語/u);
});

test('Phase 1C integrated acceptance: chunked readCommittedLibraryView and exportBackupBlobFromClient handle inline and >4 MiB libraries with owner isolation', async () => {
  // Small library: inline fast path (1 IPC call, no readToken).
  const smallDb = seedDb('Small');
  const smallArea = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(smallDb) });
  const smallWriter = createStorageWriter(smallArea, Promise.resolve(), { cacheQuerySnapshots: true });
  const smallTab = makeBridge(smallWriter, { tab: { id: 1 }, documentId: 'doc-small' });

  const smallView = await readCommittedLibraryView(smallTab.full);
  assert.ok(equalDatabaseData(smallView.database, smallDb));
  assert.equal(smallTab.messages.filter(m => m.operation === 'readChunkedSlice').length, 0, 'small DB must use inline fast path');

  const smallBlob = await exportBackupBlobFromClient(smallTab.full);
  const parsedSmall = JSON.parse(await smallBlob.text());
  assert.equal(typeof parsedSmall.exportedAt, 'string');
  assert.ok(equalDatabaseData(parsedSmall.database, smallDb));

  // Large library (> 4 MiB JSON): multi-chunk read path + owner isolation + clean close.
  const largeDb = createEmptyDatabase();
  const pad = 'A'.repeat(400);
  for (let i = 0; i < 6500; i += 1) {
    const item = normalizeProviderItem({
      provider: 'humble',
      providerItemId: `large-${i}`,
      title: `Large Volume ${i} 日本語 ${pad}`,
      mediaType: 'book',
      ownership: 'owned',
      metadata: { authors: ['Benchmark Author'] }
    });
    largeDb.providerItems[item.id] = item;
  }
  const validatedLarge = validateDatabase(largeDb);
  const largeArea = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(validatedLarge) });
  const largeWriter = createStorageWriter(largeArea, Promise.resolve(), { cacheQuerySnapshots: true });
  const tabA = makeBridge(largeWriter, { tab: { id: 30 }, documentId: 'doc-large-A' });
  const tabB = makeBridge(largeWriter, { tab: { id: 31 }, documentId: 'doc-large-B' });

  // Owner isolation on staged readToken.
  const staged = await tabA.full.beginChunkedRead('committedView', null);
  assert.equal(staged.inline, false);
  assert.ok(staged.chunkCount >= 2, `expected >= 2 chunks, got ${staged.chunkCount}`);
  await assert.rejects(tabB.full.readChunkedSlice(staged.readToken, 0), /belongs to another page context/i);
  await assert.rejects(tabB.full.closeChunkedRead(staged.readToken), /belongs to another page context/i);
  await tabA.full.closeChunkedRead(staged.readToken);

  // Full chunked readCommittedLibraryView round-trip.
  tabA.messages.length = 0;
  const largeView = await readCommittedLibraryView(tabA.full);
  assert.equal(Object.keys(largeView.database.providerItems).length, 6500);
  assert.ok(equalDatabaseData(largeView.database, validatedLarge));
  const viewSlices = tabA.messages.filter(m => m.operation === 'readChunkedSlice');
  assert.ok(viewSlices.length >= 2);
  const maxViewMsg = Math.max(...tabA.messages.map(m => Math.max(m.reqBytes, m.resBytes)));
  assert.ok(maxViewMsg < 5 * 1024 * 1024, `every chunked view message must be < 5 MiB (got ${maxViewMsg} B)`);

  // Full chunked exportBackupBlobFromClient round-trip.
  tabA.messages.length = 0;
  const largeBlob = await exportBackupBlobFromClient(tabA.full);
  const parsedLarge = JSON.parse(await largeBlob.text());
  assert.equal(typeof parsedLarge.exportedAt, 'string');
  assert.equal(Object.keys(parsedLarge.database.providerItems).length, 6500);
  assert.ok(equalDatabaseData(parsedLarge.database, validatedLarge));
  const maxExportMsg = Math.max(...tabA.messages.map(m => Math.max(m.reqBytes, m.resBytes)));
  assert.ok(maxExportMsg < 5 * 1024 * 1024, `every chunked export message must be < 5 MiB (got ${maxExportMsg} B)`);
});

test('Phase 1C integrated acceptance: differential validation of skipFullValidation mutation paths matches oracle with 0 validation passes and falls back on external change', async () => {
  const initial = seedDb('Diff');
  const book = Object.values(initial.providerItems).find(i => i.provider === 'humble');
  const koboBook = Object.values(initial.providerItems).find(i => i.provider === 'kobo');
  const koboProfileId = initial.providers.kobo.activeProfileId;

  const fastArea = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(initial) });
  const oracleArea = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(initial) });
  const fastWriter = createStorageWriter(fastArea, Promise.resolve(), { cacheQuerySnapshots: true });
  const oracleWriter = createStorageWriter(oracleArea, Promise.resolve(), { cacheQuerySnapshots: false });

  // Prime committed validation on fastWriter.
  await fastWriter.getQueryDatabase();

  const makeTiming = () => {
    const spans = [];
    return {
      spans,
      begin(name) { spans.push(name); return () => {}; },
      span(name, fn) { spans.push(name); return fn(); }
    };
  };

  const runOps = async (w, timing) => {
    await w.execute('saveTitleAliases', [book.recordRef, ['Diff Alias One', 'Diff Alias Two']], timing);
    const rev = await w.execute('saveOwnershipReview', [koboBook.recordRef, { ownership: 'owned', note: 'Verified receipt', evidenceDate: '2026-10-12', sourceUrl: '', expiresAt: null }, null], timing);
    const revRef = rev.ownershipReviews[koboBook.recordRef].reviewRef;
    await w.execute('removeOwnershipReview', [koboBook.recordRef, revRef], timing);
    await w.execute('saveOwnershipCorrections', [
      [{ recordRef: koboBook.recordRef, provider: 'kobo', profileId: koboProfileId, expectedReviewRef: null }],
      { ownership: 'owned', note: 'Batch verified' }
    ], timing);
    await w.execute('saveReadingState', [koboBook.recordRef, { status: 'reading', progress: 40, downloaded: true, access: 'accessible' }, null], timing);
    await w.execute('saveOwnershipPolicy', [{ allOwned: true }], timing);
  };

  const fastTiming = makeTiming();
  await runOps(fastWriter, fastTiming);
  assert.equal(fastTiming.spans.filter(s => s === 'read_validation').length, 0, 'fast skipFullValidation path must run 0 read validations');
  assert.equal(fastTiming.spans.filter(s => s === 'persist_validation').length, 0, 'fast skipFullValidation path must run 0 persist validations');

  await runOps(oracleWriter, makeTiming());
  // Differential equivalence against fresh validateDatabase() (exact) and oracleWriter (ignoring per-run UUIDs/timestamps).
  const revalidated = validateDatabase(structuredClone(fastArea.values[DATABASE_STORAGE_KEY]));
  assert.ok(equalDatabaseData(fastArea.values[DATABASE_STORAGE_KEY], revalidated), 'skipFullValidation DB must equal validateDatabase(DB) identically');
  const stripEphemeral = (db) => JSON.parse(JSON.stringify(db, (k, v) => ['reviewRef', 'revisionRef', 'updatedAt', 'accessCheckedAt', 'confirmedAt'].includes(k) ? '<ephemeral>' : v));
  assert.deepEqual(stripEphemeral(fastArea.values[DATABASE_STORAGE_KEY]), stripEphemeral(oracleArea.values[DATABASE_STORAGE_KEY]), 'skipFullValidation DB must match fully validated oracle');

  // Simulate external storage mutation: fastWriter must detect mismatch and fall back to full validation!
  const external = structuredClone(fastArea.values[DATABASE_STORAGE_KEY]);
  external.ownershipPolicy.allOwned = false;
  fastArea.values[DATABASE_STORAGE_KEY] = external;
  const extTiming = makeTiming();
  await fastWriter.execute('saveTitleAliases', [book.recordRef, ['After External Change']], extTiming);
  assert.ok(extTiming.spans.filter(s => s === 'read_validation').length >= 1, 'external storage change must trigger full read validation');
  assert.equal(fastArea.values[DATABASE_STORAGE_KEY].ownershipPolicy.allOwned, false, 'external change must be preserved, not overwritten');
});

test('Phase 1C integrated acceptance: overlapping compact mutations preserve all independent updates without stale UI overwrites', async () => {
  const initial = seedDb('Overlap');
  const book = Object.values(initial.providerItems).find(i => i.provider === 'humble');
  const koboBook = Object.values(initial.providerItems).find(i => i.provider === 'kobo');
  const area = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(initial) });
  const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
  await writer.getQueryDatabase();
  const { compact } = makeBridge(writer);

  let uiDb = structuredClone(initial);
  const [r1, r2, r3] = await Promise.all([
    compact.saveOwnershipPolicy({ allOwned: true }),
    compact.saveTitleAliases(book.recordRef, ['Concurrent Alias']),
    compact.saveReadingState(koboBook.recordRef, { status: 'completed', progress: 100, downloaded: true, access: 'accessible' }, null)
  ]);
  for (const res of [r1, r2, r3]) {
    assert.equal(res.format, MUTATION_DELTA_FORMAT);
    uiDb = applyMutationDelta(uiDb, res);
  }
  assert.ok(equalDatabaseData(uiDb, area.values[DATABASE_STORAGE_KEY]), 'applying overlapping compact deltas must converge identically to authoritative DB');
  assert.equal(uiDb.ownershipPolicy.allOwned, true);
  assert.deepEqual(uiDb.titleAliases[book.recordRef].titles, ['Concurrent Alias']);
  assert.equal(uiDb.readingStates[koboBook.recordRef].status, 'completed');
});
