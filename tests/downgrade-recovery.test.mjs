// SPDX-License-Identifier: GPL-3.0-or-later
// Restore and Clear over a library this version cannot read, and Prepare library
// for downgrade. Assertions read stored data. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../shared/purchase-sync.js';
import { currentLibrary, memory, preserved, stage, writerFor, uuid, AT, API_KEY, SETTINGS } from './downgrade-fixture.mjs';
import { createBackup } from '../src/lib/storage.js';
import { validateDatabase } from '../src/lib/models.js';
import { DATABASE_STORAGE_KEY as DB, DOWNGRADE_STORAGE_KEY as MARKER, DOWNGRADE_PAUSED } from '../src/lib/constants.js';
import { OBSERVATION_KEY, OBSERVATION_HEAD_KEY } from '../src/lib/observation-overlays.js';
import { providerCheckDigest } from '../src/lib/provider-scan-checks.js';
import { explainLoadFailure } from '../src/ui/library-loading.js';

const LIBRARY = await currentLibrary(), RETIRED = [OBSERVATION_KEY, OBSERVATION_HEAD_KEY, 'galacticLibraryProviderChecks', 'galacticLibraryInstallSecret', 'galacticLibraryConsoleBindingMigration'];
const fresh = () => memory(structuredClone(LIBRARY.values));
const backupText = async mem => JSON.stringify(createBackup(await writerFor(mem).getDatabase()));
const settingsOf = values => structuredClone(Object.fromEntries([...Object.keys(SETTINGS), 'galacticPurchaseSync', 'galacticLibraryUiPreferences'].map(k => [k, values[k]])));

