// SPDX-License-Identifier: GPL-3.0-or-later
// Browser part of scripts/benchmark-phase3b-adapter.mjs. Never packaged.
import '../../tests/indexeddb-adapter-page.js';
import { library, round, summary, timed } from '../../phase3a-library.js';
const { createIndexedDbStoreAdapter, writeLibraryGeneration, validReadingState, normalizeProviderItem, validateDatabase } = globalThis.adapterTools;
globalThis.ready = false;
const AT = '2026-12-20T00:00:00.000Z', ask = async message => { const reply = await chrome.runtime.sendMessage(message); if (!reply?.ok) throw Error(reply?.message ?? 'No answer'); return reply.value; };
let generation, adapter, items, accounts;
const pickItem = i => items[(i * 7919) % items.length], reading = i => validReadingState('reading', i % 100), change = (stores, work) => adapter.runTransaction({ stores }, work);
const retitle = (item, title) => normalizeProviderItem({ ...item, title }, AT, { profileKeySpace: accounts[item.profileId].keySpace });
const painted = () => new Promise(done => requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = done; channel.port2.postMessage(null); }));

globalThis.setUp = async (size, seed) => {
  const out = {}; let source; [out.prepareMs, source] = await timed(() => JSON.parse(JSON.stringify(validateDatabase(library(size, seed)))));
  generation = crypto.randomUUID(); [out.writeLibraryMs] = await timed(() => writeLibraryGeneration(indexedDB, generation, source));
  items = Object.values(source.providerItems); accounts = source.providerProfiles; adapter = createIndexedDbStoreAdapter({ generation }); await ask({ operation: 'open', generation }); return out;
};
globalThis.measure = async count => {
  const out = {}, several = async (n, work) => { const all = []; for (let i = 0; i < n; i++) all.push((await timed(() => work(i)))[0]); return { ...summary(all), first: all[0] }; };
  out.readTitle = await several(count, i => adapter.getItem(pickItem(i).recordRef));
  // Request to the background until the confirmed answer.
  out.saveReading = await several(count, i => ask({ operation: 'saveReading', generation, ref: pickItem(i).recordRef, value: reading(i) }));
  const titles = Array.from({ length: Math.ceil(count / 2) }, (_, i) => retitle(pickItem(i + 5000), i % 2 ? pickItem(i + 9000).title : `Renamed ${i}`));
  out.saveTitle = await several(titles.length, i => ask({ operation: 'saveTitle', generation, item: titles[i] }));
  // The same including reading the saved state again and one drawn frame. The real library page is not connected yet.
  const list = document.body.appendChild(document.createElement('ul')); list.innerHTML = Array.from({ length: 50 }, (_, i) => `<li>${i}</li>`).join('');
  const frame = await several(30, painted); out.emptyFrame = frame;
  const frames = [];
  out.saveAndShow = await several(Math.ceil(count / 2), async i => { const { recordRef } = pickItem(i + 300); await ask({ operation: 'saveReading', generation, ref: recordRef, value: reading(i + 1) }); const saved = await adapter.getUserData('readingStates', recordRef); list.children[i % 50].textContent = `${saved.status} ${saved.progress}`; frames.push((await timed(painted))[0]); });
  out.frameWithinSaveAndShow = summary(frames);
  out.page50 = await several(30, i => adapter.queryItems({ mediaType: 'book' }, pickItem(i).recordRef, 50));
  out.titles200 = await several(5, i => change(['providerItems'], tx => tx.putMany('providerItems', Array.from({ length: 200 }, (_, n) => retitle(pickItem(i * 200 + n + 20000), `Group ${i} title ${n}`)))));
  // Direct proof of effort: records touched by one change.
  const effort = async work => { const { read, written, wholeStore } = await countAccess(work); return { read, written, wholeStore }; };
  out.effort = { reading: await effort(() => change(['userData'], tx => tx.put('userData', { kind: 'readingStates', ref: pickItem(77).recordRef, value: reading(3) }))), title: await effort(() => change(['providerItems'], tx => tx.put('providerItems', retitle(pickItem(78), 'Unique synthetic name')))) };
  return out;
};
globalThis.coldEdit = async i => (await timed(() => ask({ operation: 'saveReading', generation, ref: pickItem(i + 600).recordRef, value: reading(i) })))[0];
globalThis.wholeLibrary = async () => { const [readLibraryMs, { library: value }] = await timed(() => adapter.readLibrary()); if (Object.keys(value.providerItems).length !== items.length) throw Error('Titles are missing'); return { readLibraryMs }; };
globalThis.summaryOf = values => ({ ...summary(values), values: values.map(round) });
globalThis.ready = true;
