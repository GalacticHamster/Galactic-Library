// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Unified logical storage interface (Phase 2B).
 *
 * Decouples callers from the physical `galacticLibraryDatabase` monolith blob
 * so Phase 3 can swap in a record-oriented native IndexedDB adapter behind the
 * same contract without rewriting business logic or IPC layers.
 *
 * Phase 2B keeps the existing `v13` physical schema, `storageWriter.runExclusive`
 * coordination, validation certificates, compact mutation deltas, and chunked
 * IPC unchanged. No extra full-database clones, validations, or writes are
 * performed by read-only calls.
 */
import { DATABASE_SCHEMA_VERSION, DATABASE_STORAGE_KEY } from './constants.js';
import { STORAGE_OPERATIONS } from './storage-protocol.js';

export const LOGICAL_STORES = Object.freeze([
  'meta',
  'accounts',
  'providerItems',
  'acquisitions',
  'targets',
  'units',
  'relations',
  'userData',
  'history',
  'scanRuns',
  'canonical',
  'syncStaging',
  'settings',
]);

export const USER_DATA_KINDS = Object.freeze([
  'readingStates',
  'readingOrders',
  'reminderReviews',
  'manualMatchDecisions',
  'editionSeparations',
  'contentReviews',
  'titleAliases',
  'ownershipReviews',
  'enrichmentReviews',
]);

export const STORAGE_ERROR_CODES = Object.freeze([
  'storage-conflict',
  'storage-quota',
  'storage-validation',
  'storage-corrupt',
  'storage-aborted',
  'storage-not-found',
]);

export class StorageInterfaceError extends Error {
  constructor(code, message, { retryable = false, cause } = {}) {
    if (!STORAGE_ERROR_CODES.includes(code)) {
      throw new Error(`Invalid storage error code: ${code}`);
    }
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'StorageInterfaceError';
    this.code = code;
    this.retryable = Boolean(retryable);
  }
}

/**
 * Complete classification of all 100 STORAGE_OPERATIONS into logical storage
 * responsibilities versus transport/staging, auxiliary settings, and
 * workflow orchestration.
 */
