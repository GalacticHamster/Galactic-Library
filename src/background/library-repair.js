// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Everything that can still be read from a damaged library database, as a valid library.
 * What cannot be used is returned with its original content, never dropped silently.
 */
import { createAssembler, LIBRARY_STORES, readable, STATE_KEY } from '../lib/library-records.js';
import { soundRecord, standInAccount } from '../lib/library-check.js';
import { validateDatabase } from '../lib/models.js';
import { answer, BATCH, fail, libraryDatabaseName, openExisting, primary, storageError, transact } from './library-database.js';

/** One record that the browser cannot read must not hide the others in its group. */
async function readRows(database, store) {
  const Range = globalThis.IDBKeyRange, rows = [], damaged = [], key = primary(store), group = (after, size) => transact(database, [store], 'readonly', tx => answer(tx.objectStore(store).getAll(after === null ? null : Range.lowerBound(after, true), size)));
  for (let after = null; ;) {
    let found;
    try { found = await group(after, BATCH); }
    catch (failure) {
      // A closed connection says nothing about the data.
      if (failure?.retryable && (failure.cause?.name ?? '') !== 'UnknownError') throw failure;
      const keys = await transact(database, [store], 'readonly', tx => answer(tx.objectStore(store).getAllKeys(after === null ? null : Range.lowerBound(after, true), BATCH)));
      for (const one of keys) try { rows.push(await transact(database, [store], 'readonly', tx => answer(tx.objectStore(store).get(one)))); } catch (error) { damaged.push({ store, key: one, reason: 'The browser could not read this record', value: { unreadable: String(error?.message ?? error) } }); }
      if (keys.length < BATCH) break; after = keys.at(-1); continue;
    }
    rows.push(...found); if (found.length < BATCH) break; after = key(found.at(-1));
  }
  return { rows, damaged };
}

export async function salvageLibrary(factory, generation) {
  const database = await openExisting(factory, libraryDatabaseName(generation)), stores = {}, damaged = [];
  let quarantined = [];
  try {
    for (const store of LIBRARY_STORES) { const found = await readRows(database, store); stores[store] = found.rows; damaged.push(...found.damaged); }
    quarantined = (await readRows(database, 'quarantine')).rows.map(({ number: _number, ...row }) => row);
  } catch (error) { throw storageError(error); }
  finally { database.close(); }
  if (!stores.items.length && !stores.accounts.length && !stores.meta.some(row => row.key === STATE_KEY)) fail('storage-not-found', 'The library database is empty.');

  const setAside = (store, row, reason) => damaged.push({ store, key: primary(store)(row), reason, value: row });
  const accounts = new Map();
  for (const row of stores.accounts) if (soundRecord('accounts', row, accounts)) accounts.set(row.profileId, row); else setAside('accounts', row, 'Did not pass validation');
  // Titles of a damaged account stay in the library under a replacement for that account.
  const readableItems = stores.items.filter(row => { if (readable('items', row)) return true; setAside('items', row, 'Did not pass validation'); return false; });
  for (const row of readableItems) if (!accounts.has(row.profileId)) { const account = standInAccount(row.profileId, readableItems); if (soundRecord('accounts', account, accounts)) accounts.set(row.profileId, account); }
  const kept = { accounts: [...accounts.values()], items: [], editions: [], providers: [], userData: [], history: [], feeds: [], meta: [] };
  for (const row of readableItems) if (soundRecord('items', row, accounts)) kept.items.push(row); else setAside('items', row, 'Did not pass validation');
  for (const store of ['editions', 'userData', 'history']) for (const row of stores[store]) if (soundRecord(store, row, accounts)) kept[store].push(row); else setAside(store, row, 'Did not pass validation');
  for (const row of stores.providers) if (readable('providers', row) && accounts.has(row.state.activeProfileId)) kept.providers.push(row); else setAside('providers', row, 'Did not pass validation');
  for (const store of ['feeds', 'meta']) for (const row of stores[store]) if (readable(store, row)) kept[store].push(row); else setAside(store, row, 'Did not pass validation');

  const essential = ['accounts', 'items'], build = parts => { const assembler = createAssembler(); for (const [store, rows] of parts) for (const row of rows) assembler.add(store, row); const library = assembler.finish(); library.providers ??= {}; library.providerProfiles ??= {}; return validateDatabase(library); };
  const groups = [['providers', kept.providers], ['meta', kept.meta], ['editions', kept.editions], ...['userData', 'history'].flatMap(store => Object.entries(Object.groupBy(kept[store], row => row.kind)).map(([, rows]) => [store, rows])), ['feeds', kept.feeds]];
  const base = essential.map(store => [store, kept[store]]);
  try { return { library: build([...base, ...groups]), damaged, quarantined }; }
  catch { /* every record is sound on its own, but some do not fit together */ }
  const used = [...base]; let library;
  try { library = build(used); } catch (error) { fail('storage-corrupt', `The titles of this library do not fit together. ${error.message}`, { cause: error }); }
  for (const [store, rows] of groups) {
    try { library = build([...used, [store, rows]]); used.push([store, rows]); }
    catch {
      // Find the records that do not fit instead of giving up the whole group.
      const fitting = [];
      const add = part => { if (!part.length) return; try { library = build([...used, [store, [...fitting, ...part]]]); fitting.push(...part); } catch { if (part.length === 1) { setAside(store, part[0], 'Does not fit the other records'); return; } const half = part.length >> 1; add(part.slice(0, half)); add(part.slice(half)); } };
      add(rows); used.push([store, fitting]);
    }
  }
  return { library: build(used), damaged, quarantined };
}
