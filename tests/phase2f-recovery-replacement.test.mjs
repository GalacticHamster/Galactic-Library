// SPDX-License-Identifier: GPL-3.0-or-later
// Independent review finding 2: an independently validated backup must be able to
// replace a library whose saved observation data cannot be verified, through an
// explicitly confirmed recovery path that detects changes between review and
// confirmation, sets the damaged supporting data aside, keeps the original until
// the replacement commits, and survives interruption, retry, quota failure and
// restart. Ordinary restore keeps its safeguards. Synthetic data only.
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
const RECOVERY_KEY = 'galacticLibraryRecoveryReplacement', PENDING_KEY = 'galacticLibraryRecoveryPending', COMMIT_KEY = 'galacticLibraryRecoveryCommit';
function library(titles) {
  const steam = newProviderProfile('steam', 'Main'), db = createEmptyDatabase();
  steam.state = { connected: true, lastSync: AT, fullSyncAt: AT, syncMode: 'full', recordCount: titles.length };
  db.providerProfiles[steam.profileId] = steam; db.providers.steam = { ...steam.state, activeProfileId: steam.profileId };
  titles.forEach((title, n) => { const item = normalizeProviderItem({ provider: 'steam', profileId: steam.profileId, providerItemId: String(100 + n), title, mediaType: 'game', ownership: 'owned' }, AT, { profileKeySpace: steam.keySpace }); db.providerItems[item.id] = item; });
  return validateDatabase(db);
}
// Damaged supporting data: an envelope that belongs to another library.
function damaged() {
  return { [DATABASE_STORAGE_KEY]: library(['Synthetic current game']), [OBSERVATION_KEY]: activeObservationEnvelope('c'.repeat(64), null, uuid(5), []), [OBSERVATION_HEAD_KEY]: OBSERVATION_REGISTRATION };
}
// An interrupted save whose catalog matches neither side: recovery cannot decide.
async function undecidable() {
  const db = library(['Synthetic current game']), digest = await providerCheckDigest(db);
  const other = structuredClone(db); Object.values(other.providerItems)[0].title = 'Synthetic current game (changed)';
  return { [DATABASE_STORAGE_KEY]: validateDatabase(other), [OBSERVATION_KEY]: { format: 2, kind: 'saving', before: activeObservationEnvelope(digest, null, uuid(5), []), afterDigest: 'd'.repeat(64), afterEpoch: uuid(6), reset: false, completion: null, updates: {}, removals: [], previous: {} }, [OBSERVATION_HEAD_KEY]: OBSERVATION_REGISTRATION };
}
function memory(values) {
  const failures = [];
  const area = {
    get: async defaults => { const keys = typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults); const out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
    set: async patch => { const hit = failures.findIndex(f => f.op === 'set' && f.when(patch)); if (hit >= 0) { const [f] = failures.splice(hit, 1); f.onFail?.(); throw Error(f.message ?? 'QUOTA_BYTES quota exceeded'); } Object.assign(values, structuredClone(patch)); },
    remove: async keys => { const list = [keys].flat(), hit = failures.findIndex(f => f.op === 'remove' && f.when(list)); if (hit >= 0) { const [f] = failures.splice(hit, 1); f.onFail?.(); throw Error(f.message ?? 'Simulated interruption'); } for (const k of list) delete values[k]; },
  };
  return { area, values, fail(op, when, extra = {}) { failures.push({ op, when, ...extra }); } };
}
const writerFor = mem => createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true });
const BACKUP = JSON.stringify(createBackup(library(['Synthetic backup game A', 'Synthetic backup game B'])));
async function stage(writer, text = BACKUP) {
  const { restoreToken } = await writer.beginBackupRestore({ totalBytes: text.length });
  await writer.appendBackupRestoreChunk(restoreToken, 0, text);
  await writer.validateBackupRestore(restoreToken);
  return restoreToken;
}
const titles = values => Object.values(values[DATABASE_STORAGE_KEY].providerItems).map(i => i.title).sort();
async function assertRecovered(mem, original) {
  assert.deepEqual(titles(mem.values), ['Synthetic backup game A', 'Synthetic backup game B'], 'the backup replaced the library');
  assert.equal(mem.values[OBSERVATION_KEY], undefined); assert.equal(mem.values[OBSERVATION_HEAD_KEY], undefined);
  const record = mem.values[RECOVERY_KEY];
  assert.equal(record.phase, 'complete');
  assert.deepEqual(record.observations, original[OBSERVATION_KEY], 'the unverified data is kept, set aside');
  const writer = writerFor(mem);
  assert.equal((await writer.getCommittedLibraryView()).libraryHealth, undefined, 'the library is healthy again');
  await writer.saveTitleAliases(Object.values(mem.values[DATABASE_STORAGE_KEY].providerItems)[0].recordRef, ['Works']);
}

