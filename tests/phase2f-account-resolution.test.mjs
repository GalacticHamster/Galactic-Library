// SPDX-License-Identifier: GPL-3.0-or-later
// Phase 2F: console account bindings migrate from unsalted fingerprints to keyed
// values, and affirmative different-account evidence is user-resolvable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { completeProviderSnapshot, completedScope } from '../src/lib/provider-snapshot.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { INSTALL_SECRET_META_KEY, consoleAccountKey, evaluateAccountBinding } from '../src/lib/account-binding.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';

const fpA = 'a'.repeat(64), fpB = 'b'.repeat(64), fpX = 'c'.repeat(64);
const MIGRATION_KEY = 'galacticLibraryConsoleBindingMigration';

function memory(initial = {}, { failDatabaseWrites = 0 } = {}) {
  const data = structuredClone(initial);
  let failures = failDatabaseWrites, databaseWrites = 0;
  const area = {
    async get(keys) {
      if (keys === null || keys === undefined) return structuredClone(data);
      if (typeof keys === 'string') return { [keys]: structuredClone(data[keys]) };
      if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, structuredClone(data[k])]));
      const out = {};
      for (const [k, def] of Object.entries(keys)) out[k] = Object.hasOwn(data, k) ? structuredClone(data[k]) : structuredClone(def);
      return out;
    },
    async set(patch) {
      if (Object.hasOwn(patch, DATABASE_STORAGE_KEY)) { if (failures > 0) { failures--; throw Error('Synthetic quota failure'); } databaseWrites++; }
      Object.assign(data, structuredClone(patch));
    },
    async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k]; },
  };
  return { area, data, get databaseWrites() { return databaseWrites; } };
}
const nintendo = id => ({
  provider: 'nintendo', providerItemId: id, title: 'Synthetic card ' + id, mediaType: 'game', ownership: 'owned',
  metadata: { cardId: id, applicationId: '0100000000000001', accessBasis: 'account-owned-virtual-game-card', productKind: 'game', isHidden: false, isLending: false, isPartialLending: false, hasApplication: true, hasAddOnContents: false, hasReleasedApplication: true },
});
const snap = items => completeProviderSnapshot('nintendo', items, [completedScope('non-hidden-virtual-cards', items.length, items.length, 'reported-count')]);

// A library saved by an earlier release: two Nintendo accounts with unsalted fingerprints.
function legacyLibrary() {
  const db = createEmptyDatabase();
  const a = newProviderProfile('nintendo', 'Main'), b = newProviderProfile('nintendo', 'Family');
  a.sourceAccountFingerprint = fpA; b.sourceAccountFingerprint = fpB;
  for (const [profile, card] of [[a, 'card-a'], [b, 'card-b']]) {
    profile.state = { connected: true, lastSync: '2026-01-01T00:00:00.000Z', fullSyncAt: '2026-01-01T00:00:00.000Z', syncMode: 'full', recordCount: 1 };
    db.providerProfiles[profile.profileId] = profile;
    const item = normalizeProviderItem({ ...nintendo(card), profileId: profile.profileId }, '2026-01-01T00:00:00.000Z', { profileKeySpace: profile.keySpace });
    db.providerItems[item.id] = item;
  }
  db.providers.nintendo = { ...a.state, activeProfileId: a.profileId, profileLabel: a.nickname };
  return { db: validateDatabase(db), a: a.profileId, b: b.profileId };
}
const noRawFingerprint = data => { const text = JSON.stringify(data); for (const fp of [fpA, fpB, fpX]) assert(!text.includes(fp), 'A raw console fingerprint reached storage'); };

