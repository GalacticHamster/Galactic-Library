#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// The real library page, the popup and comparisons of the development build or of a released package:
// start, search, filters, sorting, pages, a change until it is visible, comparisons, memory and the time
// while lookup data is still built. Synthetic library and disposable profile only; never packaged.
//   node scripts/benchmark-phase3b-reading.mjs [--firefox] [--size=10000] [--subject=next|1.3.0|1.2.0] [--count=20] [--starts=5] [--parts=start,browse,edit,match,indexing,export,memory] [--out=file.json]
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { extensionBrowser } from '../tests/helpers/extension-browser.mjs';
import { benchmarkLibrary } from '../tests/helpers/benchmark-library.mjs';
import { alteredTitle } from '../tests/matching-titles.js';
import { random } from '../tests/storage-contract.js';
import { projectLegacyDatabase } from '../src/lib/legacy-backup.js';
import { developmentFiles } from './package-development.mjs';
import { readRuntimeZip } from './release.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), size = Number(option('size', '10000')), count = Number(option('count', '20')), starts = Number(option('starts', '5')), subject = option('subject', 'next'), next = subject === 'next', parts = option('parts', 'start,browse,edit,match,indexing,export').split(','), PAGE = 'library-storage.html', started = Date.now();
const files = next ? await developmentFiles({ firefox, sameIdentity: true }) : new Map(readRuntimeZip(await readFile(fileURLToPath(new URL(`../dist/GalacticLibrary-${subject}${firefox ? '-firefox' : ''}.zip`, import.meta.url)))));
const library = await benchmarkLibrary(size, 1), items = Object.values(library.providerItems), r = random(5), words = [...new Set(items.filter((_, index) => index % Math.ceil(items.length / 40) === 0).flatMap(item => [item.title, item.title.split(' ')[0]]))];
// A third of the offered titles is owned under the same name, a third under a changed one, a third is unknown.
const offered = items.filter(entry => ['game', 'book'].includes(entry.mediaType)), request = Array.from({ length: 1500 }, (_, index) => { const item = r.pick(offered); return { id: `offer-${index}`, title: index % 3 === 0 ? item.title : index % 3 === 1 ? alteredTitle(r, item.title) : `Unlisted ${index} ${alteredTitle(r, item.title)}`, mediaType: item.mediaType }; });
const tail = Buffer.from(await readFile(new URL('./benchmark-phase3b/reading-page.js', import.meta.url)));
// 1.2.0 has the previous format.
files.set('bench-library.json', Buffer.from(JSON.stringify(subject === '1.2.0' ? projectLegacyDatabase(library).database : library))); files.set('bench-request.json', Buffer.from(JSON.stringify({ items: request }))); files.set('bench-hooks.js', tail);
for (const path of ['options.html', 'popup.html']) files.set(path, Buffer.from(files.get(path).toString('utf8').replace('</body>', '<script type="module" src="bench-hooks.js"></script></body>')));
// At 100,000 titles Firefox sometimes does not deliver a message after long work in the page, in every version. A message that did not arrive is sent again; the time counts.
const RESEND = 'const send = chrome.runtime.sendMessage.bind(chrome.runtime); chrome.runtime.sendMessage = async message => { for (let tries = 0; ; tries++) try { return await send(message); } catch (error) { if (tries > 40 || !/Receiving end does not exist/u.test(error.message)) throw error; globalThis.resent = (globalThis.resent ?? 0) + 1; await new Promise(done => setTimeout(done, 250)); } };\n';
// The parts of a comparison, measured in the page with the code of the background: loading lookup data, finding candidates, comparing titles.
const STAGES = `
globalThis.stages = async () => {
  const [{ createLibraryMatching }, { createIndexedDbStoreAdapter }] = await Promise.all([import('./src/background/library-matching.js'), import('./src/background/indexeddb-library.js')]), { galacticLibraryDatabase: { generation } } = await area.get('galacticLibraryDatabase');
  const storage = createIndexedDbStoreAdapter({ indexedDB, generation, appVersion: chrome.runtime.getManifest().version }), { items } = await (await fetch('/bench-request.json')).json(), all = [], matching = createLibraryMatching(storage, { onTiming: timing => all.push(timing) }), out = {};
  const ask = (count, at) => matching.handle({ type: 'MATCH_ITEMS', apiVersion: 2, items: items.slice(at, at + count).map(({ id, ...item }) => ({ requestId: id, ...item })) }, { cacheImmutableRecords: true, cacheCommittedProjection: true });
  await ask(20, 0); out.firstLoadMs = all[0].loadMs; for (const [count, times] of [[20, 20], [500, 3]]) { all.length = 0; for (let n = 0; n < times; n++) { const answer = await ask(count, n * count); if (!answer.ok) throw Error(answer.error); } const middle = key => all.map(timing => timing[key]).sort((a, b) => a - b)[Math.floor(all.length / 2)]; out[count] = { path: all[0].path, candidates: middle('candidates'), findMs: middle('retrievalMs'), compareMs: middle('comparisonMs'), totalMs: middle('totalMs') }; }
  await storage.close(); return out;
};
`;
files.set('bench.js', Buffer.from(`${RESEND}import { libraryStorageArea } from './src/background/private-storage.js';\nconst area = libraryStorageArea(chrome, indexedDB);\nglobalThis.call = async (operation, ...args) => { const reply = await chrome.runtime.sendMessage({ type: 'GL_LIBRARY_STORAGE', operation, args }); if (!reply?.ok) throw Error(reply?.error?.message); return reply.value; };\nglobalThis.place = async () => { ${next ? `await call('clear', { confirmed: true }); ` : ''}await area.set({ galacticLibraryDatabase: await (await fetch('/bench-library.json')).json() }); return true; };\nawait import('./bench-hooks.js');\n${next ? STAGES : ''}`));
files.set(PAGE, Buffer.from('<!doctype html><meta charset="utf-8"><title>Benchmark</title><script type="module" src="bench.js"></script>'));
const note = label => { if (process.argv.includes('--detail')) console.error(`${Math.round((Date.now() - started) / 1000)} s: ${label}`); };
const summary = all => { const s = [...all].sort((a, b) => a - b), at = share => s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * share) - 1))]; return { n: s.length, median: at(0.5), p95: at(0.95), max: s.at(-1) }; };
const browser = await extensionBrowser({ files, firefox, geckoId: 'galactic-library@galactichamster.com' }), report = { browser: await browser.version(), subject, size };
/** Private memory of the disposable browser with all its processes. */
const memory = () => { const list = execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.PrivatePageCount) $($_.PeakPageFileUsage)" }'], { windowsHide: true, encoding: 'utf8' }).trim().split(/\r?\n/u).map(line => line.split(' ').map(Number)), own = new Set([browser.pid]); for (let grown = true; grown;) { grown = false; for (const [id, parent] of list) if (own.has(parent) && !own.has(id)) { own.add(id); grown = true; } } memory.last = list.filter(([id]) => own.has(id)); return Math.round(memory.last.reduce((sum, [, , bytes]) => sum + bytes, 0) / 1048576); };
memory.peak = () => Math.round(Math.max(...memory.last.map(([, , , peak]) => peak)) / 1024);
try {
  note('fixture and browser'); let evaluate = await browser.open(PAGE); await evaluate('return await place();'); note('placed');
  if (next) {
    if (parts.includes('indexing')) {
      // Right after the move, while lookup data is still built.
      await evaluate(`await call('migrate');return true;`); const during = report.duringIndexing = {}; during.match20 = await evaluate('return await bench.match(20,2);'); evaluate = await browser.open('options.html'); during.start = await evaluate('return await bench.start();'); const seen = await evaluate(`return await bench.browse(2,${JSON.stringify(words)});`); during.search = seen.search; during.filter = seen.filter; during.edit = await evaluate('return await bench.edit(3);'); evaluate = await browser.open(PAGE); during.finishedBefore = (await evaluate(`return await call('state');`)).lookup?.ready;
    } else await evaluate(`await call('migrate');return true;`);
    await evaluate(`await call('finishLookupKeys');return true;`);
  } else { await browser.stopBackground(); await pause(300); await evaluate('return await bench.match(1,1);'); }
  note('moved');
  if (parts.includes('start')) {
    const cold = [], warm = [], heaps = []; for (let n = 0; n < starts; n++) { await browser.stopBackground(); await pause(200); evaluate = await browser.open('options.html'); const found = await evaluate('return await bench.start();'); cold.push(found); heaps.push(found.heapMB); } report.memoryAfterStartMB = memory();
    for (let n = 0; n < starts; n++) { evaluate = await browser.open('options.html'); warm.push(await evaluate('return await bench.start();')); } report.start = { cold: { first: summary(cold.map(v => v.first)), complete: summary(cold.map(v => v.complete)) }, warm: { first: summary(warm.map(v => v.first)), complete: summary(warm.map(v => v.complete)) }, pageHeapMB: heaps.at(-1) };
    const popups = []; for (let n = 0; n < starts; n++) { evaluate = await browser.open('popup.html'); popups.push((await evaluate('return await bench.popup();')).ms); } report.popup = summary(popups);
  }
  if (parts.includes('browse') || parts.includes('edit') || parts.includes('export')) { evaluate = await browser.open('options.html'); await evaluate('return await bench.start();'); await pause(500); }
  note('started');
  if (parts.includes('browse')) report.browse = Object.fromEntries(Object.entries(await evaluate(`return await bench.browse(${count},${JSON.stringify(words)});`)).map(([name, times]) => [name, summary(times)]));
  note('browsed');
  if (parts.includes('edit')) { const times = await evaluate(`return await bench.edit(${count});`); report.edit = { ...summary(times), first: times[0] }; }
  note('edited');
  if (parts.includes('export')) { const times = []; for (let n = 0; n < Math.min(starts, 5); n++) times.push(await evaluate('return await bench.export();')); report.export = summary(times); }
  note('exported');
  if (parts.includes('memory')) {
    // Several library pages at once: private memory after a rest, the largest process ever since the start of the pages, and the retained heap of a page (Chrome).
    await browser.stop(); await browser.start(); evaluate = await browser.open(PAGE); await pause(2000); await evaluate(`const own = await chrome.tabs.getCurrent(); for (const tab of await chrome.tabs.query({})) if (tab.id !== own.id) await chrome.tabs.remove(tab.id).catch(() => {}); return true;`); await pause(8000); const pages = [{ pages: 0, totalMB: memory(), peakMB: memory.peak() }];
    for (let n = 1; n <= 3; n++) { const ms = await evaluate(`const from = performance.now(), tab = await chrome.tabs.create({ url: chrome.runtime.getURL('options.html'), active: true }); for (;;) { const view = chrome.extension.getViews({ type: 'tab' }).filter(view => view !== window && view.document.querySelector('#library-items')?.children.length && view.document.querySelector('#library-load-status').hidden); if (view.length >= ${n}) break; if (performance.now() - from > 120000) throw Error('The page did not open.'); await new Promise(done => setTimeout(done, 25)); } return Math.round(performance.now() - from);`); await pause(8000); pages.push({ pages: n, ms, totalMB: memory(), peakMB: memory.peak() }); }
    report.memory = { pages }; await evaluate(`const own = await chrome.tabs.getCurrent(); for (const tab of await chrome.tabs.query({})) if (tab.id !== own.id) await chrome.tabs.remove(tab.id).catch(() => {}); return true;`); evaluate = await browser.open('options.html'); await evaluate('return await bench.start();');
    if (!firefox) { await browser.send('HeapProfiler.enable'); await pause(1500); for (let n = 0; n < 3; n++) await browser.send('HeapProfiler.collectGarbage'); report.memory.retainedHeapMB = Math.round((await browser.send('Runtime.getHeapUsage')).usedSize / 1048576); }
  }
  if (parts.includes('match')) {
    evaluate = await browser.open(PAGE); const wake = [], cold = []; for (let n = 0; n < starts; n++) { await browser.stopBackground(); await pause(200); wake.push(await evaluate('return await bench.wake();')); await browser.stopBackground(); await pause(200); cold.push(...await evaluate(`return await bench.match(20,1,${n * 20});`)); }
    report.match = { newBackground: summary(wake), cold20: summary(cold), warm20: summary(await evaluate(`return await bench.match(20,${count},100);`)), warm500: summary(await evaluate(`return await bench.match(500,${Math.min(count, size > 20000 && !next ? 1 : 3)});`)) }; report.memoryAfterMatchMB = memory(); if (next) report.match.stages = await evaluate('return await stages();');
  }
} finally { await browser.dispose(); }
report.seconds = Math.round((Date.now() - started) / 1000); console.log(JSON.stringify(report)); if (option('out')) await writeFile(option('out'), JSON.stringify(report, null, 1) + '\n');
