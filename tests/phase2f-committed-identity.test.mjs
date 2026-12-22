// SPDX-License-Identifier: GPL-3.0-or-later
// Committed-identity policy: no identity minted by a repair that was never saved
// may leave Galactic Library or be stored elsewhere, alone or inside a derived
// reference, while ownership answers and unaffected reminders keep working.
// Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { providerCheckDigest } from '../src/lib/provider-scan-checks.js';
import { OBSERVATION_KEY } from '../src/lib/observation-overlays.js';
import { normalizeProviderItem } from '../src/lib/models.js';
import { handleExternalApiRequest, handleExternalApiRequestAsync } from '../src/lib/external-api.js';
import { purchaseAccounts, purchaseSnapshot, humbleInventory, previewPurchaseSnapshot } from '../src/background/purchase-handoff.js';
import { defaultUiPreferences, UI_PREFERENCES_KEY } from '../src/lib/ui-preferences.js';
import { withWorker } from './storage.js';

const AT = '2026-10-01T00:00:00.000Z', HB = 'abcdefghijklmnopabcdefghijklmnop', UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/giu;
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/upgrade/gl-1.1.0-accumulated.json', import.meta.url), 'utf8')).stored;
const key = (provider, profile, id, title) => normalizeProviderItem({ provider, profileId: profile.profileId, providerItemId: id, title, mediaType: 'game', ownership: 'owned', metadata: { entitlement: 'third-party-key', purchaseId: `order-${id}`, keyStatus: 'unrevealed', keyCheckedAt: AT, expiresAt: '2027-01-01T00:00:00.000Z' } }, AT, { profileKeySpace: profile.keySpace });
/** One of three key reminders belongs to a record stored without a reference. */
async function missingReference() {
  const values = fixture(), db = values[DATABASE_STORAGE_KEY], profile = Object.values(db.providerProfiles).find(p => p.provider === 'humble');
  for (const [id, title] of [['key-1', 'Synthetic affected key'], ['key-2', 'Synthetic intact key'], ['key-3', 'Synthetic other key']]) { const item = key('humble', profile, id, title); db.providerItems[item.id] = item; }
  const affected = Object.values(db.providerItems).find(i => i.title === 'Synthetic affected key'); delete affected.recordRef;
  values[OBSERVATION_KEY].packet = null; values[OBSERVATION_KEY].baseDigest = await providerCheckDigest(db);
  return { values, affected: affected.id, profileId: profile.profileId, title: affected.title };
}
/** A library from before saved accounts: the repair mints the account itself. */
function missingProfile() {
  const item = (id, title, ref) => { const { profileId, ...rest } = key('humble', { profileId: undefined, keySpace: '' }, id, title); return { ...rest, id: `humble:${id}`, recordRef: ref }; };
  const current = item('old-1', 'Synthetic early key', '00000000-0000-4000-8000-000000000101'), earlier = item('old-2', 'Synthetic earlier account key', '00000000-0000-4000-8000-000000000102');
  return { [DATABASE_STORAGE_KEY]: { schemaVersion: 11, providers: { humble: { connected: true, profileLabel: 'Main', lastSync: AT } }, providerItems: { [current.id]: current }, canonicalItems: {}, manualMatchDecisions: {}, contentReviews: {}, editionSeparations: {},
    providerHistory: { [earlier.recordRef]: { item: earlier, profileLabel: 'Second', missingSince: AT, reason: 'profile-switch' } } } };
}
function memory(values) {
  const state = { failing: true };
  return { state, values, area: {
    get: async defaults => { const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults); const out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
    set: async patch => { if (state.failing && Object.hasOwn(patch, DATABASE_STORAGE_KEY)) throw Error('QUOTA_BYTES quota exceeded'); Object.assign(values, structuredClone(patch)); },
    remove: async keys => { for (const k of [keys].flat()) delete values[k]; } } };
}
const writerFor = mem => createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true });
const uuids = value => new Set((JSON.stringify(value) ?? '').match(UUID)?.map(id => id.toLowerCase()) ?? []);
/** Identities of the view that the stored catalog does not contain. */
function minted(view, stored) {
  const known = uuids(stored), named = [...Object.values(view.providerItems).flatMap(i => [i.recordRef, i.profileId]), ...Object.keys(view.providerProfiles)];
  return new Set(named.filter(id => !known.has(id.toLowerCase())));
}
function assertNone(value, ids, label) { const found = uuids(value); for (const id of ids) assert(!found.has(id.toLowerCase()), `${label} carries the uncommitted identity ${id}`); }
const reminders = (db, extra = {}) => handleExternalApiRequest(db, { type: 'GET_REMINDERS', apiVersion: 1, ...extra });
const match = (db, title, apiVersion = 1) => handleExternalApiRequestAsync(db, { type: 'MATCH_ITEMS', apiVersion, items: [{ title, mediaType: 'game' }] });
const attempt = async work => { try { return await work(); } catch (error) { return { error: error.message }; } };

