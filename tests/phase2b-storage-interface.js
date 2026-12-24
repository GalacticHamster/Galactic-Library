// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
import assert from 'node:assert/strict';
import {
  LOGICAL_STORES,
  USER_DATA_KINDS,
  STORAGE_ERROR_CODES,
  STORAGE_OPERATION_MATRIX,
  StorageInterfaceError,
  validateStorageAdapter,
  createMonolithStoreAdapter,
} from '../src/lib/storage-interface.js';
import { STORAGE_OPERATIONS } from '../src/lib/storage-protocol.js';
import { createEmptyDatabase, normalizeProviderItem } from '../src/lib/models.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { BACKUP_RESTORE_CHUNK_BYTES } from '../src/lib/storage.js';
import { createMemoryStorageArea, makeSeed, runAdapterContractSuite, validReadingState } from './storage-contract.js';

/**
 * Independent record-oriented in-memory adapter simulating Phase 3's
 * per-store IndexedDB object stores (no monolith JSON blob).
 */
function createMemoryRecordAdapter(seed = {}) {
  const stores = Object.fromEntries(LOGICAL_STORES.map(name => [name, new Map()]));
  const staged = new Map();
  let epoch = 0;
  let tail = Promise.resolve();
  for (const [k, v] of Object.entries(seed.accounts ?? {})) stores.accounts.set(k, structuredClone(v));
  for (const [k, v] of Object.entries(seed.providerItems ?? {})) stores.providerItems.set(v.recordRef, structuredClone(v));
  const clone = v => (v === undefined ? null : structuredClone(v));
  const digest = () => `mem-${epoch}`;
  const runExclusive = work => {
    const p = tail.then(work);
    tail = p.catch(() => {});
    return p;
  };
  const keyFor = (store, value) => {
    if (store === 'accounts') return value.profileId;
    if (store === 'providerItems') return value.recordRef;
    if (store === 'userData') return `${value.kind}:${value.ref}`;
    if (store === 'canonical') return value.id;
    if (store === 'history') return value.key ?? value.item?.recordRef;
    throw new StorageInterfaceError('storage-validation', `Unsupported store: ${store}`);
  };
  const readKey = (store, key) => {
    if (store === 'userData' && typeof key === 'object') return `${key.kind}:${key.ref}`;
    return key;
  };
  const paginate = (rows, cursor, limit, keyOf) => {
    const sorted = [...rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
    const start = cursor ? sorted.findIndex(r => keyOf(r) > cursor) : 0;
    if (start < 0) return { items: [], nextCursor: null };
    const slice = sorted.slice(start, start + Math.max(1, limit));
    return { items: slice.map(clone), nextCursor: start + limit < sorted.length ? keyOf(slice.at(-1)) : null };
  };
  const adapter = Object.freeze({
    backend: 'memory-records-v1',
    async getRevision() { return { epoch, digest: digest(), schemaVersion: 13 }; },
    async getMeta(key) { return clone(stores.meta.get(key) ?? null); },
    async getAccount(id) { return clone(stores.accounts.get(id) ?? null); },
    async listAccounts(provider) { return [...stores.accounts.values()].filter(a => !provider || a.provider === provider).map(clone); },
    async getItem(ref) { return clone(stores.providerItems.get(ref) ?? null); },
    async getItemByProviderKey(provider, accountId, pid) {
      return clone([...stores.providerItems.values()].find(i => i.provider === provider && i.profileId === accountId && i.providerItemId === pid) ?? null);
    },
    async queryItems(filter = {}, cursor = null, limit = 100) {
      const rows = [...stores.providerItems.values()].filter(i => (!filter.provider || i.provider === filter.provider) && (!filter.accountId || i.profileId === filter.accountId) && (!filter.mediaType || i.mediaType === filter.mediaType) && (!filter.ownership || i.ownership === filter.ownership));
      return paginate(rows, cursor, limit, i => i.recordRef);
    },
    async queryByIdentifier(mediaType, ns, val) {
      return [...stores.providerItems.values()].filter(i => (!mediaType || i.mediaType === mediaType) && (ns === 'isbn' ? [i.metadata?.isbn, ...(i.metadata?.isbns ?? [])].includes(val) : String(i.metadata?.[ns] ?? '') === String(val))).map(clone);
    },
    async getUserData(kind, ref) { return clone(stores.userData.get(`${kind}:${ref}`)?.value ?? null); },
    async listUserData(kind, filter = {}) {
      return [...stores.userData.values()].filter(e => e.kind === kind && (!filter.recordRef || e.ref === filter.recordRef)).map(clone);
    },
    async listHistory(recordRef, cursor = null, limit = 100) {
      const rows = [...stores.history.entries()].filter(([k]) => !recordRef || k === recordRef).map(([ref, v]) => ({ ref, ...clone(v) }));
      return paginate(rows, cursor, limit, r => r.ref);
    },
    async listScanRuns() { return []; },
    async listCompanionFeeds() { return []; },
    async getCanonicalView(ref) { return clone(stores.canonical.get(`edition:${ref}`) ?? null); },
    async runTransaction(spec, work) {
      const allowed = new Set(spec.stores);
      return runExclusive(async () => {
        if (spec.expectedRevision && spec.expectedRevision.epoch !== epoch) {
          throw new StorageInterfaceError('storage-conflict', 'Revision changed.', { retryable: true });
        }
        const pending = new Map();
        const stagedOps = new Map();
        const guard = s => { if (!allowed.has(s)) throw new StorageInterfaceError('storage-validation', `Undeclared store: ${s}`); };
        const tx = {
          stores: Object.freeze([...allowed]),
          async get(s, k) { guard(s); const rk = readKey(s, k); const p = pending.get(s); if (p?.has(rk)) return clone(p.get(rk)); return clone(stores[s].get(rk) ?? null); },
          async put(s, v) { guard(s); const p = pending.get(s) ?? new Map(); p.set(keyFor(s, v), clone(v)); pending.set(s, p); },
          async delete(s, k) { guard(s); const p = pending.get(s) ?? new Map(); p.set(readKey(s, k), null); pending.set(s, p); },
          async getMany(s, ks) { return Promise.all(ks.map(k => tx.get(s, k))); },
          async putMany(s, vs) { for (const v of vs) await tx.put(s, v); },
          async stageBatch(scanId, rows) { guard('syncStaging'); stagedOps.set(scanId, [...(stagedOps.get(scanId) ?? staged.get(scanId) ?? []), ...rows.map(clone)]); },
          async commitStagedScan(scanId) { guard('syncStaging'); guard('providerItems'); const rows = stagedOps.get(scanId) ?? staged.get(scanId) ?? []; for (const r of rows) await tx.put('providerItems', r); stagedOps.delete(scanId); staged.delete(scanId); },
          async abortStagedScan(scanId) { guard('syncStaging'); stagedOps.delete(scanId); staged.delete(scanId); },
        };
        let result;
        try { result = await work(tx); } catch (error) {
          if (error instanceof StorageInterfaceError) throw error;
          throw new StorageInterfaceError('storage-aborted', error?.message ?? 'Aborted.', { cause: error });
        }
        let dirty = false;
        for (const [scanId, rows] of stagedOps) staged.set(scanId, rows);
        for (const [s, p] of pending) for (const [k, v] of p) {
          dirty = true;
          if (v === null) stores[s].delete(k); else stores[s].set(k, v);
        }
        if (dirty) epoch++;
        return { result, revision: { epoch, digest: digest(), schemaVersion: 13 } };
      });
    },
  });
  validateStorageAdapter(adapter);
  return adapter;
}

export function phase2bStorageInterfaceTests() {
  const tests = [];
  const add = (name, fn) => tests.push([`Phase 2B storage interface: ${name}`, fn]);

  add('STORAGE_OPERATION_MATRIX covers all 104 STORAGE_OPERATIONS exactly', () => {
    const matrixKeys = Object.keys(STORAGE_OPERATION_MATRIX).sort();
    const protocolKeys = [...STORAGE_OPERATIONS].sort();
    assert.equal(STORAGE_OPERATIONS.length, 104);
    assert.deepEqual(matrixKeys, protocolKeys);
    const categories = new Set(['logical-store', 'staging-ipc', 'settings-auxiliary', 'orchestration']);
    for (const [op, meta] of Object.entries(STORAGE_OPERATION_MATRIX)) {
      assert.ok(categories.has(meta.category), `${op}: valid category`);
      assert.ok(Array.isArray(meta.stores) && meta.stores.length > 0, `${op}: declares logical stores`);
      for (const store of meta.stores) assert.ok(LOGICAL_STORES.includes(store), `${op}: valid store ${store}`);
      assert.ok(['read', 'write'].includes(meta.mode), `${op}: valid mode`);
    }
    assert.ok(USER_DATA_KINDS.includes('ownershipReviews'));
    assert.ok(STORAGE_ERROR_CODES.includes('storage-conflict'));
  });

  add('contract suite passes on monolith-v1 adapter backed by storageWriter', async () => {
    await runAdapterContractSuite('monolith-v1', async () => {
      const seed = makeSeed();
      const db = createEmptyDatabase();
      db.providerProfiles[seed.steamProfile.profileId] = seed.steamProfile;
      db.providerProfiles[seed.koboProfile.profileId] = seed.koboProfile;
      db.providerItems[seed.itemA.id] = seed.itemA;
      db.providerItems[seed.itemB.id] = seed.itemB;
      db.providerItems[seed.itemC.id] = seed.itemC;
      const area = createMemoryStorageArea({ [DATABASE_STORAGE_KEY]: db });
      const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
      return { adapter: writer.logicalStorage, seed };
    });
  });

  add('contract suite passes on independent memory-records-v1 adapter', async () => {
    await runAdapterContractSuite('memory-records-v1', async () => {
      const seed = makeSeed();
      const adapter = createMemoryRecordAdapter({
        accounts: { [seed.steamProfile.profileId]: seed.steamProfile, [seed.koboProfile.profileId]: seed.koboProfile },
        providerItems: { [seed.itemA.id]: seed.itemA, [seed.itemB.id]: seed.itemB, [seed.itemC.id]: seed.itemC },
      });
      return { adapter, seed };
    });
  });

  add('monolith-v1 read-only calls perform zero storage writes and preserve query snapshot', async () => {
    const seed = makeSeed();
    const db = createEmptyDatabase();
    db.providerProfiles[seed.steamProfile.profileId] = seed.steamProfile;
    db.providerItems[seed.itemA.id] = seed.itemA;
    const area = createMemoryStorageArea({ [DATABASE_STORAGE_KEY]: db });
    const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
    await writer.logicalStorage.getRevision();
    area.resetCounters();
    await writer.logicalStorage.getItem(seed.itemA.recordRef);
    await writer.logicalStorage.queryItems({ provider: 'steam' });
    await writer.logicalStorage.queryByIdentifier('game', 'steamAppId', '620');
    await writer.logicalStorage.listAccounts('steam');
    assert.equal(area.setCalls, 0, 'read-only calls must never write');
    assert.equal(area.getCalls, 0, 'cached snapshot read-only calls must avoid extra storage reads');
  });

  add('validateStorageAdapter rejects missing methods or unknown backend', () => {
    assert.throws(() => validateStorageAdapter(null), StorageInterfaceError);
    assert.throws(() => validateStorageAdapter({ backend: 'unknown' }), StorageInterfaceError);
    assert.throws(() => validateStorageAdapter({ backend: 'monolith-v1' }), StorageInterfaceError);
  });

  add('monolith-v1 meta-only transaction skips monolith DB rewrite and supports delete', async () => {
    const seed = makeSeed();
    const db = createEmptyDatabase();
    db.providerProfiles[seed.steamProfile.profileId] = seed.steamProfile;
    db.providerItems[seed.itemA.id] = seed.itemA;
    const area = createMemoryStorageArea({ [DATABASE_STORAGE_KEY]: db });
    const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
    await writer.logicalStorage.runTransaction({ stores: ['meta'], reason: 'write-meta' }, async tx => {
      await tx.put('meta', { key: 'installSecretMeta', value: { version: 1, tag: 'ok' } });
      assert.equal((await tx.get('meta', 'installSecretMeta'))?.version, 1);
    });
    assert.equal((await writer.logicalStorage.getMeta('installSecretMeta'))?.tag, 'ok');
    assert.equal(area.setCalls, 1, 'meta-only write performs one storage.set');
    assert.equal(area.peek(DATABASE_STORAGE_KEY).providerItems[seed.itemA.id].title, 'Portal 2');
    await writer.logicalStorage.runTransaction({ stores: ['meta'], reason: 'del-meta' }, async tx => {
      await tx.delete('meta', 'installSecretMeta');
      assert.equal(await tx.get('meta', 'installSecretMeta'), null);
    });
    assert.equal(await writer.logicalStorage.getMeta('installSecretMeta'), null);
  });

  add('monolith-v1 expectedRevision fails closed after legacy mutation and on missing digest', async () => {
    const seed = makeSeed();
    const db = createEmptyDatabase();
    db.providerProfiles[seed.koboProfile.profileId] = seed.koboProfile;
    db.providers.kobo = { ...(db.providers.kobo ?? {}), activeProfileId: seed.koboProfile.profileId };
    db.providerItems[seed.itemC.id] = seed.itemC;
    const area = createMemoryStorageArea({ [DATABASE_STORAGE_KEY]: db });
    const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
    const revBefore = await writer.logicalStorage.getRevision();
    await writer.execute('saveReadingState', [seed.itemC.recordRef, { status: 'reading', progress: 25, access: 'unknown', downloaded: false }, null]);
    const revAfter = await writer.logicalStorage.getRevision();
    assert.notEqual(revAfter.epoch, revBefore.epoch, 'legacy mutation advances shared querySnapshotEpoch');
    assert.notEqual(revAfter.digest, revBefore.digest, 'legacy mutation changes revision digest');
    await assert.rejects(
      writer.logicalStorage.runTransaction({ stores: ['userData'], expectedRevision: revBefore }, async tx => {
        await tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState('completed', 100) });
      }),
      error => error instanceof StorageInterfaceError && error.code === 'storage-conflict'
    );
    // Missing digest fails closed when caller requested digest match
    const noDigestAdapter = createMonolithStoreAdapter({
      storageArea: area,
      runExclusive: fn => fn(),
      getReadSnapshot: async () => db,
      getRevisionDigest: async () => null,
    });
    await assert.rejects(
      noDigestAdapter.runTransaction({ stores: ['userData'], expectedRevision: { digest: 'deadbeef' } }, async tx => {
        await tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState('completed', 100) });
      }),
      error => error instanceof StorageInterfaceError && error.code === 'storage-conflict'
    );
  });

  add('monolith-v1 validateBeforeCommit rejects invalid state and quota failure preserves staged scans', async () => {
    const seed = makeSeed();
    const db = createEmptyDatabase();
    db.providerProfiles[seed.steamProfile.profileId] = seed.steamProfile;
    db.providerItems[seed.itemA.id] = seed.itemA;
    db.providerItems[seed.itemC.id] = seed.itemC;
    db.providerProfiles[seed.koboProfile.profileId] = seed.koboProfile;
    let failSet = false;
    const base = createMemoryStorageArea({ [DATABASE_STORAGE_KEY]: db });
    const area = {
      ...base,
      async set(updates) {
        if (failSet && Object.hasOwn(updates, DATABASE_STORAGE_KEY)) throw new Error('QUOTA_BYTES quota exceeded');
        return base.set(updates);
      },
      peek: k => base.peek(k),
    };
    const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
    // Invalid v13 readingState rejected atomically
    await assert.rejects(
      writer.logicalStorage.runTransaction({ stores: ['userData'] }, async tx => {
        await tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: { status: 'invalid-shape' } });
      }),
      error => error instanceof StorageInterfaceError && error.code === 'storage-validation'
    );
    assert.equal(await writer.logicalStorage.getUserData('readingStates', seed.itemC.recordRef), null);

    // Quota failure during commitStagedScan retains staged rows for retry
    const stagedItem = normalizeProviderItem({
      provider: 'steam',
      profileId: seed.steamProfile.profileId,
      providerItemId: '70',
      title: 'Half-Life',
      mediaType: 'game',
      ownership: 'owned',
      metadata: { steamAppId: '70' },
    }, '2026-12-20T00:00:00.000Z', { profileKeySpace: seed.steamProfile.keySpace });
    await writer.logicalStorage.runTransaction({ stores: ['syncStaging'] }, async tx => {
      await tx.stageBatch('scan-quota', [stagedItem]);
    });
    failSet = true;
    await assert.rejects(
      writer.logicalStorage.runTransaction({ stores: ['syncStaging', 'providerItems'] }, async tx => {
        await tx.commitStagedScan('scan-quota');
      }),
      error => error instanceof StorageInterfaceError && error.code === 'storage-quota'
    );
    assert.equal(await writer.logicalStorage.getItem(stagedItem.recordRef), null);
    failSet = false;
    await writer.logicalStorage.runTransaction({ stores: ['syncStaging', 'providerItems'] }, async tx => {
      await tx.commitStagedScan('scan-quota');
    });
    assert.equal((await writer.logicalStorage.getItem(stagedItem.recordRef))?.title, 'Half-Life');
  });

  add('monolith-v1 enforces detached reads, wrapped PROFILE_HINTS update, restart persistence, and concurrent legacy writes', async () => {
    const seed = makeSeed();
    const db = createEmptyDatabase();
    db.providerProfiles[seed.koboProfile.profileId] = seed.koboProfile;
    db.providers.kobo = { ...(db.providers.kobo ?? {}), activeProfileId: seed.koboProfile.profileId };
    db.providerItems[seed.itemC.id] = seed.itemC;
    const area = createMemoryStorageArea({ [DATABASE_STORAGE_KEY]: db });
    const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });

    // Detached read mutation cannot leak into snapshot or storage
    const fetched = await writer.logicalStorage.getItem(seed.itemC.recordRef);
    fetched.title = 'MUTATED';
    assert.equal((await writer.logicalStorage.getItem(seed.itemC.recordRef)).title, 'Dune');

    // Concurrent logical write + legacy write serialize cleanly with zero lost updates
    await Promise.all([
      writer.logicalStorage.runTransaction({ stores: ['userData'] }, async tx => {
        await tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState('reading', 30, '55555555-5555-4555-8555-555555555555') });
      }),
      writer.execute('saveOwnershipPolicy', [{ providers: { kobo: true } }]),
    ]);
    assert.equal((await writer.logicalStorage.getUserData('readingStates', seed.itemC.recordRef))?.status, 'reading');
    assert.equal(area.peek(DATABASE_STORAGE_KEY).ownershipPolicy.providers.kobo, true);
    // Wrapped storageArea updated PROFILE_HINTS
    assert.equal(area.peek('galacticLibraryProviderProfileHints')?.kobo?.profileId, seed.koboProfile.profileId);

    // Simulated worker restart over same storageArea reads committed state
    const restarted = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });
    assert.equal((await restarted.logicalStorage.getUserData('readingStates', seed.itemC.recordRef))?.progress, 30);
    assert.equal((await restarted.logicalStorage.getRevision()).digest, (await writer.logicalStorage.getRevision()).digest);
  });

  add('storageWriter preserves Phase 1C sender-isolation and 2 MiB-char chunk step', async () => {
    const seed = makeSeed();
    const db = createEmptyDatabase();
    db.providerProfiles[seed.steamProfile.profileId] = seed.steamProfile;
    db.providerItems[seed.itemA.id] = seed.itemA;
    // Pad items so JSON > 2 MiB chars
    for (let i = 0; i < 6000; i++) {
      const item = normalizeProviderItem({
        provider: 'steam',
        profileId: seed.steamProfile.profileId,
        providerItemId: `pad-${i}`,
        title: `Padding Game Title ${i} ${'x'.repeat(200)}`,
        mediaType: 'game',
        ownership: 'owned',
      }, '2026-12-20T00:00:00.000Z', { profileKeySpace: seed.steamProfile.keySpace });
      db.providerItems[item.id] = item;
    }
    const area = createMemoryStorageArea({ [DATABASE_STORAGE_KEY]: db });
    const writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true });

    const { restoreToken } = await writer.execute('beginBackupRestore', [{ totalBytes: 1024 }], null, { senderContext: 'tab-a' });
    await assert.rejects(
      writer.execute('abortBackupRestore', [restoreToken], null, { senderContext: 'tab-b' }),
      /another page context/iu
    );
    await writer.execute('abortBackupRestore', [restoreToken], null, { senderContext: 'tab-a' });

    const read = await writer.execute('beginChunkedRead', ['backupExport', null], null, { senderContext: 'tab-a' });
    assert.equal(read.inline, false);
    assert.equal(read.maxChunkBytes, Math.floor(BACKUP_RESTORE_CHUNK_BYTES / 2), 'chunk step must stay 2 MiB chars');
    await assert.rejects(
      writer.execute('closeChunkedRead', [read.readToken], null, { senderContext: 'tab-b' }),
      /another page context/iu
    );
    await writer.execute('closeChunkedRead', [read.readToken], null, { senderContext: 'tab-a' });
  });

  return tests;
}
