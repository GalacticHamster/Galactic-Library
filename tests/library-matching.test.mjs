// SPDX-License-Identifier: GPL-3.0-or-later
// Matching from prepared titles gives the same answers as the complete library: every classification, reason,
// order and coverage. The stores are small in-memory stand-ins; tests/library-reading.mjs uses real browsers.
//   node --test tests/library-matching.test.mjs        (LIBRARY_MATCHING_TITLES=60000 for the complete comparison)
import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { createLibraryMatching } from '../src/background/library-matching.js';
import { matchEntry, openBlock, packBlock } from '../src/lib/library-blocks.js';
import { splitLibrary } from '../src/lib/library-records.js';
import { registerCommittedSnapshot } from '../src/lib/committed-snapshot.js';
import { handleExternalApiRequestAsync } from '../src/lib/external-api.js';
import { random } from './storage-contract.js';
import { matchingLibrary, matchingRequest } from './matching-library.js';

export function storageOf(library, { size = 40, damage = () => {} } = {}) {
  const stores = {}, keyOf = { meta: row => row.key, providers: row => row.provider, accounts: row => row.profileId, items: row => row.recordRef, editions: row => row.id, userData: row => `${row.kind}\n${row.ref}`, history: row => `${row.kind}\n${row.ref}`, feeds: row => `${row.client}\n${row.ref}` };
  const totals = { items: 0, titleAliases: 1, ownershipReviews: 1, contentReviews: 1 };
  for (const [store, row] of splitLibrary(library)) { (stores[store] ??= new Map()).set(keyOf[store](row), row); if (store === 'items') totals.items++; } stores.meta.set('library', { sequence: 1, totals });
  const byId = new Map(), member = new Map(); for (const item of stores.items.values()) byId.set(item.id, item.recordRef); for (const edition of stores.editions?.values() ?? []) for (const id of edition.providerItemIds) member.set(id, edition);
  const tx = { objectStore: name => ({ get: key => stores[name]?.get(Array.isArray(key) ? key.join('\n') : key), getAll: kind => [...stores[name]?.values() ?? []].filter(row => !kind || row.kind === kind), index: index => (index === 'id' ? { getKey: id => byId.get(id) } : { get: id => member.get(id) }) }) };
  const items = [...stores.items.values()].sort((a, b) => (a.recordRef < b.recordRef ? -1 : 1)), rows = [];
  for (let at = 0; at < items.length; at += size) { const row = packBlock('match', at ? items[at].recordRef : '', items.slice(at, at + size).map(item => matchEntry({ item, aliases: library.titleAliases[item.recordRef] ?? null, review: library.contentReviews[item.id] ?? null }))); rows.push({ ...row, opened: openBlock(row) }); }
  damage(rows); const cache = { sequence: 1, rows, past: {}, decided: {} };
  return { matchBlocks: async () => cache, readMany: async requests => Object.fromEntries(await Promise.all(Object.entries(requests).map(async ([name, work]) => [name, await work(tx, value => value, kind => kind, rows => rows)]))), readLibrary: async () => ({ library: structuredClone(library), damaged: [] }), listCompanionFeeds: async () => [] };
}
const complete = library => registerCommittedSnapshot(Object.freeze(structuredClone(library)));
const ask = (library, request) => handleExternalApiRequestAsync(library, request, { appVersion: '1.4.0', cacheImmutableRecords: true, cacheCommittedProjection: true });

