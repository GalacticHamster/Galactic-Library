// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * The database of one library generation: opening, transactions, errors, and writing,
 * comparing and deleting complete generations.
 */
import { DATABASE_SCHEMA_VERSION } from '../lib/constants.js';
import { equalStoredJson } from '../lib/data-equality.js';
import { StorageInterfaceError } from '../lib/storage-interface.js';
import { LIBRARY_DATABASE_VERSION, LIBRARY_STORES, STATE_KEY, STORE_LAYOUT, countRow, createStores, emptyTotals, isPlainEdition, splitLibrary } from '../lib/library-records.js';

const PREFIX = 'galactic-library-', GENERATION = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
export const BATCH = 1000, LAST = [];
export const libraryDatabaseName = generation => {
  if (!GENERATION.test(generation ?? '')) throw new StorageInterfaceError('storage-validation', 'Invalid library generation.');
  return PREFIX + generation;
};
export const fail = (code, message, options) => { throw new StorageInterfaceError(code, message, options); };
export const answer = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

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

export function openDatabase(factory, name, create) {
  return new Promise((resolve, reject) => {
    let settled = false, missing = false;
    const request = factory.open(name, LIBRARY_DATABASE_VERSION), refuse = error => { settled = true; reject(error); };
    request.onupgradeneeded = event => {
      // Opening a database that does not exist must never leave an empty library behind.
      if (event.oldVersion === 0 && !create) { missing = true; request.transaction.abort(); return; }
      createStores(request.result);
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
export async function openExisting(factory, name) {
  for (const wait of [100, 400, 0]) {
    try { return await openDatabase(factory, name, false); }
    catch (error) { if (!wait || error?.cause?.name !== 'UnknownError') throw error; }
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

/**
 * Run requests in one transaction. Success is reported only after `complete`. `durability`: everything of the library is on
 * the disk then. Only data that can be calculated again is saved 'relaxed': a power failure may take back its last steps.
 * `signal`: gives the transaction up, also one that the browser does not answer.
 */
export async function transact(database, stores, mode, work, durability = 'strict', signal = null) {
  signal?.throwIfAborted();
  const transaction = mode === 'readwrite' ? database.transaction(stores, mode, { durability }) : database.transaction(stores, mode);
  const finished = new Promise((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = () => reject(transaction.error); });
  finished.catch(() => {});
  const giveUp = () => { try { transaction.abort(); } catch { /* already finished */ } }; signal?.addEventListener('abort', giveUp, { once: true }); void finished.catch(() => {}).then(() => signal?.removeEventListener('abort', giveUp));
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
export async function eachRow(source, range, visit, size = BATCH, position = row => row, Range = globalThis.IDBKeyRange) {
  const upper = range?.upper, open = range?.upperOpen;
  for (let current = range; ;) {
    const rows = await answer(source.getAll(current ?? null, size));
    for (const row of rows) if (await visit(row) === false) return;
    if (rows.length < size) return;
    const last = position(rows.at(-1));
    current = upper === undefined ? Range.lowerBound(last, true) : Range.bound(last, upper, true, open);
  }
}
export const primary = store => row => { const path = STORE_LAYOUT[store].keyPath; return Array.isArray(path) ? path.map(name => row[name]) : row[path]; };

/**
 * Delete one generation. Open pages are asked to let go. When one does not, waiting ends after
 * `patience`; the browser still deletes the database as soon as the last connection is closed.
 * Until then every further request for this database waits without any event, so there is a limit
 * for that case as well.
 */
export function deleteLibraryDatabase(factory, generation, { patience = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(libraryDatabaseName(generation)), giveUp = () => reject(new StorageInterfaceError('storage-aborted', 'Another Galactic Library page still uses the old data. Close other library pages.', { retryable: true })); let timer = setTimeout(giveUp, 6 * patience);
    request.onsuccess = () => { clearTimeout(timer); resolve(); };
    request.onerror = () => { clearTimeout(timer); reject(storageError(request.error)); };
    request.onblocked = () => { clearTimeout(timer); timer = setTimeout(giveUp, patience); };
  });
}
/** Generations that exist in this browser, or null when the browser does not tell. */
export async function listLibraryGenerations(factory) {
  if (typeof factory.databases !== 'function') return null;
  return (await factory.databases()).map(entry => entry.name).filter(name => name?.startsWith(PREFIX) && GENERATION.test(name.slice(PREFIX.length))).map(name => name.slice(PREFIX.length));
}

// --- The note of a Clear ------------------------------------------------------------------
//
// Extension storage in Chrome can lose its last steps with the power, and with them the fact that everything was
// cleared. A database keeps what it has confirmed. Its name is no generation, so it is never taken for a library.
const CLEARED = PREFIX + 'cleared';
const openNote = factory => new Promise((resolve, reject) => { const request = factory.open(CLEARED, 1); request.onupgradeneeded = () => request.result.createObjectStore('notes'); request.onsuccess = () => { request.result.onversionchange = () => request.result.close(); resolve(request.result); }; request.onerror = () => reject(storageError(request.error)); request.onblocked = () => reject(new StorageInterfaceError('storage-aborted', 'The note is in use.', { retryable: true })); });
export async function writeClearNote(factory, note) { const database = await openNote(factory); try { await transact(database, ['notes'], 'readwrite', async tx => { tx.objectStore('notes').put(note, 'clear'); }); } finally { database.close(); } }
/** The note, or null. A browser that does not list its databases has none. */
export async function readClearNote(factory) {
  if (typeof factory.databases !== 'function' || !(await factory.databases()).some(({ name }) => name === CLEARED)) return null;
  const database = await openNote(factory); try { return await transact(database, ['notes'], 'readonly', tx => answer(tx.objectStore('notes').get('clear'))) ?? null; } finally { database.close(); }
}
export const deleteClearNote = factory => new Promise((resolve, reject) => { const request = factory.deleteDatabase(CLEARED); request.onsuccess = () => resolve(); request.onerror = () => reject(storageError(request.error)); request.onblocked = () => reject(new StorageInterfaceError('storage-aborted', 'The note is in use.', { retryable: true })); });

// --- Writing a complete library ---------------------------------------------------------
//
// Measured (docs/architecture/phase3b-migration.md): the time depends on the number of records and
// index entries, not on their size, and strict durability costs nothing noticeable in groups of
// this size. Every group is therefore strict, and nothing relies on a later write to save an earlier one.
const LOAD_BATCH = 2500, LOAD_KEY = 'load';
/** A generation that is being written is let go when the work on it is given up. */
const openFor = async (factory, generation, create, signal) => { signal?.throwIfAborted(); const database = await openDatabase(factory, libraryDatabaseName(generation), create); if (signal?.aborted) { database.close(); signal.throwIfAborted(); } signal?.addEventListener('abort', () => database.close(), { once: true }); return database; };

/**
 * Copy a validated format 14 library into an inactive generation. Each group is saved together
 * with its position. With the same `source` an interrupted copy continues there. The database
 * cannot be opened as a library before `sealLibraryGeneration`.
 */
export async function loadLibraryGeneration(factory, generation, library, { source = null, scanRuns = {}, onProgress = () => {}, batchSize = LOAD_BATCH, signal = null } = {}) {
  const database = await openFor(factory, generation, true, signal);
  try {
    const { known, count } = await transact(database, ['meta'], 'readonly', async tx => ({ known: await answer(tx.objectStore('meta').get(LOAD_KEY)), count: await answer(tx.objectStore('meta').count()) }));
    if (count && (!known || source === null || known.source !== source)) fail('storage-conflict', 'This library generation already exists.');
    if (known?.complete) return { records: known.written, totals: known.totals, resumedAt: known.written };
    const skip = known?.written ?? 0, totals = known?.totals ?? emptyTotals(); let position = 0, batch = [];
    const flush = async complete => {
      const rows = batch; batch = [];
      await transact(database, [...new Set(['meta', ...rows.map(([store]) => store)])], 'readwrite', async tx => {
        for (const [store, row] of rows) tx.objectStore(store).add(row);
        tx.objectStore('meta').put({ key: LOAD_KEY, source, written: position, totals, complete });
      }, 'strict', signal);
      await onProgress(position);
    };
    for (const [store, row] of splitLibrary(library)) {
      if (position++ < skip) continue;
      countRow(totals, store, row, 1); batch.push([store, row]);
      if (batch.length >= batchSize) await flush(false);
    }
    for (const [provider, run] of Object.entries(scanRuns)) batch.push(['work', { kind: 'scan', id: provider, batch: 0, part: 0, value: run }]);
    await flush(true);
    return { records: position, totals, resumedAt: skip };
  } finally { database.close(); }
}

/** Read an inactive generation back and compare every record with the source library. */
export async function verifyLibraryGeneration(factory, generation, library, { onProgress = () => {}, signal = null } = {}) {
  const Range = globalThis.IDBKeyRange, database = await openFor(factory, generation, false, signal), expected = splitLibrary(library); let next = expected.next(), checked = 0;
  const differs = store => fail('storage-corrupt', `The copied library does not match the original (${store}).`);
  try {
    const load = await transact(database, ['meta'], 'readonly', tx => answer(tx.objectStore('meta').get(LOAD_KEY)));
    if (!load?.complete) differs('unfinished copy');
    for (const store of LIBRARY_STORES) {
      const key = primary(store), group = after => transact(database, [store], 'readonly', tx => answer(tx.objectStore(store).getAll(after === null ? null : Range.lowerBound(after, true), LOAD_BATCH)), 'strict', signal);
      for (let pending = group(null); pending;) {
        const rows = await pending; pending = rows.length < LOAD_BATCH ? null : group(key(rows.at(-1))); pending?.catch(() => {});
        for (const row of rows) {
          if (store === 'meta' && row.key === LOAD_KEY) continue;
          if (next.done || next.value[0] !== store || !equalStoredJson(next.value[1], row)) differs(store);
          next = expected.next(); checked++;
        }
        await onProgress(checked);
      }
      if (!next.done && next.value[0] === store) differs(store);
    }
    if (!next.done) differs(next.value[0]);
    // The records are right; the indexes that find them must be complete as well.
    const found = await transact(database, ['items', 'editions'], 'readonly', async tx => ({ id: await answer(tx.objectStore('items').index('id').count()), account: await answer(tx.objectStore('items').index('account').count()), member: await answer(tx.objectStore('editions').index('member').count()) }));
    let members = 0; for (const edition of Object.values(library.canonicalItems ?? {})) if (!isPlainEdition(edition, library.providerItems)) members += new Set(edition.providerItemIds).size;
    if (found.id !== load.totals.items || found.account !== load.totals.items || found.member !== members) differs('index');
    return { checked };
  } finally { database.close(); }
}

/** Keep records a repair could not use, with their original content, in the new generation. */
export async function setAsideInGeneration(factory, generation, rows, setAsideAt) {
  const database = await openDatabase(factory, libraryDatabaseName(generation), false);
  try { await transact(database, ['quarantine'], 'readwrite', async tx => { for (const row of rows) tx.objectStore('quarantine').add({ setAsideAt, ...row }); }); }
  finally { database.close(); }
}

/** The last step: from now on the generation can be opened as a library. */
export async function sealLibraryGeneration(factory, generation, { signal = null } = {}) {
  const database = await openFor(factory, generation, false, signal);
  try {
    await transact(database, ['meta'], 'readwrite', async tx => {
      const meta = tx.objectStore('meta'), load = await answer(meta.get(LOAD_KEY));
      if (!load?.complete) { if ((await answer(meta.get(STATE_KEY)))?.ready) return; fail('storage-not-found', 'The library database is incomplete.'); }
      meta.delete(LOAD_KEY);
      meta.put({ key: STATE_KEY, ready: true, generation, schemaVersion: DATABASE_SCHEMA_VERSION, revision: 1, sequence: 1, totals: load.totals });
    }, 'strict', signal);
  } finally { database.close(); }
}

/** Read or change the small administrative values of a generation, without opening it as a library. */
export async function generationState(factory, generation, change = null) {
  const database = await openExisting(factory, libraryDatabaseName(generation));
  try {
    return await transact(database, ['meta'], change ? 'readwrite' : 'readonly', async tx => {
      const meta = tx.objectStore('meta'), state = await answer(meta.get(STATE_KEY)) ?? null, load = await answer(meta.get(LOAD_KEY)) ?? null, app = await answer(meta.get('lookupKeys')) ?? null;
      if (change && state) meta.put({ ...state, ...change });
      return { state: change && state ? { ...state, ...change } : state, load, lookupKeys: app };
    });
  } finally { database.close(); }
}

/** Copy and open in one go, without comparison. For tests and measurements. */
export async function writeLibraryGeneration(factory, generation, library, options = {}) {
  const result = await loadLibraryGeneration(factory, generation, library, options);
  await sealLibraryGeneration(factory, generation); return result;
}
