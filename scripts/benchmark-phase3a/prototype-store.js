// SPDX-License-Identifier: GPL-3.0-or-later
// Disposable prototype of the proposed record store. Not production code: no quarantine,
// no migration journal, and only the operations needed to test the design's cost.
import { rebuildCanonicalItems, validateDatabase } from './src/lib/models.js';
import { identityEvidence, titleIdentity } from './src/lib/identity.js';
import { candidateTitleKeys, possibleTitleRelation, presentationTitle } from './src/lib/title-candidates.js';
import { handleExternalApiRequest } from './src/lib/external-api.js';
import { round, timed } from './phase3a-library.js';
const policy = globalThis.LibraryMatchingPolicy;
// The stored word index was measured against packed title blocks; ?words turns it on.
export const WORD_INDEX = globalThis.location?.search === '?words';
const NAME = 'phase3a-prototype', SHARD = 500;
export const done = tx => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error); });
export const get = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
let opening;
export const open = () => opening ??= new Promise((resolve, reject) => {
  const request = indexedDB.open(NAME, 1);
  request.onupgradeneeded = () => {
    const db = request.result, items = db.createObjectStore('items', { keyPath: 'recordRef' });
    items.createIndex('id', 'id', { unique: true }); items.createIndex('provider', 'provider');
    db.createObjectStore('editions', { keyPath: 'id' }).createIndex('member', 'providerItemIds', { multiEntry: true });
    db.createObjectStore('keys', { keyPath: 'ref' }).createIndex('key', 'keys', { multiEntry: true });
    db.createObjectStore('words', { keyPath: 'ref' }).createIndex('word', 'words', { multiEntry: true });
    db.createObjectStore('rows', { keyPath: 'ref' }); db.createObjectStore('shards', { keyPath: 'n' });
    db.createObjectStore('user'); db.createObjectStore('meta');
  };
  request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
});
const write = (db, stores, durability = 'strict') => db.transaction(stores, 'readwrite', { durability });
/** Exact lookup keys used by the matcher and by edition grouping. */
export function lookupKeys(item) {
  const { mediaType: m } = item, e = identityEvidence(item), keys = [`t:${m}:${item.normalizedTitle ?? ''}`, `b:${m}:${e.candidateKey}`, ...e.isbn.map(v => `i:${m}:${v}`), ...e.workIds.map(v => `w:${m}:${v}`)];
  if (e.asin) keys.push(`i:${m}:${e.asin}`); if (e.steamAppId && m === 'game') keys.push(`s:${e.steamAppId}`);
  for (const k of policy.ownershipTitleKeys(item.title, m)) keys.push(`p:${m}:${k}`);
  if (m === 'game') keys.push('p:game:' + presentationTitle(item.title, m));
  return [...new Set(keys)];
}
/** Wider keys that only suggest a possible match; titles alone decide which suggestions need the full record. */
const wordKeys = item => candidateTitleKeys(item.title, item.mediaType).map(k => `${item.mediaType}:${k}`);
const pack = (n, items) => ({ n, refs: items.map(i => i.recordRef), titles: items.map(i => i.title), words: items.map(i => wordKeys(i).join('\u0001')) });
const grouping = key => key.startsWith('t:') || key.startsWith('i:');
const row = item => ({ ref: item.recordRef, id: item.id, title: item.title, sort: item.normalizedTitle, provider: item.provider, media: item.mediaType, ownership: item.ownership, acquired: item.acquiredAt ?? null, text: [item.title, ...(item.metadata?.authors ?? []), item.provider].join(' ').toLowerCase(), reading: null });

