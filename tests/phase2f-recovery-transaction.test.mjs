// SPDX-License-Identifier: GPL-3.0-or-later
// Recovery transaction integrity. Every scenario checks the stored catalog,
// active observations, quarantine and transaction records, not only the outcome
// reported to the caller. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { providerCheckDigest, PROVIDER_CHECKS_KEY } from '../src/lib/provider-scan-checks.js';
import { activeObservationEnvelope, OBSERVATION_REGISTRATION } from '../src/lib/observation-transactions.js';
import { OBSERVATION_KEY, OBSERVATION_HEAD_KEY } from '../src/lib/observation-overlays.js';
import { createBackup } from '../src/lib/storage.js';

const AT = '2026-10-01T00:00:00.000Z', uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DONE = 'galacticLibraryRecoveryReplacement', PENDING = 'galacticLibraryRecoveryPending', COMMIT = 'galacticLibraryRecoveryCommit', SCANS = 'galacticLibraryProviderScans';
const TRANSACTION = [DONE, PENDING, COMMIT];
function library(titles) {
  const steam = newProviderProfile('steam', 'Main'), db = createEmptyDatabase();
  steam.state = { connected: true, lastSync: AT, fullSyncAt: AT, syncMode: 'full', recordCount: titles.length };
  db.providerProfiles[steam.profileId] = steam; db.providers.steam = { ...steam.state, activeProfileId: steam.profileId };
  titles.forEach((title, n) => { const item = normalizeProviderItem({ provider: 'steam', profileId: steam.profileId, providerItemId: String(100 + n), title, mediaType: 'game', ownership: 'owned' }, AT, { profileKeySpace: steam.keySpace }); db.providerItems[item.id] = item; });
  return validateDatabase(db);
}
const CURRENT = library(['Synthetic current game']), OTHER = library(['Synthetic backup A', 'Synthetic backup B']);
const PREVIOUS = { format: 2, transactionId: uuid(70), phase: 'complete', createdAt: AT, completedAt: AT, sourceDigest: 'e'.repeat(64), previousDatabaseDigest: 'e'.repeat(64), targetDigest: 'f'.repeat(64), observations: { earlier: 'quarantine' }, observationHead: null, providerChecks: null, providerScans: null };
function damaged({ previous = false } = {}) {
  return {
    [DATABASE_STORAGE_KEY]: structuredClone(CURRENT), [OBSERVATION_KEY]: activeObservationEnvelope('c'.repeat(64), null, uuid(5), []), [OBSERVATION_HEAD_KEY]: OBSERVATION_REGISTRATION,
    [PROVIDER_CHECKS_KEY]: { format: 1, baseDigest: 'c'.repeat(64), checks: {} }, [SCANS]: { steam: { scanToken: uuid(3), attemptRef: uuid(4) } }, ...(previous ? { [DONE]: structuredClone(PREVIOUS) } : {}),
  };
}
// Storage that records every mutation and can stop before or after any of them.
// mode 'reject': the write fails, later ones work (quota).
// mode 'lost-ack': the write is stored but reported as failed.
// mode 'crash-before' | 'crash-after': nothing works from there on.
function memory(values) {
  const log = []; let plan = null, dead = false;
  const mutate = async (op, keys, apply) => {
    if (dead) throw Error('Worker stopped');
    log.push({ op, keys }); const hit = plan && log.length - 1 === plan.at ? plan.mode : null;
    if (hit === 'reject') throw Error('QUOTA_BYTES quota exceeded');
    if (hit === 'crash-before') { dead = true; throw Error('Worker stopped'); }
    apply();
    if (hit === 'lost-ack') throw Error('Acknowledgement lost');
    if (hit === 'crash-after') { dead = true; throw Error('Worker stopped'); }
  };
  return {
    values, log, arm(at, mode) { log.length = 0; plan = { at, mode }; },
    area: {
      get: async defaults => { if (dead) throw Error('Worker stopped'); const keys = typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults); const out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
      set: patch => mutate('set', Object.keys(patch), () => Object.assign(values, structuredClone(patch))),
      remove: keys => mutate('remove', [keys].flat(), () => { for (const k of [keys].flat()) delete values[k]; }),
    },
  };
}
const writerFor = mem => createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true });
async function stage(writer, database) {
  const text = JSON.stringify(createBackup(database)), { restoreToken } = await writer.beginBackupRestore({ totalBytes: text.length });
  await writer.appendBackupRestoreChunk(restoreToken, 0, text); await writer.validateBackupRestore(restoreToken); return restoreToken;
}
async function prepare(values, database) {
  const mem = memory(values), writer = writerFor(mem), state = await writer.getRecoveryReplacementState();
  assert.equal(state.eligible, true); return { mem, writer, state, token: await stage(writer, database) };
}
const commit = ({ writer, token, state }) => writer.commitRecoveryReplacement(token, { expectedSourceDigest: state.sourceDigest, confirmed: true });
const titles = values => Object.values(values[DATABASE_STORAGE_KEY].providerItems).map(i => i.title).sort();
const stored = value => JSON.parse(JSON.stringify(value));
/** Exactly the state before the attempt, with no transaction left over. */
function assertOriginal(values, original, label) { assert.deepEqual(stored(values), stored(original), `${label}: the original state is intact`); }
/** The replacement is stored and the attempt's own data is the quarantine. */
function assertReplaced(values, original, database, label) {
  assert.deepEqual(titles(values), titles({ [DATABASE_STORAGE_KEY]: database }), `${label}: catalog`);
  for (const key of [OBSERVATION_KEY, OBSERVATION_HEAD_KEY, PROVIDER_CHECKS_KEY, PENDING, COMMIT]) assert.equal(values[key], undefined, `${label}: ${key} retired`);
  assert.deepEqual(values[SCANS], {}, `${label}: scans cleared`);
  assert.equal(values[DONE].phase, 'complete', label); assert.notEqual(values[DONE].transactionId, PREVIOUS.transactionId, label);
  assert.deepEqual(stored([values[DONE].observations, values[DONE].observationHead, values[DONE].providerChecks, values[DONE].providerScans]), stored([original[OBSERVATION_KEY], original[OBSERVATION_HEAD_KEY], original[PROVIDER_CHECKS_KEY], original[SCANS]]), `${label}: quarantine`);
}
// At no moment may both the active copy and every durable copy be missing.
function assertRecoverable(values, original, previous, label) {
  const active = JSON.stringify(values[OBSERVATION_KEY]), held = [values[PENDING], values[DONE]].map(r => JSON.stringify(r?.observations));
  assert([active, ...held].includes(JSON.stringify(original[OBSERVATION_KEY])), `${label}: the unverified data still exists`);
  const committed = values[COMMIT] || values[DONE] && values[DONE].transactionId !== PREVIOUS.transactionId;
  if (previous && !committed) assert.deepEqual(values[DONE], PREVIOUS, `${label}: the previous quarantine survives until the commit`);
}

