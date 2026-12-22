// SPDX-License-Identifier: GPL-3.0-or-later
// Clear library removes the recovery records, which can hold copies of the API
// key and installation secret. Assertions read stored data. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { providerCheckDigest } from '../src/lib/provider-scan-checks.js';
import { activeObservationEnvelope, OBSERVATION_REGISTRATION } from '../src/lib/observation-transactions.js';
import { OBSERVATION_KEY, OBSERVATION_HEAD_KEY } from '../src/lib/observation-overlays.js';
import { createBackup } from '../src/lib/storage.js';

const AT = '2026-10-01T00:00:00.000Z', uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DONE = 'galacticLibraryRecoveryReplacement', PENDING = 'galacticLibraryRecoveryPending', COMMIT = 'galacticLibraryRecoveryCommit', RECORDS = [DONE, PENDING, COMMIT];
const API_KEY = 'AIzaSyntheticClearCanary0123456789', SECRET = { version: 1, secretId: uuid(77), secretHex: 'ab'.repeat(32), createdAt: AT }, CANARIES = [API_KEY, SECRET.secretHex, SECRET.secretId];
const PREFERENCES = { galacticHamsterAppearance: { mode: 'light' }, galacticPurchaseSharing: { version: 1, humble: false, fanatical: true }, syntheticPanelState: { collapsed: true } };
function library(title) {
  const steam = newProviderProfile('steam', 'Main'), db = createEmptyDatabase();
  steam.state = { connected: true, lastSync: AT, fullSyncAt: AT, syncMode: 'full', recordCount: 1 }; db.providerProfiles[steam.profileId] = steam; db.providers.steam = { ...steam.state, activeProfileId: steam.profileId };
  const item = normalizeProviderItem({ provider: 'steam', profileId: steam.profileId, providerItemId: '100', title, mediaType: 'game', ownership: 'owned' }, AT, { profileKeySpace: steam.keySpace }); db.providerItems[item.id] = item;
  return validateDatabase(db);
}
const CURRENT = library('Synthetic current game'), OTHER = library('Synthetic backup game');
// An undecidable interrupted save holding rollback copies of both secrets.
const damaged = () => ({
  ...structuredClone(PREFERENCES), [DATABASE_STORAGE_KEY]: structuredClone(CURRENT), [OBSERVATION_HEAD_KEY]: OBSERVATION_REGISTRATION, googleBooksApiKey: API_KEY, galacticLibraryInstallSecret: SECRET,
  [OBSERVATION_KEY]: { format: 2, kind: 'saving', before: activeObservationEnvelope('c'.repeat(64), null, uuid(5), []), afterDigest: 'd'.repeat(64), afterEpoch: uuid(6), reset: true, completion: null, updates: {}, removals: ['googleBooksApiKey', 'galacticLibraryInstallSecret'], previous: { googleBooksApiKey: { present: true, value: API_KEY }, galacticLibraryInstallSecret: { present: true, value: SECRET } } },
});
function memory(values) {
  const state = { dead: false, hook: null, log: [] };
  const mutate = async (op, keys, apply) => {
    if (state.dead) throw Error('Worker stopped');
    const mode = state.hook?.(op, keys, state.log.length) ?? null; state.log.push({ op, keys });
    if (mode === 'reject') throw Error('Storage write failed');
    if (mode === 'crash-before') { state.dead = true; throw Error('Worker stopped'); }
    apply();
    if (mode === 'lost-ack') throw Error('Acknowledgement lost');
    if (mode === 'crash-after') { state.dead = true; throw Error('Worker stopped'); }
  };
  return { values, state, area: {
    get: async defaults => { if (state.dead) throw Error('Worker stopped'); const keys = typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults), out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
    set: patch => mutate('set', Object.keys(patch), () => Object.assign(values, structuredClone(patch))),
    remove: keys => mutate('remove', [keys].flat(), () => { for (const k of [keys].flat()) delete values[k]; }),
  } };
}
const writerFor = mem => createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true });
async function recover(mem) {
  const writer = writerFor(mem), state = await writer.getRecoveryReplacementState(), text = JSON.stringify(createBackup(OTHER)), { restoreToken } = await writer.beginBackupRestore({ totalBytes: text.length });
  await writer.appendBackupRestoreChunk(restoreToken, 0, text); await writer.commitRecoveryReplacement(restoreToken, { expectedSourceDigest: state.sourceDigest, confirmed: true }); return writer;
}
/** Completed recovery, or one whose quarantine could not be promoted. */
async function recovered({ unfinished = false, journaled = false } = {}) {
  const mem = memory(damaged()); if (unfinished) mem.state.hook = (op, keys) => op === 'set' && keys.includes(DONE) ? 'reject' : null;
  let writer = await recover(mem);
  // A library used since the recovery: Clear journals rollback copies of its key.
  if (journaled) { Object.assign(mem.values, { googleBooksApiKey: API_KEY, [OBSERVATION_HEAD_KEY]: structuredClone(OBSERVATION_REGISTRATION), [OBSERVATION_KEY]: activeObservationEnvelope(await providerCheckDigest(mem.values[DATABASE_STORAGE_KEY]), null, uuid(8), []) }); writer = writerFor(mem); }
  mem.state.log.length = 0; if (!unfinished) mem.state.hook = null;
  assert.deepEqual(RECORDS.filter(k => mem.values[k]), unfinished ? [PENDING, COMMIT] : [DONE]);
  const held = JSON.stringify(RECORDS.map(k => mem.values[k])); for (const canary of CANARIES) assert(held.includes(canary), 'precondition: the recovery record holds the secrets');
  return { mem, writer };
}
const recordsOf = values => structuredClone(RECORDS.map(k => values[k] ?? null));
/** The distinct quarantined data, whichever record holds it. */
const quarantinedIn = records => [...new Set(records.filter(r => r?.observations).map(r => JSON.stringify([r.observations, r.registration, r.installSecret])))];
function assertCleared(values, label) {
  const text = JSON.stringify(values); for (const canary of CANARIES) assert(!text.includes(canary), `${label}: a secret remains`);
  assert.deepEqual(recordsOf(values), [null, null, null], label); assert.equal(values[DATABASE_STORAGE_KEY], undefined, label); assertPreferences(values, label);
}
function assertPreferences(values, label) { for (const [key, value] of Object.entries(PREFERENCES)) assert.deepEqual(values[key], value, `${label}: ${key}`); }

