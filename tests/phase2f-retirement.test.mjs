// SPDX-License-Identifier: GPL-3.0-or-later
// Phase 2F (F-P2-03): completeness verdicts, two-miss retirement and shrink hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { completeProviderSnapshot, completedScope } from '../src/lib/provider-snapshot.js';
import { commitCompleteness, healthCompleteness, planRetirement, validateMissingCandidates, SHRINK_HOLD_MIN_RECORDS } from '../src/lib/retirement-policy.js';
import { validateDatabase } from '../src/lib/models.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';

function writerFor() {
  const values = {};
  let failNext = false;
  const area = {
    get: async defaults => structuredClone({ ...defaults, ...values }),
    set: async patch => { if (failNext && patch.galacticLibraryDatabase) { failNext = false; throw Error('Synthetic quota failure'); } Object.assign(values, structuredClone(patch)); },
    remove: async keys => { for (const key of [keys].flat()) delete values[key]; },
  };
  return { writer: createStorageWriter(area, Promise.resolve()), values, failOnce: () => { failNext = true; } };
}
const game = n => ({ providerItemId: String(n), title: 'Synthetic game ' + n, mediaType: 'game', ownership: 'owned' });
const games = (...ns) => ns.map(game);
const snap = items => completeProviderSnapshot('gog', items, [completedScope('games', items.length, items.length, 'reported-count')]);
const full = (writer, items, details = {}) => writer.replaceProviderItems('gog', items, { profileLabel: 'Personal', fullSyncAt: '2026-12-01', ...details }, snap(items));
const ids = db => Object.values(db.providerItems).filter(i => i.provider === 'gog').map(i => i.providerItemId).sort();

test('Phase 2F: shared completeness verdicts and reason codes', () => {
  assert.deepEqual(commitCompleteness('gog', { full: true }), { verdict: 'complete', reason: 'complete' });
  assert.deepEqual(commitCompleteness('gog', { full: false }), { verdict: 'partial', reason: 'incremental-not-exhaustive' });
  assert.deepEqual(commitCompleteness('gog', { full: true, diagnostics: { failedRequestCount: 1 } }), { verdict: 'partial', reason: 'failed-requests' });
  assert.deepEqual(commitCompleteness('gog', { full: true, diagnostics: { incomplete: true } }), { verdict: 'partial', reason: 'reported-incomplete' });
  assert.deepEqual(commitCompleteness('gog', { full: true, diagnostics: { coverageLimit: 'page-cap-reached' } }), { verdict: 'partial', reason: 'coverage-limited' });
  assert.deepEqual(commitCompleteness('fanatical', { full: true, diagnostics: { coverageLimit: 'array-only-index-without-total' } }), { verdict: 'complete', reason: 'complete' }, 'Informational index shape is not a coverage gap');
  assert.equal(healthCompleteness({ status: 'failed', failureCode: 'authentication', mode: 'full' }).verdict, 'failed');
  assert.equal(healthCompleteness({ status: 'cancelled', mode: 'full' }).verdict, 'aborted');
  assert.equal(healthCompleteness({ status: 'succeeded', mode: 'incremental' }).reason, 'incremental-not-exhaustive');
  assert.equal(healthCompleteness({ status: 'partial', mode: 'full', coverageLimit: 'shrink-hold' }).reason, 'shrink-hold');
  assert.throws(() => validateMissingCandidates({ 'not-a-ref': { since: '2026-01-01', attemptRef: crypto.randomUUID() } }), /missing record reference/);
});

test('Phase 2F: planRetirement requires two distinct eligible misses and holds large shrinks', () => {
  const active = Array.from({ length: 20 }, (_, n) => ({ id: 'gog:' + n, recordRef: crypto.randomUUID() }));
  const observed = new Set(active.slice(1).map(i => i.id));
  const a1 = crypto.randomUUID(), a2 = crypto.randomUUID();
  const first = planRetirement({ active, observed, eligible: true, attemptRef: a1, now: '2026-12-01T00:00:00.000Z' });
  assert.equal(first.retire.length, 0); assert.equal(first.keep.length, 1); assert(first.candidates[active[0].recordRef]);
  const replay = planRetirement({ active, observed, prior: first.candidates, eligible: true, attemptRef: a1, now: '2026-12-02T00:00:00.000Z' });
  assert.equal(replay.retire.length, 0, 'The same attempt never counts twice');
  const second = planRetirement({ active, observed, prior: first.candidates, eligible: true, attemptRef: a2, now: '2026-12-02T00:00:00.000Z' });
  assert.equal(second.retire.length, 1); assert.equal(second.retire[0].since, '2026-12-01T00:00:00.000Z');
  const partial = planRetirement({ active, observed, prior: first.candidates, eligible: false, attemptRef: a2, now: '2026-12-02T00:00:00.000Z' });
  assert.equal(partial.retire.length, 0, 'An ineligible scan never retires'); assert(partial.candidates[active[0].recordRef], 'and does not erase earlier evidence');
  const shrink = planRetirement({ active, observed: new Set(active.slice(SHRINK_HOLD_MIN_RECORDS).map(i => i.id)), eligible: true, attemptRef: a2, now: '2026-12-02T00:00:00.000Z' });
  assert.equal(shrink.held, true); assert.equal(shrink.retire.length, 0); assert.deepEqual(shrink.candidates, {});
  const small = planRetirement({ active: active.slice(0, 4), observed: new Set(), eligible: true, attemptRef: a2, now: '2026-12-02T00:00:00.000Z' });
  assert.equal(small.held, false, 'Fewer than five records is never a shrink hold'); assert.equal(Object.keys(small.candidates).length, 4);
});

