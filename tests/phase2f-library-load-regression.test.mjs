// SPDX-License-Identifier: GPL-3.0-or-later
// Regression: a GL 1.2.0-format (schema v13) library holding an active observation
// envelope failed to load after upgrade ("Saved observation information is damaged
// ..."). The read-time repair validated the envelope against an empty library.
// Synthetic, sanitized data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createEmptyDatabase, normalizeProviderItem } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { providerCheckDigest } from '../src/lib/provider-scan-checks.js';
import { activeObservationEnvelope, OBSERVATION_REGISTRATION } from '../src/lib/observation-transactions.js';
import { OBSERVATION_KEY, OBSERVATION_HEAD_KEY, consolidateObservations } from '../src/lib/observation-overlays.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';
import { contained } from './observation-containment-assert.js';
import { observationEntry, observationDate } from './observation-fixture.js';

const AT = '2026-10-01T00:00:00.000Z', uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// A raw schema-13 library as GL 1.2.0 saved it: no entitlement field, Kobo library
// presence still 'unknown', a legacy console fingerprint and a user correction.
function v13Library() {
  const steam = newProviderProfile('steam', 'Main'), kobo = newProviderProfile('kobo', 'Books'), xbox = newProviderProfile('xbox', 'Console');
  xbox.sourceAccountFingerprint = 'a'.repeat(64);
  const db = createEmptyDatabase(); db.schemaVersion = 13;
  const items = [
    normalizeProviderItem({ provider: 'steam', profileId: steam.profileId, providerItemId: '620', title: 'Synthetic game', mediaType: 'game', ownership: 'owned' }, AT, { profileKeySpace: steam.keySpace }),
    normalizeProviderItem({ provider: 'kobo', profileId: kobo.profileId, providerItemId: 'k-1', title: 'Synthetic book', mediaType: 'book', ownership: 'unknown', metadata: { ownershipBasis: 'library-presence-only' } }, AT, { profileKeySpace: kobo.keySpace }),
    normalizeProviderItem({ provider: 'xbox', profileId: xbox.profileId, providerItemId: '9N0000000001', title: 'Synthetic console game', mediaType: 'game', ownership: 'owned', metadata: { productId: '9N0000000001', source: 'xbox-web-library', accessBasis: 'personal-owned-web-catalog', accessTypes: [1] } }, AT, { profileKeySpace: xbox.keySpace }),
  ];
  for (const profile of [steam, kobo, xbox]) {
    profile.state = { connected: true, lastSync: AT, fullSyncAt: AT, syncMode: 'full', recordCount: 1, syncHealth: { attemptRef: uuid(profile.provider.length), status: 'succeeded', mode: 'full', attemptedProfileLabel: profile.nickname, startedAt: AT, finishedAt: AT, failureCode: '', retryable: false, failedRequestCount: 0, failedPages: [], retries: null, coverageLimit: '' } };
    db.providerProfiles[profile.profileId] = profile;
    db.providers[profile.provider] = { ...profile.state, activeProfileId: profile.profileId, profileLabel: profile.nickname };
  }
  for (const item of items) { const raw = { ...item, ownership: item.provider === 'kobo' ? 'unknown' : item.ownership }; delete raw.entitlement; db.providerItems[raw.id] = raw; }
  db.ownershipReviews[items[0].recordRef] = { reviewRef: uuid(99), ownership: 'owned', source: 'user-correction', note: 'Keep me', evidenceDate: null, confirmedAt: AT, sourceUrl: '', expiresAt: null };
  return { db, steam, xbox, items };
}
const completion = (profile, fingerprint = null) => ({ provider: profile.provider, profileId: profile.profileId, attemptRef: profile.state.syncHealth.attemptRef, scanToken: uuid(7), tabId: 1, mode: 'full', sourceAccountFingerprint: fingerprint, requestDigest: 'b'.repeat(64) });
function memory(values, { failDatabaseWrites = 0 } = {}) {
  let failures = failDatabaseWrites, databaseWrites = 0;
  const area = {
    get: async defaults => { const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults); const out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
    set: async patch => { if (Object.hasOwn(patch, DATABASE_STORAGE_KEY)) { if (failures > 0) { failures--; throw Error('Synthetic quota failure'); } databaseWrites++; } Object.assign(values, structuredClone(patch)); },
    remove: async keys => { for (const k of [keys].flat()) delete values[k]; },
  };
  return { area, values, get databaseWrites() { return databaseWrites; } };
}
async function savedWithReceipts(options = {}) {
  const library = options.library ?? v13Library(), digest = await providerCheckDigest(library.db);
  const envelope = activeObservationEnvelope(options.foreignDigest ?? digest, options.packet ?? null, uuid(5), [completion(library.steam), completion(library.xbox, 'a'.repeat(64))]);
  return { ...library, values: { [DATABASE_STORAGE_KEY]: structuredClone(library.db), [OBSERVATION_KEY]: envelope, [OBSERVATION_HEAD_KEY]: OBSERVATION_REGISTRATION } };
}
const loadError = /Saved observation information is damaged/;