// --- Restore and Clear over an unreadable library -------------------------
const FUTURE = { schemaVersion: 15, catalog: { shards: [{ id: 'a', rows: [1, 2, { nested: null }] }] }, providerItems: 'moved', emptyList: [] };
const future = {
  'schema 15, supporting storage of today': () => ({ ...structuredClone(LIBRARY.values), [DB]: { ...structuredClone(LIBRARY.values[DB]), schemaVersion: 15, newSection: { a: 1 } } }),
  'schema 15, every supporting record in a future shape': () => ({
    ...structuredClone(LIBRARY.values), [DB]: structuredClone(FUTURE), [OBSERVATION_KEY]: { format: 3, kind: 'sharded', parts: ['x'] }, [OBSERVATION_HEAD_KEY]: { format: 3, registration: 'future' },
    galacticLibraryProviderChecks: { format: 2, checks: [] }, galacticLibraryInstallSecret: { version: 2, keys: ['f'.repeat(64)] }, galacticLibraryProviderScans: { steam: { format: 9 } }, galacticPurchaseSync: null,
    galacticLibraryUiPreferences: { ...structuredClone(LIBRARY.values.galacticLibraryUiPreferences), appearance: 'light', futurePanel: { open: true } }, galacticLibraryRecoveryReplacement: { format: 7, phase: 'other' }, galacticLibraryConsoleBindingMigration: { version: 4 }, galacticLibraryKindleContentsRefresh: { format: 12 },
  }),
  'schema 15 with an interrupted save': () => ({ ...structuredClone(LIBRARY.values), [DB]: structuredClone(FUTURE), [OBSERVATION_KEY]: { format: 2, kind: 'saving', unexpected: true } }),
  'current format, damaged': () => ({ ...structuredClone(LIBRARY.values), [DB]: { ...structuredClone(LIBRARY.values[DB]), providerItems: { bad: { provider: 'nowhere' } } } }),
};
for (const [name, build] of Object.entries(future)) {
  const condition = name.includes('damaged') ? 'database-unreadable' : 'newer-format';
  test(`${name}: ordinary use is refused, a confirmed restore replaces it, settings stay`, async () => {
    const mem = memory(build()), text = await backupText(fresh()), before = structuredClone(mem.values); let writer = writerFor(mem);
    await assert.rejects(writer.getDatabase()); await assert.rejects(writer.saveOwnershipPolicy({ allOwned: true })); assert.deepEqual(mem.values[DB], before[DB]);
    const state = await writer.getRecoveryReplacementState(); assert.equal(state.eligible, true); assert.equal(state.condition, condition);
    const token = await stage(writer, text);
    await assert.rejects(writer.commitRecoveryReplacement(token, { expectedSourceDigest: state.sourceDigest }), /Confirm/); assert.deepEqual(mem.values[DB], before[DB], 'nothing changes without confirmation');
    const result = await writer.commitRecoveryReplacement(token, { expectedSourceDigest: state.sourceDigest, confirmed: true }); assert.equal(result.condition, condition);
    writer = writerFor(mem); assert.equal((await writer.getRecoveryReplacementState()).eligible, false);
    assert.deepEqual(preserved(await writer.getDatabase()), preserved(await writerFor(fresh()).getDatabase()));
    for (const key of ['galacticHamsterAppearance', 'galacticPurchaseSharing', 'googleBooksApiKey', 'galacticLibraryAllowedExternalClientIds']) assert.deepEqual(mem.values[key], before[key], key);
    assert.equal(mem.values.galacticLibraryUiPreferences.pageSize, 100, 'a preference this version understands is kept');
    if (name.includes('every supporting')) assert.equal(mem.values.galacticLibraryUiPreferences.appearance, 'light');
    // Ordinary use resumes, including writes and a later restart.
    await writer.saveOwnershipPolicy({ allOwned: true }); assert.equal((await writerFor(mem).getDatabase()).ownershipPolicy.allOwned, true);
  });

  test(`${name}: Clear removes the library and its secrets, keeps unrelated preferences and can be repeated`, async () => {
    for (const mode of [null, 'reject', 'lost-ack', 'crash-before', 'crash-after']) {
      const mem = memory(build()), before = structuredClone(mem.values); let hits = 0;
      if (mode) mem.state.hook = (op, keys) => op === 'remove' && keys.includes(DB) && !hits++ ? mode : null;
      let writer = writerFor(mem); const outcome = await writer.clearDatabase().then(() => 'done', error => error.message);
      if (mode === 'reject') { assert.match(outcome, /could not be cleared completely/); assert.deepEqual(mem.values[DB], before[DB]); }
      else if (!mode || mode === 'lost-ack') assert.equal(outcome, 'done');
      if (mode && mode !== 'lost-ack') { mem.state.dead = false; mem.state.hook = null; writer = writerFor(mem); await writer.clearDatabase(); }
      for (const key of [DB, OBSERVATION_KEY, OBSERVATION_HEAD_KEY, 'googleBooksApiKey', 'galacticLibraryInstallSecret', 'galacticPurchaseSync', 'galacticLibraryProviderScans', 'galacticLibraryRecoveryReplacement', 'galacticLibraryProviderProfileHints', 'galacticLibraryAllowedExternalClientIds']) assert.equal(mem.values[key], undefined, `${mode}: ${key}`);
      assert(!JSON.stringify(mem.values).includes(API_KEY));
      for (const key of ['galacticHamsterAppearance', 'galacticPurchaseSharing']) assert.deepEqual(mem.values[key], before[key], key);
      assert.equal(Object.keys((await writerFor(mem).getDatabase()).providerItems).length, 0);
    }
  });
}

test('a restore over a newer library that fails, loses its reply or is interrupted ends in one library or the other', async () => {
  const text = await backupText(fresh()), target = preserved(await writerFor(fresh()).getDatabase());
  for (const mode of ['reject', 'lost-ack', 'crash-before', 'crash-after']) {
    const mem = memory(future['schema 15, every supporting record in a future shape']()), before = structuredClone(mem.values); let writer = writerFor(mem), hits = 0;
    mem.state.hook = (op, keys) => op === 'set' && keys.includes(DB) && !hits++ ? mode : null;
    const { sourceDigest } = await writer.getRecoveryReplacementState(), token = await stage(writer, text);
    const outcome = await writer.commitRecoveryReplacement(token, { expectedSourceDigest: sourceDigest, confirmed: true }).then(() => 'done', error => error.message);
    mem.state.dead = false; mem.state.hook = null; writer = writerFor(mem);
    if (mode === 'reject') assert.match(outcome, /could not be saved; your library was not changed/);
    if (mode === 'lost-ack') assert.equal(outcome, 'done');
    if (['reject', 'crash-before'].includes(mode)) { assert.deepEqual(mem.values[DB], before[DB]); assert.equal((await writer.getRecoveryReplacementState()).condition, 'newer-format'); assert.deepEqual(mem.values[OBSERVATION_KEY], before[OBSERVATION_KEY]); }
    else assert.deepEqual(preserved(await writer.getDatabase()), target);
  }
});

