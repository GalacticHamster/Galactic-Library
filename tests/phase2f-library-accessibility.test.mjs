// SPDX-License-Identifier: GPL-3.0-or-later
// Presumption of Library Accessibility: supporting metadata that cannot be
// verified must not hide valid committed records. Reads (browse, search,
// companion matching, backup export) use the committed catalog; writes that
// depend on the unverified metadata are refused and nothing is changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { providerCheckDigest } from '../src/lib/provider-scan-checks.js';
import { activeObservationEnvelope, OBSERVATION_REGISTRATION } from '../src/lib/observation-transactions.js';
import { OBSERVATION_KEY, OBSERVATION_HEAD_KEY, consolidateObservations } from '../src/lib/observation-overlays.js';
import { handleExternalApiRequest } from '../src/lib/external-api.js';
import { parseBackup } from '../src/lib/storage.js';
import { rawLibraryExport, RAW_EXPORT_FORMAT } from '../src/ui/raw-library-export.js';
import { observationEntry } from './observation-fixture.js';

const AT = '2026-10-01T00:00:00.000Z', uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function library({ schema = 14, legacyFingerprint = false } = {}) {
  const steam = newProviderProfile('steam', 'Main'), xbox = newProviderProfile('xbox', 'Console');
  if (legacyFingerprint) xbox.sourceAccountFingerprint = 'a'.repeat(64);
  const db = createEmptyDatabase();
  const items = [
    normalizeProviderItem({ provider: 'steam', profileId: steam.profileId, providerItemId: '620', title: 'Synthetic accessible game', mediaType: 'game', ownership: 'owned' }, AT, { profileKeySpace: steam.keySpace }),
    normalizeProviderItem({ provider: 'xbox', profileId: xbox.profileId, providerItemId: '9N0000000001', title: 'Synthetic console game', mediaType: 'game', ownership: 'owned', metadata: { productId: '9N0000000001', source: 'xbox-web-library', accessBasis: 'personal-owned-web-catalog', accessTypes: [1] } }, AT, { profileKeySpace: xbox.keySpace }),
  ];
  for (const profile of [steam, xbox]) {
    profile.state = { connected: true, lastSync: AT, fullSyncAt: AT, syncMode: 'full', recordCount: 1 };
    db.providerProfiles[profile.profileId] = profile; db.providers[profile.provider] = { ...profile.state, activeProfileId: profile.profileId };
  }
  for (const item of items) db.providerItems[item.id] = item;
  db.titleAliases[items[0].recordRef] = { titles: ['Synthetic alias'], note: '', updatedAt: AT };
  const valid = validateDatabase(db);
  if (schema === 13) { valid.schemaVersion = 13; for (const item of Object.values(valid.providerItems)) delete item.entitlement; }
  return { db: valid, items, steam };
}
function memory(values) {
  let writes = 0;
  const area = {
    get: async defaults => { const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults); const out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
    set: async patch => { writes++; Object.assign(values, structuredClone(patch)); },
    remove: async keys => { writes++; for (const k of [keys].flat()) delete values[k]; },
  };
  return { area, values, get writes() { return writes; } };
}
const writerFor = mem => createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
const blocked = /Saved observation|original library/;

async function assertReadableNotWritable(values, kind) {
  const before = structuredClone(values), mem = memory(values), writer = writerFor(mem);
  const view = await writer.getCommittedLibraryView();
  assert.equal(view.libraryHealth?.kind, kind, 'the condition is reported');
  assert.equal(Object.keys(view.database.providerItems).length, 2, 'committed records remain visible');
  const match = handleExternalApiRequest(await writer.getQueryDatabase(), { type: 'MATCH_ITEMS', apiVersion: 1, items: [{ title: 'Synthetic accessible game', mediaType: 'game' }] });
  assert.equal(match.results[0].owned, true, 'storefront matching still works');
  const exported = await writer.beginChunkedRead('backupExport');
  const backup = parseBackup(exported.inline ? exported.payload : null);
  assert.equal(Object.keys(backup.providerItems).length, 2, 'a normal backup can still be exported');
  assert.equal((await writer.getDatabase()).titleAliases[Object.values(backup.providerItems).find(i => i.provider === 'steam').recordRef].titles[0], 'Synthetic alias');
  await assert.rejects(writer.saveTitleAliases(Object.values(view.database.providerItems)[0].recordRef, ['Changed']), blocked, 'writes stay refused');
  await assert.rejects(writer.mergeProviderItems('steam', [{ providerItemId: '730', title: 'New synthetic game', mediaType: 'game', ownership: 'owned' }], { profileLabel: 'Main' }), blocked);
  for (const key of [DATABASE_STORAGE_KEY, OBSERVATION_KEY, OBSERVATION_HEAD_KEY]) assert.deepEqual(mem.values[key], before[key], `${key} is preserved unchanged`);
}