export const STORAGE_OPERATION_MATRIX = Object.freeze({
  // Reads & chunked IPC (7)
  getDatabase: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'canonical', 'history'], mode: 'read' }),
  getLibraryRevisionDigest: Object.freeze({ category: 'logical-store', stores: ['meta'], mode: 'read' }),
  getCommittedLibraryView: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'canonical'], mode: 'read' }),
  beginChunkedRead: Object.freeze({ category: 'staging-ipc', stores: ['syncStaging', 'canonical'], mode: 'read' }),
  readChunkedSlice: Object.freeze({ category: 'staging-ipc', stores: ['syncStaging'], mode: 'read' }),
  closeChunkedRead: Object.freeze({ category: 'staging-ipc', stores: ['syncStaging'], mode: 'write' }),
  getProviderProfiles: Object.freeze({ category: 'logical-store', stores: ['accounts'], mode: 'read' }),

  // Backup restore, recovery replacement, downgrade & clear (13)
  beginBackupRestore: Object.freeze({ category: 'staging-ipc', stores: ['syncStaging'], mode: 'write' }),
  appendBackupRestoreChunk: Object.freeze({ category: 'staging-ipc', stores: ['syncStaging'], mode: 'write' }),
  validateBackupRestore: Object.freeze({ category: 'staging-ipc', stores: ['syncStaging'], mode: 'read' }),
  commitBackupRestore: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'history', 'canonical', 'meta'], mode: 'write', durability: 'strict' }),
  abortBackupRestore: Object.freeze({ category: 'staging-ipc', stores: ['syncStaging'], mode: 'write' }),
  getRecoveryReplacementState: Object.freeze({ category: 'logical-store', stores: ['meta'], mode: 'read' }),
  commitRecoveryReplacement: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'history', 'canonical', 'meta'], mode: 'write', durability: 'strict' }),
  getDowngradeState: Object.freeze({ category: 'logical-store', stores: ['meta'], mode: 'read' }),
  checkDowngradeBackup: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'history', 'canonical'], mode: 'read' }),
  prepareLibraryForDowngrade: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'history', 'canonical', 'meta'], mode: 'write', durability: 'strict' }),
  cancelDowngradePreparation: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'history', 'canonical', 'meta'], mode: 'write', durability: 'strict' }),
  restoreDatabase: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'history', 'canonical', 'meta'], mode: 'write', durability: 'strict' }),
  clearDatabase: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'history', 'canonical', 'meta'], mode: 'write', durability: 'strict' }),

  // Accounts & profiles (6)
  ensurePurchaseAccount: Object.freeze({ category: 'logical-store', stores: ['accounts', 'meta'], mode: 'write' }),
  previewProviderProfileRemoval: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'history'], mode: 'read' }),
  removeProviderProfile: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'userData', 'history', 'canonical'], mode: 'write', durability: 'strict' }),
  resetProviderProfileBaseline: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'history', 'scanRuns'], mode: 'write', durability: 'strict' }),
  selectProviderProfile: Object.freeze({ category: 'logical-store', stores: ['accounts', 'meta'], mode: 'write' }),
  renameProviderProfile: Object.freeze({ category: 'logical-store', stores: ['accounts'], mode: 'write' }),

  // Provider scans & items (8)
  beginProviderScan: Object.freeze({ category: 'orchestration', stores: ['syncStaging', 'scanRuns', 'accounts'], mode: 'write' }),
  commitProviderScan: Object.freeze({ category: 'logical-store', stores: ['syncStaging', 'accounts', 'providerItems', 'acquisitions', 'history', 'scanRuns', 'canonical'], mode: 'write' }),
  failProviderScan: Object.freeze({ category: 'orchestration', stores: ['scanRuns', 'syncStaging'], mode: 'write' }),
  cancelProviderScan: Object.freeze({ category: 'orchestration', stores: ['scanRuns', 'syncStaging'], mode: 'write' }),
  importUnscopedProviderItems: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'canonical'], mode: 'write' }),
  replaceProviderItems: Object.freeze({ category: 'logical-store', stores: ['providerItems', 'history', 'canonical'], mode: 'write' }),
  mergeProviderItems: Object.freeze({ category: 'logical-store', stores: ['providerItems', 'canonical'], mode: 'write' }),
  importPurchaseSnapshot: Object.freeze({ category: 'logical-store', stores: ['accounts', 'providerItems', 'acquisitions', 'history', 'canonical'], mode: 'write' }),

  // Policy & auxiliary settings (13)
  saveOwnershipPolicy: Object.freeze({ category: 'settings-auxiliary', stores: ['settings', 'meta'], mode: 'write' }),
  migrateConsoleAccountBindings: Object.freeze({ category: 'logical-store', stores: ['accounts', 'meta'], mode: 'write' }),
  getUiPreferences: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'read' }),
  saveUiPreferences: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'write' }),
  getShowEnrichmentActions: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'read' }),
  saveShowEnrichmentActions: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'write' }),
  getProviderDiagnosticsEnabled: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'read' }),
  saveProviderDiagnosticsEnabled: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'write' }),
  getAllowedExternalClientIds: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'read' }),
  saveAllowedExternalClientIds: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'write' }),
  addAllowedExternalClientId: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'write' }),
  getReminderNotificationSettings: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'read' }),
  saveReminderNotificationSettings: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'write' }),

  // User decisions, reading & reminders (18)
  saveReadingState: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write', durability: 'strict' }),
  removeReadingState: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write', durability: 'strict' }),
  saveReadingOrder: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write', durability: 'strict' }),
  removeReadingOrder: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write', durability: 'strict' }),
  saveReminderReview: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write', durability: 'strict' }),
  reserveReminderNotification: Object.freeze({ category: 'orchestration', stores: ['meta'], mode: 'write' }),
  releaseReminderNotification: Object.freeze({ category: 'orchestration', stores: ['meta'], mode: 'write' }),
  saveManualMatchDecision: Object.freeze({ category: 'logical-store', stores: ['userData', 'canonical'], mode: 'write', durability: 'strict' }),
  savePreferredDisplayTitle: Object.freeze({ category: 'logical-store', stores: ['userData', 'canonical'], mode: 'write', durability: 'strict' }),
  removeManualMatchDecision: Object.freeze({ category: 'logical-store', stores: ['userData', 'canonical'], mode: 'write', durability: 'strict' }),
  separateEdition: Object.freeze({ category: 'logical-store', stores: ['userData', 'canonical'], mode: 'write', durability: 'strict' }),
  undoEditionSeparation: Object.freeze({ category: 'logical-store', stores: ['userData', 'canonical'], mode: 'write', durability: 'strict' }),
  saveTitleAliases: Object.freeze({ category: 'logical-store', stores: ['userData', 'canonical'], mode: 'write', durability: 'strict' }),
  saveOwnershipReview: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write', durability: 'strict' }),
  removeOwnershipReview: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write', durability: 'strict' }),
  saveOwnershipCorrections: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write', durability: 'strict' }),
  saveComicCoverageMerge: Object.freeze({ category: 'logical-store', stores: ['userData', 'units'], mode: 'write', durability: 'strict' }),
  removeComicCoverageMerge: Object.freeze({ category: 'logical-store', stores: ['userData', 'units'], mode: 'write', durability: 'strict' }),

  // Purchase evidence & companion feeds (8)
  importPurchaseEvidence: Object.freeze({ category: 'logical-store', stores: ['acquisitions', 'userData'], mode: 'write' }),
  refreshPurchaseEvidence: Object.freeze({ category: 'orchestration', stores: ['acquisitions', 'userData'], mode: 'write' }),
  applyPurchaseEvidence: Object.freeze({ category: 'logical-store', stores: ['userData', 'providerItems'], mode: 'write' }),
  dismissPurchaseEvidence: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write' }),
  beginCompanionFeed: Object.freeze({ category: 'staging-ipc', stores: ['syncStaging'], mode: 'write' }),
  appendCompanionFeed: Object.freeze({ category: 'staging-ipc', stores: ['syncStaging'], mode: 'write' }),
  commitCompanionFeed: Object.freeze({ category: 'logical-store', stores: ['syncStaging', 'meta', 'userData'], mode: 'write' }),
  removeCompanionFeed: Object.freeze({ category: 'logical-store', stores: ['meta', 'userData'], mode: 'write' }),

  // Enrichment & external keys (18)
  getGoogleBooksApiKey: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'read' }),
  saveGoogleBooksApiKey: Object.freeze({ category: 'settings-auxiliary', stores: ['settings'], mode: 'write' }),
  getGoogleBooksEnrichmentJob: Object.freeze({ category: 'orchestration', stores: ['settings'], mode: 'read' }),
  saveGoogleBooksEnrichmentJob: Object.freeze({ category: 'orchestration', stores: ['settings'], mode: 'write' }),
  clearGoogleBooksEnrichmentJob: Object.freeze({ category: 'orchestration', stores: ['settings'], mode: 'write' }),
  startGoogleBooksEnrichmentJob: Object.freeze({ category: 'orchestration', stores: ['settings'], mode: 'write' }),
  acquireEnrichmentRun: Object.freeze({ category: 'orchestration', stores: ['meta'], mode: 'write' }),
  commitEnrichmentBatch: Object.freeze({ category: 'logical-store', stores: ['providerItems', 'userData', 'history'], mode: 'write' }),
  finishEnrichmentRun: Object.freeze({ category: 'orchestration', stores: ['meta'], mode: 'write' }),
  saveOpenLibraryEnrichment: Object.freeze({ category: 'logical-store', stores: ['providerItems', 'history'], mode: 'write' }),
  saveEnrichmentReview: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write' }),
  dismissEnrichmentReview: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write' }),
  undoEnrichmentSelection: Object.freeze({ category: 'logical-store', stores: ['userData', 'providerItems'], mode: 'write' }),
  applyReviewedEnrichments: Object.freeze({ category: 'logical-store', stores: ['userData', 'providerItems'], mode: 'write' }),
  dismissEnrichmentReviews: Object.freeze({ category: 'logical-store', stores: ['userData'], mode: 'write' }),
  undoEnrichmentSelections: Object.freeze({ category: 'logical-store', stores: ['userData', 'providerItems'], mode: 'write' }),
  saveGoogleBooksEnrichments: Object.freeze({ category: 'logical-store', stores: ['providerItems', 'history'], mode: 'write' }),
  saveGoogleBooksGenreHints: Object.freeze({ category: 'logical-store', stores: ['providerItems', 'history'], mode: 'write' }),

  // Contents & Kindle refresh (13)
  saveKindleComicContents: Object.freeze({ category: 'logical-store', stores: ['providerItems', 'units'], mode: 'write' }),
  reparseKindleContents: Object.freeze({ category: 'orchestration', stores: ['providerItems', 'units'], mode: 'write' }),
  getKindleContentsRefresh: Object.freeze({ category: 'orchestration', stores: ['meta'], mode: 'read' }),
  beginKindleContentsRefresh: Object.freeze({ category: 'orchestration', stores: ['meta'], mode: 'write' }),
  checkKindleContentsRefreshItem: Object.freeze({ category: 'orchestration', stores: ['meta', 'providerItems'], mode: 'write' }),
  commitKindleContentsRefresh: Object.freeze({ category: 'logical-store', stores: ['providerItems', 'units', 'scanRuns'], mode: 'write' }),
  finishKindleContentsRefresh: Object.freeze({ category: 'orchestration', stores: ['meta'], mode: 'write' }),
  interruptKindleContentsRefresh: Object.freeze({ category: 'orchestration', stores: ['meta'], mode: 'write' }),
  saveContentReview: Object.freeze({ category: 'logical-store', stores: ['userData', 'units'], mode: 'write' }),
  confirmContentsSuggestions: Object.freeze({ category: 'logical-store', stores: ['userData', 'units'], mode: 'write' }),
  saveCoverageResolutions: Object.freeze({ category: 'logical-store', stores: ['userData', 'units'], mode: 'write' }),
  saveCoverageReferenceDecision: Object.freeze({ category: 'logical-store', stores: ['userData', 'units'], mode: 'write' }),
  removeContentReview: Object.freeze({ category: 'logical-store', stores: ['userData', 'units'], mode: 'write' }),
});