test('failure to read browser storage is reported, never treated as an unreadable library', async () => {
  const mem = fresh(), get = mem.area.get; mem.area.get = async keys => { if (Object.hasOwn(Object(keys), DB)) throw Error('Browser storage unavailable'); return get(keys); };
  await assert.rejects(writerFor(mem).getRecoveryReplacementState(), /Browser storage unavailable/);
});

test('a replacement that sets nothing aside keeps what an earlier recovery did', async () => {
  const values = { [DB]: structuredClone(FUTURE), galacticLibraryRecoveryReplacement: { format: 2, transactionId: uuid(9), phase: 'complete', observations: { kept: true } } }, mem = memory(values), writer = writerFor(mem);
  const { sourceDigest } = await writer.getRecoveryReplacementState(), token = await stage(writer, await backupText(fresh()));
  await writer.commitRecoveryReplacement(token, { expectedSourceDigest: sourceDigest, confirmed: true });
  assert.deepEqual(mem.values.galacticLibraryRecoveryReplacement.observations, { kept: true }); assert.equal(mem.values.galacticLibraryRecoveryPending, undefined);
});

test('a library from a newer version is explained with what to do next', () => {
  const text = explainLoadFailure(Error('Unsupported database schema version: 15.')); assert.match(text, /newer version.*Nothing was changed.*Restore backup.*Clear local library/);
  assert.equal(explainLoadFailure(Error('Unsupported database schema version: 0.')), null); assert.equal(explainLoadFailure(Error('Quota')), null);
});

// --- Prepare library for downgrade ------------------------------------------
async function prepare(mem, writer = writerFor(mem), text = null) {
  const token = await stage(writer, text ?? await backupText(mem)), checked = await writer.checkDowngradeBackup(token);
  return { writer, checked, commit: () => writer.prepareLibraryForDowngrade(token, { confirmed: true, expectedDigest: checked.digest }) };
}
const paused = { message: DOWNGRADE_PAUSED };

test('prepare: converts library and supporting storage in one write, keeps settings and connections, and pauses this version', async () => {
  const mem = fresh(), before = structuredClone(mem.values), current = await writerFor(mem).getDatabase(), { writer, checked, commit } = await prepare(mem);
  assert(checked.notIncluded.length); assert.deepEqual(mem.values[DB], before[DB], 'checking changes nothing');
  mem.state.log.length = 0; await commit();
  assert.equal(mem.state.log.filter(w => w.op === 'set').length, 1, 'one storage write commits the whole conversion');
  assert.equal(mem.values[DB].schemaVersion, 13); assert.deepEqual(preserved(mem.values[DB]), preserved(current));
  for (const key of RETIRED) assert.equal(mem.values[key], undefined, key);
  assert.deepEqual(mem.values.galacticLibraryProviderScans, {}); assert.deepEqual(settingsOf(mem.values), settingsOf(before));
  // Neither this worker nor a restarted one reads, migrates or writes the library.
  const stored = structuredClone(mem.values);
  for (const w of [writer, writerFor(mem), writerFor(mem, { downgradeSettleMs: 5 })]) {
    for (const work of [() => w.getDatabase(), () => w.getQueryDatabase(), () => w.getCommittedLibraryView(), () => w.getLibraryRevisionDigest(), () => w.execute('migrateConsoleAccountBindings'), () => w.ensurePurchaseAccount('humble'), () => w.beginProviderScan('steam', 'Personal', 'full', false, 3), () => w.beginChunkedRead('backupExport'), () => w.runExclusive(() => assert.fail('purchase sharing must not run')), () => w.logicalStorage.listAccounts('steam')]) await assert.rejects(work(), paused);
    assert.equal((await w.getDowngradeState()).prepared, true);
    assert.equal(await w.getGoogleBooksApiKey(), API_KEY); await w.saveUiPreferences({ pageSize: 100 });
  }
  assert.deepEqual(mem.values, stored);
  assert(GalacticPurchaseSync.retryable(GalacticPurchaseSync.failureKind(DOWNGRADE_PAUSED)), 'companions treat the pause as temporary');
});