const REPLACEMENTS = [['identical catalog', CURRENT], ['different catalog', OTHER]];
test('recovery transaction: persistence boundaries are the documented ones', async () => {
  const run = await prepare(damaged({ previous: true }), OTHER); run.mem.log.length = 0; await commit(run);
  assert.deepEqual(run.mem.log.map(({ op, keys }) => [op, TRANSACTION.concat(DATABASE_STORAGE_KEY, OBSERVATION_KEY).filter(k => keys.includes(k))]), [
    ['set', [PENDING]], ['set', [COMMIT, DATABASE_STORAGE_KEY]], ['remove', [OBSERVATION_KEY]], ['set', [DONE]], ['remove', [PENDING, COMMIT]],
  ], 'the marker and the catalog share one write; the previous quarantine is replaced only after it');
});
for (const [name, database] of REPLACEMENTS) for (const previous of [false, true]) {
  const label = `${name}, ${previous ? 'existing' : 'no'} quarantine`;
  test(`recovery transaction (${label}): succeeds and keeps its own quarantine`, async () => {
    const original = damaged({ previous }), run = await prepare(structuredClone(original), database);
    assert.equal((await commit(run)).recovered, true); assertReplaced(run.mem.values, original, database, label);
    assert.deepEqual(await run.writer.getRecoveryReplacementState(), { eligible: false });
  });
  for (const mode of ['reject', 'lost-ack', 'crash-before', 'crash-after']) test(`recovery transaction (${label}): ${mode} at every boundary`, async () => {
    for (let at = 0; at < 5; at++) {
      const where = `${label}, ${mode} at write ${at}`, original = damaged({ previous }), run = await prepare(structuredClone(original), database);
      run.mem.arm(at, mode);
      const outcome = await commit(run).then(() => 'succeeded', error => error.message);
      // The commit point is write 1: decided by whether that write was stored.
      const committed = at > 1 || at === 1 && ['lost-ack', 'crash-after'].includes(mode);
      assertRecoverable(run.mem.values, original, previous, where);
      if (mode === 'reject' || mode === 'lost-ack') {
        assert.equal(outcome === 'succeeded', committed, `${where}: reported as ${outcome}`);
        if (!committed) assertOriginal(run.mem.values, original, where);
      } else if (!committed) assert.notEqual(outcome, 'succeeded', where);
      // Restart; repeated reconciliation and restarts settle once and stay there.
      const restarted = memory(structuredClone(run.mem.values)), check = () => committed ? assertReplaced(restarted.values, original, database, where) : assertOriginal(restarted.values, original, where);
      const view = await writerFor(restarted).getCommittedLibraryView(); check();
      assert.equal(view.libraryHealth?.kind, committed ? undefined : 'observations-unverified', where);
      const settled = structuredClone(restarted.values); await writerFor(restarted).getCommittedLibraryView(); await writerFor(restarted).getRecoveryReplacementState();
      assert.deepEqual(restarted.values, settled, `${where}: reconciliation is stable`);
      if (!committed) {
        const again = await prepare(restarted.values, database); await commit(again); assertReplaced(again.mem.values, original, database, `${where}, retried`);
      } else await assert.rejects(commit({ ...run, writer: writerFor(restarted) }), /expired|no longer/, `${where}: no replay`);
    }
  });
  test(`recovery transaction (${label}): an interruption during restart reconciliation`, async () => {
    for (const stopAt of [0, 1, 2, 3]) for (let at = 0; at < 3; at++) for (const mode of ['reject', 'crash-before', 'crash-after']) {
      const where = `${label}, stop after write ${stopAt}, then ${mode} at reconcile write ${at}`, original = damaged({ previous }), run = await prepare(structuredClone(original), database);
      run.mem.arm(stopAt, 'crash-after'); await commit(run).catch(() => { });
      const second = memory(structuredClone(run.mem.values)); second.arm(at, mode);
      await writerFor(second).getCommittedLibraryView().catch(() => { });
      assertRecoverable(second.values, original, previous, where);
      const third = memory(structuredClone(second.values)); await writerFor(third).getCommittedLibraryView();
      if (stopAt >= 1) assertReplaced(third.values, original, database, where); else assertOriginal(third.values, original, where);
    }
  });
}

