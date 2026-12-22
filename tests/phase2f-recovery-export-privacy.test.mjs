// SPDX-License-Identifier: GPL-3.0-or-later
// Independent review finding 1: the as-is recovery export must project every
// stored structure it includes and never carry a secret or account identifier,
// including from actual interrupted writer output (journal updates and rollback
// values), receipts, observation packets, leases and unknown nested fields.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withWorker } from './storage.js';
import { completeProviderSnapshot, completedScope } from '../src/lib/provider-snapshot.js';
import { rawLibraryExport, RAW_EXPORT_FORMAT } from '../src/ui/raw-library-export.js';
import { parseBackup } from '../src/lib/storage.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { OBSERVATION_KEY } from '../src/lib/observation-overlays.js';
import { INSTALL_SECRET_META_KEY } from '../src/lib/account-binding.js';

const FINGERPRINT = 'cafe'.repeat(16), API_KEY = 'AIzaSyntheticCanaryKey0123456789abcd';
const xbox = n => ({ provider: 'xbox', providerItemId: '9N00000000' + String(n).padStart(2, '0'), title: 'Recovery canary ' + n, mediaType: 'game', ownership: 'owned',
  metadata: { productId: '9N00000000' + String(n).padStart(2, '0'), source: 'xbox-web-library', accessBasis: 'personal-owned-web-catalog', accessTypes: [1] } });
const snap = items => completeProviderSnapshot('xbox', items, [completedScope('owned-web-library', items.length, items.length, 'reported-count')]);
const sender = { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'https://play.xbox.com/library', tab: { id: 9 } };

// Two real keyed console scans leave an active envelope whose completion carries
// the keyed account value, a profile binding and a scan lease.
async function scannedLibrary({ dispatch, pageA }) {
  for (let i = 0; i < 2; i++) {
    const start = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'xbox', beginScan: true, confirmed: true, profileLabel: 'Canary', mode: 'full', sourceAccountFingerprint: FINGERPRINT }, sender);
    assert.equal(start.ok, true, start.error);
    const items = [xbox(1), xbox(2)];
    const commit = await dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'xbox', items, snapshot: snap(items), scanToken: start.scanToken, sourceAccountFingerprint: FINGERPRINT, mode: 'full' }, sender);
    assert.equal(commit.ok, true, commit.error);
  }
  await pageA.saveGoogleBooksApiKey(API_KEY);
}
function canaries(values) {
  const secret = values[INSTALL_SECRET_META_KEY];
  const hmac = Object.values(values[DATABASE_STORAGE_KEY]?.providerProfiles ?? {}).find(p => p.provider === 'xbox')?.accountBinding?.hmac;
  return { secretHex: secret.secretHex, secretId: secret.secretId, apiKey: API_KEY, hmac, fingerprint: FINGERPRINT };
}
function assertNoCanary(exported, list) {
  const text = JSON.stringify(exported);
  for (const [name, value] of Object.entries(list)) if (value) assert(!text.includes(value), `recovery export exposes ${name}`);
}
// Simulate a crash after the writer journaled the change: the native write fails.
function interruptNext(memory, method) {
  const original = memory.area[method];
  memory.area[method] = async (...args) => { memory.area[method] = original; throw Error('Simulated interruption after the journal was written.'); };
}

test('review F1: an interrupted Clear journals the secret and API key; the recovery export removes both', () => withWorker(async worker => {
  const { memory, pageA } = worker;
  await scannedLibrary(worker);
  const list = canaries(memory.values);
  interruptNext(memory, 'remove');
  await assert.rejects(pageA.clearDatabase(), /Simulated interruption/);
  const journal = memory.values[OBSERVATION_KEY];
  assert.equal(journal.kind, 'saving', 'actual interrupted writer output');
  const stored = JSON.stringify(journal);
  assert(stored.includes(list.secretHex) && stored.includes(API_KEY), 'precondition: the journal holds rollback copies of both secrets');
  assert(stored.includes(list.hmac), 'precondition: the journal holds the keyed account value');
  const exported = rawLibraryExport(structuredClone(memory.values));
  assertNoCanary(exported, list);
  // Recovery value is retained: journal structure, removals and rollback presence.
  assert.equal(exported.observations.kind, 'saving');
  assert(exported.observations.removals.includes(INSTALL_SECRET_META_KEY));
  assert.deepEqual(exported.observations.previous[INSTALL_SECRET_META_KEY], { present: true, value: { removed: 'secret' } });
  assert.deepEqual(exported.observations.previous.googleBooksApiKey, { present: true, value: { removed: 'secret' } });
  assert.equal(Object.keys(exported.database.providerItems).length, 2, 'catalog records are kept');
  const profile = Object.values(exported.database.providerProfiles)[0];
  assert.equal(profile.nickname, 'Canary', 'local profile associations are kept');
  assert.equal(profile.accountBinding.status, 'verified'); assert.equal(profile.accountBinding.hmac, null);
  assert.equal(exported.observations.before.completions[0].profileId, profile.profileId, 'completion receipts keep their profile');
  assert.equal(exported.observations.before.completions[0].sourceAccountFingerprint, undefined);
}, { storageEvents: true, concurrentQueries: true }));