for (const [label, setup] of [['completed recovery', {}], ['completed recovery, library used since', { journaled: true }], ['unfinished quarantine promotion', { unfinished: true }]]) {
  const { unfinished = false, journaled = false } = setup;
  test(`clear (${label}): every recovery record and secret is removed; preferences stay`, async () => {
    const { mem, writer } = await recovered(setup);
    await writer.clearDatabase(); assertCleared(mem.values, label);
    // The records never entered another journal on the way.
    assert(mem.state.log.filter(({ keys }) => keys.some(k => RECORDS.includes(k)) && !(unfinished && keys.includes(DONE) && keys.length === 1)).every(({ op }) => op === 'remove'));
    const again = writerFor(mem); assert.equal(Object.keys((await again.getDatabase()).providerItems).length, 0); await again.clearDatabase(); assertCleared(mem.values, `${label}, cleared twice`);
  });
  test(`clear (${label}): failure or interruption at every write is reported and retryable`, async () => {
    const probe = await recovered(setup), promotion = probe.mem.state.hook; await probe.writer.clearDatabase(); const writes = probe.mem.state.log.length; assert(writes >= 3); assert.equal(probe.mem.state.log.some(({ op, keys }) => op === 'set' && keys.includes(OBSERVATION_KEY)), journaled);
    for (const mode of ['reject', 'lost-ack', 'crash-before', 'crash-after']) for (let at = 0; at < writes; at++) {
      const where = `${label}, ${mode} at write ${at}`, { mem, writer } = await recovered(setup), before = recordsOf(mem.values);
      mem.state.hook = (op, keys, n) => n === at ? mode : promotion?.(op, keys) ?? null;
      const outcome = await writer.clearDatabase().then(() => null, error => error);
      if (!outcome) assertCleared(mem.values, where);
      else if (mem.values[DATABASE_STORAGE_KEY]) assert.deepEqual(quarantinedIn(recordsOf(mem.values)), quarantinedIn(before), `${where}: a clear that did not remove the library keeps the recovery data`);
      assertPreferences(mem.values, where);
      const next = mem.state.dead ? memory(mem.values) : mem; next.state.hook = null; await (next === mem ? writer : writerFor(next)).clearDatabase(); assertCleared(next.values, `${where}, retried`);
    }
  });
}

test('clear: a failed library removal keeps the library and the quarantine exactly', async () => {
  const { mem, writer } = await recovered(), before = structuredClone(mem.values);
  mem.state.hook = (op, keys) => op === 'remove' && keys.includes(DATABASE_STORAGE_KEY) ? 'reject' : null;
  await assert.rejects(writer.clearDatabase(), /Storage write failed/); assert.deepEqual(mem.values, before);
});

test('clear: a failed cleanup says the library was cleared and the recovery data was not', async () => {
  const { mem, writer } = await recovered(); let fail = 'reject';
  mem.state.hook = (op, keys) => op === 'remove' && keys.includes(DONE) ? fail : null;
  for (let n = 0; n < 2; n++) { await assert.rejects(writer.clearDatabase(), /library was cleared, but data set aside by an earlier recovery could not be removed.*Clear library again/); assert.equal(mem.values[DATABASE_STORAGE_KEY], undefined); assert(mem.values[DONE]); }
  // Removed, but the acknowledgement was lost: that is a success.
  fail = 'lost-ack'; await writer.clearDatabase(); assertCleared(mem.values, 'lost acknowledgement');
});

test('clear: a concurrent read cannot store an unfinished quarantine again', async () => {
  // Promotion keeps failing until Clear removes the records, then a page reads
  // while that removal is in flight and storage accepts writes again. Unguarded,
  // the read promotes the quarantine it loaded just before the removal landed.
  const { mem, writer } = await recovered({ unfinished: true }), { remove, set } = mem.area, pause = ms => new Promise(done => setTimeout(done, ms)); let read = null;
  mem.area.set = async patch => { if (Object.hasOwn(patch, DONE) && read) await pause(40); return set(patch); };
  mem.area.remove = async keys => {
    if (!read && [keys].flat().includes(DONE)) { mem.state.hook = null; read = writer.getCommittedLibraryView().then(() => null, () => null); await pause(20); }
    return remove(keys);
  };
  await writer.clearDatabase(); assert(read, 'a page read during the removal'); await read; await pause(60); assertCleared(mem.values, 'concurrent read');
});

test('ordinary backup restoration keeps the completed quarantine', async () => {
  const { mem, writer } = await recovered(), before = structuredClone(mem.values[DONE]);
  await writer.restoreDatabase(structuredClone(CURRENT)); assert.deepEqual(mem.values[DONE], before); assertPreferences(mem.values, 'restore');
});