export async function migrate(database, progress = () => {}) {
  const db = await open(), all = Object.values(database.providerItems), times = {}, BATCH = 1000;
  [times.validateMs] = await timed(() => validateDatabase(structuredClone(database)));
  [times.writeMs] = await timed(async () => {
    for (let i = 0; i < all.length; i += BATCH) {
      const tx = write(db, ['items', 'keys', 'words', 'rows'], 'relaxed'), finished = done(tx);
      for (const item of all.slice(i, i + BATCH)) { tx.objectStore('items').put(item); tx.objectStore('keys').put({ ref: item.recordRef, keys: lookupKeys(item) }); if (WORD_INDEX) tx.objectStore('words').put({ ref: item.recordRef, title: item.title, words: wordKeys(item) }); tx.objectStore('rows').put(row(item)); }
      await finished; await progress();
    }
    const editions = Object.values(database.canonicalItems);
    for (let i = 0; i < editions.length; i += BATCH) { const tx = write(db, ['editions'], 'relaxed'), finished = done(tx); for (const e of editions.slice(i, i + BATCH)) tx.objectStore('editions').put(e); await finished; }
    const tx = write(db, ['shards'], 'relaxed'), finished = done(tx); for (let i = 0; i < all.length; i += SHARD) tx.objectStore('shards').put({ ...pack(i / SHARD, all.slice(i, i + SHARD)), rows: all.slice(i, i + SHARD).map(row) }); await finished;
  });
  [times.verifyMs] = await timed(async () => { let seen = 0; for await (const batch of batches(db, 'items')) for (const item of batch) { if (JSON.stringify(item) !== JSON.stringify(database.providerItems[item.id])) throw Error('Record differs after copy'); seen++; } if (seen !== all.length) throw Error('Record count differs after copy'); });
  [times.activateMs] = await timed(async () => { const tx = write(db, ['meta']), finished = done(tx); tx.objectStore('meta').put({ active: true, revision: 1 }, 'state'); await finished; });
  return times;
}
/** Where bulk writing spends its time, measured in a separate database. */
export async function writeCosts(items) {
  const name = NAME + '-costs', db = await new Promise((resolve, reject) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => { const s = r.result.createObjectStore('items', { keyPath: 'recordRef' }); s.createIndex('id', 'id', { unique: true }); s.createIndex('provider', 'provider'); r.result.createObjectStore('keys', { keyPath: 'ref' }).createIndex('key', 'keys', { multiEntry: true }); }; r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const out = { titles: items.length }, put = (store, values) => timed(async () => { for (let i = 0; i < values.length; i += 1000) { const tx = db.transaction(store, 'readwrite', { durability: 'relaxed' }), finished = done(tx); for (const v of values.slice(i, i + 1000)) tx.objectStore(store).put(v); await finished; } });
  let keys; [out.recordsMs] = await put('items', items); [out.computeKeysMs, keys] = await timed(() => items.map(i => ({ ref: i.recordRef, keys: lookupKeys(i) }))); [out.storeKeysMs] = await put('keys', keys);
  [out.computeWordsMs] = await timed(() => items.forEach(wordKeys)); out.keysPerTitle = round(keys.reduce((n, k) => n + k.keys.length, 0) / keys.length); db.close(); indexedDB.deleteDatabase(name); return out;
}
/** Bounded batches in key order; each batch is its own short read transaction. */
export async function* batches(db, store, count = 1000) { let last; for (;;) { const batch = await get(db.transaction(store).objectStore(store).getAll(last === undefined ? null : IDBKeyRange.lowerBound(last, true), count)); if (!batch.length) return; yield batch; const s = batch.at(-1); last = s.recordRef ?? s.ref ?? s.id ?? s.n; if (batch.length < count) return; } }

const bump = async tx => { const meta = tx.objectStore('meta'), state = await get(meta.get('state')); meta.put({ ...state, revision: state.revision + 1 }, 'state'); return state.revision + 1; };
export async function saveReading(ref, value) {
  const db = await open(), t = performance.now(), tx = write(db, ['items', 'user', 'rows', 'meta']), finished = done(tx);
  const item = await get(tx.objectStore('items').get(ref)); if (!item) { tx.abort(); throw Error('Record not found'); }
  const record = { ...value, updatedAt: new Date().toISOString() }; tx.objectStore('user').put(record, ['reading', ref]);
  const listed = await get(tx.objectStore('rows').get(ref)); tx.objectStore('rows').put({ ...listed, reading: record.status });
  const revision = await bump(tx); await finished; return { revision, ref, record, storeMs: round(performance.now() - t) };
}
/** Records whose edition could change: everything reachable through shared grouping keys and previous editions. */
async function affected(tx, seeds) {
  const seen = new Map(), visitedKeys = new Set(), editions = new Map(), items = tx.objectStore('items'), keyStore = tx.objectStore('keys'), members = tx.objectStore('editions').index('member');
  let wave = [...new Set(seeds)];
  while (wave.length) {
    const loaded = await Promise.all(wave.map(ref => Promise.all([get(items.get(ref)), get(keyStore.get(ref))]))), next = new Set(), look = [];
    wave.forEach((ref, i) => { if (loaded[i][0]) seen.set(ref, loaded[i][0]); });
    for (const [item, keys] of loaded) if (item) {
      for (const key of keys.keys.filter(grouping)) if (!visitedKeys.has(key)) { visitedKeys.add(key); look.push(get(keyStore.index('key').getAllKeys(key)).then(refs => refs.forEach(r => next.add(r)))); }
      look.push(get(members.get(item.id)).then(edition => { if (!edition || editions.has(edition.id)) return; editions.set(edition.id, edition); return Promise.all(edition.providerItemIds.map(id => get(items.index('id').getKey(id)).then(r => r && next.add(r)))); }));
    }
    await Promise.all(look); wave = [...next].filter(ref => !seen.has(ref));
  }
  return { items: Object.fromEntries([...seen.values()].sort((a, b) => a.id < b.id ? -1 : 1).map(i => [i.id, i])), editions: Object.fromEntries(editions) };
}
async function regroup(tx, seeds) {
  const scope = await affected(tx, seeds), next = rebuildCanonicalItems(scope.items, {}, scope.editions), store = tx.objectStore('editions');
  for (const id of Object.keys(scope.editions)) if (!next[id]) store.delete(id); for (const e of Object.values(next)) store.put(e); return Object.keys(scope.items).length;
}
const RECORD_STORES = ['items', 'keys', 'words', 'rows', 'editions', 'meta'];
const put = (tx, item) => { tx.objectStore('items').put(item); tx.objectStore('keys').put({ ref: item.recordRef, keys: lookupKeys(item) }); if (WORD_INDEX) tx.objectStore('words').put({ ref: item.recordRef, title: item.title, words: wordKeys(item) }); tx.objectStore('rows').put(row(item)); };
export async function saveTitle(ref, title, normalizedTitle) {
  const db = await open(), t = performance.now(), tx = write(db, RECORD_STORES), finished = done(tx);
  const before = await affected(tx, [ref]), item = Object.values(before.items).find(i => i.recordRef === ref); put(tx, { ...item, title, normalizedTitle });
  const count = await regroup(tx, Object.values(before.items).map(i => i.recordRef)), revision = await bump(tx); await finished; return { revision, affected: count, storeMs: round(performance.now() - t) };
}
/** Cost of rewriting the listing block that holds an edited title. */
export async function editBlock(n, value) { const db = await open(), tx = write(db, ['shards']), finished = done(tx), store = tx.objectStore('shards'), block = await get(store.get(n)); block.rows[0] = { ...block.rows[0], benchmark: value }; store.put(block); await finished; }
/** A complete scan of one provider: compare every record, write only differences. */
export async function applyScan(provider, scanned, batch = 1000) {
  const db = await open(), t = performance.now(), previous = new Map((await get(db.transaction('items').objectStore('items').index('provider').getAll(provider))).map(i => [i.id, i]));
  const changed = scanned.filter(item => JSON.stringify(previous.get(item.id)) !== JSON.stringify(item)); let longestTransactionMs = 0;
  for (let i = 0; i < changed.length; i += batch) { const s = performance.now(), tx = write(db, RECORD_STORES), finished = done(tx), part = changed.slice(i, i + batch); for (const item of part) put(tx, item); await regroup(tx, part.map(x => x.recordRef)); await bump(tx); await finished; longestTransactionMs = Math.max(longestTransactionMs, performance.now() - s); }
  if (!changed.length) { const tx = write(db, ['meta']), finished = done(tx); tx.objectStore('meta').put({ observedAt: new Date().toISOString() }, 'scan:' + provider); await finished; }
  return { compared: scanned.length, written: changed.length, ms: round(performance.now() - t), longestTransactionMs: round(longestTransactionMs) };
}
/** Blocks are read in bounded groups. */
export async function allBlocks() { const out = []; for await (const group of batches(await open(), 'shards', 20)) out.push(...group); return out; }
let titleIndex = null;
/** Compact titles for every record, read from packed blocks and kept while the worker lives. */
async function loadTitleIndex() {
  const blocks = await allBlocks(), byWord = new Map(), titles = [], refs = [];
  for (const block of blocks) block.refs.forEach((ref, i) => { const n = refs.push(ref) - 1; titles.push(block.titles[i]); for (const w of block.words[i].split('\u0001')) { const list = byWord.get(w); if (list) list.push(n); else byWord.set(w, [n]); } });
  return { byWord, titles, refs };
}
const suggests = (query, title) => Boolean(possibleTitleRelation(query.title, title, query.mediaType)) || query.mediaType === 'book' && Boolean(titleIdentity(title, 'book').unit) && presentationTitle(titleIdentity(title, 'book').series, 'book') === presentationTitle(query.title, 'book');
/** Answer companions from stored keys: read only plausible candidates, then run the unmodified matcher on them. */
export async function match(request, route = 'memory') {
  const t = performance.now(), db = await open(), wanted = new Set(), refs = new Set(), queries = request.items.map(q => ({ ...q, normalizedTitle: globalThis.normalise(q.title) }));
  let indexMs = 0; if (route === 'memory' && !titleIndex) [indexMs, titleIndex] = await timed(loadTitleIndex);
  const tx = db.transaction(['keys', 'words', 'items', 'editions']), index = tx.objectStore('keys').index('key'), wordStore = tx.objectStore('words');
  for (const q of queries) for (const key of lookupKeys(q)) wanted.add(key);
  (await Promise.all([...wanted].map(key => get(index.getAllKeys(key))))).flat().forEach(r => refs.add(r));
  if (route === 'memory') { for (const q of queries) { const near = new Set(wordKeys(q).flatMap(w => titleIndex.byWord.get(w) ?? [])); for (const n of near) if (!refs.has(titleIndex.refs[n]) && suggests(q, titleIndex.titles[n])) refs.add(titleIndex.refs[n]); } }
  else { const perWord = new Map(), all = [...new Set(queries.flatMap(wordKeys))]; await Promise.all(all.map(w => get(wordStore.index('word').getAll(w)).then(list => perWord.set(w, list)))); for (const q of queries) { const near = new Map(wordKeys(q).flatMap(w => perWord.get(w)).map(e => [e.ref, e.title])); for (const [ref, title] of near) if (!refs.has(ref) && suggests(q, title)) refs.add(ref); } }
  const items = {}, editions = {}; for (const item of await Promise.all([...refs].map(ref => get(tx.objectStore('items').get(ref))))) if (item) items[item.id] = item;
  const groups = await Promise.all(Object.keys(items).map(id => get(tx.objectStore('editions').index('member').get(id)))), extra = new Set();
  for (const group of groups) if (group) { editions[group.id] = group; for (const id of group.providerItemIds) if (!items[id]) extra.add(id); }
  for (const item of await Promise.all([...extra].map(id => get(tx.objectStore('items').index('id').get(id))))) if (item) items[item.id] = item;
  const readMs = performance.now() - t, sorted = Object.fromEntries(Object.entries(items).sort(([a], [b]) => a < b ? -1 : 1));
  const response = handleExternalApiRequest({ ...globalThis.emptyDatabase(), providerItems: sorted, canonicalItems: editions }, request);
  return { response, indexMs, readMs: round(readMs), totalMs: round(performance.now() - t), candidates: Object.keys(items).length };
}