test('review F1: an interrupted restore journals leases and rollback values; the recovery export removes account values', () => withWorker(async worker => {
  const { memory, pageA } = worker;
  await scannedLibrary(worker);
  const list = canaries(memory.values);
  // A lease still holding the keyed account value at the time of the interruption.
  const start = await worker.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'xbox', beginScan: true, confirmed: true, profileLabel: 'Canary', mode: 'full', sourceAccountFingerprint: FINGERPRINT }, sender);
  assert.equal(start.ok, true, start.error);
  const backup = JSON.parse(JSON.stringify((await pageA.beginChunkedRead('backupExport')).payload));
  // The journal is written first; the interruption hits the catalog write.
  // The worker is killed at that point: storage is captured exactly as it was left.
  const set = memory.area.set; let calls = 0, crashed = null;
  memory.area.set = async patch => { if (Object.hasOwn(patch, DATABASE_STORAGE_KEY) && calls++ === 0) { crashed = structuredClone(memory.values); throw Error('Simulated interruption after the journal was written.'); } return set(patch); };
  await assert.rejects(pageA.restoreDatabase(parseBackup(backup)), /Simulated interruption/);
  memory.area.set = set;
  assert.equal(crashed[OBSERVATION_KEY].kind, 'saving');
  assert(JSON.stringify(crashed[OBSERVATION_KEY]).includes(list.hmac), 'precondition: rollback values hold the keyed account value');
  assertNoCanary(rawLibraryExport(crashed), list);
  assert.notEqual(memory.values[OBSERVATION_KEY].kind, 'saving', 'a rejected write that the worker survives is resolved at once');
}, { storageEvents: true, concurrentQueries: true }));

test('review F1: canaries in unknown and nested fields, keys, receipts, packets and quarantine never leave', () => {
  const secret = { version: 1, secretId: '11111111-2222-4333-8444-555555555555', secretHex: 'ab'.repeat(32), createdAt: '2026-10-01T00:00:00.000Z' };
  const fp = 'fe'.repeat(32), hmac = 'cd'.repeat(32);
  const nested = { unknownField: secret.secretHex, deeper: [{ note: 'key=' + API_KEY }, { [fp]: 'keyed by an account value' }], harmless: 'Recovery canary 1' };
  const stored = {
    [DATABASE_STORAGE_KEY]: { schemaVersion: 14, providerItems: { 'steam:1': { title: 'Recovery canary 1', recordRef: '00000000-0000-4000-8000-000000000001', metadata: { future: nested } } },
      providerProfiles: { p: { provider: 'xbox', nickname: 'Canary', accountBinding: { hmac, secretId: secret.secretId, status: 'verified' }, sourceAccountFingerprint: fp, futureAccount: { rawAccountId: '2533274800000000' } } } },
    [OBSERVATION_KEY]: { format: 2, kind: 'saving', before: { format: 2, kind: 'active', packet: { entries: [{ sourceAccountFingerprint: hmac, extra: nested }] }, completions: [{ sourceAccountFingerprint: hmac, profileId: 'p' }] },
      updates: { galacticLibraryProviderScans: { xbox: { sourceAccountFingerprint: hmac, profileId: 'p' } }, unknownKey: nested, googleBooksApiKey: API_KEY },
      removals: ['galacticLibraryInstallSecret'], previous: { galacticLibraryInstallSecret: { present: true, value: secret }, unknownKey: { present: true, value: nested } } },
    galacticLibraryProviderChecks: { format: 1, checks: { xbox: { profileId: 'p', patch: { note: nested } } } },
    galacticLibraryProviderScans: { xbox: { sourceAccountFingerprint: hmac, profileId: 'p', future: nested } },
    galacticLibraryRecoveryReplacement: { format: 1, observations: { format: 2, kind: 'active', completions: [{ sourceAccountFingerprint: hmac }] }, extra: nested },
    [INSTALL_SECRET_META_KEY]: secret, googleBooksApiKey: API_KEY,
  };
  const exported = rawLibraryExport(structuredClone(stored));
  assert.equal(exported.format, RAW_EXPORT_FORMAT); assert.equal(exported.restorable, false); assert.equal(exported.kind, 'recovery-artifact');
  assertNoCanary(exported, { secretHex: secret.secretHex, secretId: secret.secretId, apiKey: API_KEY, hmac, fingerprint: fp, rawAccountId: '2533274800000000' });
  assert(JSON.stringify(exported).includes('Recovery canary 1'), 'harmless user data is kept');
  assert.equal(exported.database.providerProfiles.p.nickname, 'Canary');
  assert.equal(exported.providerScans.xbox.profileId, 'p', 'lease profile association is kept');
});

test('review F1: Restore backup recognizes and refuses a recovery artifact', () => {
  const artifact = rawLibraryExport({});
  assert.throws(() => parseBackup(JSON.parse(JSON.stringify(artifact))), /recovery data.*not a backup/i);
});
