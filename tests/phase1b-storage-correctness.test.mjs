import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import '../shared/purchase-snapshot.js';
import '../shared/purchase-sync.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { createValidationCertificates, createPersistentCertificateArea, VALIDATION_CERTIFICATE_KEY } from '../src/lib/validation-certificate.js';
import { registerCommittedSnapshot } from '../src/lib/committed-snapshot.js';
import { equalDatabaseData } from '../src/lib/data-equality.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { PROVIDER_CHECKS_KEY, providerCheckDigest, providerCheckPatch } from '../src/lib/provider-scan-checks.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const freeze = v => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };

function makeArea(initial = {}, { onGet = null, onSet = null, onRemove = null } = {}) {
  const values = structuredClone(initial);
  const ops = { gets: 0, sets: 0, removes: 0, log: [] };
  return {
    values, ops,
    async get(defaults) {
      ops.gets++;
      const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults);
      ops.log.push({ op: 'get', keys });
      const snapshot = Object.fromEntries(keys.map(k => [k, structuredClone(values[k] ?? (typeof defaults === 'object' && defaults && !Array.isArray(defaults) ? defaults[k] : undefined))]));
      if (onGet) await onGet(keys, values);
      return snapshot;
    },
    async set(updates) {
      ops.sets++;
      ops.log.push({ op: 'set', keys: Object.keys(updates) });
      if (onSet) await onSet(updates, values);
      Object.assign(values, structuredClone(updates));
    },
    async remove(keys) {
      ops.removes++;
      const list = Array.isArray(keys) ? keys : [keys];
      ops.log.push({ op: 'remove', keys: list });
      if (onRemove) await onRemove(list, values);
      for (const k of list) delete values[k];
    }
  };
}

function makeTiming() {
  const spans = [];
  return {
    spans,
    begin(name) { spans.push(name); return () => {}; }
  };
}

function seedDatabase() {
  const db = createEmptyDatabase();
  const rows = [
    { provider: 'humble', providerItemId: 'hb-1', title: 'Shadow Atlas Vol. 1', mediaType: 'book', ownership: 'owned', metadata: { authors: ['Example Author'] } },
    { provider: 'kobo', providerItemId: 'kb-1', title: 'Northern Signal', mediaType: 'book', ownership: 'unknown', metadata: { authors: ['Example Author'] } },
    { provider: 'steam', providerItemId: '42', title: 'Iron Horizon', mediaType: 'game', ownership: 'owned', metadata: {} },
    { provider: 'fanatical', providerItemId: 'fn-1', title: 'Astral Citadel', mediaType: 'game', ownership: 'owned', metadata: {} }
  ];
  for (const r of rows) {
    const n = normalizeProviderItem(r);
    db.providerItems[n.id] = n;
  }
  return validateDatabase(db);
}