test('committed identity: reminders, matching, purchase sharing and backups across reads, restarts and repair', async () => {
  const { values, affected, profileId, title } = await missingReference(), before = structuredClone(values), mem = memory(values), stamps = new Set(), refs = new Set();
  const committed = new Map(Object.values(before[DATABASE_STORAGE_KEY].providerItems).map(i => [i.title, i.recordRef])), feed = Object.values(before[DATABASE_STORAGE_KEY].companionFeeds)[0];
  for (const writer of [writerFor(mem), writerFor(mem), writerFor(mem)]) for (let read = 0; read < 2; read++) {
    const db = await writer.getQueryDatabase(), ids = minted(db, before[DATABASE_STORAGE_KEY]);
    assert.equal(ids.size, 1, 'one record identity is uncommitted'); refs.add([...ids][0]);
    // Reminders: only the affected record is left out, and paging stays exact.
    const all = reminders(db); assert.equal(all.ok, true); assertNone(all, ids, 'GET_REMINDERS');
    assert(!all.reminders.some(r => r.title === title)); assert(!JSON.stringify(all).includes('undefined'));
    for (const name of ['Synthetic intact key', 'Synthetic other key']) { const row = all.reminders.find(r => r.title === name && r.kind === 'activation'); assert.equal(row.itemRef, committed.get(name)); assert.equal(row.reminderRef, `${committed.get(name)}:activation`); }
    for (const entry of feed.entries) assert(all.reminders.some(r => r.itemRef === entry.localRef && r.reminderRef.startsWith(entry.localRef + ':')), 'companion feed reminders stay');
    const paged = []; for (let offset = 0; offset !== null;) { const page = reminders(db, { offset, limit: 1 }); assert.equal(page.total, all.total); paged.push(...page.reminders); offset = page.nextOffset; }
    assert.deepEqual(paged, all.reminders);
    // Matching: ownership still answered, reference withheld.
    for (const version of [1, 2]) {
      const answer = await match(db, title, version); assertNone(answer, ids, `MATCH_ITEMS v${version}`);
      assert.equal(answer.results[0].owned, true); assert.equal(answer.results[0].matches[0].itemRef, null);
      assert.equal((await match(db, 'Synthetic intact key', version)).results[0].matches[0].itemRef, committed.get('Synthetic intact key'));
    }
    // Purchase sharing: the account's own ID is committed; its stamp must not
    // incorporate the minted reference, or it would change on every restart.
    const accounts = await purchaseAccounts(db, 'humble'); assertNone(accounts, ids, 'purchase accounts');
    const account = accounts.find(a => a.accountRef === profileId); stamps.add(account.stamp);
    const snapshot = await purchaseSnapshot(db, 'humble', profileId); assertNone(snapshot, ids, 'purchase snapshot'); assert(snapshot.records.some(r => r.title === title), 'its purchase is still shared');
    assertNone(await humbleInventory(db, profileId), ids, 'inventory');
    assertNone(await previewPurchaseSnapshot(db, snapshot, { accountRef: profileId, stamp: account.stamp }), ids, 'preview');
    const backup = (await writer.beginChunkedRead('backupExport')).payload; assertNone(backup, ids, 'backup');
    assert.equal((await writer.getCommittedLibraryView()).database.providerItems[affected].title, title, 'still browsable');
  }
  assert(refs.size >= 3, 'every worker mints a different one'); assert.equal(stamps.size, 1, 'the account stamp is stable across restarts');
  assert.deepEqual(mem.values, before, 'nothing was stored');
  // Repair: the reference is committed, appears, and is stable afterwards.
  mem.state.failing = false;
  const seen = [];
  for (const writer of [writerFor(mem), writerFor(mem)]) {
    const db = await writer.getQueryDatabase(), ref = mem.values[DATABASE_STORAGE_KEY].providerItems[affected].recordRef, row = reminders(db).reminders.find(r => r.title === title && r.kind === 'activation');
    assert.equal(row.itemRef, ref); assert.equal(row.reminderRef, `${ref}:activation`); assert.equal((await match(db, title)).results[0].matches[0].itemRef, ref); seen.push(ref);
    for (const [name, value] of committed) if (value) assert.equal(Object.values(db.providerItems).find(i => i.title === name).recordRef, value, 'committed references are unchanged');
  }
  assert.equal(seen[0], seen[1]);
});