test('recovery transaction: a confirmation given before an earlier recovery cannot be replayed', async () => {
  const run = await prepare(damaged(), CURRENT), stale = run.state; await commit(run);
  const first = structuredClone(run.mem.values[DONE]);
  // The same damage returns around the same catalog: every reviewed value matches.
  Object.assign(run.mem.values, damaged(), { [DATABASE_STORAGE_KEY]: structuredClone(run.mem.values[DATABASE_STORAGE_KEY]) });
  const same = structuredClone(run.mem.values), writer = writerFor(run.mem);
  await assert.rejects(commit({ writer, token: await stage(writer, CURRENT), state: stale }), /changed while the backup was being reviewed/);
  assert.deepEqual(run.mem.values, same); assert.deepEqual(run.mem.values[DONE], first);
  const fresh = await writer.getRecoveryReplacementState(); assert.notEqual(fresh.sourceDigest, stale.sourceDigest);
  await commit({ writer, token: await stage(writer, CURRENT), state: fresh });
  assert.notEqual(run.mem.values[DONE].transactionId, first.transactionId);
});

test('recovery transaction: concurrent reads cannot withdraw a replacement in progress', async () => {
  // An undecidable interrupted save is checked again by every read, so each read
  // during the replacement would otherwise reconcile the unfinished transaction.
  const original = damaged({ previous: true }); original[OBSERVATION_KEY] = { format: 2, kind: 'saving', before: activeObservationEnvelope('c'.repeat(64), null, uuid(5), []), afterDigest: 'd'.repeat(64), afterEpoch: uuid(6), reset: false, completion: null, updates: {}, removals: [], previous: {} };
  for (const database of [CURRENT, OTHER]) {
    const run = await prepare(structuredClone(original), database), { set, remove } = run.mem.area, reads = [];
    const during = async work => { reads.push(run.writer.getCommittedLibraryView()); await new Promise(done => setTimeout(done, 5)); await work(); reads.push(run.writer.getCommittedLibraryView()); await new Promise(done => setTimeout(done, 5)); };
    run.mem.area.set = patch => during(() => set(patch)); run.mem.area.remove = keys => during(() => remove(keys));
    await commit(run); await Promise.all(reads); run.mem.area.set = set; run.mem.area.remove = remove;
    assertReplaced(run.mem.values, original, database, 'concurrent reads');
    assert.equal((await run.writer.getCommittedLibraryView()).libraryHealth, undefined, 'no stale notice');
  }
});