const REQUIRED_ADAPTER_METHODS = Object.freeze([
  'getRevision',
  'getMeta',
  'getAccount',
  'listAccounts',
  'getItem',
  'getItemByProviderKey',
  'queryItems',
  'queryByIdentifier',
  'getUserData',
  'listUserData',
  'listHistory',
  'listScanRuns',
  'listCompanionFeeds',
  'getCanonicalView',
  'runTransaction',
]);

export function validateStorageAdapter(adapter) {
  if (!adapter || typeof adapter !== 'object') {
    throw new StorageInterfaceError('storage-validation', 'Storage adapter must be an object.');
  }
  if (!['monolith-v1', 'indexeddb-v1', 'memory-records-v1'].includes(adapter.backend)) {
    throw new StorageInterfaceError('storage-validation', `Unsupported storage adapter backend: ${adapter.backend}`);
  }
  for (const method of REQUIRED_ADAPTER_METHODS) {
    if (typeof adapter[method] !== 'function') {
      throw new StorageInterfaceError('storage-validation', `Storage adapter missing required method: ${method}`);
    }
  }
  return true;
}

const clone = value => (value === undefined ? null : structuredClone(value));
const isPlainRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function assertStores(stores) {
  if (!Array.isArray(stores) || !stores.length) {
    throw new StorageInterfaceError('storage-validation', 'Transaction must declare at least one logical store.');
  }
  for (const name of stores) {
    if (!LOGICAL_STORES.includes(name)) {
      throw new StorageInterfaceError('storage-validation', `Unknown logical store: ${name}`);
    }
  }
}