test('Phase 2F: one-time migration keys legacy console fingerprints, preserves isolation and records completion only after the save', async () => {
  const { db, a, b } = legacyLibrary();
  const mem = memory({ [DATABASE_STORAGE_KEY]: db });
  const writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  const result = await writer.execute('migrateConsoleAccountBindings');
  assert.equal(result.migrated, 2);
  noRawFingerprint(mem.data);
  const secret = mem.data[INSTALL_SECRET_META_KEY];
  const saved = mem.data[DATABASE_STORAGE_KEY].providerProfiles;
  assert.equal(saved[a].accountBinding.hmac, await consoleAccountKey(secret, 'nintendo', fpA));
  assert.equal(saved[b].accountBinding.hmac, await consoleAccountKey(secret, 'nintendo', fpB));
  assert.equal(saved[a].accountBinding.secretId, secret.secretId);
  assert.deepEqual(Object.values(mem.data[DATABASE_STORAGE_KEY].providerItems).map(i => i.title).sort(), ['Synthetic card card-a', 'Synthetic card card-b']);
  assert.deepEqual(mem.data[MIGRATION_KEY], { version: 1 });
  // Idempotent: the completed flag avoids another library read or write.
  const writes = mem.databaseWrites;
  assert.equal((await writer.execute('migrateConsoleAccountBindings')).migrated, 0);
  assert.equal(mem.databaseWrites, writes);
  // Isolation survives: the Main account scanning under the Family label is recognised.
  await assert.rejects(writer.beginProviderScan('nintendo', 'Family', 'full', true, 1, null, false, fpA), err => err.code === 'matched-other-profile' && err.matchedProfileId === a);
  await assert.rejects(writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpX), err => err.code === 'account-mismatch' && err.userResolvable === true);
  // Ordinary update of the same account remains automatic and read-only at start.
  const scan = await writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpA);
  const after = await writer.commitProviderScan('nintendo', [nintendo('card-a')], { syncMode: 'full' }, snap([nintendo('card-a')]), scan.scanToken, 1, false, fpA);
  assert.equal(after.providerProfiles[a].accountBinding.hmac, saved[a].accountBinding.hmac);
  noRawFingerprint(mem.data);
});

test('Phase 2F: interrupted or failed migration retains the legacy value and retries with the same secret', async () => {
  const { db, a } = legacyLibrary();
  const mem = memory({ [DATABASE_STORAGE_KEY]: db }, { failDatabaseWrites: 1 });
  const writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  await assert.rejects(writer.execute('migrateConsoleAccountBindings'), /quota/);
  assert.equal(mem.data[DATABASE_STORAGE_KEY].providerProfiles[a].sourceAccountFingerprint, fpA, 'Failed write must leave saved data unchanged');
  assert.equal(mem.data[MIGRATION_KEY], undefined, 'Completion must not be recorded before the save');
  const secret = structuredClone(mem.data[INSTALL_SECRET_META_KEY]);
  assert.ok(secret, 'The secret is persisted before any database write that references it');
  // Next worker start retries; the persisted secret is reused.
  const restarted = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  assert.equal((await restarted.execute('migrateConsoleAccountBindings')).migrated, 2);
  assert.deepEqual(mem.data[INSTALL_SECRET_META_KEY], secret);
  assert.equal(mem.data[DATABASE_STORAGE_KEY].providerProfiles[a].accountBinding.hmac, await consoleAccountKey(secret, 'nintendo', fpA));
  noRawFingerprint(mem.data);
});

test('Phase 2F: a missing or regenerated install secret never blocks an ordinary single-account console update', async () => {
  const { db, a, b } = legacyLibrary();
  delete db.providerProfiles[b]; for (const [id, item] of Object.entries(db.providerItems)) if (item.profileId === b) delete db.providerItems[id];
  const mem = memory({ [DATABASE_STORAGE_KEY]: validateDatabase(db) });
  const writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  await writer.execute('migrateConsoleAccountBindings');
  const oldHmac = mem.data[DATABASE_STORAGE_KEY].providerProfiles[a].accountBinding.hmac;
  delete mem.data[INSTALL_SECRET_META_KEY];
  const restarted = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  // Even a different account is not affirmative evidence when the old binding cannot be checked.
  const scan = await restarted.beginProviderScan('nintendo', 'Main', 'incremental', false, 1, null, false, fpA);
  const saved = await restarted.commitProviderScan('nintendo', [nintendo('card-a')], { syncMode: scan.forceFull ? 'full' : 'incremental' }, snap([nintendo('card-a')]), scan.scanToken, 1, false, fpA);
  const binding = saved.providerProfiles[a].accountBinding;
  assert.equal(binding.status, 'verified'); assert.notEqual(binding.hmac, oldHmac);
  assert.equal(binding.secretId, mem.data[INSTALL_SECRET_META_KEY].secretId);
  await assert.rejects(restarted.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpX), err => err.code === 'account-mismatch');
});

