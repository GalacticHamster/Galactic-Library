// SPDX-License-Identifier: GPL-3.0-or-later
// Direct upgrades of accumulated real-runtime state. The fixtures were produced by
// the released GL 1.1.0 and 1.2.0 implementations themselves
// (scripts/generate-upgrade-fixture.mjs): full and repeated unchanged scans with
// completion receipts, a pending observation, an interrupted scan lease, two
// profiles, a legacy console binding and user corrections. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { providerCheckDigest } from '../src/lib/provider-scan-checks.js';
import { OBSERVATION_KEY } from '../src/lib/observation-overlays.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';
import { contained } from './observation-containment-assert.js';

const fixture = version => JSON.parse(readFileSync(new URL(`./fixtures/upgrade/gl-${version}-accumulated.json`, import.meta.url), 'utf8'));
function memory(values) {
  let databaseWrites = 0;
  const area = {
    get: async defaults => { const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults); const out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
    set: async patch => { if (Object.hasOwn(patch, DATABASE_STORAGE_KEY)) databaseWrites++; Object.assign(values, structuredClone(patch)); },
    remove: async keys => { for (const k of [keys].flat()) delete values[k]; },
  };
  return { area, values, get databaseWrites() { return databaseWrites; } };
}
const worker = mem => createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true });

for (const version of ['1.1.0', '1.2.0']) {
  test(`upgrade: accumulated GL ${version} state loads, keeps user data and resumes normal operation`, async () => {
    const { stored, summary } = fixture(version);
    assert.equal(summary.schema, 13); assert.equal(summary.observations.kind, 'active'); assert(summary.observations.packet && summary.observations.completions > 0, 'fixture carries receipts and a pending observation');
    const original = structuredClone(stored[DATABASE_STORAGE_KEY]), mem = memory(structuredClone(stored)), writer = worker(mem);
    const view = await writer.getCommittedLibraryView();
    assert.equal(view.libraryHealth, undefined, 'no degraded state for valid accumulated data');
    const db = await writer.getDatabase();
    assert.equal(db.schemaVersion, 14);
    // Identity and user-maintained state survive.
    for (const [id, item] of Object.entries(original.providerItems)) { assert.equal(db.providerItems[id]?.recordRef, item.recordRef, id); assert.equal(db.providerItems[id].title, item.title); }
    for (const key of ['titleAliases', 'ownershipReviews', 'manualMatchDecisions', 'readingStates']) assert.deepEqual(db[key], original[key], key);
    assert.equal(Object.keys(db.providerProfiles).length, Object.keys(original.providerProfiles).length);
    // Pending observations were folded and the envelope belongs to the saved catalog.
    assert.equal(mem.values[OBSERVATION_KEY].packet, null);
    assert.equal(mem.values[OBSERVATION_KEY].baseDigest, await providerCheckDigest(mem.values[DATABASE_STORAGE_KEY]));
    // Idempotent: a restarted worker needs no further repair write.
    const writes = mem.databaseWrites; await worker(mem).getCommittedLibraryView(); assert.equal(mem.databaseWrites, writes);
    // Phase 2F console migration completes; no raw console fingerprint remains.
    assert.equal((await worker(mem).execute('migrateConsoleAccountBindings')).migrated, 1);
    assert(!JSON.stringify(mem.values[DATABASE_STORAGE_KEY]).includes('1'.repeat(64)));
    // Ordinary writes work, including a new scan after the interrupted lease.
    const next = worker(mem);
    await next.mergeProviderItems('steam', [{ providerItemId: '9999', title: 'Synthetic later purchase', mediaType: 'game', ownership: 'owned' }], { profileLabel: 'Personal' });
    assert(Object.values((await next.getDatabase()).providerItems).some(i => i.providerItemId === '9999'));
    // Backups of the upgraded library restore.
    await next.restoreDatabase(parseBackup(createBackup(await next.getDatabase())));
  });

  test(`upgrade: damaged observation metadata in accumulated GL ${version} state is contained, never committed`, async () => {
    const { stored } = fixture(version), values = structuredClone(stored);
    values[OBSERVATION_KEY].baseDigest = 'f'.repeat(64); if (values[OBSERVATION_KEY].packet) values[OBSERVATION_KEY].packet.baseDigest = 'f'.repeat(64);
    const before = structuredClone(values), mem = memory(values);
    const view = await contained({ writer: worker(mem) });
    assert.equal(Object.keys(view.providerItems).length, Object.keys(before[DATABASE_STORAGE_KEY].providerItems).length);
    assert.deepEqual(mem.values, before, 'nothing was repaired, discarded or written');
  });
}

// Review F7: persisted companion feeds and an interrupted feed upload, produced by the
// historical releases themselves, survive the upgrade without being committed or lost.
const COMPANION = 'abcdefghijklmnopabcdefghijklmnop';
const reminder = n => ({ itemRef: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`, title: `Synthetic reminder ${n}`, mediaType: 'game', keyStatus: 'unrevealed', expiresAt: null, checkedAt: '2026-06-01T00:00:00.000Z', purchaseEvidence: 'confirmed', activationStatus: 'unknown' });
for (const version of ['1.1.0', '1.2.0']) {
  test(`upgrade: companion feeds and an interrupted feed upload from GL ${version} survive the upgrade`, async () => {
    const { stored, summary } = fixture(version);
    assert.deepEqual(summary.companionFeeds, [2]); assert.deepEqual(summary.feedUploads, [{ count: 3, received: 2 }], 'fixture carries a feed and an interrupted upload');
    const feeds = structuredClone(stored[DATABASE_STORAGE_KEY].companionFeeds), upload = structuredClone(Object.values(stored.galacticLibraryCompanionFeedUploads)[0]);
    const mem = memory(structuredClone(stored)), writer = worker(mem);
    assert.equal((await writer.getCommittedLibraryView()).libraryHealth, undefined);
    assert.deepEqual((await writer.getDatabase()).companionFeeds, feeds, 'saved reminders and their local references are kept');
    // The interrupted upload never becomes a feed: committing it is refused and nothing changes.
    await assert.rejects(writer.commitCompanionFeed(COMPANION, upload.uploadToken), /expired|incomplete|superseded/);
    assert.deepEqual(mem.values[DATABASE_STORAGE_KEY].companionFeeds, feeds);
    // A fresh transfer after the upgrade replaces the feed and keeps local references stable.
    const next = worker(mem), { uploadToken } = await next.beginCompanionFeed(COMPANION, { profileLabel: 'Personal', count: 2, coverage: 'complete', sentAt: '2026-07-01T00:00:00.000Z' });
    await next.appendCompanionFeed(COMPANION, uploadToken, 0, [reminder(1), reminder(3)]);
    await next.commitCompanionFeed(COMPANION, uploadToken);
    const after = Object.values((await next.getDatabase()).companionFeeds)[0], before = Object.values(feeds)[0];
    assert.equal(after.entries.find(e => e.itemRef === reminder(1).itemRef).localRef, before.entries.find(e => e.itemRef === reminder(1).itemRef).localRef, 'an existing reminder keeps its local reference');
    assert.deepEqual(after.entries.map(e => e.itemRef).sort(), [reminder(1).itemRef, reminder(3).itemRef]);
  });
}