test('accessibility: observations that do not belong to the library keep records readable and block writes', async () => {
  const { db, steam } = library();
  const envelope = activeObservationEnvelope('c'.repeat(64), null, uuid(5), []);
  await assertReadableNotWritable({ [DATABASE_STORAGE_KEY]: db, [OBSERVATION_KEY]: envelope, [OBSERVATION_HEAD_KEY]: OBSERVATION_REGISTRATION }, 'observations-unverified');
  assert(steam);
});

test('accessibility: an unrecoverable interrupted observation journal keeps records readable and blocks writes', async () => {
  const { db } = library(), digest = await providerCheckDigest(db);
  const journal = { format: 2, kind: 'saving', before: activeObservationEnvelope(digest, null, uuid(5), []), afterDigest: 'd'.repeat(64), afterEpoch: uuid(6), reset: false, completion: null, updates: {}, removals: [], previous: {} };
  // The stored catalog matches neither side of the journal: recovery cannot decide.
  const other = structuredClone(db); Object.values(other.providerItems).find(i => i.provider === 'xbox').title = 'Synthetic console game (changed)';
  await assertReadableNotWritable({ [DATABASE_STORAGE_KEY]: validateDatabase(other), [OBSERVATION_KEY]: journal, [OBSERVATION_HEAD_KEY]: OBSERVATION_REGISTRATION }, 'observations-unverified');
});

test('accessibility: a repair that cannot be committed leaves the last saved library readable and unchanged', async () => {
  // Schema 13 with a missing recordRef (identity repair) and pending observations.
  const { db } = library({ schema: 13 });
  const first = Object.values(db.providerItems).find(i => i.provider === 'xbox'); delete first.recordRef;
  const digest = await providerCheckDigest(db), packet = consolidateObservations(db, digest, null, observationEntry(db, 'steam'));
  const values = { [DATABASE_STORAGE_KEY]: db, [OBSERVATION_KEY]: activeObservationEnvelope(digest, packet, uuid(5), []), [OBSERVATION_HEAD_KEY]: OBSERVATION_REGISTRATION };
  const before = structuredClone(values), mem = memory(values), writer = writerFor(mem);
  const view = await writer.getCommittedLibraryView();
  assert.equal(view.libraryHealth?.kind, 'repair-pending');
  assert.equal(Object.keys(view.database.providerItems).length, 2);
  await assert.rejects(writer.mergeProviderItems('steam', [], { profileLabel: 'Main' }), blocked);
  assert.deepEqual(mem.values, before, 'nothing was written, repaired or discarded');
});

test('accessibility: a healthy library reports no condition and allows writes', async () => {
  const { db } = library(), mem = memory({ [DATABASE_STORAGE_KEY]: db }), writer = writerFor(mem);
  const view = await writer.getCommittedLibraryView();
  assert.equal(view.libraryHealth, undefined);
  await writer.saveTitleAliases(Object.values(view.database.providerItems)[0].recordRef, ['Changed']);
});

test('accessibility: the raw recovery export keeps data as stored but never account values', () => {
  const { db } = library({ legacyFingerprint: true });
  for (const p of Object.values(db.providerProfiles)) if (p.provider === 'steam') p.accountBinding = { version: 1, hmac: 'e'.repeat(64), secretId: uuid(8), status: 'verified', strength: 'account-id', boundAt: AT };
  const envelope = activeObservationEnvelope('c'.repeat(64), null, uuid(5), []);
  const out = rawLibraryExport({ [DATABASE_STORAGE_KEY]: db, [OBSERVATION_KEY]: envelope });
  assert.equal(out.format, RAW_EXPORT_FORMAT); assert.deepEqual(out.observations, envelope);
  assert.equal(Object.keys(out.database.providerItems).length, 2);
  const text = JSON.stringify(out); assert(!text.includes('a'.repeat(64)) && !text.includes('e'.repeat(64)), 'no account values');
  assert(!text.includes('galacticLibraryInstallSecret'));
});