test('Phase 2F: backups contain no console account value; old backups are keyed on restore; restored single accounts continue', async () => {
  const { db, a, b } = legacyLibrary();
  // An old backup (earlier release) still carries the unsalted fingerprints.
  const oldBackup = { format: 'galactic-library-backup', version: 1, exportedAt: '2026-01-02T00:00:00.000Z', database: db };
  const current = createBackup(db);
  noRawFingerprint(current);
  for (const id of [a, b]) assert.deepEqual({ status: current.database.providerProfiles[id].accountBinding.status, hmac: current.database.providerProfiles[id].accountBinding.hmac }, { status: 'needs-reverify', hmac: null });
  const mem = memory();
  const writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  await writer.restoreDatabase(parseBackup({ ...current, ...oldBackup, format: current.format, version: current.version }));
  noRawFingerprint(mem.data);
  const saved = mem.data[DATABASE_STORAGE_KEY].providerProfiles;
  assert.equal(saved[a].accountBinding.status, 'verified', 'Old backup fingerprints become keyed bindings for this installation');
  await assert.rejects(writer.beginProviderScan('nintendo', 'Family', 'full', true, 1, null, false, fpA), err => err.code === 'matched-other-profile');
  // A current backup restores as needs-reverify; continuity applies and the next scan rebinds.
  const mem2 = memory(), writer2 = createStorageWriter(mem2.area, Promise.resolve(), { cacheQuerySnapshots: true });
  await writer2.restoreDatabase(parseBackup(current));
  const scan = await writer2.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpA);
  const after = await writer2.commitProviderScan('nintendo', [nintendo('card-a')], { syncMode: 'full' }, snap([nintendo('card-a')]), scan.scanToken, 1, false, fpA);
  assert.equal(after.providerProfiles[a].accountBinding.status, 'verified');
  assert.equal(after.providerProfiles[b].accountBinding.status, 'needs-reverify', 'Another profile is never rebound by this scan');
  assert.equal(Object.keys(after.providerItems).length, 2);
});

test('Phase 2F: stale confirmations, mid-scan account changes and pre-upgrade leases are handled safely', async () => {
  const { db, a } = legacyLibrary();
  const mem = memory({ [DATABASE_STORAGE_KEY]: db });
  const writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  // A lease written by an earlier worker holds the raw fingerprint; it still commits for the same account.
  const lease = await writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpA);
  const scans = mem.data.galacticLibraryProviderScans; scans.nintendo.sourceAccountFingerprint = fpA;
  const legacyDb = await writer.commitProviderScan('nintendo', [nintendo('card-a')], { syncMode: 'full' }, snap([nintendo('card-a')]), lease.scanToken, 1, false, fpA);
  assert.equal(legacyDb.providerProfiles[a].sourceAccountFingerprint, undefined, 'Commit migrates the legacy profile value');
  assert(!JSON.stringify(mem.data.galacticLibraryProviderScans ?? {}).includes(fpA), 'Leases never keep the raw fingerprint after commit');
  // Replacement confirmation belongs to one lease; a newer scan supersedes it.
  const confirmed = await writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpX, true);
  await writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpA);
  await assert.rejects(writer.commitProviderScan('nintendo', [nintendo('card-x')], { syncMode: 'full' }, snap([nintendo('card-x')]), confirmed.scanToken, 1, false, fpX), /superseded/);
  // Account change between start and save always aborts, even with replacement confirmed.
  const replacing = await writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpX, true);
  await assert.rejects(writer.commitProviderScan('nintendo', [nintendo('card-x')], { syncMode: 'full' }, snap([nintendo('card-x')]), replacing.scanToken, 1, false, fpB), /account changed/);
  assert.equal(Object.keys(mem.data[DATABASE_STORAGE_KEY].providerItems).length, 2);
});

test('Phase 2F: overlapping purchases and missing identity never establish account identity', async () => {
  const secret = { version: 1, secretId: '00000000-0000-4000-8000-000000000009', secretHex: 'd'.repeat(64) };
  const profiles = [{ provider: 'steam', profileId: 'p1', accountBinding: { status: 'needs-reverify', hmac: null, secretId: null, strength: 'account-id' } }];
  const overlap = await evaluateAccountBinding({ provider: 'steam', profiles, activeProfileId: 'p1', rawAccountId: 'synthetic', purchaseOverlapCount: 500, installSecret: secret });
  assert.equal(overlap.decision, 'continuity-assumed-reverify'); assert.equal(overlap.needsBind, false, 'Overlap alone never rebinds');
  const missing = await evaluateAccountBinding({ provider: 'steam', profiles, activeProfileId: 'p1', rawAccountId: null, installSecret: secret });
  assert.equal(missing.allowReplace, true); assert.equal(missing.userResolvable, false);
});