test('F-P1-04 negative control reproduces uncoordinated galacticPurchaseSync resurrection, and unified runExclusive prevents it', async () => {
  const sw = await readFile(join(ROOT, 'src/background/service-worker.js'), 'utf8');
  assert.match(sw, /serialize:\s*work\s*=>\s*storageWriter\.runExclusive\(work\)/u);

  async function runRestoreRace(coordinated) {
    const db = seedDatabase();
    const humbleProfileId = db.providers.humble.activeProfileId;
    const fanProfileId = db.providers.fanatical.activeProfileId;
    const initialSync = {
      humble: { id: crypto.randomUUID(), peerId: 'a'.repeat(32), localId: humbleProfileId, remoteId: crypto.randomUUID(), confirmed: true, remoteConfirmed: true, pending: false, status: 'synced', epoch: 1 },
      fanatical: { id: crypto.randomUUID(), peerId: 'b'.repeat(32), localId: fanProfileId, remoteId: crypto.randomUUID(), confirmed: true, remoteConfirmed: true, pending: false, status: 'synced', epoch: 1 }
    };
    let releaseGet;
    const getPaused = new Promise(resolve => { releaseGet = resolve; });
    let markReadStarted;
    const readStarted = new Promise(resolve => { markReadStarted = resolve; });
    let blockedOnce = false;

    const area = makeArea({
      [DATABASE_STORAGE_KEY]: structuredClone(db),
      galacticPurchaseSync: structuredClone(initialSync),
      galacticPurchaseSharing: { version: 1, humble: true, fanatical: true }
    }, {
      async onGet(keys) {
        if (!blockedOnce && keys.length === 1 && keys[0] === 'galacticPurchaseSync') {
          blockedOnce = true;
          markReadStarted();
          await getPaused;
        }
      }
    });

    const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
    const coordinator = globalThis.GalacticPurchaseSync.createCoordinator({
      runtime: { id: 'c'.repeat(32) },
      area,
      alarms: { create: async () => {}, clear: async () => {} },
      service: { request: async () => ({}), resolvePeer: async () => 'a'.repeat(32), authorize: async () => true, local: async () => ({}) },
      role: 'gl',
      catalog: async () => [],
      serialize: coordinated ? work => writer.runExclusive(work) : null
    });

    // Start coordinator.mark('humble') — it reads galacticPurchaseSync and pauses before writing.
    const markPromise = coordinator.mark('humble');
    await readStarted;
    // Concurrently run restoreDatabase with a different Humble profile ID (retiring old relationship).
    const backup = seedDatabase();
    const restorePromise = writer.restoreDatabase(backup);
    // Let the paused read complete after restoreDatabase has been queued (or already completed when uncoordinated).
    await new Promise(r => setTimeout(r, 15));
    releaseGet();
    await Promise.all([markPromise, restorePromise]);
    coordinator.dispose();
    return { area, initialSync };
  }

  // 1. Negative control: WITHOUT coordination, mark('humble') resurrects the pre-restore confirmed mapping!
  const uncoordinated = await runRestoreRace(false);
  assert.equal(uncoordinated.area.values.galacticPurchaseSync?.humble?.confirmed, true,
    'negative control must reproduce the pre-restore resurrection race without unified coordination');

  // 2. Coordinated fix: WITH storageWriter.runExclusive, restoreDatabase runs strictly after mark('humble')
  // and cleanly retires the old relationship without resurrection.
  const coordinated = await runRestoreRace(true);
  assert.equal(coordinated.area.values.galacticPurchaseSync?.humble, undefined,
    'unified coordination must prevent mark() from resurrecting retired pre-restore sync state');
});

test('F-P1-04 unified coordination serializes clearDatabase and syncSetSharing against galacticPurchaseSync without blocking read-only queries', async () => {
  const db = seedDatabase();
  const humbleProfileId = db.providers.humble.activeProfileId;
  const area = makeArea({
    [DATABASE_STORAGE_KEY]: structuredClone(db),
    galacticPurchaseSync: {
      humble: { id: crypto.randomUUID(), peerId: 'a'.repeat(32), localId: humbleProfileId, remoteId: crypto.randomUUID(), confirmed: true, remoteConfirmed: true, pending: false, status: 'synced', epoch: 1 }
    },
    galacticPurchaseSharing: { version: 1, humble: true, fanatical: true }
  });
  const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
  // Prime read-only snapshot.
  const snap = await writer.getQueryDatabase();
  assert.equal(Object.keys(snap.providerItems).length, 4);

  const coordinator = globalThis.GalacticPurchaseSync.createCoordinator({
    runtime: { id: 'c'.repeat(32) },
    area,
    alarms: { create: async () => {}, clear: async () => {} },
    service: { request: async () => ({}), resolvePeer: async () => 'a'.repeat(32), authorize: async () => true, local: async () => ({}) },
    role: 'gl',
    catalog: async () => [],
    serialize: work => writer.runExclusive(work)
  });

  // Hold the exclusive queue briefly and confirm read-only getQueryDatabase returns immediately without waiting.
  let releaseHold;
  const hold = writer.runExclusive(() => new Promise(resolve => { releaseHold = resolve; }));
  const readStart = performance.now();
  const fastSnap = await writer.getQueryDatabase();
  assert.equal(fastSnap, snap);
  assert.ok(performance.now() - readStart < 50, 'read-only query must not block behind writer queue');
  releaseHold();
  await hold;

  // Concurrent mark + clearDatabase must leave galacticPurchaseSync cleared (no resurrection).
  await Promise.all([
    coordinator.mark('humble'),
    writer.clearDatabase()
  ]);
  assert.equal(area.values.galacticPurchaseSync, undefined);
  assert.equal(area.values[DATABASE_STORAGE_KEY], undefined);

  // syncSetSharing serializes cleanly through runExclusive as well.
  await coordinator.local({ action: 'syncSetSharing', provider: 'humble', enabled: false });
  assert.equal(area.values.galacticPurchaseSharing.humble, false);
  coordinator.dispose();
});