test('recovery transaction: unusable transaction records never establish a commit', async () => {
  const pending = { format: 2, transactionId: uuid(80), phase: 'pending', observations: damaged()[OBSERVATION_KEY], observationHead: damaged()[OBSERVATION_HEAD_KEY], providerChecks: damaged()[PROVIDER_CHECKS_KEY] };
  const digest = await providerCheckDigest(CURRENT);
  for (const [name, extra] of [
    ['marker of another transaction', { [PENDING]: { ...pending, previousDatabaseDigest: digest, targetDigest: digest }, [COMMIT]: { transactionId: uuid(81) } }],
    ['no marker, catalog equal to the target', { [PENDING]: { ...pending, previousDatabaseDigest: digest, targetDigest: digest } }],
    ['marker stored without its catalog', { [PENDING]: { ...pending, previousDatabaseDigest: digest, targetDigest: 'a'.repeat(64) }, [COMMIT]: { transactionId: pending.transactionId } }],
    ['marker without a pending record', { [COMMIT]: { transactionId: uuid(82) } }],
    ['record without an identity', { [PENDING]: { phase: 'pending' }, [COMMIT]: {} }],
  ]) {
    const original = damaged({ previous: true }), mem = memory({ ...structuredClone(original), ...extra });
    await writerFor(mem).getCommittedLibraryView(); assertOriginal(mem.values, original, name);
  }
});

test('recovery transaction: staged records from earlier builds finish only when retirement had begun', async () => {
  const original = damaged(), digest = await providerCheckDigest(CURRENT);
  const legacy = { format: 1, phase: 'staged', previousDatabaseDigest: digest, targetDigest: digest, observations: original[OBSERVATION_KEY], observationHead: original[OBSERVATION_HEAD_KEY], providerChecks: original[PROVIDER_CHECKS_KEY] };
  const intact = memory({ ...structuredClone(original), [DONE]: legacy }); await writerFor(intact).getCommittedLibraryView(); assertOriginal(intact.values, original, 'not begun');
  const begun = memory({ ...structuredClone(original), [DONE]: legacy }); delete begun.values[OBSERVATION_KEY];
  await writerFor(begun).getCommittedLibraryView();
  assert.equal(begun.values[DONE].phase, 'complete'); assert.deepEqual(begun.values[DONE].observations, original[OBSERVATION_KEY]); assert.equal(begun.values[OBSERVATION_HEAD_KEY], undefined);
});

test('ordinary save: a failed write whose catalog is unchanged keeps its pending observations', async () => {
  const digest = await providerCheckDigest(CURRENT), envelope = activeObservationEnvelope(digest, null, uuid(5), []);
  const journal = { format: 2, kind: 'saving', before: envelope, afterDigest: digest, afterEpoch: uuid(6), reset: true, completion: null, updates: { [SCANS]: {} }, removals: [], previous: { [SCANS]: { present: true, value: { steam: { scanToken: uuid(3) } } } } };
  const mem = memory({ [DATABASE_STORAGE_KEY]: structuredClone(CURRENT), [OBSERVATION_KEY]: journal, [OBSERVATION_HEAD_KEY]: OBSERVATION_REGISTRATION });
  await writerFor(mem).getCommittedLibraryView();
  assert.deepEqual(mem.values[OBSERVATION_KEY], envelope, 'undone, not replayed'); assert.deepEqual(mem.values[SCANS], journal.previous[SCANS].value);
});
