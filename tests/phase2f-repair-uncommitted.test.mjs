// SPDX-License-Identifier: GPL-3.0-or-later
// Independent review findings 3 and 5. A valid historical repair whose commit
// fails (persistent storage failure) must keep browsing, searching, matching and
// backups available from the last committed state, and identities minted by an
// uncommitted repair must never leave as durable references: not in companion
// responses, caches, backups or anything persisted elsewhere. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { providerCheckDigest } from '../src/lib/provider-scan-checks.js';
import { OBSERVATION_KEY } from '../src/lib/observation-overlays.js';
import { parseBackup } from '../src/lib/storage.js';
import { handleExternalApiRequestAsync } from '../src/lib/external-api.js';
import * as companionResponse from '../src/lib/companion-response.js';
// Optional so that the same test runs as a negative control on earlier commits.
const withdrawUncommittedReferences = companionResponse.withdrawUncommittedReferences ?? (value => value);
import { withWorker } from './storage.js';

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/upgrade/gl-1.1.0-accumulated.json', import.meta.url), 'utf8')).stored;
function memory(values) {
  let failing = false, databaseWrites = 0;
  const area = {
    get: async defaults => { const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults); const out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
    set: async patch => { if (failing && Object.hasOwn(patch, DATABASE_STORAGE_KEY)) throw Error('QUOTA_BYTES quota exceeded'); if (Object.hasOwn(patch, DATABASE_STORAGE_KEY)) databaseWrites++; Object.assign(values, structuredClone(patch)); },
    remove: async keys => { for (const k of [keys].flat()) delete values[k]; },
  };
  return { area, values, set failing(value) { failing = value; }, get databaseWrites() { return databaseWrites; } };
}
const writerFor = mem => createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true });
const match = (writer, title, mediaType = 'game') => writer.getQueryDatabase().then(async db => withdrawUncommittedReferences(await handleExternalApiRequestAsync(db, { type: 'MATCH_ITEMS', apiVersion: 2, items: [{ title, mediaType }] }), writer.uncommittedIdentities?.(db)));
const backupOf = async writer => { const read = await writer.beginChunkedRead('backupExport'); assert(read.inline); return JSON.parse(JSON.stringify(read.payload)); };
// An identity repair: one stored record lacks its recordRef, so validation mints one.
async function identityRepairState() {
  const values = fixture(), db = values[DATABASE_STORAGE_KEY];
  const item = Object.values(db.providerItems).find(i => i.title === 'Synthetic upgrade game 620'); delete item.recordRef;
  values[OBSERVATION_KEY].packet = null; values[OBSERVATION_KEY].baseDigest = await providerCheckDigest(db);
  return { values, itemId: item.id };
}

test('review F5: a persistent storage failure during a valid historical repair keeps the library usable and unchanged', async () => {
  const stored = fixture(), before = structuredClone(stored), mem = memory(structuredClone(stored)); mem.failing = true;
  const writer = writerFor(mem);
  const view = await writer.getCommittedLibraryView();
  assert.deepEqual(view.libraryHealth, { kind: 'repair-pending', reason: 'storage' }, 'the condition is reported');
  assert.equal(Object.keys(view.database.providerItems).length, Object.keys(before[DATABASE_STORAGE_KEY].providerItems).length, 'browsing and searching use every committed record');
  const answer = await match(writer, 'Synthetic upgrade game 730');
  assert.equal(answer.results[0].owned, true, 'storefront matching works');
  assert.equal(answer.results[0].matches[0].itemRef, Object.values(before[DATABASE_STORAGE_KEY].providerItems).find(i => i.title === 'Synthetic upgrade game 730').recordRef, 'committed references stay available');
  const backup = await backupOf(writer);
  assert.equal(backup.scope, 'committed-catalog', 'the backup says it holds the last saved catalog');
  assert.equal(Object.keys(parseBackup(backup).providerItems).length, Object.keys(before[DATABASE_STORAGE_KEY].providerItems).length, 'the backup restores');
  await assert.rejects(writer.saveTitleAliases(answer.results[0].matches[0].itemRef, ['Changed']), /could not save a one-time update/, 'writes stay refused');
  for (let i = 0; i < 3; i++) await writer.getCommittedLibraryView();
  assert.equal(mem.databaseWrites, 0);
  for (const key of Object.keys(before)) assert.deepEqual(mem.values[key], before[key], `${key} is preserved`);
  // Recovery: storage works again; a restarted worker commits the repair.
  mem.failing = false;
  const recovered = writerFor(mem), healthy = await recovered.getCommittedLibraryView();
  assert.equal(healthy.libraryHealth, undefined);
  assert.equal((await recovered.getDatabase()).schemaVersion, 14);
  await recovered.saveTitleAliases(answer.results[0].matches[0].itemRef, ['Changed']);
});