test('prepare: refuses without a complete, current backup, without confirmation, while a scan runs and after a change', async () => {
  const mem = fresh(), writer = writerFor(mem), current = await writer.getDatabase(), good = createBackup(current);
  const refused = async (file, pattern) => { const before = structuredClone(mem.values), token = await stage(writer, JSON.stringify(file)); await assert.rejects(writer.checkDowngradeBackup(token), pattern); assert.deepEqual(mem.values, before); };
  const other = structuredClone(good); Object.values(other.database.providerItems)[0].title = 'Synthetic earlier title'; await refused(other, /does not match your current library/);
  await refused({ ...good, scope: 'committed-catalog' }, /not a complete backup/); await refused({ ...good, legacyExport: {} }, /not a complete backup/);
  const legacy = await (await import('../src/lib/legacy-backup.js')).createLegacyBackup(current); await refused(legacy, /not a complete backup/);
  mem.values.galacticLibraryProviderScans = { steam: { startedAt: new Date().toISOString() } }; await refused(good, /scan is still running/);
  mem.values.galacticLibraryProviderScans = { steam: { startedAt: AT } };
  const token = await stage(writer, JSON.stringify(good)), { digest } = await writer.checkDowngradeBackup(token), before = structuredClone(mem.values);
  await assert.rejects(writer.prepareLibraryForDowngrade(token, { expectedDigest: digest }), /Confirm/); assert.deepEqual(mem.values, before);
  await writer.saveOwnershipPolicy({ allOwned: true }); const changed = structuredClone(mem.values);
  await assert.rejects(writer.prepareLibraryForDowngrade(token, { confirmed: true, expectedDigest: digest }), /does not match|changed after/); assert.deepEqual(mem.values, changed);
  assert.equal((await writer.getDowngradeState()).prepared, false);
});

test('prepare: refuses while saved observations cannot be verified', async () => {
  const mem = fresh(), text = await backupText(mem); mem.values[OBSERVATION_KEY].baseDigest = 'f'.repeat(64); if (mem.values[OBSERVATION_KEY].packet) mem.values[OBSERVATION_KEY].packet.baseDigest = 'f'.repeat(64);
  const before = structuredClone(mem.values), writer = writerFor(mem), token = await stage(writer, text); await assert.rejects(writer.checkDowngradeBackup(token)); assert.deepEqual(mem.values, before);
});

test('prepare: a failed write or an interruption leaves the original library or a complete preparation', async () => {
  for (const mode of ['reject', 'lost-ack', 'crash-before', 'crash-after']) {
    const mem = fresh(), before = structuredClone(mem.values), { commit } = await prepare(mem); let hits = 0;
    mem.state.hook = (op, keys) => op === 'set' && keys.includes(MARKER) && !hits++ ? mode : null;
    const outcome = await commit().then(() => 'done', error => error.message); mem.state.dead = false; mem.state.hook = null; const writer = writerFor(mem);
    if (mode === 'reject') assert.match(outcome, /could not be prepared and was not changed/);
    if (mode === 'lost-ack') assert.equal(outcome, 'done');
    if (['reject', 'crash-before'].includes(mode)) { assert.deepEqual(mem.values, before, mode); assert.equal((await writer.getDowngradeState()).prepared, false); await writer.getDatabase(); }
    else { assert.equal((await writer.getDowngradeState()).prepared, true); assert.equal(mem.values[DB].schemaVersion, 13); await assert.rejects(writer.getDatabase(), paused); }
  }
  // The retired records are already empty when their removal fails.
  const mem = fresh(), { commit } = await prepare(mem); mem.state.hook = op => op === 'remove' ? 'reject' : null; await commit(); for (const key of RETIRED) assert.equal(mem.values[key] ?? null, null);
});

test('prepare: a marker without its library is not a preparation', async () => {
  const mem = fresh(); mem.values[MARKER] = { format: 1, transactionId: uuid(1), preparedBy: '1.3.0', digest: 'a'.repeat(64) }; const writer = writerFor(mem);
  assert.equal((await writer.getDatabase()).schemaVersion, 14); assert.equal(mem.values[MARKER], undefined);
});