test('committed identity: an account minted by the repair is not offered for sharing; its records still answer', async () => {
  const mem = memory(missingProfile()), before = structuredClone(mem.values), profiles = new Set();
  for (const writer of [writerFor(mem), writerFor(mem)]) {
    const db = await writer.getQueryDatabase(), ids = minted(db, before[DATABASE_STORAGE_KEY]); assert(ids.size >= 2, 'both accounts are uncommitted');
    for (const id of Object.keys(db.providerProfiles)) profiles.add(id);
    assert.deepEqual(await purchaseAccounts(db, 'humble'), [], 'no account reference to map');
    for (const id of Object.keys(db.providerProfiles)) { await assert.rejects(purchaseSnapshot(db, 'humble', id), /unavailable/); await assert.rejects(humbleInventory(db, id), /unavailable/); }
    // A record moved back from history keeps the reference it always had.
    for (const title of ['Synthetic early key', 'Synthetic earlier account key']) {
      const answer = await match(db, title);
      assert.equal(answer.results[0].owned, true, title); assertNone(answer, ids, title);
      assert(answer.results[0].matches[0].itemRef.endsWith(title === 'Synthetic early key' ? '101' : '102'));
    }
    const listed = reminders(db); assertNone(listed, ids, 'reminders'); assert.equal(listed.reminders.filter(r => r.kind === 'activation').length, 2);
  }
  assert.equal(profiles.size, 4); assert.deepEqual(mem.values, before);
  mem.state.failing = false;
  const db = await writerFor(mem).getQueryDatabase(), offered = (await purchaseAccounts(db, 'humble')).map(a => a.accountRef).sort();
  assert.deepEqual(offered, Object.keys(mem.values[DATABASE_STORAGE_KEY].providerProfiles).sort());
});

test('committed identity: nothing the writer stores while a repair is uncommitted contains a minted identity', async () => {
  for (const make of [async () => (await missingReference()).values, async () => missingProfile()]) {
    const mem = memory(await make()), before = structuredClone(mem.values), writer = writerFor(mem), db = await writer.getQueryDatabase(), ids = minted(db, before[DATABASE_STORAGE_KEY]), [ref] = ids;
    const item = Object.values(db.providerItems).find(i => ids.has(i.recordRef) || ids.has(i.profileId));
    const view = { account: item.profileId, anchor: item.recordRef };
    // Display preferences do not touch the catalog, so they still save.
    const saved = await writer.saveUiPreferences({ browse: { ...defaultUiPreferences().browse, ...view, search: 'kept' }, books: { ...defaultUiPreferences().books, account: item.profileId } });
    assert.equal(saved.browse.search, 'kept'); assertNone(mem.values, ids, 'display preferences');
    // Also from a page still open after the worker restarted, before any read.
    await writerFor(mem).saveUiPreferences({ browse: { ...defaultUiPreferences().browse, ...view } }); assertNone(mem.values, ids, 'display preferences after a restart');
    for (const work of [
      () => writer.rememberProviderProfileHints(db), () => writer.saveTitleAliases(ref, ['x']), () => writer.saveReadingState(ref, { status: 'reading' }), () => writer.saveReadingOrder(null, 'x', [ref]),
      () => writer.saveReminderReview(`${ref}:activation`, 'dismissed', 'x'), () => writer.ensurePurchaseAccount('humble'), () => writer.beginProviderScan('steam', 'Personal', 'full', false, 1),
      () => writer.beginCompanionFeed(HB, { count: 0, coverage: 'complete', sentAt: AT }, true), () => writer.migrateConsoleAccountBindings?.(), () => writer.getDatabase(),
    ]) await attempt(work);
    assertNone(mem.values, ids, 'stored data'); assert.deepEqual(mem.values[DATABASE_STORAGE_KEY], before[DATABASE_STORAGE_KEY]);
    // Once an account and record are committed, saved views keep them.
    mem.state.failing = false; const repaired = writerFor(mem); await repaired.getQueryDatabase();
    const stored = Object.values(mem.values[DATABASE_STORAGE_KEY].providerItems)[0], keep = { account: stored.profileId, anchor: stored.recordRef };
    for (const w of [repaired, writerFor(mem)]) { await w.saveUiPreferences({ browse: { ...defaultUiPreferences().browse, ...keep } }); assert.deepEqual([mem.values[UI_PREFERENCES_KEY].browse.account, mem.values[UI_PREFERENCES_KEY].browse.anchor], [keep.account, keep.anchor]); }
  }
});

test('committed identity: the worker routes expose none, for companions and for its own pages', () => withWorker(async ({ memory: worker, dispatchExternal, pageA }) => {
  await pageA.saveAllowedExternalClientIds([HB]);
  const { values, title } = await missingReference(); Object.assign(worker.values, values);
  const set = worker.area.set; worker.area.set = async patch => { if (Object.hasOwn(patch, DATABASE_STORAGE_KEY)) throw Error('QUOTA_BYTES quota exceeded'); return set(patch); };
  const known = uuids(worker.values);
  for (let read = 0; read < 3; read++) {
    const answer = await dispatchExternal({ type: 'GET_REMINDERS', apiVersion: 1 }, { id: HB });
    assert.equal(answer.ok, true, answer.error); assert(answer.reminders.some(r => r.title === 'Synthetic intact key')); assert(!answer.reminders.some(r => r.title === title));
    for (const id of uuids(answer)) assert(known.has(id), `GET_REMINDERS exposed ${id}`);
    const matched = await dispatchExternal({ type: 'MATCH_ITEMS', apiVersion: 1, items: [{ title, mediaType: 'game' }] }, { id: HB });
    assert.equal(matched.results[0].owned, true); assert.equal(matched.results[0].matches[0].itemRef, null);
  }
  worker.area.set = set;
}, { concurrentQueries: true }));