test('review F5: subsequent recovery in the same worker (no restart) after storage recovers', async () => {
  const mem = memory(fixture()); mem.failing = true;
  const writer = writerFor(mem);
  assert.equal((await writer.getCommittedLibraryView()).libraryHealth.kind, 'repair-pending');
  mem.failing = false;
  // A write retries the repair first and then proceeds.
  await writer.mergeProviderItems('steam', [{ providerItemId: '9999', title: 'Synthetic later purchase', mediaType: 'game', ownership: 'owned' }], { profileLabel: 'Personal' });
  assert.equal((await writer.getCommittedLibraryView()).libraryHealth, undefined);
  assert.equal(mem.values[DATABASE_STORAGE_KEY].schemaVersion, 14);
});

test('review F3: identities minted by an uncommitted repair never leave as durable references', async () => {
  const { values, itemId } = await identityRepairState(), before = structuredClone(values), mem = memory(values); mem.failing = true;
  const committedRefs = new Set(Object.values(before[DATABASE_STORAGE_KEY].providerItems).map(i => i.recordRef).filter(Boolean));
  const seen = new Set();
  for (const writer of [writerFor(mem), writerFor(mem)]) { // two workers: a restart in between
    for (let i = 0; i < 3; i++) { // repeated reads
      const view = await writer.getCommittedLibraryView();
      assert.equal(view.libraryHealth.kind, 'repair-pending');
      assert(view.database.providerItems[itemId], 'the affected record is still browsable');
      const answer = await match(writer, 'Synthetic upgrade game 620');
      assert.equal(answer.results[0].owned, true, 'its ownership answer is still given');
      assert.equal(answer.results[0].matches[0].itemRef, null, 'but no uncommitted reference is exposed');
      const other = await match(writer, 'Synthetic upgrade game 730');
      assert(committedRefs.has(other.results[0].matches[0].itemRef), 'committed references stay available');
      seen.add(view.database.providerItems[itemId].recordRef);
    }
    const backup = await backupOf(writer);
    assert.equal(backup.scope, 'committed-catalog');
    assert.equal(backup.database.providerItems[itemId].recordRef, undefined, 'the backup carries the record as stored, without a minted identity');
    for (const item of Object.values(backup.database.providerItems)) if (item.recordRef) assert(committedRefs.has(item.recordRef), 'backups never contain uncommitted identities');
    await assert.rejects(writer.saveTitleAliases([...seen][0], ['x']));
  }
  assert.equal(seen.size, 2, 'the provisional identity is stable within a worker and is not durable across restarts');
  for (const key of Object.keys(before)) assert.deepEqual(mem.values[key], before[key], `${key} was not contaminated`);
  // The committed-catalog backup restores into a fresh browser; restore commits a durable identity.
  const target = memory({}), restorer = writerFor(target);
  await restorer.restoreDatabase(parseBackup(await backupOf(writerFor(mem))));
  const restoredRef = target.values[DATABASE_STORAGE_KEY].providerItems[itemId].recordRef;
  assert.match(restoredRef, /^[0-9a-f-]{36}$/u);
  assert.equal((await match(writerFor(target), 'Synthetic upgrade game 620')).results[0].matches[0].itemRef, restoredRef, 'after restore the reference is durable');
  // Once storage recovers, the repair commits and the reference becomes durable and stable.
  mem.failing = false;
  const ref = (await match(writerFor(mem), 'Synthetic upgrade game 620')).results[0].matches[0].itemRef;
  assert.equal(ref, mem.values[DATABASE_STORAGE_KEY].providerItems[itemId].recordRef);
  assert.equal((await match(writerFor(mem), 'Synthetic upgrade game 620')).results[0].matches[0].itemRef, ref, 'stable after a restart');
});