for (const [name, make] of [['foreign observation envelope', async () => damaged()], ['undecidable interrupted save', undecidable]]) {
  test(`review F2 (${name}): ordinary restore stays refused; the confirmed recovery replacement succeeds`, async () => {
    const original = await make(), mem = memory(structuredClone(original)), writer = writerFor(mem);
    // Reproduction: the user-facing restore (Options compares revision digests
    // before and after confirmation) is refused by the writer guards; with an
    // undecidable journal even the direct catalog replacement is refused.
    if (name === 'undecidable interrupted save') await assert.rejects(writer.restoreDatabase(JSON.parse(BACKUP).database), /Saved observation|original library/);
    await assert.rejects(writer.getLibraryRevisionDigest(), /Saved observation/);
    const token = await stage(writer);
    await assert.rejects(writer.commitBackupRestore(token, { expectedDigest: 'as reviewed in Options' }), /Saved observation|original library/);
    assert.deepEqual(mem.values, original, 'nothing changed');
    // Recovery replacement.
    const state = await writer.getRecoveryReplacementState();
    assert.equal(state.eligible, true); assert.match(state.sourceDigest, /^[a-f0-9]{64}$/u);
    const retry = await stage(writer);
    await assert.rejects(writer.commitRecoveryReplacement(retry, { expectedSourceDigest: state.sourceDigest }), /Confirm/, 'needs explicit confirmation');
    const result = await writer.commitRecoveryReplacement(retry, { expectedSourceDigest: state.sourceDigest, confirmed: true });
    assert.equal(result.recovered, true); assert.equal(result.itemCount, 2);
    await assertRecovered(mem, original);
  });
}

test('review F2: recovery is not a general bypass', async () => {
  const healthy = memory({ [DATABASE_STORAGE_KEY]: library(['Synthetic current game']) }), writer = writerFor(healthy);
  assert.deepEqual(await writer.getRecoveryReplacementState(), { eligible: false });
  await assert.rejects(writer.commitRecoveryReplacement(await stage(writer), { expectedSourceDigest: 'a'.repeat(64), confirmed: true }), /no longer needs recovery/);
  // The incoming backup is validated independently: an invalid one never stages.
  const mem = memory(damaged()), other = writerFor(mem);
  const bad = JSON.parse(BACKUP); Object.values(bad.database.providerItems)[0].mediaType = 'not-a-type';
  await assert.rejects(stage(other, JSON.stringify(bad)), /Unsupported media type/);
  await assert.rejects(stage(other, JSON.stringify({ format: 'galactic-library-raw-export', version: 2 })), /recovery data/);
});

test('review F2: a change to the damaged state between review and confirmation is refused', async () => {
  for (const change of [values => { values[OBSERVATION_KEY].epoch = uuid(9); }, values => { Object.values(values[DATABASE_STORAGE_KEY].providerItems)[0].title = 'Changed elsewhere'; }, values => { values.galacticLibraryProviderScans = { steam: { scanToken: uuid(3) } }; }]) {
    const mem = memory(damaged()), writer = writerFor(mem), state = await writer.getRecoveryReplacementState(), token = await stage(writer);
    change(mem.values); const before = structuredClone(mem.values);
    await assert.rejects(writer.commitRecoveryReplacement(token, { expectedSourceDigest: state.sourceDigest, confirmed: true }), /changed while the backup was being reviewed/);
    assert.deepEqual(mem.values, before, 'nothing changed');
  }
});

test('review F2: quota failures leave the original state; a retry succeeds', async () => {
  for (const point of ['quarantine', 'catalog']) {
    const original = damaged(), mem = memory(structuredClone(original)), writer = writerFor(mem);
    const state = await writer.getRecoveryReplacementState(), token = await stage(writer);
    mem.fail('set', patch => point === 'quarantine' ? Object.hasOwn(patch, PENDING_KEY) : Object.hasOwn(patch, DATABASE_STORAGE_KEY));
    await assert.rejects(writer.commitRecoveryReplacement(token, { expectedSourceDigest: state.sourceDigest, confirmed: true }), point === 'quarantine' ? /could not set the unverified data aside/ : /could not be saved; your library was not changed/);
    assert.deepEqual(mem.values, original, `${point}: the original state is preserved exactly`);
    assert.equal((await writer.getCommittedLibraryView()).libraryHealth.kind, 'observations-unverified', 'still readable');
    // The staged backup is kept for a retry without selecting it again.
    await writer.commitRecoveryReplacement(token, { expectedSourceDigest: (await writer.getRecoveryReplacementState()).sourceDigest, confirmed: true });
    await assertRecovered(mem, original);
  }
});