test('keep using this version: upgrades again, keeps everything a person entered, and the saved backup restores the rest', async () => {
  const mem = fresh(), text = await backupText(mem), original = await writerFor(mem).getDatabase(), settings = settingsOf(mem.values), { writer, commit } = await prepare(mem, undefined, text); await commit();
  assert.deepEqual(await writer.cancelDowngradePreparation(), { prepared: false });
  const db = await writer.getDatabase(); assert.equal(db.schemaVersion, 14); assert.deepEqual(preserved(db), preserved(original)); assert.deepEqual(settingsOf(mem.values), settings); assert.equal(mem.values[MARKER], undefined);
  await writer.saveOwnershipPolicy({ allOwned: true });
  const token = await stage(writer, text); await writer.commitBackupRestore(token);
  assert.deepEqual(createBackup(await writerFor(mem).getDatabase()).database, validateDatabase(createBackup(original).database), 'the full backup brings back the complete library');
});

test('restore full library: the checked backup brings the original library back in one write, with settings and connections', async () => {
  const mem = fresh(), text = await backupText(mem), before = structuredClone(mem.values), original = await writerFor(mem).getDatabase(), { writer, commit } = await prepare(mem, undefined, text); await commit();
  const state = await writer.getDowngradeState(); assert(state.notIncluded.length, 'what was left out can be shown when cancelling');
  assert(JSON.stringify(mem.values[MARKER]).length < 4000, 'no second copy of the library is stored'); assert(!JSON.stringify(mem.values[MARKER]).includes(API_KEY));
  mem.state.log.length = 0; const result = await writer.cancelDowngradePreparation(await stage(writer, text)); assert.equal(result.restored, true);
  assert.equal(mem.state.log.filter(w => w.op === 'set' && w.keys.includes(DB) && w.keys.includes(MARKER)).length, 1, 'library and preparation change together');
  for (const w of [writer, writerFor(mem)]) {
    const db = await w.getDatabase(); assert.equal((await w.getDowngradeState()).prepared, false);
    assert.deepEqual(createBackup(db).database, validateDatabase(createBackup(original).database), 'everything the backup holds is back');
    assert.deepEqual(preserved(db), preserved(original)); assert(Object.values(db.providerItems).some(i => i.metadata?.epicNamespace || i.metadata?.steamAppIdVerified));
  }
  assert.deepEqual(settingsOf(mem.values), settingsOf(before), 'settings and companion connections were never touched'); assert.equal(mem.values[MARKER], undefined);
  await writer.saveOwnershipPolicy({ allOwned: true }); assert.equal((await writerFor(mem).getDatabase()).ownershipPolicy.allOwned, true);
});

test('restore full library: any other file is refused and the library stays prepared', async () => {
  const mem = fresh(), text = await backupText(mem), good = JSON.parse(text), { writer, commit } = await prepare(mem, undefined, text); await commit(); const stored = structuredClone(mem.values);
  const other = structuredClone(good); Object.values(other.database.providerItems)[0].title = 'Synthetic other title';
  const legacy = (await import('../src/lib/legacy-backup.js')).createLegacyBackup(await writerFor(fresh()).getDatabase());
  for (const file of [other, legacy, { ...good, scope: 'committed-catalog' }]) await assert.rejects(writer.cancelDowngradePreparation(await stage(writer, JSON.stringify(file))), /not the backup that was checked.*Nothing was changed/);
  await assert.rejects(writer.cancelDowngradePreparation(await stage(writer, '{"broken":')));
  await assert.rejects(writer.cancelDowngradePreparation('unknown-token'));
  assert.deepEqual(mem.values, stored); assert.equal((await writer.getDowngradeState()).prepared, true);
  // After an older version used the library, the file no longer describes it: only the ordinary confirmed restore may replace it.
  const token = await stage(writer, text), [ref, saved] = Object.entries(mem.values[DB].titleAliases)[0]; mem.values[DB].titleAliases[ref] = { ...saved, titles: ['Added in the older version'] };
  const later = writerFor(mem); await assert.rejects(later.cancelDowngradePreparation(await stage(later, text)), /no longer prepared/); assert(token);
  assert.equal((await later.getDatabase()).titleAliases[ref].titles[0], 'Added in the older version');
});

