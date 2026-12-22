// SPDX-License-Identifier: GPL-3.0-or-later
// Allowlisted recovery projection. Hostile property names are planted in every
// object of actual interrupted writer output, journals, receipts, pending
// observations and quarantines; none may leave, although the exporter has no way
// to know they are sensitive. Recognized data must survive unchanged.
// Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { validateDatabase } from '../src/lib/models.js';
import { OBSERVATION_KEY, OBSERVATION_HEAD_KEY } from '../src/lib/observation-overlays.js';
import { validateObservationJournal, OBSERVATION_REGISTRATION } from '../src/lib/observation-transactions.js';
import { createRecoveryProjection, JOURNALED_VALUES, CATALOG_SECTIONS } from '../src/lib/recovery-artifact.js';
import { METADATA_FIELDS, ENRICHMENT_FIELDS } from '../src/lib/metadata-validation.js';
import { rawLibraryExport, RAW_EXPORT_STORAGE_KEYS, exportRawLibraryData } from '../src/ui/raw-library-export.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, AT = '2026-10-01T00:00:00.000Z', DIGEST = 'a'.repeat(64);
const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/upgrade/${name}.json`, import.meta.url), 'utf8')).stored;
const API_KEY = 'AIzaSyntheticCanaryKey0123456789abcd', SECRET = { version: 1, secretId: uuid(901), secretHex: 'ab'.repeat(32), createdAt: AT };
const PENDING = 'galacticLibraryRecoveryPending', DONE = 'galacticLibraryRecoveryReplacement', COMMIT = 'galacticLibraryRecoveryCommit';
const project = (part, value) => { const p = createRecoveryProjection(Object.assign(v => v, { leaks: () => false })); return { out: JSON.parse(JSON.stringify(p.project(part, value))), ...p.summary() }; };
const plain = value => JSON.parse(JSON.stringify(value));

// Not registered anywhere as sensitive: only the allowlist can stop these.
let planted = 0; const NAME = 'planted.owner@example.test/token-', VALUE = 'planted-value-';
function plant(value, depth = 0) {
  if (!value || typeof value !== 'object') return value;
  for (const child of Object.values(value)) plant(child, depth + 1);
  if (!Array.isArray(value)) { value[`${NAME}${planted++}`] = `${VALUE}${planted}`; value[`${NAME}${planted++}`] = { [`${NAME}${planted++}`]: [`${VALUE}${planted}`] }; value[`${NAME}${planted++}`] = null; }
  return value;
}
const assertClean = (value, label) => { const text = JSON.stringify(value); assert(!text.includes(NAME), `${label}: a planted property name was exported`); assert(!text.includes(VALUE), `${label}: a planted value was exported`); };

/** Storage at the moment an ordinary save stopped after writing its journal. */
async function interruptedSave() {
  const values = { ...fixture('gl-1.2.0-accumulated'), galacticLibraryInstallSecret: SECRET, googleBooksApiKey: API_KEY, galacticLibraryUiPreferences: { workspace: 'library' } };
  const state = { stop: false }, area = {
    get: async defaults => { const keys = typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults); const out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
    set: async patch => { if (state.dead || state.stop && Object.hasOwn(patch, DATABASE_STORAGE_KEY)) { state.dead = true; throw Error('Worker stopped'); } Object.assign(values, structuredClone(patch)); },
    remove: async keys => { if (state.dead || state.stop) { state.dead = true; throw Error('Worker stopped'); } for (const k of [keys].flat()) delete values[k]; },
  };
  const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true });
  await writer.getDatabase(); await writer.saveGoogleBooksApiKey(API_KEY); await writer.beginProviderScan('steam', 'Personal', 'full', false, 1);
  return { values, state, writer };
}

test('recovery artifact: actual interrupted output with planted names everywhere exports only recognized data', async () => {
  for (const operation of ['clear', 'restore']) {
    const { values, state, writer } = await interruptedSave(); state.stop = true;
    await assert.rejects(operation === 'clear' ? writer.clearDatabase() : writer.restoreDatabase(await writer.getDatabase()));
    const journal = values[OBSERVATION_KEY]; assert.equal(journal.kind, 'saving', 'precondition: the journal of an interrupted save'); validateObservationJournal(journal);
    assert(Object.keys(journal.previous).length > 3);
    const expected = rawLibraryExport(structuredClone(values), AT);
    const hostile = plant(structuredClone(values)), exported = rawLibraryExport(hostile, AT); assertClean(exported, operation);
    assert(exported.projection.omittedFields > expected.projection.omittedFields, 'omissions are counted');
    assert.deepEqual({ ...exported, projection: 0 }, { ...expected, projection: 0 }, 'planting changes nothing else');
    // Structure and recoverable content.
    assert.deepEqual(Object.keys(exported.observations.previous).sort(), Object.keys(journal.previous).sort()); assert.deepEqual(exported.observations.removals, plain(journal.removals));
    const saved = values[DATABASE_STORAGE_KEY];
    assert.deepEqual(Object.keys(exported.database.providerItems), Object.keys(saved.providerItems)); assert.deepEqual(exported.database.providerItems, plain(saved.providerItems)); assert.deepEqual(exported.database.companionFeeds, plain(saved.companionFeeds));
    assert.deepEqual(Object.values(exported.database.providerProfiles).map(p => [p.profileId, p.nickname]), Object.values(saved.providerProfiles).map(p => [p.profileId, p.nickname]));
    const text = JSON.stringify(exported); for (const secret of [API_KEY, SECRET.secretHex, SECRET.secretId]) assert(!text.includes(secret));
    const token = (values.galacticLibraryProviderScans.steam ?? journal.previous.galacticLibraryProviderScans?.value?.steam)?.scanToken; if (token) assert(!text.includes(token), 'scan tokens are left out');
  }
});

test('recovery artifact: sensitive values used as property names never leave, wherever they are', () => {
  const secrets = [API_KEY, SECRET.secretHex, 'Bearer eyJhbGciOiJIUzI1NiJ9.synthetic', 'reader@example.test'];
  for (const key of secrets) {
    const entry = { present: true, value: { [key]: 1 } }, envelope = { format: 2, kind: 'active', epoch: uuid(1), baseDigest: DIGEST, packet: { format: 1, [key]: 1, entries: [{ provider: 'steam', profileId: uuid(2), [key]: 1, observations: { kind: 'all', [key]: 1 } }] }, completions: [{ provider: 'steam', profileId: uuid(2), [key]: 1 }] };
    const journal = { format: 2, kind: 'saving', before: { ...envelope, [key]: 1 }, afterDigest: DIGEST, afterEpoch: uuid(3), reset: false, completion: { provider: 'steam', profileId: uuid(2), [key]: 1 },
      updates: { [key]: 'x', galacticLibraryProviderScans: { [key]: {}, steam: { profileId: uuid(2), [key]: 1 } }, galacticPurchaseSync: { humble: { confirmed: true, peerId: key, [key]: 1 } } }, removals: [key, 'googleBooksApiKey'],
      previous: { [key]: entry, galacticLibraryProviderScans: { present: true, [key]: 1, value: { steam: { profileId: uuid(2), [key]: { [key]: key } } } }, galacticLibraryUiPreferences: { present: true, value: { browse: { [key]: 'x', search: 'kept' }, comicCoverageStarts: { [key]: 3, '["alpha","","issue","en"]': 4 } } } } };
    const stored = { [OBSERVATION_KEY]: journal, [OBSERVATION_HEAD_KEY]: { ...OBSERVATION_REGISTRATION, [key]: 1 }, galacticLibraryProviderChecks: { format: 1, [key]: 1, checks: { [key]: {}, steam: { profileId: uuid(2), patch: { [key]: 1, syncMode: 'full' } } } }, galacticLibraryProviderScans: { [key]: { profileId: uuid(2) } },
      [DONE]: { format: 2, transactionId: uuid(4), phase: 'complete', [key]: 1, observations: journal, providerScans: { steam: { [key]: 1 } } }, [PENDING]: { transactionId: uuid(5), phase: 'pending', observations: envelope, [key]: 1 }, [COMMIT]: { transactionId: uuid(5), [key]: 1 },
      [DATABASE_STORAGE_KEY]: { schemaVersion: 14, [key]: {}, providers: { [key]: {}, steam: { [key]: 1, connected: true } }, providerItems: { [key]: { title: 'Kept record', [key]: 1, metadata: { [key]: 1, publisher: 'Kept' } } }, titleAliases: { [key]: { titles: ['Kept alias'] } }, unresolvedProfileState: { [key]: 1 }, ownershipPolicy: { providers: { [key]: true } } } };
    // Neither the secret keys nor the key itself are stored where redaction could learn them.
    const exported = rawLibraryExport(stored, AT), text = JSON.stringify(exported);
    assert(!text.includes(key), `exported ${key}`);
    assert.equal(exported.observations.previous.galacticLibraryUiPreferences.value.browse.search, 'kept'); assert.deepEqual(exported.observations.previous.galacticLibraryUiPreferences.value.comicCoverageStarts, { '["alpha","","issue","en"]': 4 });
    assert.equal(exported.observations.updates.galacticLibraryProviderScans.steam.profileId, uuid(2)); assert.deepEqual(exported.observations.removals, ['googleBooksApiKey']);
    assert.deepEqual(exported.database.providerItems, { 'unrecognized-key-1': { title: 'Kept record', metadata: { publisher: 'Kept' } } }, 'the record is kept under a neutral key');
    assert.deepEqual(Object.values(exported.database.titleAliases), [{ titles: ['Kept alias'] }]);
    assert.equal(exported.recoveryQuarantine.observations.before.completions[0].profileId, uuid(2)); assert.equal(exported.recoveryPending.transactionId, uuid(5)); assert.equal(exported.recoveryCommit.transactionId, uuid(5));
    assert.equal(exported.restorable, false); assert.throws(() => parseBackup(plain(exported)), /recovery data.*not a backup/i);
  }
});

test('recovery artifact: malformed structures of any shape are contained', () => {
  const shapes = [null, 0, 'planted-value-x', true, [], ['planted-value-x'], [{ 'planted.owner@example.test/token-1': 1 }], { 'planted.owner@example.test/token-1': { value: 'planted-value-x' } }, { present: 'planted-value-x', value: 'planted-value-x' }];
  const base = { format: 2, kind: 'saving', before: { format: 2, kind: 'active' }, updates: {}, removals: [], previous: {} };
  for (const shape of shapes) {
    for (const field of [...Object.keys(base), 'packet', 'completions', 'completion', 'entries']) assertClean(rawLibraryExport({ [OBSERVATION_KEY]: { ...base, [field]: structuredClone(shape) } }), `journal ${field}`);
    for (const key of Object.keys(JOURNALED_VALUES)) assertClean(rawLibraryExport({ [OBSERVATION_KEY]: { ...base, updates: { [key]: structuredClone(shape) }, previous: { [key]: structuredClone(shape), extra: structuredClone(shape) } } }), `journaled ${key}`);
    for (const key of RAW_EXPORT_STORAGE_KEYS) assertClean(rawLibraryExport({ [key]: structuredClone(shape) }), key);
  }
  const proto = JSON.parse(`{"${OBSERVATION_KEY}":{"format":2,"kind":"saving","previous":{"__proto__":{"present":true,"value":"planted-value-x"},"constructor":{"present":true,"value":"planted-value-x"}}},"${DATABASE_STORAGE_KEY}":{"providerItems":{"__proto__":{"title":"Kept"}}}}`);
  assertClean(rawLibraryExport(proto), 'prototype names'); assert.equal({}.title, undefined);
});

test('recovery artifact: recognized data is copied without loss', async () => {
  for (const name of ['gl-1.1.0-accumulated', 'gl-1.2.0-accumulated']) {
    const stored = fixture(name);
    for (const catalog of [stored[DATABASE_STORAGE_KEY], validateDatabase(structuredClone(stored[DATABASE_STORAGE_KEY]))]) {
      const { out } = project('catalog', catalog), expected = plain(catalog);
      for (const profile of Object.values(expected.providerProfiles)) { delete profile.sourceAccountFingerprint; if (profile.accountBinding) Object.assign(profile.accountBinding, { hmac: null, secretId: null }); }
      for (const section of Object.keys(expected)) assert.deepEqual(out[section], expected[section], `${name}: ${section}`);
    }
    const envelope = plain(stored[OBSERVATION_KEY]), { out } = project('observations', envelope);
    for (const c of envelope.completions ?? []) for (const field of ['scanToken', 'tabId', 'requestDigest', 'sourceAccountFingerprint']) delete c[field];
    for (const e of envelope.packet?.entries ?? []) delete e.sourceAccountFingerprint;
    assert.deepEqual(out, envelope, `${name}: pending observations`);
  }
  // Every field a validator can store is recognized by the projection.
  const metadata = Object.fromEntries(METADATA_FIELDS.filter(key => key !== 'enrichment').map(key => [key, 'x']));
  metadata.enrichment = Object.fromEntries(Object.entries(ENRICHMENT_FIELDS).map(([kind, fields]) => [kind, Object.fromEntries(fields.map(field => [field, 'x']))]));
  const catalog = { providerItems: { 'steam:1': { id: 'steam:1', providerItemId: '1', metadata } } }; assert.deepEqual(project('catalog', catalog), { out: catalog, omittedFields: 0, renamedKeys: 0 });
  assert.deepEqual(Object.keys(validateDatabase(fixture('gl-1.2.0-accumulated')[DATABASE_STORAGE_KEY])).filter(section => !Object.hasOwn(CATALOG_SECTIONS, section)), [], 'every catalog section is recognized');
});

test('recovery artifact: the journal metadata allowlist and the projection name the same keys', () => {
  const journal = key => ({ format: 2, kind: 'saving', before: { format: 2, kind: 'active', epoch: uuid(1), baseDigest: DIGEST, packet: null, completions: [] }, afterDigest: DIGEST, afterEpoch: uuid(2), reset: false, completion: null, updates: { [key]: 1 }, removals: [], previous: { [key]: { present: false } } });
  for (const key of Object.keys(JOURNALED_VALUES)) validateObservationJournal(journal(key));
  assert.throws(() => validateObservationJournal(journal('somethingElse')));
  const source = readFileSync(new URL('../src/lib/observation-transactions.js', import.meta.url), 'utf8'), listed = /metadataKeys=new Set\(\[([^\]]+)\]/u.exec(source)[1].match(/[A-Za-z]+/gu);
  assert.deepEqual(listed.sort(), Object.keys(JOURNALED_VALUES).sort());
});

test('recovery artifact: export reads the transaction records; ordinary backups are unaffected', async () => {
  const stored = { ...fixture('gl-1.2.0-accumulated'), [PENDING]: { format: 2, transactionId: uuid(6), phase: 'pending', createdAt: AT }, [COMMIT]: { transactionId: uuid(6), committedAt: AT } };
  let requested; const payload = await exportRawLibraryData({ get: async defaults => { requested = Object.keys(defaults); return { ...defaults, ...structuredClone(stored) }; } }, () => { });
  assert(requested.includes(PENDING) && requested.includes(COMMIT)); assert.deepEqual([payload.recoveryPending.phase, payload.recoveryCommit.transactionId], ['pending', uuid(6)]);
  const backup = createBackup(validateDatabase(stored[DATABASE_STORAGE_KEY])); assert.equal(Object.keys(parseBackup(plain(backup)).providerItems).length, Object.keys(stored[DATABASE_STORAGE_KEY].providerItems).length);
});
