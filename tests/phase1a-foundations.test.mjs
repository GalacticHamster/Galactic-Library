import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultYieldScheduler, finishWorkAsync } from '../src/lib/cooperative-work.js';
import { createBoundedCache, getNormalizationCacheStats, resetNormalizationCaches } from '../src/lib/normalization-cache.js';
import { compact, identityKey, titleIdentity } from '../src/lib/identity.js';
import { presentationTitle } from '../src/lib/title-candidates.js';
import { matchItems } from '../src/lib/matcher.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createValidationCertificates, VALIDATION_CERTIFICATE_KEY } from '../src/lib/validation-certificate.js';
import { registerCommittedSnapshot } from '../src/lib/committed-snapshot.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const freeze = v => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };

function makeArea(initial = {}) {
  const values = structuredClone(initial);
  const ops = { gets: 0, sets: 0, removes: 0, removedKeys: [] };
  return {
    values, ops,
    async get(defaults) {
      ops.gets++;
      const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults);
      return Object.fromEntries(keys.map(k => [k, structuredClone(values[k] ?? (typeof defaults === 'object' && defaults && !Array.isArray(defaults) ? defaults[k] : undefined))]));
    },
    async set(updates) { ops.sets++; Object.assign(values, structuredClone(updates)); },
    async remove(keys) { ops.removes++; for (const k of Array.isArray(keys) ? keys : [keys]) { ops.removedKeys.push(k); delete values[k]; } }
  };
}

function sampleDb() {
  const db = createEmptyDatabase();
  const rows = [
    { provider: 'kindle', providerItemId: 'B000000001', title: 'Shadow Atlas Vol. 1', mediaType: 'book', ownership: 'owned', metadata: { authors: ['Example Author'], isbn: ['9780306406157'] } },
    { provider: 'steam', providerItemId: '42', title: 'F.E.A.R. 2: Project Origin', mediaType: 'game', ownership: 'owned', metadata: {} },
    { provider: 'kobo', providerItemId: 'K1', title: 'Shadow Atlas Vol. 2', mediaType: 'book', ownership: 'unknown', metadata: { authors: ['Example Author'] } }
  ];
  for (const r of rows) { const n = normalizeProviderItem(r); db.providerItems[n.id] = n; }
  return validateDatabase(db);
}

test('F-P1-13 cooperative scheduler yields fairly, preserves cancellation and tracks slice/wait timings', async () => {
  assert.ok(['MessageChannel', 'setTimeout'].includes(defaultYieldScheduler));
  let timerFired = false;
  setTimeout(() => { timerFired = true; }, 10);
  let slices = 0, waits = 0, lastStage = '';
  const result = await finishWorkAsync((function* () {
    yield 'stage_a';
    for (let i = 0; i < 6; i++) {
      const end = performance.now() + 5;
      while (performance.now() < end) {}
      yield i;
    }
    return 42;
  })(), { budgetMs: 4, onStage: s => { lastStage = s; }, onSlice: () => { slices++; }, onWait: () => { waits++; } });
  assert.equal(result, 42);
  assert.equal(lastStage, 'stage_a');
  assert.ok(slices >= 2);
  assert.ok(waits >= 1);
  assert.equal(timerFired, true, 'pending timer must not be starved by cooperative yielding');

  const controller = new AbortController();
  controller.abort(new Error('cancelled-test'));
  await assert.rejects(finishWorkAsync((function* () { yield 1; return 2; })(), { signal: controller.signal }), /cancelled-test/);
});

test('F-P1-05 bounded normalization cache enforces two-generation size limit and returns frozen exact results', () => {
  resetNormalizationCaches();
  const c = createBoundedCache(2);
  c.set('a', 1); c.set('b', 2);
  c.set('c', 3); // rotates {a,b} to prev, {c} to curr
  assert.equal(c.get('a'), 1); // promotes 'a' into curr -> {c,a}
  c.set('d', 4); // rotates {c,a} to prev, drops {a,b}'s unpromoted 'b'
  assert.ok(c.size <= c.maxSize);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a'), 1);
  assert.ok(getNormalizationCacheStats().evictions >= 2);

  resetNormalizationCaches();
  const raw = 'Shadow Atlas™ — Vol. 01 (Digital)';
  assert.equal(compact(raw), compact(raw));
  assert.equal(identityKey(raw), identityKey(raw));
  const id1 = titleIdentity(raw, 'book');
  const id2 = titleIdentity(raw, 'book');
  assert.equal(id1, id2);
  assert.ok(Object.isFrozen(id1));
  assert.equal(presentationTitle(raw, 'book'), globalThis.LibraryMatchingPolicy.presentationTitle(raw, 'book'));
  // Long strings (>512 chars) still normalize cleanly without entering cache.
  const longTitle = 'Long ' + 'Title '.repeat(120);
  assert.equal(compact(longTitle).length, 500);
  assert.ok(getNormalizationCacheStats().hits >= 3);

  // Cold vs warm matchItems parity.
  const db = sampleDb();
  const queries = [
    { title: 'Shadow Atlas Vol. 01', mediaType: 'book' },
    { title: 'FEAR 2: Project Origin', mediaType: 'game' },
    { title: 'Nonexistent Work', mediaType: 'book' }
  ];
  resetNormalizationCaches();
  const cold = matchItems(db.providerItems, queries, db);
  const warm = matchItems(db.providerItems, queries, db);
  assert.deepEqual(warm, cold);
  assert.equal(warm[0].owned, true);
  assert.equal(warm[1].owned, true);
  assert.equal(warm[2].owned, false);
});