test('review F2: an interruption after setting the data aside rolls back on restart', async () => {
  const original = damaged(), mem = memory(structuredClone(original)), writer = writerFor(mem);
  const state = await writer.getRecoveryReplacementState(), token = await stage(writer);
  let crashed;
  mem.fail('set', patch => Object.hasOwn(patch, DATABASE_STORAGE_KEY), { onFail: () => { crashed = structuredClone(mem.values); }, message: 'worker stopped' });
  await assert.rejects(writer.commitRecoveryReplacement(token, { expectedSourceDigest: state.sourceDigest, confirmed: true }));
  assert.equal(crashed[PENDING_KEY].phase, 'pending', 'the worker stopped with the data set aside');
  const restarted = memory(crashed), view = await writerFor(restarted).getCommittedLibraryView();
  assert.equal(restarted.values[PENDING_KEY], undefined, 'the pending record is withdrawn');
  assert.deepEqual(restarted.values, original, 'the original state is intact');
  assert.equal(view.libraryHealth.kind, 'observations-unverified');
});

test('review F2: an interruption after the catalog commits completes on restart', async () => {
  const original = damaged(), mem = memory(structuredClone(original)), writer = writerFor(mem);
  const state = await writer.getRecoveryReplacementState(), token = await stage(writer);
  let crashed;
  mem.fail('remove', keys => keys.includes(OBSERVATION_KEY), { onFail: () => { crashed = structuredClone(mem.values); } });
  await writer.commitRecoveryReplacement(token, { expectedSourceDigest: state.sourceDigest, confirmed: true }).catch(() => { });
  assert.equal(crashed[COMMIT_KEY].transactionId, crashed[PENDING_KEY].transactionId); assert.deepEqual(crashed[OBSERVATION_KEY], original[OBSERVATION_KEY], 'the worker stopped before retirement');
  const restarted = memory(crashed);
  await writerFor(restarted).getCommittedLibraryView();
  await assertRecovered(restarted, original);
});

test('review F2: the Options restore flow uses the confirmed recovery replacement only when it is needed', async () => {
  const { bindBackupRestore, RECOVERY_REPLACE_HELP } = await import('../src/ui/backup-restore.js');
  const run = async values => {
    const mem = memory(structuredClone(values)), writer = writerFor(mem), prompts = [];
    let change; const input = { files: [], disabled: false, value: '', addEventListener: (_, callback) => change = callback }, status = { textContent: '' };
    bindBackupRestore({ input, status, parse: v => v, read: async () => ({}), restore: async () => assert.fail('legacy path'), refresh: async () => { }, exportCurrent: async () => { }, exportRecovery: async () => { },
      chunkedRestore: { begin: m => writer.beginBackupRestore(m), append: (t, i, c) => writer.appendBackupRestoreChunk(t, i, c), validate: t => writer.validateBackupRestore(t), commit: (t, o) => writer.commitBackupRestore(t, o), abort: t => writer.abortBackupRestore(t), getDigest: () => writer.getLibraryRevisionDigest(), recoveryState: () => writer.getRecoveryReplacementState(), commitRecovery: (t, o) => writer.commitRecoveryReplacement(t, o), chunkBytes: 1024 * 1024 },
      prompt: options => { prompts.push(options); return { result: Promise.resolve(true), cancel() { } }; } });
    input.files = [{ size: BACKUP.length, text: async () => BACKUP }];
    await change();
    return { mem, prompts, status: status.textContent };
  };
  const damagedRun = await run(damaged());
  assert.equal(damagedRun.prompts[0].title, 'Replace library to recover it?');
  assert(damagedRun.prompts[0].message.startsWith(RECOVERY_REPLACE_HELP)); assert.equal(damagedRun.prompts[0].extraLabel, 'Export recovery data');
  assert.match(damagedRun.status, /replaced from the backup.*set aside/);
  assert.deepEqual(titles(damagedRun.mem.values), ['Synthetic backup game A', 'Synthetic backup game B']);
  const healthyRun = await run({ [DATABASE_STORAGE_KEY]: library(['Synthetic current game']) });
  assert.equal(healthyRun.prompts[0].title, 'Replace library from backup?', 'a healthy library uses the ordinary restore');
  assert.equal(healthyRun.status, 'Backup restored.'); assert.equal(healthyRun.mem.values[RECOVERY_KEY], undefined);
});