test('regression: a v13 library with observation receipts loads after upgrade and keeps every record', async () => {
  const { values, items } = await savedWithReceipts();
  const mem = memory(values), writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  const db = await writer.getDatabase();
  assert.equal(db.schemaVersion, 14);
  for (const item of items) { assert.equal(db.providerItems[item.id].recordRef, item.recordRef); assert.equal(db.providerItems[item.id].title, item.title); assert.equal(db.providerItems[item.id].acquiredAt ?? null, item.acquiredAt ?? null); }
  assert.equal(db.providerItems[items[1].id].ownership, 'owned', 'Kobo library presence is migrated as in Phase 2C');
  assert.equal(db.ownershipReviews[items[0].recordRef].note, 'Keep me');
  // The repair committed through the journaled writer: the envelope now belongs to the saved catalog.
  assert.equal(mem.values[DATABASE_STORAGE_KEY].schemaVersion, 14);
  assert.equal(mem.values[OBSERVATION_KEY].kind, 'active');
  assert.equal(mem.values[OBSERVATION_KEY].baseDigest, await providerCheckDigest(mem.values[DATABASE_STORAGE_KEY]));
  // Idempotent: another worker start reads without a further repair write.
  const writes = mem.databaseWrites, again = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  assert.equal((await again.getDatabase()).schemaVersion, 14); assert.equal(mem.databaseWrites, writes);
  // Backups of the repaired library restore normally.
  await again.restoreDatabase(parseBackup(createBackup(await again.getDatabase())));
  assert.equal(Object.keys((await again.getDatabase()).providerItems).length, items.length);
  // The Phase 2F console migration completes on the repaired library.
  assert.equal((await again.execute('migrateConsoleAccountBindings')).migrated, 0, 'restore already keyed the console profile');
});

test('regression: pending observations are folded into the repaired catalog, not discarded', async () => {
  const library = v13Library(), digest = await providerCheckDigest(library.db);
  const packet = consolidateObservations(library.db, digest, null, observationEntry(library.db, 'steam'));
  const { values } = await savedWithReceipts({ packet, library });
  const mem = memory(values), writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  const db = await writer.getDatabase();
  assert.equal(db.providerItems[library.items[0].id].observedAt, observationDate, 'the pending observation date was applied');
  assert.equal(mem.values[DATABASE_STORAGE_KEY].providerItems[library.items[0].id].observedAt, observationDate);
  assert.equal(mem.values[OBSERVATION_KEY].packet, null, 'folded observations are retired with the repair');
});

test('regression: observations that do not belong to the library are still rejected, and nothing changes', async () => {
  const { values } = await savedWithReceipts({ foreignDigest: 'c'.repeat(64) });
  const before = structuredClone(values), mem = memory(values);
  // Still rejected for writes; the committed records stay readable (Presumption of Library Accessibility).
  await contained({ writer: createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true }) }, 'database');
  assert.deepEqual(mem.values, before);
});

test('regression: an interrupted repair leaves the original library and observations, and a retry succeeds', async () => {
  const { values } = await savedWithReceipts();
  // Persistent storage failure (for example a full quota) for every catalog write.
  const before = structuredClone(values), mem = memory(values, { failDatabaseWrites: 1000 });
  // Review F5: the failed repair commit no longer makes reads unavailable. The
  // last committed library is served read-only and the condition is reported.
  const failed = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  assert.equal(Object.keys((await failed.getDatabase()).providerItems).length, Object.keys(before[DATABASE_STORAGE_KEY].providerItems).length);
  assert.deepEqual((await failed.getCommittedLibraryView()).libraryHealth, { kind: 'repair-pending', reason: 'storage' });
  assert.deepEqual(mem.values[DATABASE_STORAGE_KEY], before[DATABASE_STORAGE_KEY]);
  // Storage works again (space freed, browser restarted): the repair commits.
  const retry = createStorageWriter(memory(values).area, Promise.resolve(), { cacheQuerySnapshots: true });
  assert.equal((await retry.getDatabase()).schemaVersion, 14);
  assert.equal(mem.values[OBSERVATION_KEY].baseDigest, await providerCheckDigest(mem.values[DATABASE_STORAGE_KEY]));
});

test('regression: an identity repair proceeds with receipts only, but never discards pending observations', async () => {
  // A missing recordRef is regenerated by validation: a record-identity repair.
  const receipts = await savedWithReceipts();
  const id = receipts.items[0].id; delete receipts.values[DATABASE_STORAGE_KEY].providerItems[id].recordRef;
  receipts.values[OBSERVATION_KEY].baseDigest = await providerCheckDigest(receipts.values[DATABASE_STORAGE_KEY]);
  const mem = memory(receipts.values);
  const db = await createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true }).getDatabase();
  assert.match(db.providerItems[id].recordRef, /^[0-9a-f-]{36}$/u);
  const library = v13Library(); delete library.db.providerItems[library.items[0].id].recordRef;
  const digest = await providerCheckDigest(library.db), packet = consolidateObservations(library.db, digest, null, observationEntry(library.db, 'kobo'));
  const pending = await savedWithReceipts({ library, packet }), before = structuredClone(pending.values), held = memory(pending.values);
  await contained({ writer: createStorageWriter(held.area, Promise.resolve(), { cacheQuerySnapshots: true }) }, 'database');
  assert.deepEqual(held.values, before);
});