async function compare({ seed, titles }) {
  const r = random(seed), counts = { titles: 0, owned: 0, possible: 0, partial: 0, history: 0, coverage: 0, candidates: 0, held: 0 }; let paths = new Set();
  for (let round = 0; counts.titles < titles; round++) {
    const library = matchingLibrary(r, round % 3 === 0 ? 60 : 500), matching = createLibraryMatching(storageOf(library), { onTiming: timing => { paths.add(timing.path); counts.candidates += timing.candidates; } }), whole = complete(library); counts.held += Object.keys(library.providerItems).length;
    for (let batch = 0; batch < 2; batch++) {
      const request = matchingRequest(r, library, 250), [expected, actual] = [await ask(whole, request), await matching.handle(structuredClone(request), { appVersion: '1.4.0' })]; assert.equal(expected.ok, true, JSON.stringify(expected).slice(0, 300));
      for (let at = 0; at < request.items.length; at++) {
        if (JSON.stringify(expected.results[at]) !== JSON.stringify(actual.results?.[at])) assert.fail(`seed ${seed}, round ${round}: ${JSON.stringify(request.items[at])}\nexpected ${JSON.stringify(expected.results[at]).slice(0, 3000)}\nactual   ${JSON.stringify(actual.results?.[at]).slice(0, 3000)}`);
        const result = JSON.stringify(expected.results[at]); counts.owned += /"owned":true/u.test(result); counts.possible += /"possibleMatches":\[\{/u.test(result); counts.partial += /"partialMatches":\[\{/u.test(result); counts.history += /not-observed-in-last-full-scan/u.test(result); counts.coverage += /"coverage":\{/u.test(result);
      }
      counts.titles += request.items.length;
    }
  }
  assert.deepEqual([...paths], ['index']); return counts;
}
if (!isMainThread && workerData?.seed) parentPort.postMessage(await compare(workerData));
else {
  const all = Number(process.env.LIBRARY_MATCHING_TITLES ?? 4000), parts = 4;
  test(`indexed matching equals complete matching for ${all} altered titles`, async t => {
    const results = await Promise.all(Array.from({ length: parts }, (_, part) => new Promise((resolve, reject) => { const worker = new Worker(new URL(import.meta.url), { workerData: { seed: Number(process.env.LIBRARY_MATCHING_SEED ?? 1) * 100 + part, titles: all / parts } }); worker.once('message', resolve); worker.once('error', reject); })));
    const sum = name => results.reduce((total, result) => total + result[name], 0), summary = Object.fromEntries(Object.keys(results[0]).map(name => [name, sum(name)])); t.diagnostic(JSON.stringify(summary));
    for (const name of ['owned', 'possible', 'partial', 'history', 'coverage']) assert.ok(summary[name] > summary.titles / 100, `${name}: ${summary[name]}`);
  });
  test('status, reminders and refused requests are answered as before', async () => {
    for (let seed = 1; seed <= 6; seed++) {
      const r = random(seed), library = matchingLibrary(r, 200), matching = createLibraryMatching(storageOf(library)), whole = complete(library);
      for (const request of [{ type: 'PING' }, { type: 'GET_STATUS', apiVersion: 1 }, { type: 'GET_STATUS', apiVersion: 9 }, { type: 'GET_REMINDERS', apiVersion: 1 }, { type: 'GET_REMINDERS', apiVersion: 1, provider: 'humble', offset: 3, limit: 5 }, { type: 'GET_REMINDERS', apiVersion: 2 }, { type: 'OTHER' }, null, { type: 'MATCH_ITEMS', apiVersion: 1, items: [] }, { type: 'MATCH_ITEMS', apiVersion: 1, items: [{ title: '' }] }, { type: 'MATCH_ITEMS', apiVersion: 3, items: [{ title: 'A' }] }, { type: 'MATCH_ITEMS', apiVersion: 2, items: [{ title: '' }, { title: 'It', attributes: { odd: 1 } }, { title: 'It' }] }]) assert.deepEqual(await matching.handle(request, { appVersion: '1.4.0' }), await ask(whole, request), JSON.stringify(request));
    }
  });
  test('without usable lookup data the complete library answers', async () => {
    const r = random(9), library = matchingLibrary(r, 120), storage = storageOf(library), timings = [], matching = createLibraryMatching({ ...storage, matchBlocks: async () => { throw Error('damaged'); } }, { onTiming: timing => timings.push(timing.path) }), request = matchingRequest(r, library, 50, 2);
    assert.deepEqual(await matching.handle(request, { appVersion: '1.4.0' }), await ask(complete(library), request)); assert.deepEqual(timings, ['library']);
  });
}