function userDataBucketKey(key) {
  if (typeof key === 'string') {
    const sep = key.indexOf(':');
    if (sep > 0) {
      const kind = key.slice(0, sep);
      const ref = key.slice(sep + 1);
      if (USER_DATA_KINDS.includes(kind) && ref) return { kind, ref };
    }
  }
  if (isPlainRecord(key) && USER_DATA_KINDS.includes(key.kind) && typeof key.ref === 'string' && key.ref) {
    return { kind: key.kind, ref: key.ref };
  }
  throw new StorageInterfaceError('storage-validation', 'userData key must be "<kind>:<ref>" or { kind, ref }.');
}

function itemMatchesFilter(item, filter = {}) {
  if (!item) return false;
  if (filter.provider && item.provider !== filter.provider) return false;
  if (filter.accountId && item.profileId !== filter.accountId) return false;
  if (filter.mediaType && item.mediaType !== filter.mediaType) return false;
  if (filter.ownership && item.ownership !== filter.ownership) return false;
  return true;
}

function itemIdentifierMatches(item, namespace, value) {
  if (!item || !value) return false;
  const target = String(value);
  const meta = item.metadata ?? {};
  if (namespace === 'isbn') {
    const values = [meta.isbn, ...(Array.isArray(meta.isbns) ? meta.isbns : [])].filter(Boolean);
    return values.some(entry => String(entry) === target);
  }
  if (namespace === 'asin') return Boolean(meta.asin) && String(meta.asin) === target;
  if (namespace === 'steamAppId') return Boolean(meta.steamAppId) && String(meta.steamAppId) === target;
  if (namespace === 'workId') return Boolean(meta.workId) && String(meta.workId) === target;
  return false;
}

