// SPDX-License-Identifier: GPL-3.0-or-later
// Browser part of the IndexedDB adapter tests. Synthetic data in a disposable profile only.
import { DETAILED_CONTRACT, assert, compareBackends, difference, inOrder, random, randomLibrary, rejectsWith, runAdapterContractSuite, seedLibrary, validReadingState } from './storage-contract.js';
import { createIndexedDbStoreAdapter, deleteLibraryDatabase, libraryDatabaseName, writeLibraryGeneration } from '../src/background/indexeddb-library.js';
import { LIBRARY_DATABASE_VERSION, STATE_KEY, STORE_LAYOUT, countRow, emptyTotals, isPlainEdition, keyRow } from '../src/lib/library-records.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';

const AT = '2026-12-20T00:00:00.000Z', uuid = () => crypto.randomUUID();
const result = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
const change = (adapter, stores, work, extra = {}) => adapter.runTransaction({ stores: [stores].flat(), reason: 'test', ...extra }, work);
/** Extension storage for the values that stay outside the library. */
const settings = () => { const data = {}; return { peek: key => data[key], async get(defaults) { return { ...defaults, ...Object.fromEntries(Object.keys(defaults).filter(key => key in data).map(key => [key, structuredClone(data[key])])) }; }, async set(values) { Object.assign(data, structuredClone(values)); }, async remove(keys) { for (const key of keys) delete data[key]; } }; };
const opened = [];
async function open(library, options = {}) {
  const generation = uuid(), area = settings(); await writeLibraryGeneration(indexedDB, generation, library, options);
  const damaged = [], adapter = createIndexedDbStoreAdapter({ generation, settingsArea: area, onDamaged: entry => damaged.push(entry) }); opened.push([generation, adapter]);
  return { adapter, area, generation, damaged, read: async () => { const { library: value, damaged: left } = await adapter.readLibrary(); assert.equal(left.length, 0, 'every record is readable'); return value; } };
}
async function raw(generation, stores, mode, work) {
  const database = await result(indexedDB.open(libraryDatabaseName(generation))), tx = database.transaction(stores, mode), finished = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
  try { const value = await work(tx); await finished; return value; } finally { database.close(); }
}
/** Rules that must hold after every completed or interrupted operation. */
export async function inspect({ generation }) {
  const stores = Object.keys(STORE_LAYOUT), rows = await raw(generation, stores, 'readonly', async tx => Object.fromEntries(await Promise.all(stores.map(async name => [name, await result(tx.objectStore(name).getAll())]))));
  const state = rows.meta.find(row => row.key === STATE_KEY), totals = emptyTotals(); assert.ok(state?.ready, 'the library is complete');
  for (const store of ['items', 'editions', 'userData', 'history']) for (const row of rows[store]) countRow(totals, store, row, 1);
  assert.deepEqual(state.totals, totals, 'the kept totals equal a count');
  const lookup = rows.meta.find(row => row.key === 'lookupKeys'), keys = new Map(rows.keys.map(row => [row.ref, row])); if (lookup && !lookup.building) assert.equal(keys.size, rows.items.length, 'one key record per title');
  if (lookup && !lookup.building) for (const item of rows.items) assert.deepEqual(keys.get(item.recordRef), keyRow(item), 'keys fit the title');
  const listed = rows.editions.flatMap(edition => edition.providerItemIds), expected = rows.items.filter(item => item.mediaType !== 'game-addon').map(item => item.id), byId = Object.fromEntries(rows.items.map(item => [item.id, item]));
  assert.equal(new Set(listed).size, listed.length, 'a title is in one edition only'); assert.ok(listed.every(id => expected.includes(id)), 'an edition names existing titles only');
  for (const edition of rows.editions) assert.ok(!isPlainEdition(edition, byId), 'an edition that only repeats its title is not stored');
  return { state, rows };
}
async function valid(library) { const checked = inOrder(validateDatabase(structuredClone(library))); assert.deepEqual(library, checked, 'the library passes the complete validator unchanged'); }

