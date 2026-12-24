// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * `indexeddb-v1`: the logical storage interface on one database with a record per
 * title, account, decision and history entry.
 *
 * Not part of the packaged extension. The single stored library stays authoritative
 * until a later milestone activates this backend.
 *
 * A transaction runs in two parts. The caller's work, validation and regrouping happen
 * first and may wait for anything. The result is then written in one short database
 * transaction, which first checks that nothing was saved in between. Either everything
 * is saved or nothing is, and an unexpected change is reported as `storage-conflict`.
 */
import { DATABASE_SCHEMA_VERSION, DATABASE_STORAGE_KEY } from '../lib/constants.js';
import { equalStoredJson } from '../lib/data-equality.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../lib/models.js';
import { profileItemKey, validateProviderProfiles } from '../lib/provider-profiles.js';
import { INSTALL_SECRET_META_KEY } from '../lib/account-binding.js';
import { LOGICAL_STORES, StorageInterfaceError, USER_DATA_KINDS, validateStorageAdapter } from '../lib/storage-interface.js';
import {
  LIBRARY_DATABASE_VERSION, LIBRARY_STORES, LIMITS, LOOKUP_KEYS_VERSION, STATE_KEY, STORE_LAYOUT,
  countRow, createAssembler, createStores, emptyTotals, groupingKeys, historyRow, keyRow, providerRow, readable, splitLibrary, userRow,
} from '../lib/library-records.js';

const PREFIX = 'galactic-library-', BATCH = 1000, LAST = [];
export const libraryDatabaseName = generation => {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(generation ?? '')) throw new StorageInterfaceError('storage-validation', 'Invalid library generation.');
  return PREFIX + generation;
};
const clone = value => (value === undefined ? null : structuredClone(value));
const fail = (code, message, options) => { throw new StorageInterfaceError(code, message, options); };
const answer = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

/** One vocabulary for the errors of both browsers. */
export function storageError(error, fallback = 'storage-aborted') {
  if (error instanceof StorageInterfaceError) return error;
  const name = error?.name ?? '', message = error?.message || 'The library database did not complete the operation.';
  if (name === 'QuotaExceededError' || /quota/iu.test(message)) return new StorageInterfaceError('storage-quota', 'There is not enough storage space. Nothing was changed.', { cause: error });
  if (name === 'VersionError') return new StorageInterfaceError('storage-validation', 'The library was saved by a newer version.', { cause: error });
  if (name === 'ConstraintError') return new StorageInterfaceError('storage-conflict', 'Two records claim the same identity.', { cause: error });
  if (name === 'DataCloneError' || name === 'DataError') return new StorageInterfaceError('storage-validation', message, { cause: error });
  if (name === 'NotReadableError') return new StorageInterfaceError('storage-corrupt', message, { cause: error });
  return new StorageInterfaceError(fallback, message, { retryable: ['AbortError', 'InvalidStateError', 'TransactionInactiveError', 'UnknownError'].includes(name), cause: error });
}

function openDatabase(factory, name, create) {
  return new Promise((resolve, reject) => {
    let settled = false, missing = false;
    const request = factory.open(name, LIBRARY_DATABASE_VERSION), refuse = error => { settled = true; reject(error); };
    request.onupgradeneeded = event => {
      // Opening a database that does not exist must never leave an empty library behind.
      if (event.oldVersion === 0 && !create) { missing = true; request.transaction.abort(); return; }
      if (event.oldVersion === 0) createStores(request.result);
    };
    request.onblocked = () => { if (!settled) refuse(new StorageInterfaceError('storage-aborted', 'Another library page is still open. Close it and try again.', { retryable: true })); };
    request.onerror = event => { event.preventDefault?.(); if (!settled) refuse(missing ? new StorageInterfaceError('storage-not-found', 'The library database is missing.') : storageError(request.error)); };
    request.onsuccess = () => { if (settled) request.result.close(); else { settled = true; resolve(request.result); } };
  });
}

/**
 * Browsers report `UnknownError` when a database cannot be opened at the moment. That is no
 * evidence of damage, and nothing has been read or written yet, so opening is tried again.
 */
async function openExisting(factory, name) {
  for (const wait of [100, 400, 0]) {
    try { return await openDatabase(factory, name, false); }
    catch (error) { if (!wait || error?.cause?.name !== 'UnknownError') throw error; }
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

/** Run requests in one transaction. Success is reported only after `complete`. */
async function transact(database, stores, mode, work) {
  const transaction = mode === 'readwrite' ? database.transaction(stores, mode, { durability: 'strict' }) : database.transaction(stores, mode);
  const finished = new Promise((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error); });
  finished.catch(() => {});
  let value;
  try { value = await work(transaction); }
  catch (error) {
    try { transaction.abort(); } catch { /* already aborted by the browser */ }
    const reason = await finished.then(() => null, cause => cause);
    throw storageError(error instanceof StorageInterfaceError ? error : reason ?? error);
  }
  await finished.catch(error => { throw storageError(error); });
  return value;
}

/** Read records in bounded groups inside the caller's transaction. */
async function eachRow(source, range, visit, size = BATCH, position = row => row, Range = globalThis.IDBKeyRange) {
  const upper = range?.upper, open = range?.upperOpen;
  for (let current = range; ;) {
    const rows = await answer(source.getAll(current ?? null, size));
    for (const row of rows) if (await visit(row) === false) return;
    if (rows.length < size) return;
    const last = position(rows.at(-1));
    current = upper === undefined ? Range.lowerBound(last, true) : Range.bound(last, upper, true, open);
  }
}
const primary = store => row => { const path = STORE_LAYOUT[store].keyPath; return Array.isArray(path) ? path.map(name => row[name]) : row[path]; };

export function deleteLibraryDatabase(factory, generation) {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(libraryDatabaseName(generation));
    request.onsuccess = () => resolve(); request.onerror = () => reject(storageError(request.error));
  });
}

/**
 * Write a validated format 14 library into a new, inactive generation. The database can
 * be opened as a library only after the last step, so an interrupted copy is never used.
 */
export async function writeLibraryGeneration(factory, generation, library, { scanRuns = {}, onProgress = () => {} } = {}) {
  const database = await openDatabase(factory, libraryDatabaseName(generation), true);
  try {
    if (await transact(database, ['meta'], 'readonly', tx => answer(tx.objectStore('meta').count()))) fail('storage-conflict', 'This library generation already exists.');
    const totals = emptyTotals(); let batch = [], written = 0;
    const flush = async () => {
      if (!batch.length) return;
      const rows = batch; batch = [];
      await transact(database, [...new Set(rows.map(([store]) => store))], 'readwrite', async tx => { for (const [store, row] of rows) tx.objectStore(store).add(row); });
      written += rows.length; await onProgress(written);
    };
    for (const [store, row] of splitLibrary(library)) { countRow(totals, store, row, 1); batch.push([store, row]); if (batch.length >= BATCH) await flush(); }
    for (const [provider, run] of Object.entries(scanRuns)) batch.push(['work', { kind: 'scan', id: provider, batch: 0, part: 0, value: run }]);
    await flush();
    await transact(database, ['meta'], 'readwrite', async tx => {
      tx.objectStore('meta').add({ key: 'lookupKeys', version: LOOKUP_KEYS_VERSION });
      tx.objectStore('meta').add({ key: STATE_KEY, ready: true, generation, schemaVersion: DATABASE_SCHEMA_VERSION, revision: 1, sequence: 1, totals });
    });
    return { records: written, totals };
  } finally { database.close(); }
}

