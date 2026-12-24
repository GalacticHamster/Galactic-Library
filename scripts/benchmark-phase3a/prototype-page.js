// SPDX-License-Identifier: GPL-3.0-or-later
import { createEmptyDatabase } from './src/lib/models.js';
import { titleKey } from './src/lib/normalization.js';
import { handleExternalApiRequest } from './src/lib/external-api.js';
import { library, queriesFor, records, round, summary, timed } from './phase3a-library.js';
import { applyScan, batches, editBlock, allBlocks, writeCosts, get, migrate, open, WORD_INDEX } from './phase3a-store.js';
globalThis.emptyDatabase = createEmptyDatabase; globalThis.normalise = titleKey;
// A background that is just stopping can miss a message. Repeat it and report how often that happened.
let reconnects = 0;
const call = async message => { let r; for (let n = 0; ; n++) try { r = await chrome.runtime.sendMessage(message); break; } catch (error) { if (n === 5) throw error; reconnects++; await new Promise(done => setTimeout(done, 1000)); } if (!r?.ok) throw Error(r?.error ?? 'No reply'); return r.value; };
const heap = () => performance.memory ? Math.round(performance.memory.usedJSHeapSize / 2 ** 20) : null, usage = async () => Math.round((await navigator.storage.estimate()).usage / 2 ** 20);
const plain = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
// The released location of the old library: extension storage in Chrome, a private store in Firefox.
async function oldArea(firefox) { if (!firefox) return chrome.storage.local; const { createPrivateStorage } = await import('./src/background/private-storage.js'); return createPrivateStorage(indexedDB); }
export const listing = async () => {
  const db = await open(), out = {}; let rows;
  [out.rowsMs, rows] = await timed(async () => { const all = []; for await (const group of batches(db, 'rows', 10000)) all.push(...group); return all; }); [out.shardsMs] = await timed(async () => (await allBlocks()).flatMap(s => s.rows));
  [out.sortMs] = await timed(() => rows.sort((a, b) => a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
  const page = refs => timed(() => { const store = db.transaction('items').objectStore('items'); return Promise.all(refs.map(r => get(store.get(r.ref)))); });
  [out.firstPageMs] = await page(rows.slice(0, 50)); [out.deepPageMs] = await page(rows.slice(-50));
  const found = []; for (const term of ['shadow', 'iron ember', 'author 12', 'velvet', 'vol. 3', 'zzz', 'atlas', 'golden storm']) { const words = term.split(' '); found.push((await timed(() => rows.filter(r => words.every(w => r.text.includes(w)))))[0]); }
  out.search = summary(found); [out.filterSortMs] = await timed(() => rows.filter(r => r.media === 'book' && r.ownership === 'owned').sort((a, b) => (b.acquired ?? '').localeCompare(a.acquired ?? ''))); out.rows = rows.length; if (new Set(rows.map(r => r.ref)).size !== await get(db.transaction('items').objectStore('items').count())) throw Error('The list is incomplete'); return out;
};
globalThis.run = async ({ size, seed, firefox, dense }) => {
  const out = {}, database = library(size, seed, dense), area = await oldArea(firefox), base = await usage(); let peak = 0;
  await area.set({ galacticLibraryDatabase: database }); out.oldCopyMiB = await usage() - base;
  let old; [out.readOldMs, old] = await timed(async () => (await area.get({ galacticLibraryDatabase: null })).galacticLibraryDatabase);
  [out.migrationMs, out.migration] = await timed(() => migrate(old, () => { peak = Math.max(peak, heap() ?? 0); }));
  out.writeCosts = await writeCosts(Object.values(old.providerItems).slice(0, 20000));
  out.heapPeakMiB = peak || null; out.withBothMiB = await usage() - base;
  const [gzipMs, gz] = await timed(async () => (await new Response(new Blob([JSON.stringify(old)]).stream().pipeThrough(new CompressionStream('gzip'))).blob()).size); out.compressedCopy = { ms: gzipMs, MiB: +(gz / 2 ** 20).toFixed(1), plainMiB: +(new Blob([JSON.stringify(old)]).size / 2 ** 20).toFixed(1) };
  const queries = queriesFor(database), books = Object.values(database.providerItems).filter(i => i.mediaType === 'book'), any = Object.values(database.providerItems);
  await call({ operation: 'ping' });
  const wrong = []; let suggested = 0; for (let i = 0; i < queries.length; i += 20) { const request = { type: 'MATCH_ITEMS', apiVersion: 1, items: queries.slice(i, i + 20) }; const expected = handleExternalApiRequest(database, request), route = WORD_INDEX && i % 40 ? 'index' : 'memory', answer = await call({ operation: 'match', request, route }); if (!expected.ok || !expected.results.some(r => r.matches.length)) throw Error('The comparison needs real answers'); suggested += expected.results.filter(r => r.status === 'possible' || r.matches.some(m => m.confidence < 1)).length; if (plain(expected) !== plain(answer.response)) wrong.push(i); }
  out.matchAnswersDiffering = wrong.length; out.matchPossibleAnswers = suggested; out.matchBatchesCompared = queries.length / 20;
  const edit = [], store = []; for (let i = 0; i < 40; i++) { const [ms, v] = await timed(() => call({ operation: 'saveReading', ref: books[i * 13 % books.length].recordRef, value: { status: 'reading', progress: i } })); edit.push(ms); store.push(v.storeMs); } out.readingEdit = { endToEnd: summary(edit), store: summary(store) };
  const title = [], titleStore = []; let widest = 0; for (let i = 0; i < 20; i++) { const [ms, v] = await timed(() => call({ operation: 'saveTitle', ref: any[i * 17 % any.length].recordRef, title: i % 2 ? any[(i * 29 + 10) % any.length].title : 'Renamed title ' + i })); title.push(ms); titleStore.push(v.storeMs); widest = Math.max(widest, v.affected); } out.titleEdit = { endToEnd: summary(title), store: summary(titleStore), widestRegroup: widest };
  const blocks = []; for (let i = 0; i < 20; i++) blocks.push((await timed(() => editBlock(i % Math.ceil(size / 500), i)))[0]); out.blockEdit = summary(blocks);
  const db = await open(), reads = []; for (let i = 0; i < 100; i++) reads.push((await timed(() => get(db.transaction('items').objectStore('items').get(any[i * 31 % any.length].recordRef))))[0]); out.recordRead = summary(reads);
  const steam = (await get(db.transaction('items').objectStore('items').index('provider').getAll('steam'))); out.unchangedScan = await applyScan('steam', steam);
  out.newRecords = await applyScan('steam', Object.values(records(10000, seed + 1, 'new')).filter(i => i.provider === 'steam'));
  [out.exportMs, out.exportMiB] = await timed(async () => { const parts = ['{"items":[']; let first = true; for await (const batch of batches(db, 'items')) { parts.push((first ? '' : ',') + batch.map(i => JSON.stringify(i)).join(',')); first = false; } for await (const batch of batches(db, 'editions')) parts.push(batch.map(i => JSON.stringify(i)).join(',')); parts.push(']}'); return +(new Blob(parts).size / 2 ** 20).toFixed(1); });
  [out.writeBackMs] = await timed(async () => { const items = {}, editions = {}; for await (const b of batches(db, 'items')) for (const i of b) items[i.id] = i; for await (const b of batches(db, 'editions')) for (const e of b) editions[e.id] = e; await area.set({ galacticLibraryDatabase: { ...database, providerItems: items, canonicalItems: editions } }); });
  await area.set({ galacticLibraryDatabase: { schemaVersion: 15 } }); out.afterRetiringOldMiB = await usage() - base; out.queries = queries; out.reconnects = reconnects; return out;
};
globalThis.cold = async (queries, size) => {
  const request = n => ({ type: 'MATCH_ITEMS', apiVersion: 1, items: Array.from({ length: n }, (_, i) => queries[i % queries.length]) }), ask = async (n, route = 'memory') => { const [ms, v] = await timed(() => call({ operation: 'match', request: request(n), route })); return { ms, workerMs: v.totalMs, indexMs: v.indexMs, readMs: v.readMs, candidates: v.candidates }; };
  const out = WORD_INDEX ? { coldThroughStoredWords20: await ask(20, 'index') } : {}; out.cold20 = await ask(20); out.warm20 = [await ask(20), await ask(20), await ask(20)]; if (size <= 50000) out.warm500 = [await ask(500), await ask(500)]; out.listing = await listing(); out.reconnects = reconnects; return out;
};
globalThis.ready = true;