const groups = {
  async contract() {
    await runAdapterContractSuite('indexeddb-v1', async () => { const { seed, library } = seedLibrary(); return { seed, adapter: (await open(library)).adapter }; });
    for (const [name, run] of DETAILED_CONTRACT) try { await run(open); } catch (error) { throw Error(`${name}: ${error.message} ${error.stack}`); }
    for (const [generation] of opened) await inspect({ generation });
    return { suites: 1 + DETAILED_CONTRACT.length, databases: opened.length };
  },
  /** Kept separate from the contract: rules only the new backend has. */
  async lifecycle() {
    const { seed, library } = seedLibrary(), missing = uuid(), row = { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState() };
    await rejectsWith(createIndexedDbStoreAdapter({ generation: missing }).getRevision(), 'storage-not-found', 'a missing database is reported');
    if (indexedDB.databases) assert.ok(!(await indexedDB.databases()).some(entry => entry.name === libraryDatabaseName(missing)), 'and not created');
    const half = uuid(); await assert.rejects(writeLibraryGeneration(indexedDB, half, library, { onProgress: () => { throw Error('stopped'); } }), () => true); await rejectsWith(createIndexedDbStoreAdapter({ generation: half }).getRevision(), 'storage-not-found', 'an unfinished copy is never used as a library');
    await rejectsWith(writeLibraryGeneration(indexedDB, half, library), 'storage-conflict', 'an existing copy is not overwritten');
    const first = await open(library, { scanRuns: { steam: { profileId: seed.steamProfile.profileId, startedAt: AT } } }); assert.deepEqual(await first.adapter.listScanRuns(seed.steamProfile.profileId), [{ provider: 'steam', profileId: seed.steamProfile.profileId, startedAt: AT }]);
    await change(first.adapter, ['userData', 'meta'], async tx => { await tx.put('userData', row); await tx.put('meta', { key: 'note', value: { saved: true } }); }); const revision = await first.adapter.getRevision();
    await change(first.adapter, 'syncStaging', tx => tx.stageBatch('scan', [{ ...seed.itemA, title: 'Portal Two', normalizedTitle: 'portal two', baseTitle: 'portal two' }]));
    assert.deepEqual(await first.adapter.getRevision(), revision, 'staging does not change the library revision');
    // A second connection stands for a restarted background.
    const again = createIndexedDbStoreAdapter({ generation: first.generation, settingsArea: first.area }); assert.deepEqual(await again.getRevision(), revision, 'the revision survives a restart');
    assert.equal((await again.getMeta('note')).saved, true); assert.deepEqual(await again.getUserData(row.kind, row.ref), row.value);
    await change(again, ['syncStaging', 'providerItems'], tx => tx.commitStagedScan('scan')); assert.equal((await again.getItem(seed.itemA.recordRef)).title, 'Portal Two', 'staged titles survive a restart');
    await rejectsWith(change(first.adapter, 'userData', tx => tx.put('userData', row), { expectedRevision: revision }), 'storage-conflict', 'the first connection notices the change');
    await rejectsWith(change(again, ['meta', 'userData'], async tx => { await tx.put('userData', row); await tx.put('meta', { key: 'galacticLibraryInstallSecret', value: {} }); }), 'storage-validation', 'two storage areas are never presented as one transaction');
    let kept; await change(again, 'userData', async tx => { kept = tx; }); await rejectsWith(kept.put('userData', row), 'storage-aborted', 'a finished transaction takes no more changes');
    // The browser can lose the connection. Before a read that is harmless; in the middle of one it is reported, never listed twice.
    const { transaction } = IDBDatabase.prototype, getAll = IDBObjectStore.prototype.getAll; let calls = 0;
    IDBDatabase.prototype.transaction = function (...args) { if (++calls === 1) throw new DOMException('Connection lost', 'InvalidStateError'); return Reflect.apply(transaction, this, args); };
    try { assert.equal((await again.queryItems()).items.length, 3, 'a lost connection is opened again'); } finally { IDBDatabase.prototype.transaction = transaction; }
    calls = 0; IDBObjectStore.prototype.getAll = function (...args) { if (++calls === 3) throw new DOMException('Connection lost', 'InvalidStateError'); return Reflect.apply(getAll, this, args); };
    try { await rejectsWith(again.readLibrary(), 'storage-aborted', 'an interrupted read is reported'); } finally { IDBObjectStore.prototype.getAll = getAll; }
    // A database that cannot be opened for a moment is not called damaged.
    const refusing = times => ({ tries: 0, open(...args) { if (++this.tries > times) return indexedDB.open(...args); const request = { error: new DOMException('Cannot open now', 'UnknownError') }; setTimeout(() => request.onerror({ preventDefault() {} })); return request; } });
    const brief = createIndexedDbStoreAdapter({ generation: first.generation, indexedDB: refusing(2) }), lasting = refusing(Infinity), closed = createIndexedDbStoreAdapter({ generation: first.generation, indexedDB: lasting });
    assert.equal((await brief.queryItems()).items.length, 3, 'opening is tried again'); await brief.close();
    await assert.rejects(closed.queryItems(), error => error.code === 'storage-aborted' && error.retryable === true); assert.equal(lasting.tries, 3, 'the number of tries is limited');
    // A newer version of the database can be installed while connections are open.
    const upgraded = indexedDB.open(libraryDatabaseName(first.generation), LIBRARY_DATABASE_VERSION + 1); let blocked = false; upgraded.onblocked = () => { blocked = true; }; (await result(upgraded)).close(); assert.equal(blocked, false, 'open connections step aside');
    await rejectsWith(again.getRevision(), 'storage-validation', 'an older program does not open a newer database');
    // Reported, not required: whether the browser agrees to protect this storage from automatic removal.
    const persistedBefore = await navigator.storage.persisted(), granted = await Promise.race([navigator.storage.persist(), new Promise(done => setTimeout(done, 3000, 'no answer'))]);
    return { persistedBefore, granted, persistedAfter: await navigator.storage.persisted(), estimate: await navigator.storage.estimate().then(({ quota, usage }) => ({ quotaMiB: Math.round(quota / 2 ** 20), usageMiB: Math.round(usage / 2 ** 20) })) };
  },
  async accumulated() {
    const libraries = await (await fetch('/tests/libraries.json')).json(), counts = {};
    for (const [version, library] of Object.entries(libraries)) {
      const { adapter, read, generation } = await open(library); assert.deepEqual(await read(), library, `${version} is identical`); await inspect({ generation });
      const item = Object.values(library.providerItems)[0]; await change(adapter, 'userData', tx => tx.put('userData', { kind: 'titleAliases', ref: item.recordRef, value: { titles: ['Another name'], note: '', updatedAt: AT } }));
      // Rename every title and restore its name: all editions are recalculated, nothing else may change.
      for (const each of Object.values(library.providerItems)) for (const suffix of [' renamed', '']) await change(adapter, 'providerItems', tx => tx.put('providerItems', normalizeProviderItem({ ...each, title: each.title + suffix }, each.updatedAt, { profileKeySpace: library.providerProfiles[each.profileId].keySpace })));
      const after = await read(); await valid(after); const { titleAliases, canonicalItems, ...rest } = after, { titleAliases: a, canonicalItems: c, ...source } = library; assert.deepEqual(rest, source, `${version} keeps everything else`);
      assert.equal(Object.keys(canonicalItems).length, Object.keys(c).length); assert.equal(Object.keys(titleAliases).length, new Set([...Object.keys(a), item.recordRef]).size);
      counts[version] = Object.keys(library.providerItems).length;
    }
    return counts;
  },
  random: ({ seed, steps, titles }) => compareBackends({ seed, steps, titles, open, inspect: async context => { await inspect(context); await valid(await context.read()); } }),
  /** Interrupt a change that writes many records before each single write, in three ways. */
  async faults() {
    const r = random(5), { accounts, library } = randomLibrary(r, 80), put = IDBObjectStore.prototype.put, add = IDBObjectStore.prototype.add, remove = IDBObjectStore.prototype.delete, outcomes = {};
    const { adapter, read, generation } = await open(library), items = Object.values(library.providerItems), before = await read(), revision = await adapter.getRevision(); while (!(await adapter.buildLookupKeys()).done);
    const work = async tx => { for (const item of items.slice(0, 12)) await tx.put('providerItems', { ...item, title: 'Interrupted', normalizedTitle: 'interrupted', baseTitle: 'interrupted' }); for (const item of items.slice(12, 16)) await tx.delete('providerItems', item.recordRef); await tx.put('userData', { kind: 'readingStates', ref: items[20].recordRef, value: validReadingState() }); await tx.put('accounts', { ...accounts[0], nickname: 'Interrupted' }); };
    let writes = 0, stop = Infinity, mode = ''; const wrap = original => function (...args) { if (++writes === stop) { if (mode === 'full') throw new DOMException('Synthetic quota', 'QuotaExceededError'); if (mode === 'abort') this.transaction.abort(); if (mode === 'constraint') { const { transaction } = this; const request = Reflect.apply(original, this, args); queueMicrotask(() => { try { transaction.abort(); } catch { /* finished */ } }); return request; } } return Reflect.apply(original, this, args); };
    IDBObjectStore.prototype.put = wrap(put); IDBObjectStore.prototype.add = wrap(add); IDBObjectStore.prototype.delete = wrap(remove); let total = 0;
    try {
      const probe = await open(library); while (!(await probe.adapter.buildLookupKeys()).done); writes = 0; await change(probe.adapter, ['providerItems', 'userData', 'accounts'], work); total = writes; assert.ok(total > 25, 'the change writes many records');
      for (mode of ['full', 'abort', 'constraint']) for (let n = 1; n <= total; n += mode === 'full' ? 1 : 5) {
        writes = 0; stop = n; const error = await assert.rejects(change(adapter, ['providerItems', 'userData', 'accounts'], work), e => ['storage-quota', 'storage-aborted'].includes(e.code), `${mode} at ${n}`); stop = Infinity;
        assert.equal(error.code, mode === 'full' ? 'storage-quota' : 'storage-aborted', `${mode} at ${n}`); outcomes[error.code] = (outcomes[error.code] ?? 0) + 1;
        assert.deepEqual(await adapter.getRevision(), revision); if (n % 7 === 1) { assert.deepEqual(await read(), before, `nothing is kept after ${mode} at ${n}`); await inspect({ generation }); }
      }
    } finally { IDBObjectStore.prototype.put = put; IDBObjectStore.prototype.add = add; IDBObjectStore.prototype.delete = remove; }
    assert.deepEqual(await read(), before); await change(adapter, ['providerItems', 'userData', 'accounts'], work); await inspect({ generation }); await valid(await read());
    return { writesPerChange: total, interruptions: outcomes };
  },
  async concurrency() {
    const { seed, library } = seedLibrary(), { adapter, generation, area, read } = await open(library), other = createIndexedDbStoreAdapter({ generation, settingsArea: area }), key = `readingStates:${seed.itemC.recordRef}`; let conflicts = 0;
    await change(adapter, 'userData', tx => tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState('reading', 0) }));
    // Two backgrounds count upwards without a common queue. No step may be lost or counted twice.
    const count = async (who, steps) => { for (let done = 0; done < steps;) try { await change(who, 'userData', async tx => { const value = await tx.get('userData', key); await tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: { ...value, progress: value.progress + 1 } }); }); done++; } catch (error) { if (error.code !== 'storage-conflict' || !error.retryable) throw error; conflicts++; } };
    await Promise.all([count(adapter, 40), count(other, 40)]); assert.equal((await adapter.getUserData('readingStates', seed.itemC.recordRef)).progress, 80, 'no change is lost'); assert.ok(conflicts > 0, 'both really overlapped');
    // Within one background, calls run in order without conflicts, also next to reads.
    const names = Array.from({ length: 60 }, (_, i) => i), order = []; await Promise.all(names.flatMap(i => [change(adapter, 'userData', async tx => { order.push(i); await tx.put('userData', { kind: 'titleAliases', ref: uuid(), value: { titles: ['Alias ' + i], note: '', updatedAt: AT } }); }), adapter.getItem(seed.itemA.recordRef)]));
    assert.deepEqual(order, names); assert.equal((await other.listUserData('titleAliases')).length, 60);
    // A reader never sees half of a change.
    let running = true; const pair = async () => { for (let i = 0; i < 40; i++) await change(adapter, 'userData', tx => tx.putMany('userData', ['itemA', 'itemB'].map(name => ({ kind: 'readingStates', ref: seed[name].recordRef, value: validReadingState('reading', i) })))); running = false; };
    const watch = async () => { let looks = 0; while (running) { const { library: now } = await other.readLibrary(), [a, b] = ['itemA', 'itemB'].map(name => now.readingStates[seed[name].recordRef]?.progress); assert.equal(a, b, 'half of a change was visible'); looks++; } return looks; };
    const [, looks] = await Promise.all([pair(), watch()]); await inspect({ generation }); await valid(await read());
    return { conflicts, looks };
  },
  async damage() {
    const r = random(9), { library } = randomLibrary(r, 60), items = Object.values(library.providerItems).filter(item => item.mediaType === 'book'), { adapter, generation, damaged } = await open(library), wrecked = [];
    const wreck = (store, row) => { wrecked.push([store, row]); return raw(generation, [store], 'readwrite', async tx => { tx.objectStore(store).put(row); }); };
    const [first, second, third, fourth, fifth] = items, sound = items.at(-1); const { title: _title, ...untitled } = first;
    await change(adapter, ['userData', 'providerItems', 'history'], async tx => { await tx.put('userData', { kind: 'readingStates', ref: third.recordRef, value: validReadingState() }); await tx.delete('providerItems', fifth.recordRef); await tx.put('history', { item: fifth, profileLabel: '', missingSince: AT, reason: 'missing-from-complete-scan' }); });
    await wreck('items', untitled); await wreck('items', { ...second, metadata: { ...second.metadata, isbn: 7, enrichment: 'broken' } });
    await wreck('userData', { kind: 'readingStates', ref: third.recordRef, subjects: [third.recordRef], value: 'broken' }); await wreck('history', { kind: 'providerHistory', ref: fifth.recordRef, subjects: [], value: { item: null } });
    await wreck('editions', { ...(await adapter.getCanonicalView(fourth.recordRef) ?? Object.values(library.canonicalItems)[0]), providerItemIds: 'broken' });
    // Reading: only the damaged record is missing, and asking for it directly says so.
    const page = await adapter.queryItems({}, null, 500); assert.equal(page.items.length, Object.keys(library.providerItems).length - 2, 'all other titles are listed'); assert.ok(damaged.length > 0, 'the damage is reported');
    await rejectsWith(adapter.getItem(first.recordRef), 'storage-corrupt', 'a damaged title is not "not found"'); await rejectsWith(adapter.getUserData('readingStates', third.recordRef), 'storage-corrupt');
    assert.equal((await adapter.readLibrary()).damaged.length, 4, 'an export names what is left out');
    // Writing: unrelated and neighbouring changes work.
    await change(adapter, 'userData', tx => tx.put('userData', { kind: 'readingStates', ref: sound.recordRef, value: validReadingState() }));
    const neighbour = normalizeProviderItem({ ...sound, recordRef: uuid(), providerItemId: 'neighbour', title: first.title }, AT, { profileKeySpace: library.providerProfiles[sound.profileId].keySpace });
    await change(adapter, 'providerItems', tx => tx.put('providerItems', neighbour)); assert.deepEqual(await adapter.getItem(neighbour.recordRef), neighbour, 'a title next to a damaged one can be saved');
    // The complete check sets the rest aside in small steps.
    const aside = []; for (const store of ['editions', 'items', 'userData', 'history']) for (let after = null; ;) { const step = await adapter.checkRecords({ store, after, limit: 25 }); aside.push(...step.setAside); after = step.next; if (after === null) break; }
    const kept = await adapter.listQuarantine(); assert.equal(kept.length, wrecked.length, `each damaged record is kept once: ${kept.map(row => row.store)}`);
    for (const [store, row] of wrecked) assert.ok(kept.some(entry => entry.store === store && !difference(entry.value, row)), `original content of ${store} is kept`);
    await inspect({ generation }); const rest = await adapter.readLibrary(); assert.equal(rest.damaged.length, 0); await valid(rest.library);
    // Repair: saving the title again brings it and its edition back.
    await change(adapter, 'providerItems', tx => tx.putMany('providerItems', [first, second])); assert.deepEqual(await adapter.getItem(first.recordRef), first); await inspect({ generation });
    // Editions that disappeared completely are found from the titles.
    await raw(generation, ['editions'], 'readwrite', async tx => { tx.objectStore('editions').clear(); }); let regrouped = 0; for (let after = null; ;) { const step = await adapter.checkRecords({ after, limit: 25 }); regrouped += step.regrouped; after = step.next; if (after === null) break; }
    assert.ok(regrouped > 10, 'titles without an edition are found'); await inspect({ generation }); await valid((await adapter.readLibrary()).library);
    // A damaged account: its titles stay visible, only its own changes wait.
    const account = library.providerProfiles[sound.profileId], elsewhere = Object.values(library.providerItems).find(item => item.profileId !== account.profileId && item.mediaType !== 'game-addon'); await wreck('accounts', { ...account, provenance: 'broken' });
    assert.ok((await adapter.queryItems({ accountId: account.profileId })).items.length > 0); await rejectsWith(change(adapter, 'providerItems', tx => tx.put('providerItems', sound)), 'storage-corrupt', 'the damaged account pauses');
    await change(adapter, 'providerItems', tx => tx.put('providerItems', { ...elsewhere, title: sound.title, normalizedTitle: sound.normalizedTitle, baseTitle: sound.baseTitle })); assert.equal((await adapter.getItem(elsewhere.recordRef)).title, sound.title, 'other accounts work, also for a shared title');
    await change(adapter, 'userData', tx => tx.put('userData', { kind: 'readingStates', ref: sound.recordRef, value: validReadingState('completed', 100) })); assert.equal((await adapter.checkRecords({ limit: 500 })).setAside.length, 0, 'its titles are not blamed');
    await change(adapter, 'accounts', tx => tx.put('accounts', account)); await change(adapter, 'providerItems', tx => tx.put('providerItems', sound));
    // Lookup keys can be lost completely.
    await raw(generation, ['keys', 'meta'], 'readwrite', async tx => { tx.objectStore('keys').clear(); tx.objectStore('meta').delete('lookupKeys'); });
    const isbn = Object.values(library.providerItems).find(item => item.metadata.isbn)?.metadata.isbn; assert.ok((await adapter.queryByIdentifier('book', 'isbn', isbn)).length > 0, 'lookup keys are rebuilt before they are used'); await inspect({ generation });
    return { setAside: kept.length, regrouped, reported: damaged.length };
  },
  /** The browser itself refuses to store more. */
  async full({ cleanup = true }) {
    const { seed, library } = seedLibrary(), { adapter, generation, read } = await open(library); let saved = 0, error; const text = () => Array.from({ length: 2000 }, uuid).join(' ');
    for (let batch = 0; batch < 400 && !error; batch++) { const before = await adapter.getRevision(); try { await change(adapter, 'meta', async tx => { for (let i = 0; i < 20; i++) await tx.put('meta', { key: `fill-${batch}-${i}`, value: text() }); }); saved++; } catch (caught) { error = caught; assert.deepEqual(await adapter.getRevision(), before); assert.equal(await adapter.getMeta(`fill-${batch}-0`), null, 'the refused batch left nothing'); } }
    assert.equal(error?.code, 'storage-quota', `real storage limit after ${saved} batches: ${error?.message}`);
    const rejected = await adapter.runTransaction({ stores: ['providerItems'] }, tx => tx.putMany('providerItems', Array.from({ length: 4000 }, (_, i) => normalizeProviderItem({ provider: 'steam', profileId: seed.steamProfile.profileId, providerItemId: 'big-' + i, title: 'Large ' + uuid(), mediaType: 'game', ownership: 'owned', metadata: { detailUrl: 'https://example.invalid/' + 'x'.repeat(400) } }, AT, { profileKeySpace: seed.steamProfile.keySpace })))).then(() => null, caught => caught);
    assert.ok(!rejected || rejected.code === 'storage-quota', `${rejected?.code}: ${rejected?.message} ${rejected?.cause?.name} ${rejected?.cause?.stack}`); if (rejected) assert.deepEqual(await read(), library, 'the library is unchanged'); await inspect({ generation });
    const goOn = async () => { for (let batch = 0; batch < saved; batch++) await change(adapter, 'meta', async tx => { for (let i = 0; i < 20; i++) await tx.delete('meta', `fill-${batch}-${i}`); }); await change(adapter, 'userData', tx => tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState() }));; };
    // Chrome lets the last change pass the limit and then refuses even deletions until there is space again.
    if (!cleanup) { globalThis.needsSpace = true; while (globalThis.needsSpace) await new Promise(done => setTimeout(done, 50)); }
    await goOn();
    return { batchesBeforeLimit: saved, largeImportRefused: Boolean(rejected) };
  },
};
/** Records and requests used by single changes, counted at the browser interface. */
export async function countAccess(work) {
  const originals = [], used = { read: 0, written: 0, wholeStore: 0, stores: {} };
  const wrap = (target, name, count) => { const original = target.prototype[name]; originals.push([target, name, original]); target.prototype[name] = function (...args) { const request = Reflect.apply(original, this, args); count.call(this, request, args); return request; }; };
  const reading = function (request, args) { const store = this.objectStore?.name ?? this.name; request.addEventListener('success', () => { const n = Array.isArray(request.result) ? request.result.length : request.result === undefined ? 0 : 1; used.read += n; used.stores[store] = (used.stores[store] ?? 0) + n; }); if (args[0] === undefined || args[0] === null) if (!['accounts', 'providers'].includes(store)) used.wholeStore++; };
  for (const target of [IDBObjectStore, IDBIndex]) for (const name of ['get', 'getAll', 'getKey', 'getAllKeys', 'openCursor', 'openKeyCursor', 'count']) wrap(target, name, reading);
  for (const name of ['put', 'add', 'delete', 'clear']) wrap(IDBObjectStore, name, () => { used.written++; });
  try { await work(); } finally { for (const [target, name, original] of originals) target.prototype[name] = original; }
  return used;
}
globalThis.runGroup = async (name, options = {}) => { const started = performance.now(); try { return { ...await groups[name](options), seconds: +((performance.now() - started) / 1000).toFixed(1) }; } finally { for (const [generation, adapter] of opened.splice(0)) { await adapter.close(); await deleteLibraryDatabase(indexedDB, generation); } } };