const LOGICAL = Object.freeze({ accounts: 'accounts', providerItems: 'items', userData: 'userData', canonical: 'editions', history: 'history' });
const validation = message => fail('storage-validation', message);
function userKey(key) {
  if (typeof key === 'string') { const at = key.indexOf(':'); key = at > 0 ? { kind: key.slice(0, at), ref: key.slice(at + 1) } : null; }
  if (!key || !USER_DATA_KINDS.includes(key.kind) || typeof key.ref !== 'string' || !key.ref) validation('userData key must be "<kind>:<ref>" or { kind, ref }.');
  return { kind: key.kind, ref: key.ref };
}
const addressOf = (store, key) => `${store}\u0000${JSON.stringify(key)}`;
const byId = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
const sorted = entries => Object.fromEntries([...entries].sort(byId));

/**
 * `runExclusive` is the queue shared with the rest of the background worker.
 * `settingsArea` keeps the few values that stay outside the library; they cannot be
 * saved together with library records, because no write covers both places.
 */
export function createIndexedDbStoreAdapter({ indexedDB: factory = globalThis.indexedDB, generation, runExclusive = null, settingsArea = null, settingsKeys = [INSTALL_SECRET_META_KEY], limits = LIMITS, onCommitted = () => {}, onDamaged = () => {} } = {}) {
  const Range = globalThis.IDBKeyRange, name = libraryDatabaseName(generation), external = new Set(settingsKeys);
  let opening = null, tail = Promise.resolve();
  const exclusive = runExclusive ?? (work => { const result = tail.then(work); tail = result.catch(() => {}); return result; });
  const range = (...prefix) => Range.bound(prefix, [...prefix, LAST]);

  const connect = () => opening ??= (async () => {
    const database = await openExisting(factory, name), forget = () => { opening = null; };
    database.onversionchange = () => { database.close(); forget(); }; database.onclose = forget;
    const state = await transact(database, ['meta'], 'readonly', tx => answer(tx.objectStore('meta').get(STATE_KEY))).catch(error => { database.close(); throw error; });
    if (!state?.ready || state.generation !== generation) { database.close(); fail('storage-not-found', 'The library database is incomplete.'); }
    return database;
  })().catch(error => { opening = null; throw error; });
  async function run(stores, mode, work) {
    const database = await connect();
    try { return await transact(database, stores, mode, work); }
    catch (error) {
      // Two cases in which nothing was saved and a second attempt is safe: the browser closed the connection
      // while it was idle, or it is Firefox after a full storage, where the next write may only delete.
      if ((error?.cause ?? error)?.name !== 'InvalidStateError') throw storageError(error);
      // A read that already delivered records is not repeated, because its caller has collected them.
      if (error instanceof StorageInterfaceError && mode !== 'readwrite') throw error;
      if (!(error instanceof StorageInterfaceError)) opening = null;
      return transact(await connect(), stores, mode, work).catch(again => { throw storageError(again); });
    }
  }
  const read = (stores, work) => run([stores].flat(), 'readonly', work);
  const readState = tx => answer(tx.objectStore('meta').get(STATE_KEY));
  const revisionOf = state => ({ epoch: state.revision, digest: `${generation}:${state.revision}`, schemaVersion: state.schemaVersion });

  /** A damaged record never hides the others. Asked for directly, it is reported instead of passing as "not found". */
  const usable = (store, row) => { if (row === undefined) return false; if (readable(store, row)) return true; try { onDamaged({ store, key: primary(store)(row) }); } catch { /* a listener cannot break reading */ } return false; };
  const direct = (store, row) => { if (row === undefined) return null; if (!usable(store, row)) fail('storage-corrupt', 'This saved record is damaged. Its content was kept.'); return row; };
  const shown = (store, row) => { if (!row) return null; return store === 'userData' || store === 'history' ? row.value : row; };
  const physicalKey = (store, key) => {
    if (store === 'userData') { const { kind, ref } = userKey(key); return [kind, ref]; }
    if (typeof key !== 'string' || !key) validation('A record key must be a non-empty string.');
    return store === 'history' ? ['providerHistory', key] : key;
  };
  async function page(store, index, bounds, wanted, cursor, limit, position, show = row => row, covered = true) {
    const size = Math.max(1, Math.min(500, Number.isSafeInteger(limit) ? limit : 100)), found = [];
    const start = typeof cursor === 'string' && cursor ? cursor : null;
    await read(store, async tx => {
      const base = tx.objectStore(store), source = index ? base.index(index) : base, prefix = bounds ?? [];
      const keyed = prefix.length || store === 'history', from = start === null ? prefix : [...prefix, start];
      const area = keyed ? Range.bound(from, [...prefix, LAST], start !== null) : start === null ? null : Range.lowerBound(start, true);
      await eachRow(source, area, row => { if (usable(store, row) && wanted(row)) found.push(row); return found.length <= size; }, covered ? size + 1 : BATCH, row => (keyed ? [...prefix, position(row)] : position(row)), Range);
    });
    const items = found.slice(0, size);
    return { items: items.map(show), nextCursor: found.length > size ? position(items.at(-1)) : null };
  }

  // --- Preparing a change -------------------------------------------------------------

  const accountStores = ['accounts', 'providers', 'meta'];
  async function loadAccounts(tx) {
    const [accounts, providers, spaces] = await Promise.all([answer(tx.objectStore('accounts').getAll()), answer(tx.objectStore('providers').getAll()), answer(tx.objectStore('meta').get('part:legacyProfileNamespaces'))]);
    return { accounts: new Map(accounts.map(row => [row.profileId, row])), providers: new Map(providers.map(row => [row.provider, row])), spaces: spaces?.value ?? {} };
  }
  const normalized = (item, account) => normalizeProviderItem({ ...item, observedAt: item?.observedAt ?? null }, typeof item?.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(), { profileKeySpace: account.keySpace });

  /** Would the complete validator accept this record on its own? */
  function sound(store, row, accounts) {
    if (!readable(store, row)) return false;
    try {
      if (store === 'items') { const account = accounts.get(row.profileId); return Boolean(account) && account.provider === row.provider && normalized(row, account).id === row.id; }
      const probe = createEmptyDatabase();
      if (store === 'accounts') { validateProviderProfiles({ [row.profileId]: row }); return true; }
      if (store === 'editions') probe.canonicalItems = { [row.id]: row };
      else if (store === 'userData') probe[row.kind] = { [row.ref]: row.value };
      else if (store === 'history') {
        if (row.kind === 'providerHistory') { const account = accounts.get(row.value.item.profileId); return Boolean(account) && account.provider === row.value.item.provider && normalized(row.value.item, account).recordRef === row.ref; }
        probe[row.kind] = { [row.ref]: row.value };
      }
      validateDatabase(probe); return true;
    } catch { return false; }
  }
  /** Takes the place of a damaged account while titles next to it are regrouped. Never saved. */
  const standIn = (id, items) => { const item = items.find(row => row.profileId === id); return { profileId: id, provider: item.provider, nickname: '', keySpace: item.id === profileItemKey(item.provider, item.providerItemId, id) ? id : '', state: {}, lastSelectedAt: null, provenance: 'unassigned' }; };

  /** Everything whose edition can change together with the given titles, found through indexes only. */
  async function related(tx, pending, seeds, mediaChanged, setAside) {
    const items = tx.objectStore('items'), keys = tx.objectStore('keys'), editions = tx.objectStore('editions'), decisions = tx.objectStore('userData').index('subject');
    const stored = new Map(), current = new Map(), refOf = new Map(), pendingKeys = new Map(), foundEditions = new Map(), foundDecisions = new Map(), damaged = [], seenEditions = new Set(), seenKeys = new Set(), done = new Set(), waiting = new Set(seeds);
    const pendingItems = pending.providerItems;
    for (const [ref, item] of pendingItems) if (item) { refOf.set(item.id, ref); for (const key of groupingKeys(item)) pendingKeys.set(key, [...(pendingKeys.get(key) ?? []), ref]); }
    const pendingDecisions = [...pending.userData.values()].filter(entry => entry.row && ['manualMatchDecisions', 'editionSeparations'].includes(entry.kind));
    const addIds = ids => Promise.all(ids.map(async id => { const ref = refOf.get(id) ?? await answer(items.index('id').getKey(id)); if (ref !== undefined && !done.has(ref)) waiting.add(ref); }));
    const addEdition = async edition => {
      if (!edition || seenEditions.has(edition.id)) return;
      seenEditions.add(edition.id);
      if (setAside.has(addressOf('editions', edition.id))) return;
      if (!readable('editions', edition)) { damaged.push(['editions', edition]); return; }
      foundEditions.set(edition.id, edition); await addIds(edition.providerItemIds);
    };
    const addDecision = async (row, all) => {
      const address = addressOf('userData', [row.kind, row.ref]);
      if (pending.userData.has(`${row.kind}:${row.ref}`) || setAside.has(address)) return;
      if (!readable('userData', row)) { damaged.push(['userData', row]); return; }
      foundDecisions.set(address, row);
      if (all || row.value.decision === 'same-edition') await addIds(row.subjects);
    };
    while (waiting.size) {
      const wave = [...waiting]; waiting.clear(); wave.forEach(ref => done.add(ref));
      await Promise.all(wave.map(async ref => {
        const [before, lookup, holder] = await Promise.all([answer(items.get(ref)), answer(keys.get(ref)), answer(editions.get(`edition:${ref}`))]);
        const aside = setAside.has(addressOf('items', ref)), broken = before && (aside || !readable('items', before));
        if (before) stored.set(ref, before);
        // A damaged record that is being replaced or removed is kept by prepare(); any other is set aside first.
        if (broken && !aside && !pendingItems.has(ref)) damaged.push(['items', before]);
        const now = pendingItems.has(ref) ? pendingItems.get(ref) : broken ? null : before;
        if (now) current.set(ref, now);
        const wanted = new Set([...(lookup?.keys ?? []).filter(key => !key.startsWith('id:')), ...(now ? groupingKeys(now) : [])]), ids = new Set([before?.id, now?.id].filter(id => typeof id === 'string'));
        await Promise.all([
          ...[...wanted].filter(key => !seenKeys.has(key)).map(async key => { seenKeys.add(key); for (const other of [...await answer(keys.index('key').getAllKeys(key)), ...(pendingKeys.get(key) ?? [])]) if (!done.has(other)) waiting.add(other); }),
          ...[...ids].map(async id => {
            await addEdition(await answer(editions.index('member').get(id)));
            for (const row of await answer(decisions.getAll(id))) if (row.kind === 'manualMatchDecisions' || row.kind === 'editionSeparations') await addDecision(row, mediaChanged.has(ref));
            for (const { row } of pendingDecisions) if (row.subjects.includes(id)) await addIds(row.subjects);
          }),
          addEdition(holder),
        ]);
      }));
    }
    return { stored, current, editions: foundEditions, decisions: foundDecisions, damaged };
  }

  /** Validate a change with the unchanged format 14 validator, on the affected records only. */
  async function prepare(pending, aside = new Map(), regroup = []) {
    const writes = new Map(), deletes = new Map(), before = new Map(), quarantine = new Map();
    const set = (store, row) => writes.set(addressOf(store, primary(store)(row)), [store, row]);
    const remove = (store, key) => deletes.set(addressOf(store, key), [store, key]);
    const setAside = (store, row, reason) => { const key = primary(store)(row); quarantine.set(addressOf(store, key), { store, key, reason, value: row }); before.set(addressOf(store, key), row); };
    const remember = (store, key, row) => { before.set(addressOf(store, key), row ?? null); return row; };
    for (const [, [store, row]] of aside) { setAside(store, row, 'Did not pass validation'); if (store !== 'accounts') remove(store, primary(store)(row)); }

    const touchesTitles = regroup.length || pending.providerItems.size || pending.canonical.size || [...pending.userData.values()].some(entry => ['manualMatchDecisions', 'editionSeparations'].includes(entry.kind)) || [...aside.values()].some(([store]) => ['items', 'editions', 'userData'].includes(store));
    const needsAccounts = touchesTitles || pending.accounts.size || pending.history.size;
    if (touchesTitles) await ensureLookupKeys();
    const mini = createEmptyDatabase();
    let accountData = null, scope = null, untouched = [];
    const seeds = new Set([...pending.providerItems.keys(), ...regroup]), mediaChanged = new Set();

    await read(['meta', 'accounts', 'providers', 'items', 'keys', 'editions', 'userData', 'history', 'feeds'], async tx => {
      const at = store => tx.objectStore(store), rowsById = ids => Promise.all(ids.map(async id => { const ref = await answer(at('items').index('id').getKey(id)); if (ref !== undefined) seeds.add(ref); }));
      if (needsAccounts) accountData = await loadAccounts(tx);
      // What the changed records looked like before.
      await Promise.all([
        ...[...pending.userData.values()].map(async ({ kind, ref }) => { const row = remember('userData', [kind, ref], await answer(at('userData').get([kind, ref]))); if (['manualMatchDecisions', 'editionSeparations'].includes(kind)) await rowsById(row?.subjects ?? []); }),
        ...[...pending.history.keys()].map(async ref => remember('history', ['providerHistory', ref], await answer(at('history').get(['providerHistory', ref])))),
        ...[...pending.accounts.keys()].map(async id => remember('accounts', id, accountData.accounts.get(id))),
        ...[...pending.canonical].map(async ([id, value]) => { const row = remember('editions', id, await answer(at('editions').get(id))); await rowsById([...(readable('editions', row) ? row.providerItemIds : []), ...(value?.providerItemIds ?? [])]); }),
      ]);
      for (const [store, row] of aside.values()) { if (store === 'items') seeds.add(row.recordRef); if (store === 'userData') await rowsById((row.subjects ?? []).filter(value => typeof value === 'string')); if (store === 'editions') seeds.add(String(row.id).slice('edition:'.length)); if (store === 'editions') await rowsById((Array.isArray(row.providerItemIds) ? row.providerItemIds : []).filter(value => typeof value === 'string')); }

      // Accounts
      const accounts = new Map(accountData?.accounts ?? []);
      for (const [id, value] of pending.accounts) { if (value) accounts.set(id, value); else accounts.delete(id); }
      for (const [id, value] of pending.accounts) {
        const old = accountData.accounts.get(id);
        if (value && old && readable('accounts', old) && (old.provider !== value.provider || old.keySpace !== value.keySpace)) validation('The store and identity of a saved account cannot change.');
        if (!value) {
          const [item, history, feed, proposal] = await Promise.all([answer(at('items').index('account').getKey(range(id))), answer(at('history').index('account').getKey(id)), answer(at('feeds').index('account').getKey(id)), answer(at('userData').index('subject').getAll(id))]);
          if (item !== undefined || history !== undefined) validation('Record belongs to an unknown provider profile.');
          if (feed !== undefined) validation('Companion feed belongs to an unknown Humble profile.');
          if (proposal.some(row => row.kind === 'ownershipProposals')) validation('Receipt belongs to an unknown provider profile.');
        }
      }
      if (accountData) accountData.current = accounts;

      // Titles: complete them the way the validator does, before their keys are used.
      for (const [ref, item] of pending.providerItems) {
        const old = remember('items', ref, await answer(at('items').get(ref)));
        if (!item) continue;
        const account = accounts.get(item.profileId);
        if (!account || account.provider !== item.provider) validation('Record belongs to an unknown provider profile.');
        if (!sound('accounts', account, accounts)) fail('storage-corrupt', 'The account of this title is damaged. Its content was kept.');
        let next; try { next = normalized(item, account); } catch (error) { fail('storage-validation', error.message, { cause: error }); }
        if (next.recordRef !== ref) validation('Provider item requires a valid recordRef.');
        if (next.id !== item.id) validation('Provider item id does not match its account.');
        pending.providerItems.set(ref, next);
        if (old && old.mediaType !== next.mediaType) mediaChanged.add(ref);
      }
      const identities = [...pending.providerItems.values()].filter(Boolean).map(item => item.id);
      if (new Set(identities).size !== identities.length) validation('Backup contains duplicate provider identities.');

      if (touchesTitles) {
        const changedIds = [...pending.userData.values()].filter(entry => entry.row && ['manualMatchDecisions', 'editionSeparations'].includes(entry.kind)).flatMap(entry => entry.row.subjects);
        await rowsById(changedIds); for (const [ref, item] of pending.providerItems) if (item && changedIds.includes(item.id)) seeds.add(ref);
        scope = await related(tx, pending, seeds, mediaChanged, new Set(aside.keys()));
        for (const [ref, row] of scope.stored) if (!before.has(addressOf('items', ref))) remember('items', ref, row);
        for (const row of scope.editions.values()) if (!before.has(addressOf('editions', row.id))) remember('editions', row.id, row);
        for (const row of scope.decisions.values()) remember('userData', [row.kind, row.ref], row);
      }
      // History entries that name a changed record, and records a changed entry names.
      for (const row of pending.history.values()) if (row?.value?.item) {
        const { item } = row.value, account = accounts.get(item.profileId);
        if (account && item.id !== profileItemKey(item.provider, item.providerItemId, account.keySpace)) validation('Provider item id does not match its account.');
      }
      const histories = new Map([...pending.history].filter(([, row]) => row)), named = new Set();
      for (const ref of new Set([...pending.providerItems.keys(), ...pending.history.keys()])) {
        for (const row of await answer(at('history').index('subject').getAll(ref))) if (row.kind === 'providerHistory' && row.ref !== ref && row.value?.duplicateOf === ref && !pending.history.has(row.ref)) histories.set(row.ref, row);
      }
      for (const row of histories.values()) if (row.value?.duplicateOf) named.add(row.value.duplicateOf);
      for (const ref of new Set([...named, ...histories.keys()])) {
        const item = pending.providerItems.has(ref) ? pending.providerItems.get(ref) : await answer(at('items').get(ref));
        if (item && histories.has(ref)) validation('Historical and current records share a reference.');
        if (item && !scope?.current.has(ref)) (accountData.witnesses ??= new Map()).set(ref, item);
        if (!histories.has(ref) && named.has(ref)) { const row = pending.history.has(ref) ? pending.history.get(ref) : await answer(at('history').get(['providerHistory', ref])); if (row) histories.set(ref, row); }
      }
      for (const [ref, item] of pending.providerItems) if (item) {
        const [history, feed, observation] = await Promise.all([answer(at('history').getKey(['providerHistory', ref])), answer(at('feeds').index('ref').getKey(ref)), answer(at('history').get(['kindleContentsObservations', ref]))]);
        if (history !== undefined && !pending.history.has(ref) || pending.history.get(ref)) validation('Historical and current records share a reference.');
        if (feed !== undefined) validation('A companion reminder reference collides with a library record.');
        if (observation && (item.provider !== 'kindle' || item.id !== observation.value?.providerItemId)) validation('Contents history belongs to another provider record.');
      }
      for (const [ref, row] of pending.history) if (row) {
        if (await answer(at('feeds').index('ref').getKey(ref)) !== undefined) validation('A companion reminder reference collides with a library record.');
      }
      mini.providerHistory = sorted([...histories].map(([ref, row]) => [ref, row.value]));
      untouched = [...histories.values()].filter(row => !pending.history.has(row.ref)).map(row => ['history', row]);
      if (pending.settings.has('ownershipPolicy')) mini.ownershipPolicy = pending.settings.get('ownershipPolicy');
    });

    if (scope?.damaged.length) return { again: scope.damaged };
    const witnesses = [...(accountData?.witnesses?.values() ?? [])], titles = [...(scope?.current.values() ?? []), ...witnesses];
    if (needsAccounts) {
      const accounts = accountData.current, used = new Set([...titles.map(item => item.profileId), ...Object.values(mini.providerHistory).map(entry => entry.item?.profileId)]);
      const damagedAccounts = [...accounts.values()].filter(row => !pending.accounts.has(row.profileId) && !sound('accounts', row, accounts));
      for (const row of damagedAccounts) { accounts.delete(row.profileId); if (titles.some(item => item.profileId === row.profileId)) accounts.set(row.profileId, standIn(row.profileId, titles)); else if (used.has(row.profileId)) fail('storage-corrupt', 'The account of this record is damaged. Its content was kept.'); }
      accountData.excluded = new Set(damagedAccounts.map(row => row.profileId));
      mini.providerProfiles = sorted(accounts);
      mini.providers = sorted([...accountData.providers].filter(([, row]) => readable('providers', row) && !accountData.excluded.has(row.state.activeProfileId)).map(([provider, row]) => [provider, row.state]));
      if (!pending.accounts.size) mini.providers = {};
      mini.legacyProfileNamespaces = accountData.excluded.size ? {} : accountData.spaces;
    }
    mini.providerItems = sorted(titles.map(item => [item.id, item]));
    for (const { kind, ref, row } of pending.userData.values()) if (row) (mini[kind] ??= {})[ref] = row.value;
    if (scope) {
      const editions = new Map([...scope.editions].map(([id, row]) => [id, row]));
      for (const [id, value] of pending.canonical) { if (value) editions.set(id, value); else editions.delete(id); }
      mini.canonicalItems = sorted(editions);
      for (const row of scope.decisions.values()) mini[row.kind][row.ref] = row.value;
      for (const kind of ['manualMatchDecisions', 'editionSeparations']) mini[kind] = sorted(Object.entries(mini[kind]));
      for (const [ref, row] of scope.stored) if (!pending.providerItems.has(ref)) untouched.push(['items', row]);
      for (const row of scope.editions.values()) if (!pending.canonical.has(row.id)) untouched.push(['editions', row]);
      for (const row of scope.decisions.values()) untouched.push(['userData', row]);
    }
    let valid;
    try { valid = validateDatabase(mini); }
    catch (error) {
      // A damaged neighbour must not block this change. It is set aside with its content; damaged input is still refused.
      const accounts = new Map(Object.entries(mini.providerProfiles)), broken = untouched.filter(([store, row]) => !sound(store, row, accounts));
      if (broken.length) return { again: broken };
      fail('storage-validation', error?.message ?? 'Transaction failed schema validation.', { cause: error });
    }

    // Only differences are written.
    const compare = (store, row, shape = value => value) => { const known = before.get(addressOf(store, primary(store)(row))); if (!known || !equalStoredJson(shape(known), shape(row))) set(store, row); };
    if (scope) {
      const own = new Set(witnesses.map(item => item.id));
      for (const item of Object.values(valid.providerItems)) {
        if (own.has(item.id)) continue;
        const known = scope.stored.get(item.recordRef);
        if (known && known.id !== item.id) remove('items', item.recordRef);
        compare('items', item);
        if (writes.has(addressOf('items', item.recordRef))) set('keys', keyRow(item));
      }
      for (const ref of scope.stored.keys()) if (!scope.current.has(ref)) { remove('items', ref); remove('keys', ref); }
      const witnessEditions = new Set(Object.values(valid.canonicalItems).filter(edition => edition.providerItemIds.every(id => own.has(id))).map(edition => edition.id));
      for (const edition of Object.values(valid.canonicalItems)) if (!witnessEditions.has(edition.id)) compare('editions', edition);
      for (const id of [...scope.editions.keys(), ...pending.canonical.keys()]) if (!Object.hasOwn(valid.canonicalItems, id)) remove('editions', id);
    }
    for (const kind of new Set([...pending.userData.values()].map(entry => entry.kind))) for (const [ref, value] of Object.entries(valid[kind])) compare('userData', userRow(kind, ref, value), row => row.value);
    for (const { kind, ref } of pending.userData.values()) if (!Object.hasOwn(valid[kind], ref)) remove('userData', [kind, ref]);
    for (const [ref, row] of pending.history) { if (row) compare('history', historyRow('providerHistory', ref, valid.providerHistory[ref]), value => value.value); else remove('history', ['providerHistory', ref]); }
    if (pending.accounts.size) {
      for (const [id, value] of pending.accounts) { if (value) compare('accounts', valid.providerProfiles[id]); else remove('accounts', id); }
      for (const [provider, state] of Object.entries(valid.providers)) { remember('providers', provider, accountData.providers.get(provider)); compare('providers', providerRow(provider, state)); }
      if (!accountData.excluded.size && !equalStoredJson(valid.legacyProfileNamespaces, accountData.spaces)) set('meta', { key: 'part:legacyProfileNamespaces', value: valid.legacyProfileNamespaces });
    }
    if (pending.settings.has('ownershipPolicy')) set('meta', { key: 'part:ownershipPolicy', value: valid.ownershipPolicy });
    // Replacing or removing a damaged record keeps the original.
    for (const address of new Set([...writes.keys(), ...deletes.keys()])) { const old = before.get(address), store = address.split('\u0000')[0]; if (old && ['items', 'accounts', 'editions', 'userData', 'history'].includes(store) && !readable(store, old) && !quarantine.has(address)) setAside(store, old, 'Damaged record was replaced'); }
    // The validator can move a decision to its normal key; that place may be taken.
    const unknown = [...writes].filter(([address, [store]]) => (store === 'userData' || store === 'items') && !before.has(address));
    if (unknown.length) await read(['userData', 'items'], tx => Promise.all(unknown.map(async ([, [store, row]]) => remember(store, primary(store)(row), await answer(tx.objectStore(store).get(primary(store)(row)))))));
    return { writes, deletes, before, quarantine, usesKeys: Boolean(touchesTitles), affected: scope?.current.size ?? 0 };
  }

  /** Lookup keys that are missing or were built by other rules are rebuilt before they are trusted. */
  async function ensureLookupKeys() {
    if ((await read('meta', tx => answer(tx.objectStore('meta').get('lookupKeys'))))?.version === LOOKUP_KEYS_VERSION) return;
    await run(['keys', 'meta'], 'readwrite', async tx => { tx.objectStore('meta').delete('lookupKeys'); tx.objectStore('keys').clear(); });
    for (let last = null; ;) {
      // Both stores in one transaction, so a title saved elsewhere at the same time keeps its newer keys.
      const rows = await run(['items', 'keys'], 'readwrite', async tx => {
        const group = await answer(tx.objectStore('items').getAll(last === null ? null : Range.lowerBound(last, true), BATCH));
        for (const item of group) if (readable('items', item)) tx.objectStore('keys').put(keyRow(item));
        return group;
      });
      if (rows.length < BATCH) break;
      last = rows.at(-1).recordRef;
    }
    await run(['meta'], 'readwrite', async tx => { tx.objectStore('meta').put({ key: 'lookupKeys', version: LOOKUP_KEYS_VERSION }); });
  }

  // --- Saving a change ----------------------------------------------------------------

  async function commit(pending, base, extra) {
    const libraryChanged = ['accounts', 'providerItems', 'userData', 'canonical', 'history', 'settings'].some(store => pending[store].size) || extra.aside.size > 0 || extra.regroup?.length > 0;
    let plan = { writes: new Map(), deletes: new Map(), before: new Map(), quarantine: new Map(), affected: 0 };
    if (libraryChanged) for (const aside = new Map(extra.aside); ;) {
      plan = await prepare(pending, aside, extra.regroup);
      if (!plan.again) break;
      const known = aside.size; for (const [store, row] of plan.again) aside.set(addressOf(store, primary(store)(row)), [store, row]);
      if (aside.size === known) fail('storage-corrupt', 'Damaged records next to this change could not be set aside.');
    }
    for (const [key, value] of pending.meta) { const address = addressOf('meta', `app:${key}`); if (value === undefined) plan.deletes.set(address, ['meta', `app:${key}`]); else plan.writes.set(address, ['meta', { key: `app:${key}`, value }]); }
    const totals = structuredClone(base.totals), touched = new Set([...plan.writes.values(), ...plan.deletes.values()].map(([store]) => store));
    for (const address of new Set([...plan.writes.keys(), ...plan.deletes.keys()])) { const [store] = plan.writes.get(address) ?? plan.deletes.get(address); countRow(totals, store, plan.before.get(address), -1); countRow(totals, store, plan.writes.get(address)?.[1], 1); }
    for (const [part, [most, message]] of Object.entries(limits)) if (totals[part] > most && totals[part] > base.totals[part]) validation(message);
    const stages = extra.staged.size || extra.finishedScans.size;
    if (!touched.size && !libraryChanged && !stages) return { state: base, records: 0, affected: 0 };

    const state = { ...base, totals, sequence: base.sequence + 1, revision: base.revision + (libraryChanged ? 1 : 0) }, setAsideAt = new Date().toISOString();
    await run([...new Set(['meta', ...touched, ...(plan.quarantine.size ? ['quarantine'] : []), ...(stages ? ['work'] : [])])], 'readwrite', async tx => {
      const now = await readState(tx);
      if (!now?.ready || now.generation !== base.generation || now.sequence !== base.sequence) fail('storage-conflict', 'The library was changed by another page or background process.', { retryable: true });
      if (plan.usesKeys && (await answer(tx.objectStore('meta').get('lookupKeys')))?.version !== LOOKUP_KEYS_VERSION) fail('storage-conflict', 'The lookup keys are being rebuilt.', { retryable: true });
      for (const { store, key, reason, value } of plan.quarantine.values()) tx.objectStore('quarantine').add({ store, key, reason, setAsideAt, value });
      // Removals first: a title may take over the identity of the record it replaces.
      for (const [store, key] of plan.deletes.values()) tx.objectStore(store).delete(key);
      for (const [store, row] of plan.writes.values()) tx.objectStore(store).put(row);
      for (const scan of extra.finishedScans) tx.objectStore('work').delete(range('staged', scan));
      for (const [scan, rows] of extra.staged) for (let part = 0; part * BATCH < rows.length; part++) tx.objectStore('work').put({ kind: 'staged', id: scan, batch: state.sequence, part, rows: rows.slice(part * BATCH, (part + 1) * BATCH) });
      tx.objectStore('meta').put(state);
    });
    if (libraryChanged) try { onCommitted({ revision: revisionOf(state), changed: [...new Set([...plan.writes.values()].map(([store, row]) => [store, primary(store)(row)]).concat([...plan.deletes.values()]))] }); } catch { /* a listener cannot undo a saved change */ }
    return { state, records: plan.writes.size + plan.deletes.size, affected: plan.affected, setAside: plan.quarantine.size };
  }

  const emptyChange = () => ({ accounts: new Map(), providerItems: new Map(), userData: new Map(), canonical: new Map(), history: new Map(), settings: new Map(), meta: new Map() });
  const requireSettings = () => settingsArea ?? validation('This value is kept outside the library, but no settings storage was provided.');
  const readSetting = async key => clone((await requireSettings().get({ [key]: null }))[key] ?? null);
  const metaKey = key => { if (typeof key !== 'string' || !key || key === DATABASE_STORAGE_KEY) validation('Meta key must be a non-empty non-database key.'); return key; };

  async function transaction(spec, work) {
    const allowed = new Set(spec.stores), base = await read('meta', readState), expected = spec.expectedRevision;
    if (expected !== undefined && expected !== null) {
      const now = revisionOf(base);
      if (Number.isSafeInteger(expected.epoch) && expected.epoch !== now.epoch || typeof expected.digest === 'string' && expected.digest && expected.digest !== now.digest) fail('storage-conflict', 'The library was changed in the meantime.', { retryable: true });
    }
    const pending = emptyChange(), pendingRefs = new Map(), settings = new Map(), staged = new Map(), finishedScans = new Set();
    let open = true;
    const guard = store => { if (!open) fail('storage-aborted', 'This transaction has already finished.'); if (!allowed.has(store)) validation(`Store "${store}" was not declared in transaction.`); };
    const library = store => LOGICAL[store] ?? validation(`Store "${store}" is not available in a library transaction.`);
    const visible = (store, value) => (value ? clone(store === 'userData' ? value.row?.value : store === 'history' ? value.value : value) : null);
    const pendingKey = (store, key) => (store === 'userData' ? (({ kind, ref }) => `${kind}:${ref}`)(userKey(key)) : key);
    async function getMany(store, keys) {
      guard(store);
      if (store === 'meta') return Promise.all(keys.map(async key => { metaKey(key); const local = external.has(key) ? settings : pending.meta; if (local.has(key)) return clone(local.get(key)); return external.has(key) ? readSetting(key) : clone((await read('meta', tx => answer(tx.objectStore('meta').get(`app:${key}`))))?.value ?? null); }));
      if (store === 'settings') return Promise.all(keys.map(async key => (key !== 'ownershipPolicy' ? null : pending.settings.has(key) ? clone(pending.settings.get(key)) : (await read('meta', tx => answer(tx.objectStore('meta').get('part:ownershipPolicy'))))?.value ?? null)));
      const physical = library(store), rows = await read(physical, tx => Promise.all(keys.map(key => (pending[store].has(pendingKey(store, key)) ? undefined : answer(tx.objectStore(physical).get(physicalKey(store, key)))))));
      return keys.map((key, index) => (pending[store].has(pendingKey(store, key)) ? visible(store, pending[store].get(pendingKey(store, key))) : clone(shown(physical, direct(physical, rows[index])) ?? undefined)));
    }
    async function putMany(store, values) {
      guard(store);
      if (store === 'meta') { for (const value of values) (external.has(metaKey(value?.key)) ? settings : pending.meta).set(value.key, clone(value.value)); return; }
      if (store === 'settings') { for (const value of values) { if (value?.key !== 'ownershipPolicy') validation('Only settings key "ownershipPolicy" is writable in a library transaction.'); pending.settings.set(value.key, clone(value.value)); } return; }
      library(store);
      if (store === 'accounts') for (const value of values) { const id = value?.profileId ?? value?.accountId; if (!id) validation('Account record requires profileId.'); pending.accounts.set(id, clone(value)); }
      if (store === 'canonical') for (const value of values) { if (!value?.id) validation('Canonical item requires id.'); pending.canonical.set(value.id, clone(value)); }
      if (store === 'history') for (const value of values) { const key = value?.key ?? value?.item?.recordRef; if (!key) validation('History record requires key or item.recordRef.'); pending.history.set(key, historyRow('providerHistory', key, clone(value))); }
      if (store === 'userData') for (const value of values) { const { kind, ref } = userKey(value); pending.userData.set(`${kind}:${ref}`, { kind, ref, row: userRow(kind, ref, clone(value.data ?? value.value)) }); }
      if (store === 'providerItems') {
        for (const value of values) if (!value?.id || !value?.recordRef) validation('Provider item requires id and recordRef.');
        // One identity has one record: a new reference takes the place of the old one.
        const holders = await read('items', tx => Promise.all(values.map(value => answer(tx.objectStore('items').index('id').getKey(value.id)))));
        values.forEach((value, index) => {
          if (holders[index] !== undefined && holders[index] !== value.recordRef && pending.providerItems.get(holders[index])?.id === undefined) pending.providerItems.set(holders[index], null);
          const earlier = pendingRefs.get(value.id);
          if (earlier !== undefined && earlier !== value.recordRef && pending.providerItems.get(earlier)?.id === value.id) pending.providerItems.set(earlier, null);
          pendingRefs.set(value.id, value.recordRef); pending.providerItems.set(value.recordRef, clone(value));
        });
      }
    }
    async function stagedRows(scan) {
      const saved = []; if (!finishedScans.has(scan)) await read('work', tx => eachRow(tx.objectStore('work'), range('staged', scan), row => { saved.push(...row.rows); }, 20, primary('work'), Range));
      return [...saved, ...(staged.get(scan) ?? [])];
    }
    const tx = {
      stores: Object.freeze([...allowed]),
      get: async (store, key) => (await getMany(store, [key]))[0],
      getMany,
      put: (store, value) => putMany(store, [value]),
      putMany,
      async delete(store, key) {
        guard(store);
        if (store === 'meta') { (external.has(metaKey(key)) ? settings : pending.meta).set(key, undefined); return; }
        if (store === 'settings') validation('Library settings cannot be deleted.');
        library(store);
        if (store === 'userData') { const { kind, ref } = userKey(key); pending.userData.set(`${kind}:${ref}`, { kind, ref, row: null }); } else { physicalKey(store, key); pending[store].set(key, null); }
      },
      /** Reads a whole store. Offered for small stores and complete exports, not for single changes. */
      async getAll(store) {
        guard(store);
        if (!['accounts', 'providerItems', 'canonical', 'history'].includes(store)) validation(`getAll is not supported for store "${store}".`);
        const physical = library(store), rows = new Map();
        await read(physical, inner => eachRow(inner.objectStore(physical), store === 'history' ? range('providerHistory') : null, row => { if (usable(physical, row)) rows.set(store === 'history' ? row.ref : primary(physical)(row), row); }, BATCH, primary(physical), Range));
        for (const [key, value] of pending[store]) { if (value) rows.set(key, value); else rows.delete(key); }
        return [...rows].map(([ref, row]) => (store === 'history' ? { ref, ...clone(row.value) } : clone(row)));
      },
      async stageBatch(scan, rows) { guard('syncStaging'); if (typeof scan !== 'string' || !scan) validation('stageBatch requires a scanId.'); staged.set(scan, [...(staged.get(scan) ?? []), ...rows.map(clone)]); },
      async commitStagedScan(scan) { guard('syncStaging'); guard('providerItems'); const rows = await stagedRows(scan); if (rows.length) await putMany('providerItems', rows); staged.delete(scan); finishedScans.add(scan); },
      async abortStagedScan(scan) { guard('syncStaging'); staged.delete(scan); finishedScans.add(scan); },
    };
    let result;
    try { result = await work(tx); }
    catch (error) { throw error instanceof StorageInterfaceError ? error : new StorageInterfaceError('storage-aborted', error?.message ?? 'Transaction aborted.', { cause: error }); }
    finally { open = false; }

    const inLibrary = Object.values(pending).some(changes => changes.size) || staged.size || finishedScans.size;
    if (settings.size) {
      // No write covers both places, so such a change is refused instead of being half saved.
      if (inLibrary) validation('Library records and values kept outside the library cannot be saved together.');
      const area = requireSettings(), removed = [...settings].filter(([, value]) => value === undefined).map(([key]) => key), saved = Object.fromEntries([...settings].filter(([, value]) => value !== undefined));
      if (removed.length && Object.keys(saved).length) validation('Values kept outside the library are saved or removed in separate steps.');
      try { if (removed.length) await area.remove(removed); else await area.set(saved); } catch (error) { throw storageError(error); }
      return { result, revision: revisionOf(base) };
    }
    const { state } = await commit(pending, base, { staged, finishedScans, aside: new Map() });
    return { result, revision: revisionOf(state) };
  }

  const adapter = Object.freeze({
    backend: 'indexeddb-v1',
    getRevision: async () => revisionOf(await read('meta', readState)),
    async getMeta(key) {
      if (typeof key !== 'string' || !key) validation('Meta key must be a non-empty string.');
      return external.has(key) ? readSetting(key) : (await read('meta', tx => answer(tx.objectStore('meta').get(`app:${key}`))))?.value ?? null;
    },
    getAccount: async id => direct('accounts', await read('accounts', tx => answer(tx.objectStore('accounts').get(physicalKey('accounts', id))))),
    listAccounts: async provider => (await read('accounts', tx => answer(provider ? tx.objectStore('accounts').index('provider').getAll(provider) : tx.objectStore('accounts').getAll()))).filter(row => usable('accounts', row)),
    getItem: async ref => direct('items', await read('items', tx => answer(tx.objectStore('items').get(physicalKey('providerItems', ref))))),
    getItemByProviderKey: async (...key) => direct('items', await read('items', tx => answer(tx.objectStore('items').index('native').get(key)))),
    async queryItems(filter = {}, cursor = null, limit = 100) {
      const [index, prefix] = filter.accountId ? ['account', filter.accountId] : filter.provider ? ['provider', filter.provider] : filter.mediaType ? ['media', filter.mediaType] : [];
      const wanted = item => (!filter.provider || item.provider === filter.provider) && (!filter.accountId || item.profileId === filter.accountId) && (!filter.mediaType || item.mediaType === filter.mediaType) && (!filter.ownership || item.ownership === filter.ownership);
      return page('items', index, prefix === undefined ? [] : [prefix], wanted, cursor, limit, item => item.recordRef, undefined, Object.entries(filter).filter(([, value]) => value).length <= 1 && !filter.ownership);
    },
    async queryByIdentifier(mediaType, namespace, value) {
      if (!value || !['isbn', 'asin', 'steamAppId', 'workId'].includes(namespace)) return [];
      await ensureLookupKeys();
      const rows = await read(['keys', 'items'], async tx => Promise.all((await answer(tx.objectStore('keys').index('key').getAllKeys(`id:${namespace}:${value}`))).map(ref => answer(tx.objectStore('items').get(ref)))));
      return rows.filter(row => usable('items', row) && (!mediaType || row.mediaType === mediaType)).sort((a, b) => byId([a.id], [b.id]));
    },
    async getUserData(kind, ref) { if (!USER_DATA_KINDS.includes(kind)) validation(`Unknown userData kind: ${kind}`); return typeof ref === 'string' && ref ? direct('userData', await read('userData', tx => answer(tx.objectStore('userData').get([kind, ref]))))?.value ?? null : null; },
    async listUserData(kind, filter = {}) {
      if (!USER_DATA_KINDS.includes(kind)) validation(`Unknown userData kind: ${kind}`);
      const rows = await read('userData', tx => answer(tx.objectStore('userData').getAll(filter.recordRef ? Range.only([kind, filter.recordRef]) : range(kind))));
      return rows.filter(row => usable('userData', row)).map(({ ref, value }) => ({ kind, ref, value }));
    },
    async listHistory(recordRef, cursor = null, limit = 100) {
      const show = ({ ref, value }) => ({ ref, ...value });
      if (!recordRef) return page('history', null, ['providerHistory'], () => true, cursor, limit, row => row.ref, show);
      const row = await read('history', tx => answer(tx.objectStore('history').get(['providerHistory', recordRef])));
      return { items: usable('history', row) && !(cursor && row.ref <= cursor) ? [show(row)] : [], nextCursor: null };
    },
    async listScanRuns(accountId, limit = 20) {
      return (await read('work', tx => answer(tx.objectStore('work').getAll(range('scan'))))).filter(({ value }) => !accountId || value?.profileId === accountId).slice(0, Math.max(1, Math.min(100, limit))).map(({ id, value }) => ({ provider: id, ...value }));
    },
    async listCompanionFeeds(provider) {
      const build = createAssembler(), rows = await read('feeds', tx => answer(tx.objectStore('feeds').getAll()));
      for (const row of rows) if (usable('feeds', row)) build.add('feeds', row);
      return Object.entries(build.finish().companionFeeds ?? {}).filter(([, feed]) => !provider || feed.provider === provider).map(([id, feed]) => ({ id, ...feed }));
    },
    getCanonicalView: async ref => direct('editions', await read('editions', tx => answer(tx.objectStore('editions').get(`edition:${ref}`)))),
    runTransaction(spec, work) {
      if (!Array.isArray(spec?.stores) || !spec.stores.length) return Promise.reject(new StorageInterfaceError('storage-validation', 'Transaction must declare at least one logical store.'));
      const unknown = spec.stores.find(store => !LOGICAL_STORES.includes(store));
      if (unknown !== undefined) return Promise.reject(new StorageInterfaceError('storage-validation', `Unknown logical store: ${unknown}`));
      if (typeof work !== 'function') return Promise.reject(new StorageInterfaceError('storage-validation', 'Transaction work callback must be a function.'));
      return exclusive(() => transaction(spec, work));
    },

    // --- Beyond the logical interface: whole-library steps for migration, backup and maintenance ---

    /** The complete library in format 14, from one consistent view. Damaged records are left out and reported. */
    async readLibrary() {
      const build = createAssembler(), damaged = [];
      await read(LIBRARY_STORES, async tx => { for (const store of LIBRARY_STORES) await eachRow(tx.objectStore(store), null, row => { if (readable(store, row)) build.add(store, row); else damaged.push({ store, key: primary(store)(row) }); }, BATCH, primary(store), Range); });
      return { library: build.finish(), damaged };
    },
    /**
     * One small step of a complete check. Records that fail are set aside with their original content,
     * and titles without an edition get one. Editions are checked before titles for that reason.
     */
    checkRecords({ store = 'items', after = null, limit = 200 } = {}) {
      if (!['items', 'editions', 'userData', 'history'].includes(store)) return Promise.reject(new StorageInterfaceError('storage-validation', `Store "${store}" cannot be checked in steps.`));
      return exclusive(async () => {
        const base = await read('meta', readState), { rows, accounts } = await read([...new Set([store, ...accountStores])], async tx => ({ accounts: (await loadAccounts(tx)).accounts, rows: await answer(tx.objectStore(store).getAll(after === null ? null : Range.lowerBound(after, true), limit)) }));
        // Titles of a damaged account stay where they are; the account is the problem.
        const blamed = row => { const id = store === 'items' ? row.profileId : store === 'history' ? row.value?.item?.profileId : undefined; return id !== undefined && accounts.has(id) && !sound('accounts', accounts.get(id), accounts); };
        const broken = rows.filter(row => !sound(store, row, accounts) && !(readable(store, row) && blamed(row)));
        const alone = store !== 'items' ? [] : (await read('editions', tx => Promise.all(rows.map(async row => (broken.includes(row) || row.mediaType === 'game-addon' || await answer(tx.objectStore('editions').index('member').getKey(row.id)) !== undefined ? null : row.recordRef))))).filter(Boolean);
        if (broken.length || alone.length) await commit(emptyChange(), base, { staged: new Map(), finishedScans: new Set(), regroup: alone, aside: new Map(broken.map(row => [addressOf(store, primary(store)(row)), [store, row]])) });
        return { checked: rows.length, setAside: broken.map(primary(store)), regrouped: alone.length, next: rows.length < limit ? null : primary(store)(rows.at(-1)) };
      });
    },
    listQuarantine: (limit = 100) => read('quarantine', tx => answer(tx.objectStore('quarantine').getAll(null, limit))),
    async close() { const current = opening; opening = null; (await current?.catch(() => null))?.close(); },
  });
  validateStorageAdapter(adapter);
  return adapter;
}