test('F-P1-01 service worker persists certificates in dedicated IndexedDB store and survives simulated restarts', async () => {
  const sw = await readFile(join(ROOT, 'src/background/service-worker.js'), 'utf8');
  assert.match(sw, /createPersistentCertificateArea\(globalThis\.indexedDB\)/u);
  assert.doesNotMatch(sw, /certificateArea:chrome\.storage\.session/u);
  assert.match(sw, /notifyKeys\s*=\s*keys\.filter\(key\s*=>\s*key\s*!==\s*VALIDATION_CERTIFICATE_KEY\s*&&\s*key\s*!==\s*INSTALL_SECRET_META_KEY\)/u);

  const seedDb = sampleDb();
  const dbArea = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(seedDb) });
  const certArea = makeArea();
  const w1 = createStorageWriter(dbArea, Promise.resolve(), { cacheQuerySnapshots: true, certificateArea: certArea });
  const s1 = [];
  await w1.getQueryDatabase({ beginSpan: n => { s1.push(n); return () => {}; } });
  assert.ok(s1.includes('certificate_miss') && s1.includes('snapshot_validation'));
  await new Promise(r => setTimeout(r, 20));
  assert.ok(certArea.values[VALIDATION_CERTIFICATE_KEY], 'certificate must persist in certArea');

  // Simulated worker/browser restart: brand new writer instance, same persistent storage.
  const w2 = createStorageWriter(dbArea, Promise.resolve(), { cacheQuerySnapshots: true, certificateArea: certArea });
  const s2 = [];
  await w2.getQueryDatabase({ beginSpan: n => { s2.push(n); return () => {}; } });
  assert.ok(s2.includes('certificate_hit'));
  assert.ok(!s2.includes('snapshot_validation'));

  // Restoring identical historical data clears old certificate before writing and re-certifies.
  const prior = structuredClone(certArea.values[VALIDATION_CERTIFICATE_KEY]);
  const removedBefore = certArea.ops.removedKeys.filter(k => k === VALIDATION_CERTIFICATE_KEY).length;
  await w2.restoreDatabase(structuredClone(seedDb));
  assert.ok(certArea.ops.removedKeys.filter(k => k === VALIDATION_CERTIFICATE_KEY).length > removedBefore, 'restore must clear prior certificate');
  await new Promise(r => setTimeout(r, 20));
  assert.deepEqual(certArea.values[VALIDATION_CERTIFICATE_KEY], prior);

  // Extension upgrade changing validationVersion invalidates persisted cert.
  certArea.values[VALIDATION_CERTIFICATE_KEY] = { ...prior, validationVersion: 'older-algorithm-v0' };
  const w3 = createStorageWriter(dbArea, Promise.resolve(), { cacheQuerySnapshots: true, certificateArea: certArea });
  const s3 = [];
  await w3.getQueryDatabase({ beginSpan: n => { s3.push(n); return () => {}; } });
  assert.ok(s3.includes('certificate_invalid') && s3.includes('snapshot_validation'));

  // clearDatabase removes persisted certificate.
  await w3.clearDatabase();
  assert.equal(certArea.values[VALIDATION_CERTIFICATE_KEY], undefined);
  assert.equal(dbArea.values[DATABASE_STORAGE_KEY], undefined);
});

test('F-P1-07 local aggregate counters expose counts only without titles, IDs, or personal data', async () => {
  const seedDb = sampleDb();
  const persistent = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(seedDb) });
  const writer = createStorageWriter(persistent, Promise.resolve(), { cacheQuerySnapshots: true, certificateArea: persistent });
  assert.deepEqual(writer.getLocalAggregateCounters(), { snapshotLoaded: false });
  await writer.getQueryDatabase();
  const counters = writer.getLocalAggregateCounters();
  assert.equal(counters.snapshotLoaded, true);
  assert.equal(counters.providerItems, 3);
  assert.deepEqual(counters.byProvider, { kindle: 1, steam: 1, kobo: 1 });
  assert.ok(Number.isSafeInteger(counters.estimatedBytes) && counters.estimatedBytes > 0);
  const serialized = JSON.stringify(counters);
  assert.doesNotMatch(serialized, /Shadow Atlas|F\.E\.A\.R|Example Author|9780306406157/u);

  // Direct certificate issuer also refuses unregistered snapshots.
  const area = makeArea();
  const certs = createValidationCertificates(area);
  await certs.issue(freeze(sampleDb()));
  assert.equal(area.values[VALIDATION_CERTIFICATE_KEY], undefined);
  await certs.issue(registerCommittedSnapshot(freeze(sampleDb())));
  assert.ok(area.values[VALIDATION_CERTIFICATE_KEY]);
});