function paginateRows(rows, cursor, limit, keyOf) {
  const pageSize = Math.max(1, Math.min(500, Number.isSafeInteger(limit) ? limit : 100));
  const sorted = [...rows].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  const start = typeof cursor === 'string' && cursor
    ? sorted.findIndex(row => keyOf(row) > cursor)
    : 0;
  if (start < 0) return { items: [], nextCursor: null };
  const slice = sorted.slice(start, start + pageSize);
  const nextCursor = start + pageSize < sorted.length ? keyOf(slice[slice.length - 1]) : null;
  return { items: slice.map(clone), nextCursor };
}

/**
 * Create the Phase 2B `monolith-v1` logical storage adapter backed by the
 * existing `galacticLibraryDatabase` JSON value and `storageWriter.runExclusive`.
 *
 * Read-only methods reuse the caller-provided detached snapshot getter without
 * triggering extra full-database clones, validations, or storage writes.
 */
export function createMonolithStoreAdapter({
  storageArea,
  ready = Promise.resolve(),
  runExclusive,
  getReadSnapshot,
  getRevisionDigest = async () => null,
  getEpoch = null,
  validateBeforeCommit = null,
  onCommitted = () => {},
} = {}) {
  if (!storageArea || typeof storageArea.get !== 'function' || typeof storageArea.set !== 'function') {
    throw new StorageInterfaceError('storage-validation', 'Monolith adapter requires storageArea with get/set.');
  }
  if (typeof runExclusive !== 'function') {
    throw new StorageInterfaceError('storage-validation', 'Monolith adapter requires runExclusive coordinator.');
  }
  if (typeof getReadSnapshot !== 'function') {
    throw new StorageInterfaceError('storage-validation', 'Monolith adapter requires getReadSnapshot().');
  }

  let localEpoch = 0;
  const currentEpoch = () => (typeof getEpoch === 'function' ? getEpoch() : localEpoch);
  const stagedScans = new Map();

  const readDb = async () => {
    await ready;
    const db = await getReadSnapshot();
    if (db) return db;
    const raw = (await storageArea.get({ [DATABASE_STORAGE_KEY]: null }))[DATABASE_STORAGE_KEY];
    return raw ?? null;
  };

  const makeRevision = async db => ({
    epoch: currentEpoch(),
    digest: await getRevisionDigest(db),
    schemaVersion: db?.schemaVersion ?? DATABASE_SCHEMA_VERSION,
  });

  function readFromDb(db, store, key) {
    if (!db) return null;
    if (store === 'accounts') return clone(db.providerProfiles?.[key] ?? null);
    if (store === 'providerItems') {
      const found = Object.values(db.providerItems ?? {}).find(item => item?.recordRef === key);
      return clone(found ?? null);
    }
    if (store === 'userData') {
      const { kind, ref } = userDataBucketKey(key);
      return clone(db[kind]?.[ref] ?? null);
    }
    if (store === 'canonical') return clone(db.canonicalItems?.[key] ?? null);
    if (store === 'history') return clone(db.providerHistory?.[key] ?? null);
    if (store === 'settings' && key === 'ownershipPolicy') return clone(db.ownershipPolicy ?? null);
    return null;
  }

  function writeToDb(db, store, value, removeKey = undefined) {
    if (store === 'accounts') {
      db.providerProfiles ??= {};
      if (removeKey !== undefined) { delete db.providerProfiles[removeKey]; return; }
      const id = value?.profileId ?? value?.accountId;
      if (!id) throw new StorageInterfaceError('storage-validation', 'Account record requires profileId.');
      db.providerProfiles[id] = clone(value);
      return;
    }
    if (store === 'providerItems') {
      db.providerItems ??= {};
      if (removeKey !== undefined) {
        const entry = Object.entries(db.providerItems).find(([, item]) => item?.recordRef === removeKey);
        if (entry) delete db.providerItems[entry[0]];
        return;
      }
      if (!value?.id || !value?.recordRef) {
        throw new StorageInterfaceError('storage-validation', 'Provider item requires id and recordRef.');
      }
      // Replace any previous slot for the same stable recordRef.
      for (const [existingKey, existing] of Object.entries(db.providerItems)) {
        if (existing?.recordRef === value.recordRef && existingKey !== value.id) {
          delete db.providerItems[existingKey];
        }
      }
      db.providerItems[value.id] = clone(value);
      return;
    }
    if (store === 'userData') {
      if (removeKey !== undefined) {
        const { kind, ref } = userDataBucketKey(removeKey);
        if (db[kind]) delete db[kind][ref];
        return;
      }
      const { kind, ref } = userDataBucketKey(value);
      db[kind] ??= {};
      db[kind][ref] = clone(value.data ?? value.value);
      return;
    }
    if (store === 'canonical') {
      db.canonicalItems ??= {};
      if (removeKey !== undefined) { delete db.canonicalItems[removeKey]; return; }
      if (!value?.id) throw new StorageInterfaceError('storage-validation', 'Canonical item requires id.');
      db.canonicalItems[value.id] = clone(value);
      return;
    }
    if (store === 'history') {
      db.providerHistory ??= {};
      if (removeKey !== undefined) { delete db.providerHistory[removeKey]; return; }
      const key = value?.key ?? value?.item?.recordRef;
      if (!key) throw new StorageInterfaceError('storage-validation', 'History record requires key or item.recordRef.');
      db.providerHistory[key] = clone(value);
      return;
    }
    if (store === 'settings') {
      if (removeKey !== undefined || value?.key !== 'ownershipPolicy') {
        throw new StorageInterfaceError('storage-validation', 'Only settings key "ownershipPolicy" is writable in monolith-v1 transaction.');
      }
      db.ownershipPolicy = clone(value.value);
      return;
    }
    throw new StorageInterfaceError('storage-validation', `Store "${store}" is not writable in monolith-v1 transaction.`);
  }

  const adapter = Object.freeze({
    backend: 'monolith-v1',

    async getRevision() {
      const db = await readDb();
      return makeRevision(db);
    },

    async getMeta(key) {
      await ready;
      if (typeof key !== 'string' || !key) {
        throw new StorageInterfaceError('storage-validation', 'Meta key must be a non-empty string.');
      }
      const result = await storageArea.get({ [key]: null });
      return clone(result[key] ?? null);
    },

    async getAccount(accountId) {
      const db = await readDb();
      return readFromDb(db, 'accounts', accountId);
    },

    async listAccounts(provider = undefined) {
      const db = await readDb();
      const rows = Object.values(db?.providerProfiles ?? {});
      return rows.filter(row => !provider || row.provider === provider).map(clone);
    },

    async getItem(recordRef) {
      const db = await readDb();
      return readFromDb(db, 'providerItems', recordRef);
    },

    async getItemByProviderKey(provider, accountId, providerItemId) {
      const db = await readDb();
      const found = Object.values(db?.providerItems ?? {}).find(
        item => item?.provider === provider && item?.profileId === accountId && item?.providerItemId === providerItemId
      );
      return clone(found ?? null);
    },

    async queryItems(filter = {}, cursor = null, limit = 100) {
      const db = await readDb();
      const rows = Object.values(db?.providerItems ?? {}).filter(item => itemMatchesFilter(item, filter));
      return paginateRows(rows, cursor, limit, item => item.recordRef ?? item.id ?? '');
    },

    async queryByIdentifier(mediaType, namespace, value) {
      const db = await readDb();
      return Object.values(db?.providerItems ?? {})
        .filter(item => (!mediaType || item.mediaType === mediaType) && itemIdentifierMatches(item, namespace, value))
        .map(clone);
    },

    async getUserData(kind, ref) {
      const db = await readDb();
      if (!USER_DATA_KINDS.includes(kind)) {
        throw new StorageInterfaceError('storage-validation', `Unknown userData kind: ${kind}`);
      }
      return clone(db?.[kind]?.[ref] ?? null);
    },

    async listUserData(kind, filter = {}) {
      const db = await readDb();
      if (!USER_DATA_KINDS.includes(kind)) {
        throw new StorageInterfaceError('storage-validation', `Unknown userData kind: ${kind}`);
      }
      return Object.entries(db?.[kind] ?? {})
        .filter(([ref]) => !filter.recordRef || ref === filter.recordRef)
        .map(([ref, value]) => ({ kind, ref, value: clone(value) }));
    },

    async listHistory(recordRef = undefined, cursor = null, limit = 100) {
      const db = await readDb();
      const rows = Object.entries(db?.providerHistory ?? {})
        .filter(([ref]) => !recordRef || ref === recordRef)
        .map(([ref, entry]) => ({ ref, ...clone(entry) }));
      return paginateRows(rows, cursor, limit, row => row.ref);
    },

    async listScanRuns(accountId, limit = 20) {
      await ready;
      const stored = await storageArea.get({ galacticLibraryProviderScans: {} });
      const scans = stored.galacticLibraryProviderScans ?? {};
      return Object.entries(scans)
        .filter(([, entry]) => !accountId || entry?.profileId === accountId)
        .slice(0, Math.max(1, Math.min(100, limit)))
        .map(([provider, entry]) => ({ provider, ...clone(entry) }));
    },

    async listCompanionFeeds(provider = undefined) {
      const db = await readDb();
      return Object.entries(db?.companionFeeds ?? {})
        .filter(([, feed]) => !provider || feed?.provider === provider)
        .map(([id, feed]) => ({ id, ...clone(feed) }));
    },

    async getCanonicalView(recordRef) {
      const db = await readDb();
      return readFromDb(db, 'canonical', `edition:${recordRef}`);
    },

    async runTransaction(spec, work) {
      assertStores(spec?.stores);
      if (typeof work !== 'function') {
        throw new StorageInterfaceError('storage-validation', 'Transaction work callback must be a function.');
      }
      const allowed = new Set(spec.stores);
      return runExclusive(async () => {
        const stored = await storageArea.get({ [DATABASE_STORAGE_KEY]: null });
        const current = stored[DATABASE_STORAGE_KEY];
        if (spec.expectedRevision !== undefined && spec.expectedRevision !== null) {
          const expected = spec.expectedRevision;
          const epochNow = currentEpoch();
          if (Number.isSafeInteger(expected.epoch) && expected.epoch !== epochNow) {
            throw new StorageInterfaceError('storage-conflict', 'Storage revision epoch changed before commit.', { retryable: true });
          }
          if (typeof expected.digest === 'string' && expected.digest) {
            const currentDigest = await getRevisionDigest(current);
            if (!currentDigest || expected.digest !== currentDigest) {
              throw new StorageInterfaceError('storage-conflict', 'Storage revision digest changed before commit.', { retryable: true });
            }
          }
        }
        const working = clone(current);
        if (!working) {
          throw new StorageInterfaceError('storage-not-found', 'Database has not been initialized.');
        }
        let dirtyDb = false;
        const metaWrites = new Map();
        const metaDeletes = new Set();
        const pendingStaged = new Map();
        const pendingCommittedScans = new Set();
        const pendingAbortedScans = new Set();
        const assertMetaKey = key => {
          if (typeof key !== 'string' || !key || key === DATABASE_STORAGE_KEY) {
            throw new StorageInterfaceError('storage-validation', 'Meta key must be a non-empty non-database key.');
          }
        };
        const requireStore = store => {
          if (!allowed.has(store)) {
            throw new StorageInterfaceError('storage-validation', `Store "${store}" was not declared in transaction.`);
          }
        };
        const readMetaInTx = async key => {
          assertMetaKey(key);
          if (metaDeletes.has(key)) return null;
          if (metaWrites.has(key)) return clone(metaWrites.get(key));
          const res = await storageArea.get({ [key]: null });
          return clone(res[key] ?? null);
        };
        const tx = {
          stores: Object.freeze([...allowed]),
          async get(store, key) {
            requireStore(store);
            if (store === 'meta') return readMetaInTx(key);
            return readFromDb(working, store, key);
          },
          async put(store, value) {
            requireStore(store);
            if (store === 'meta') {
              assertMetaKey(value?.key);
              metaWrites.set(value.key, clone(value.value));
              metaDeletes.delete(value.key);
              return;
            }
            writeToDb(working, store, value);
            dirtyDb = true;
          },
          async delete(store, key) {
            requireStore(store);
            if (store === 'meta') {
              assertMetaKey(key);
              metaWrites.delete(key);
              metaDeletes.add(key);
              return;
            }
            writeToDb(working, store, null, key);
            dirtyDb = true;
          },
          async getMany(store, keys) {
            requireStore(store);
            if (store === 'meta') {
              const out = [];
              for (const key of keys) out.push(await readMetaInTx(key));
              return out;
            }
            return keys.map(key => readFromDb(working, store, key));
          },
          async getAll(store) {
            requireStore(store);
            if (store === 'accounts') return Object.values(working.providerProfiles ?? {}).map(clone);
            if (store === 'providerItems') return Object.values(working.providerItems ?? {}).map(clone);
            if (store === 'canonical') return Object.values(working.canonicalItems ?? {}).map(clone);
            if (store === 'history') return Object.entries(working.providerHistory ?? {}).map(([ref, entry]) => ({ ref, ...clone(entry) }));
            throw new StorageInterfaceError('storage-validation', `getAll is not supported for store "${store}" in monolith-v1.`);
          },
          async putMany(store, values) {
            requireStore(store);
            if (store === 'meta') {
              for (const value of values) {
                assertMetaKey(value?.key);
                metaWrites.set(value.key, clone(value.value));
                metaDeletes.delete(value.key);
              }
              return;
            }
            for (const value of values) writeToDb(working, store, value);
            if (values.length) dirtyDb = true;
          },
          async stageBatch(scanId, rows) {
            requireStore('syncStaging');
            if (typeof scanId !== 'string' || !scanId) {
              throw new StorageInterfaceError('storage-validation', 'stageBatch requires a scanId.');
            }
            const base = pendingAbortedScans.has(scanId)
              ? []
              : (pendingStaged.get(scanId) ?? stagedScans.get(scanId) ?? []);
            pendingAbortedScans.delete(scanId);
            pendingStaged.set(scanId, [...base, ...rows.map(clone)]);
          },
          async commitStagedScan(scanId) {
            requireStore('syncStaging');
            requireStore('providerItems');
            const rows = pendingAbortedScans.has(scanId)
              ? []
              : (pendingStaged.get(scanId) ?? stagedScans.get(scanId) ?? []);
            for (const row of rows) writeToDb(working, 'providerItems', row);
            pendingStaged.delete(scanId);
            pendingCommittedScans.add(scanId);
            pendingAbortedScans.delete(scanId);
            if (rows.length) dirtyDb = true;
          },
          async abortStagedScan(scanId) {
            requireStore('syncStaging');
            pendingStaged.delete(scanId);
            pendingCommittedScans.delete(scanId);
            pendingAbortedScans.add(scanId);
          },
        };

        let result;
        try {
          result = await work(tx);
        } catch (error) {
          if (error instanceof StorageInterfaceError) throw error;
          throw new StorageInterfaceError('storage-aborted', error?.message ?? 'Transaction aborted.', { cause: error });
        }

        let dbToWrite = working;
        if (dirtyDb && typeof validateBeforeCommit === 'function') {
          try {
            dbToWrite = validateBeforeCommit(working);
          } catch (error) {
            throw new StorageInterfaceError('storage-validation', error?.message ?? 'Transaction failed schema validation.', { cause: error });
          }
        }

        const hasMetaWrites = metaWrites.size > 0;
        const hasMetaDeletes = metaDeletes.size > 0;
        if (dirtyDb || hasMetaWrites || hasMetaDeletes) {
          const updates = {};
          if (dirtyDb) updates[DATABASE_STORAGE_KEY] = dbToWrite;
          for (const [k, v] of metaWrites) updates[k] = v;
          try {
            if (dirtyDb || hasMetaWrites) await storageArea.set(updates);
            if (hasMetaDeletes && typeof storageArea.remove === 'function') {
              await storageArea.remove([...metaDeletes]);
            }
          } catch (error) {
            const quota = /quota|QUOTA/iu.test(String(error?.message ?? ''));
            throw new StorageInterfaceError(
              quota ? 'storage-quota' : 'storage-aborted',
              error?.message ?? 'Failed to commit transaction.',
              { retryable: false, cause: error }
            );
          }
          if (dirtyDb) {
            localEpoch += 1;
            onCommitted(dbToWrite);
          }
        }

        // Apply staged-scan updates only after storage commit succeeds.
        for (const scanId of pendingAbortedScans) stagedScans.delete(scanId);
        for (const scanId of pendingCommittedScans) stagedScans.delete(scanId);
        for (const [scanId, rows] of pendingStaged) stagedScans.set(scanId, rows);

        return { result, revision: await makeRevision(dirtyDb ? dbToWrite : current) };
      });
    },
  });

  validateStorageAdapter(adapter);
  return adapter;
}