test('restore full library: a failed write or an interruption leaves the prepared library or the original one', async () => {
  for (const mode of ['reject', 'lost-ack', 'crash-before', 'crash-after']) {
    const mem = fresh(), text = await backupText(mem), original = await writerFor(mem).getDatabase(), { writer, commit } = await prepare(mem, undefined, text); await commit(); const stored = structuredClone(mem.values); let hits = 0;
    const token = await stage(writer, text); mem.state.hook = (op, keys) => op === 'set' && keys.includes(DB) && !hits++ ? mode : null;
    const outcome = await writer.cancelDowngradePreparation(token).then(() => 'done', error => error.message); mem.state.dead = false; mem.state.hook = null; const next = writerFor(mem);
    if (mode === 'reject') assert.match(outcome, /still prepared for an older version/); if (mode === 'lost-ack') assert.equal(outcome, 'done');
    if (['reject', 'crash-before'].includes(mode)) { assert.deepEqual(mem.values, stored, mode); assert.equal((await next.getDowngradeState()).prepared, true); await next.cancelDowngradePreparation(await stage(next, text)); }
    assert.deepEqual(createBackup(await writerFor(mem).getDatabase()).database, validateDatabase(createBackup(original).database), mode);
  }
});

test('restore and Clear work directly from a prepared library', async () => {
  let mem = fresh(); const text = await backupText(mem); let { writer, commit } = await prepare(mem); await commit();
  const state = await writer.getRecoveryReplacementState(); assert.equal(state.condition, 'downgrade-prepared');
  await writer.commitRecoveryReplacement(await stage(writer, text), { expectedSourceDigest: state.sourceDigest, confirmed: true });
  assert.equal((await writer.getDatabase()).schemaVersion, 14); assert.equal((await writerFor(mem).getDowngradeState()).prepared, false); assert.equal(mem.values[MARKER] ?? null, null);
  mem = fresh(); ({ writer, commit } = await prepare(mem)); await commit(); await writer.clearDatabase();
  assert.equal(mem.values[DB], undefined); assert.equal(mem.values[MARKER], undefined); assert.deepEqual(mem.values.galacticHamsterAppearance, SETTINGS.galacticHamsterAppearance);
});

test('returning from an older version resumes automatically; reloading this version does not', async () => {
  const prepared = async () => { const mem = fresh(); await (await prepare(mem)).commit(); return mem; };
  // The older version changed the library.
  let mem = await prepared(); const [ref, saved] = Object.entries(mem.values[DB].titleAliases)[0]; mem.values[DB].titleAliases[ref] = { ...saved, titles: ['Added in the older version'] };
  let db = await writerFor(mem).getDatabase(); assert.equal(db.schemaVersion, 14); assert.equal(db.titleAliases[ref].titles[0], 'Added in the older version'); assert.equal(mem.values[MARKER], undefined);
  // It ran without changing anything: the browser reports it shortly after the worker starts.
  mem = await prepared(); let writer = writerFor(mem, { downgradeSettleMs: 40 }), read = writer.getDatabase(); writer.reportOlderVersion('1.2.0'); assert.equal((await read).schemaVersion, 14);
  for (const same of ['1.3.0', '1.3.1', undefined]) { mem = await prepared(); writer = writerFor(mem); writer.reportOlderVersion(same); await assert.rejects(writer.getDatabase(), paused); }
  // It cleared the library.
  mem = await prepared(); delete mem.values[DB]; assert.equal(Object.keys((await writerFor(mem).getDatabase()).providerItems).length, 0); assert.equal(mem.values[MARKER], undefined);
});

test('prepare: what is stored is accepted by the current reader unchanged and matches its recorded digest', async () => {
  const mem = fresh(); await (await prepare(mem)).commit(); assert.equal(mem.values[MARKER].digest, await providerCheckDigest(mem.values[DB])); assert.equal(mem.values[MARKER].preparedBy, '1.3.0'); assert.deepEqual(Object.keys(mem.values[MARKER]).sort(), ['digest', 'format', 'fullDigest', 'notIncluded', 'preparedAt', 'preparedBy', 'transactionId']);
});