test('F-P1-02 differential validation: certified-base mutations match full-validation oracle identically and eliminate redundant passes', async () => {
  const initial = seedDatabase();
  const koboProfileId = initial.providers.kobo.activeProfileId;
  const bookItem = Object.values(initial.providerItems).find(i => i.provider === 'humble');
  const koboItem = Object.values(initial.providerItems).find(i => i.provider === 'kobo');

  const optArea = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(initial) });
  const optCerts = makeArea();
  const optWriter = createStorageWriter(optArea, Promise.resolve(), { cacheQuerySnapshots: true, certificateArea: optCerts });

  const refArea = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(initial) });
  const refWriter = createStorageWriter(refArea, Promise.resolve(), { cacheQuerySnapshots: false });

  // Prime warm snapshot in optWriter.
  await optWriter.getQueryDatabase();
  await new Promise(r => setTimeout(r, 20));

  async function runBoth(op, args, { expectReadVal = 0, expectPersistVal = 0 } = {}) {
    const timing = makeTiming();
    const [optRes, refRes] = await Promise.all([
      optWriter.execute(op, structuredClone(args), timing),
      refWriter.execute(op, structuredClone(args))
    ]);
    const readVals = timing.spans.filter(s => s === 'read_validation').length;
    const persistVals = timing.spans.filter(s => s === 'persist_validation').length;
    assert.equal(readVals, expectReadVal, `${op}: expected ${expectReadVal} read_validation, got ${readVals} (${timing.spans.join(',')})`);
    assert.equal(persistVals, expectPersistVal, `${op}: expected ${expectPersistVal} persist_validation, got ${persistVals} (${timing.spans.join(',')})`);
    // Stored databases must be structurally identical (ignoring fresh UUIDs/timestamps in readingStates/orders).
    const savedOpt = optArea.values[DATABASE_STORAGE_KEY];
    const savedRef = refArea.values[DATABASE_STORAGE_KEY];
    assert.ok(equalDatabaseData(savedOpt, validateDatabase(savedOpt)), `${op}: optimized DB must equal full validateDatabase(savedOpt)`);
    assert.deepEqual(savedOpt.ownershipPolicy, savedRef.ownershipPolicy);
    if (op !== 'mergeProviderItems' && op !== 'restoreDatabase') {
      assert.deepEqual(savedOpt.providerProfiles, savedRef.providerProfiles);
      assert.deepEqual(savedOpt.canonicalItems, savedRef.canonicalItems);
    } else {
      assert.equal(Object.keys(savedOpt.providerProfiles).length, Object.keys(savedRef.providerProfiles).length);
      assert.equal(Object.keys(savedOpt.canonicalItems).length, Object.keys(savedRef.canonicalItems).length);
    }
    assert.equal(Object.keys(savedOpt.providerItems).length, Object.keys(savedRef.providerItems).length);
    return { optRes, refRes, timing };
  }

  // Non-catalog delta-validated mutations: 0 read_validation, 0 persist_validation!
  await runBoth('saveOwnershipPolicy', [{ allOwned: true }], { expectReadVal: 0, expectPersistVal: 0 });
  await runBoth('saveKoboOwnershipAssumption', [koboProfileId, true], { expectReadVal: 0, expectPersistVal: 0 });
  await runBoth('saveContentReview', [bookItem.id, { entries: [{ series: 'Shadow Atlas', unitType: 'issue', number: '1', scope: 'full' }], statement: 'Verified', source: 'user-review' }], { expectReadVal: 0, expectPersistVal: 0 });
  await runBoth('removeContentReview', [bookItem.id], { expectReadVal: 0, expectPersistVal: 0 });
  await runBoth('saveReadingState', [koboItem.recordRef, { status: 'reading', progress: 40, downloaded: true, access: 'accessible' }, null], { expectReadVal: 0, expectPersistVal: 0 });
  const optRev = optArea.values[DATABASE_STORAGE_KEY].readingStates[koboItem.recordRef].revisionRef;
  const refRev = refArea.values[DATABASE_STORAGE_KEY].readingStates[koboItem.recordRef].revisionRef;
  const rmTiming = makeTiming();
  await optWriter.execute('removeReadingState', [koboItem.recordRef, optRev], rmTiming);
  await refWriter.execute('removeReadingState', [koboItem.recordRef, refRev]);
  assert.equal(rmTiming.spans.filter(s => s === 'read_validation' || s === 'persist_validation').length, 0);

  // Catalog mutation: 0 read_validation, 1 persist_validation (down from 2 -> 1)!
  await runBoth('mergeProviderItems', ['steam', [{ provider: 'steam', providerItemId: '99', title: 'Emerald Frontier', mediaType: 'game', ownership: 'owned', metadata: {} }], { profileLabel: 'Default' }], { expectReadVal: 0, expectPersistVal: 1 });

  // restoreDatabase: validates incoming backup once inside restoreDatabase, 0 redundant persist_validation!
  const restoreBackup = structuredClone(initial);
  restoreBackup.providers.steam.syncHealth = { attemptRef: crypto.randomUUID(), status: 'running', mode: 'full', startedAt: new Date().toISOString(), retryable: false, failedRequestCount: 0 };
  restoreBackup.providerProfiles[restoreBackup.providers.steam.activeProfileId].state.syncHealth = { ...restoreBackup.providers.steam.syncHealth };
  await runBoth('restoreDatabase', [restoreBackup], { expectReadVal: 0, expectPersistVal: 0 });
  assert.equal(optArea.values[DATABASE_STORAGE_KEY].providers.steam.syncHealth.status, 'cancelled');

  // Negative control 1: external modification invalidating snapshot & cert forces read_validation!
  optArea.values[DATABASE_STORAGE_KEY].ownershipPolicy.allOwned = true;
  const extTiming = makeTiming();
  await optWriter.execute('saveOwnershipPolicy', [{ allOwned: false }], extTiming);
  assert.equal(extTiming.spans.filter(s => s === 'read_validation').length, 1, 'external storage change must force full read_validation');

  // Negative control 2: pending applicable PROVIDER_CHECKS_KEY receipt forces full persist_validation!
  const steamReady = structuredClone(optArea.values[DATABASE_STORAGE_KEY]);
  const steamPid = steamReady.providers.steam.activeProfileId;
  steamReady.providers.steam.connected = true;
  steamReady.providers.steam.fullSyncAt = new Date().toISOString();
  steamReady.providerProfiles[steamPid].state.connected = true;
  steamReady.providerProfiles[steamPid].state.fullSyncAt = steamReady.providers.steam.fullSyncAt;
  await optWriter.restoreDatabase(steamReady);
  const currentDb = optArea.values[DATABASE_STORAGE_KEY];
  const digest = await providerCheckDigest(currentDb);
  optArea.values[PROVIDER_CHECKS_KEY] = {
    format: 1,
    baseDigest: digest,
    checks: { steam: { profileId: currentDb.providers.steam.activeProfileId, patch: providerCheckPatch('steam', { syncHealth: { attemptRef: crypto.randomUUID(), status: 'cancelled', mode: 'incremental', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), retryable: true, failedRequestCount: 0 } }) } }
  };
  const receiptTiming = makeTiming();
  await optWriter.execute('saveOwnershipPolicy', [{ allOwned: true }], receiptTiming);
  assert.equal(receiptTiming.spans.filter(s => s === 'persist_validation').length, 1, 'folding pending provider check receipts must run full persist_validation');
});