test('review F3: companions receive no uncommitted reference through the worker, and a feed upload is refused without changes', () => withWorker(async ({ memory: worker, dispatchExternal, pageA, dispatch }) => {
  const companion = 'abcdefghijklmnopabcdefghijklmnop';
  await pageA.saveAllowedExternalClientIds([companion]);
  const { values, itemId } = await identityRepairState();
  Object.assign(worker.values, values);
  const set = worker.area.set; worker.area.set = async patch => { if (Object.hasOwn(patch, DATABASE_STORAGE_KEY)) throw Error('QUOTA_BYTES quota exceeded'); return set(patch); };
  const before = structuredClone(worker.values);
  for (const apiVersion of [1, 2]) {
    const answer = await dispatchExternal({ type: 'MATCH_ITEMS', apiVersion, items: [{ title: 'Synthetic upgrade game 620', mediaType: 'game' }] }, { id: companion });
    assert.equal(answer.ok, true, answer.error); assert.equal(answer.results[0].owned, true);
    assert.equal(answer.results[0].matches[0].itemRef, null, `v${apiVersion} exposes no uncommitted reference`);
  }
  const internal = await dispatch({ type: 'MATCH_ITEMS', apiVersion: 2, items: [{ title: 'Synthetic upgrade game 620', mediaType: 'game' }] }, { id: companion, url: `chrome-extension://${companion}/options.html` });
  assert.equal(internal.results[0].matches[0].itemRef, null, 'internal pages receive none either');
  const begin = await dispatchExternal({ type: 'BEGIN_ENTITLEMENT_FEED', apiVersion: 1, count: 0, coverage: 'complete', sentAt: '2026-10-01T00:00:00.000Z' }, { id: companion });
  assert.notEqual(begin.ok && (await dispatchExternal({ type: 'COMMIT_ENTITLEMENT_FEED', apiVersion: 1, uploadToken: begin.uploadToken }, { id: companion })).ok, true, 'no feed commits on top of an uncommitted repair');
  assert.deepEqual(worker.values[DATABASE_STORAGE_KEY], before[DATABASE_STORAGE_KEY], 'the saved library is unchanged');
  assert(!JSON.stringify(worker.values).includes(JSON.stringify(itemId) + ':{"recordRef'), 'no minted identity was persisted');
  worker.area.set = set;
}, { concurrentQueries: true }));

test('review F3: an identity repair held back by pending observations exposes no minted reference (no storage failure)', async () => {
  // Pending record observations cannot be folded across an identity repair, so
  // the repair is held; this is the condition in which the review reproduced
  // unstable references in MATCH_ITEMS and ordinary backups.
  const values = fixture(), db = values[DATABASE_STORAGE_KEY];
  const item = Object.values(db.providerItems).find(i => i.title === 'Synthetic upgrade game 620'); delete item.recordRef;
  const digest = await providerCheckDigest(db); values[OBSERVATION_KEY].baseDigest = digest; if (values[OBSERVATION_KEY].packet) values[OBSERVATION_KEY].packet.baseDigest = digest;
  const before = structuredClone(values), mem = memory(values), refs = new Set();
  for (const writer of [writerFor(mem), writerFor(mem)]) {
    const answer = await match(writer, 'Synthetic upgrade game 620');
    assert.equal(answer.results[0].owned, true);
    assert.equal(answer.results[0].matches[0].itemRef, null, 'no minted reference in MATCH_ITEMS');
    const backup = await backupOf(writer);
    assert.equal(backup.database.providerItems[item.id].recordRef, undefined, 'no minted reference in the backup');
    refs.add((await writer.getDatabase()).providerItems[item.id].recordRef);
  }
  assert.deepEqual(mem.values, before, 'nothing was written');
  assert.equal(refs.size, 2, 'the provisional reference is not durable');
});