// --- Interrupted background and browser ---
const send = message => chrome.runtime.sendMessage(message).then(reply => { if (reply?.ok) return reply.value; throw Object.assign(Error(reply?.message ?? 'No answer'), { code: reply?.code }); });
globalThis.prepareInterrupt = async () => {
  const account = newProviderProfile('steam', 'Main'), database = createEmptyDatabase(), generation = uuid(); database.providerProfiles[account.profileId] = account;
  for (let i = 0; i < 600; i++) { const item = normalizeProviderItem({ provider: 'steam', profileId: account.profileId, providerItemId: 'n' + i, title: 'Batch 0', mediaType: 'game', ownership: 'owned' }, AT, { profileKeySpace: account.keySpace }); item.title = `Title ${i} batch 0`; database.providerItems[item.id] = normalizeProviderItem(item, AT, { profileKeySpace: account.keySpace }); }
  await writeLibraryGeneration(indexedDB, generation, validateDatabase(database)); await send({ operation: 'open', generation }); return generation;
};
/** The background writes one batch after another until it is ended. Each batch changes 150 titles and a note. */
globalThis.keepWriting = generation => { globalThis.writing = send({ operation: 'write', generation }).then(value => ({ value }), error => ({ error: error.message })); return true; };
globalThis.checkInterrupted = async generation => {
  const { state, rows } = await inspect({ generation }), note = rows.meta.find(row => row.key === 'app:batch')?.value ?? 0, numbers = rows.items.map(item => Number(item.title.match(/batch (\d+)$/u)[1])), highest = Math.max(...numbers);
  assert.equal(highest, note, 'titles and note belong to the same batch'); if (note) assert.equal(numbers.filter(n => n === note).length, 150, 'a batch is complete');
  assert.equal(state.revision, 1 + note, 'one revision per batch'); const adapter = createIndexedDbStoreAdapter({ generation }), { library } = await adapter.readLibrary(); await adapter.close(); await valid(library);
  return note;
};
/** The number of the last saved batch, read without the adapter. */
globalThis.savedBatch = async generation => (await inspect({ generation })).rows.meta.find(row => row.key === 'app:batch')?.value ?? 0;
globalThis.askBackground = (operation, generation) => send({ operation, generation });
globalThis.countAccess = countAccess; globalThis.adapterTools = { createIndexedDbStoreAdapter, writeLibraryGeneration, deleteLibraryDatabase, validReadingState, normalizeProviderItem, validateDatabase };
globalThis.ready = true;