test('Phase 1A/1B certificate audit: clearDatabase clears before remove without re-issuing, and IDB area recovers from blocked/closed connections', async () => {
  const db = seedDatabase();
  const order = [];
  const dbArea = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(db) }, {
    async onRemove(keys) { if (keys.includes(DATABASE_STORAGE_KEY)) order.push('db-remove'); }
  });
  const certArea = makeArea({}, {
    async onSet(updates) { if (updates[VALIDATION_CERTIFICATE_KEY]) order.push('cert-set'); },
    async onRemove(keys) { if (keys.includes(VALIDATION_CERTIFICATE_KEY)) order.push('cert-remove'); }
  });
  const writer = createStorageWriter(dbArea, Promise.resolve(), { cacheQuerySnapshots: true, certificateArea: certArea });
  await writer.getQueryDatabase();
  await new Promise(r => setTimeout(r, 20));
  assert.ok(certArea.values[VALIDATION_CERTIFICATE_KEY]);
  order.length = 0;

  await writer.clearDatabase();
  await new Promise(r => setTimeout(r, 20));
  assert.equal(certArea.values[VALIDATION_CERTIFICATE_KEY], undefined, 'clearDatabase must not issue a certificate for removed DB');
  const certRemoveIdx = order.indexOf('cert-remove');
  const dbRemoveIdx = order.indexOf('db-remove');
  assert.ok(certRemoveIdx >= 0 && dbRemoveIdx > certRemoveIdx, `cert-remove must precede db-remove: ${order.join(' -> ')}`);
  assert.equal(order.includes('cert-set'), false, `clearDatabase must never issue a new cert: ${order.join(' -> ')}`);

  // Failed database write preserves old authoritative DB and rejects cleanly.
  const failArea = makeArea({ [DATABASE_STORAGE_KEY]: structuredClone(db) }, {
    async onSet(updates) { if (updates[DATABASE_STORAGE_KEY]) throw new Error('QuotaExceededError'); }
  });
  const failCerts = makeArea();
  const failWriter = createStorageWriter(failArea, Promise.resolve(), { cacheQuerySnapshots: true, certificateArea: failCerts });
  await failWriter.getQueryDatabase();
  await new Promise(r => setTimeout(r, 20));
  await assert.rejects(failWriter.saveOwnershipPolicy({ allOwned: true }), /QuotaExceededError/);
  assert.equal(failArea.values[DATABASE_STORAGE_KEY].ownershipPolicy.allOwned, false);

  // createPersistentCertificateArea recovers after transient onblocked and database.onclose.
  let openCalls = 0;
  const fakeStore = new Map();
  const fakeIndexedDB = {
    open() {
      openCalls++;
      const req = {};
      queueMicrotask(() => {
        if (openCalls === 1) { req.onblocked?.(); return; }
        const fakeDb = {
          onversionchange: null,
          onclose: null,
          close() {},
          transaction(_store, _mode) {
            const tx = { oncomplete: null, onabort: null, onerror: null, abort() {} };
            tx.objectStore = () => ({
              get(k) { const r = { result: fakeStore.get(k) }; queueMicrotask(() => { r.onsuccess?.(); tx.oncomplete?.(); }); return r; },
              put(v, k) { fakeStore.set(k, v); queueMicrotask(() => tx.oncomplete?.()); },
              delete(k) { fakeStore.delete(k); queueMicrotask(() => tx.oncomplete?.()); }
            });
            return tx;
          }
        };
        req.result = fakeDb;
        req.onsuccess?.();
        if (openCalls === 2) queueMicrotask(() => fakeDb.onclose?.());
      });
      return req;
    }
  };
  const persistent = createPersistentCertificateArea(fakeIndexedDB);
  await assert.rejects(persistent.get(VALIDATION_CERTIFICATE_KEY), /blocked/);
  // Second open succeeds and then fires onclose; third call must reopen cleanly instead of wedging!
  await persistent.set({ [VALIDATION_CERTIFICATE_KEY]: { ok: 1 } });
  await new Promise(r => setTimeout(r, 5));
  const readBack = await persistent.get(VALIDATION_CERTIFICATE_KEY);
  assert.deepEqual(readBack[VALIDATION_CERTIFICATE_KEY], { ok: 1 });
  assert.equal(openCalls, 3, 'createPersistentCertificateArea must reopen after onblocked and onclose');
});