test('Phase 2F: writer retires after two complete misses, clears marks on reappearance and keeps marks through backup', async () => {
  const { writer, values, failOnce } = writerFor();
  let db = await full(writer, games(1, 2, 3, 4, 5, 6));
  db = await full(writer, games(1, 2, 3, 4, 5));
  assert.deepEqual(ids(db), ['1', '2', '3', '4', '5', '6']);
  const ref6 = Object.values(db.providerItems).find(i => i.providerItemId === '6').recordRef;
  assert(db.providers.gog.missingCandidates[ref6]); assert.equal(db.providers.gog.syncHealth.status, 'succeeded');
  // Backup/restore preserves the pending evidence.
  await writer.restoreDatabase(parseBackup(createBackup(db)));
  assert((await writer.getDatabase()).providers.gog.missingCandidates[ref6]);
  // Quick update that observes the record again clears its mark.
  db = await writer.mergeProviderItems('gog', games(6), { profileLabel: 'Personal', quickSyncAt: '2026-12-02' });
  assert.equal(db.providers.gog.missingCandidates, undefined);
  db = await full(writer, games(1, 2, 3, 4, 5));
  assert.deepEqual(ids(db), ['1', '2', '3', '4', '5', '6'], 'Reappearance restarts the count');
  // Partial Full (failed requests) does not count.
  db = await full(writer, games(1, 2, 3, 4, 5), { scanDiagnostics: { failedRequestCount: 1 } });
  assert.deepEqual(ids(db), ['1', '2', '3', '4', '5', '6']);
  // Failed save leaves everything unchanged.
  const before = structuredClone(values.galacticLibraryDatabase); failOnce();
  await assert.rejects(full(writer, games(1, 2, 3, 4, 5)), /quota/);
  assert.deepEqual(values.galacticLibraryDatabase, before);
  db = await full(writer, games(1, 2, 3, 4, 5));
  assert.deepEqual(ids(db), ['1', '2', '3', '4', '5']);
  assert.equal(db.providerHistory[ref6].reason, 'missing-from-complete-scan');
  assert.equal(db.providers.gog.syncHealth.differences.missing, 1);
  assert.equal(db.providers.gog.missingCandidates, undefined);
  validateDatabase(db);
});

test('Phase 2F: a sudden large shrink is held and reported without retiring or counting misses', async () => {
  const { writer } = writerFor();
  await full(writer, games(...Array.from({ length: 20 }, (_, n) => n + 1)));
  for (let pass = 0; pass < 3; pass++) {
    const db = await full(writer, games(1, 2, 3));
    assert.equal(ids(db).length, 20); assert.equal(Object.keys(db.providerHistory).length, 0);
    assert.equal(db.providers.gog.syncHealth.status, 'partial'); assert.equal(db.providers.gog.syncHealth.coverageLimit, 'shrink-hold');
    assert.equal(db.providers.gog.missingCandidates, undefined);
  }
  // A normal-sized removal still follows the two-miss rule.
  await full(writer, games(...Array.from({ length: 19 }, (_, n) => n + 1)));
  const db = await full(writer, games(...Array.from({ length: 19 }, (_, n) => n + 1)));
  assert.equal(ids(db).length, 19); assert.equal(db.providers.gog.syncHealth.status, 'succeeded');
});

test('Phase 2F: quick updates and other accounts are never absence evidence', async () => {
  const { writer } = writerFor();
  await full(writer, games(1, 2));
  await writer.replaceProviderItems('gog', games(9), { profileLabel: 'Other', fullSyncAt: '2026-12-01' }, snap(games(9)));
  for (let n = 0; n < 3; n++) await writer.mergeProviderItems('gog', games(1), { profileLabel: 'Personal', quickSyncAt: '2026-12-02' });
  const db = await writer.getDatabase();
  assert.deepEqual(ids(db), ['1', '2', '9']);
  for (const profile of Object.values(db.providerProfiles)) assert.equal(profile.state.missingCandidates, undefined);
});

test('Phase 2F (F-P2-07): changed or malformed provider responses cannot trigger destructive commits', async () => {
  const { providerContext } = await import('./provider-snapshots.js');
  const page = products => ({ ok: true, status: 200, json: async () => products });
  const acquire = async payload => { const c = providerContext('gog', async () => page(payload), { setTimeout: cb => { cb(); return 0; } }); try { return await c.GalacticGog.fetchGogGames(() => {}); } catch (error) { return { error }; } };
  // Unknown response structure: the parser refuses before any save.
  const renamed = await acquire({ items: [{ id: 1, title: 'Synthetic game 1' }], pages: 1 });
  assert.match(String(renamed.error?.message), /structure/);
  // Rows whose identity fields changed are rejected individually and mark the scan incomplete.
  const drifted = await acquire({ products: [{ productId: 1, name: 'Synthetic game 1' }, { id: 2, title: 'Synthetic game 2' }], totalPages: 1, totalProducts: 2 });
  assert.equal(drifted.incomplete, true); assert.equal(drifted.snapshot.complete, false);
  // A response that still validates but silently drops most rows is held, never retired.
  const { writer } = writerFor();
  await full(writer, games(...Array.from({ length: 10 }, (_, n) => n + 1)));
  const db = await full(writer, games(1, 2));
  assert.equal(ids(db).length, 10); assert.equal(Object.keys(db.providerHistory).length, 0);
  assert.equal(db.providers.gog.syncHealth.coverageLimit, 'shrink-hold');
});
