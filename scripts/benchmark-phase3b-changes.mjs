#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Personal changes through the background of the development build or of a released package: every
// operation, a new background, the time after a move and a restore, and the records read and written.
// Synthetic library and disposable profile only; never packaged.
//   node scripts/benchmark-phase3b-changes.mjs [--firefox] [--size=10000] [--count=100] [--cold=20] [--subject=next|1.3.0] [--out=file.json]
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { extensionBrowser } from '../tests/helpers/extension-browser.mjs';
import { benchmarkLibrary } from '../tests/helpers/benchmark-library.mjs';
import { createBackup } from '../src/lib/storage.js';
import { comicCoverage } from '../src/lib/comic-coverage.js';
import { normalizeProviderItem, rebuildCanonicalItems, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { random } from '../tests/storage-contract.js';
import { personalLibrary, representativeChanges } from '../tests/personal-changes-library.js';
import { developmentFiles } from './package-development.mjs';
import { readRuntimeZip } from './release.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), size = Number(option('size', '10000')), count = Number(option('count', '100')), cold = Number(option('cold', '20')), subject = option('subject', 'next'), next = subject === 'next', PAGE = 'library-storage.html', started = Date.now();
const files = next ? await developmentFiles({ firefox, sameIdentity: true }) : new Map(readRuntimeZip(await readFile(fileURLToPath(new URL(`../dist/GalacticLibrary-${subject}${firefox ? '-firefox' : ''}.zip`, import.meta.url)))));
// A few comic books with contents in addition, for the operations that compare all books. The joined series
// is continued by one without books here: every saved run of the fixture restarts at 1 and must stay separate.
const special = personalLibrary(random(25), 70), library = structuredClone(special), accounts = Object.fromEntries(Object.values(library.providerProfiles).map(profile => [profile.provider, profile]));
for (const item of Object.values((await benchmarkLibrary(size, 1)).providerItems)) {
  const account = accounts[item.provider] ??= newProviderProfile(item.provider, 'Main'); library.providerProfiles[account.profileId] = account;
  const { id, recordRef, profileId, ...content } = item, own = normalizeProviderItem({ ...content, profileId: account.profileId }, item.updatedAt ?? '2026-12-20T00:00:00.000Z', { profileKeySpace: account.keySpace }); library.providerItems[own.id] = own;
}
library.providerItems = Object.fromEntries(Object.entries(library.providerItems).sort(([a], [b]) => (a < b ? -1 : 1)));
library.canonicalItems = rebuildCanonicalItems(library.providerItems, library.manualMatchDecisions, library.canonicalItems, library.editionSeparations); const complete = validateDatabase(library), calls = await representativeChanges(special), series = comicCoverage(special, {}).groups;
const broad = { ...Object.fromEntries(['confirmContentsSuggestions', 'saveCoverageReferenceDecision', 'saveCoverageResolutions'].map(name => [name, calls[name]])), merges: [[series[0].id, JSON.stringify(['gamma', '2003', 'issue', 'en']), 'Joined', true]] };
files.set('bench-library.json', Buffer.from(JSON.stringify(createBackup(complete)))); files.set('bench-broad.json', Buffer.from(JSON.stringify(broad))); files.set('bench.js', await readFile(new URL('./benchmark-phase3b/changes-page.js', import.meta.url)));
files.set(PAGE, Buffer.from('<!doctype html><meta charset="utf-8"><title>Benchmark</title><script type="module" src="bench.js"></script>'));
if (next) {
  // Counts records in the background, only while a counted change runs and never during a measurement.
  const source = (await readFile(new URL('../tests/indexeddb-adapter-page.js', import.meta.url), 'utf8')).replaceAll('\r\n', '\n'), from = source.indexOf('export async function countAccess'), counter = source.slice(from, source.indexOf('\n}\n', from) + 3).replace('export ', ''), path = 'src/background/library-service.js';
  files.set(path, Buffer.concat([files.get(path), Buffer.from(`\n${counter}let endCount = null, counted = null;\nchrome.runtime.onMessage.addListener((request, sender, respond) => { if (request?.type !== 'BENCH_COUNT') return undefined; if (request.on) { counted = countAccess(() => new Promise(done => { endCount = done; })); respond(true); return undefined; } endCount(); counted.then(respond); return true; });\n`)]));
}
const browser = await extensionBrowser({ files, firefox, geckoId: 'galactic-library@galactichamster.com' }), report = { browser: await browser.version(), subject, size, count };
try {
  const evaluate = await browser.open(PAGE);
  // The library page that opens after the installation shares the thread of this page and would draw every change as well. It opens a moment later.
  await pause(2000); await evaluate('const own = await chrome.tabs.getCurrent(); for (const tab of await chrome.tabs.query({})) if (tab.id !== own.id) await chrome.tabs.remove(tab.id).catch(() => {}); return true;'); report.afterMove = await evaluate(`return await prepare(${next});`); if (next) report.afterRestore = await evaluate('return await restoreAgain();');
  report.broad = await evaluate(`return await broad(${Math.min(count, 10)},${next});`);
  // 1.3.0 answers a separation without its reference, so it is measured with the operations that can be repeated.
  report.operations = {}; for (const name of (await evaluate('return names();')).filter(entry => next || !/Separation|separateEdition/u.test(entry))) { const all = await evaluate(`return await measure(${JSON.stringify(name)},${count});`); report.operations[name] = await evaluate(`return summary(${JSON.stringify(all.length ? all : [0])});`); const slow = all.map((ms, index) => [index, ms]).filter(([, ms]) => ms > 100); if (slow.length) (report.slowerThan100ms ??= {})[name] = slow; }
  const first = async (name, from) => { const all = []; for (let n = 0; n < cold; n++) { await browser.stopBackground(); await pause(120); all.push(...await evaluate(`return await measure(${JSON.stringify(name)},1,${from + n});`)); } return evaluate(`return summary(${JSON.stringify(all)});`); };
  if (cold) report.newBackground = { saveReadingState: await first('saveReadingState', 2000), 'saveManualMatchDecision (same edition)': next ? await first('saveManualMatchDecision (same edition)', 0) : undefined };
  if (next) { report.records = {}; for (const name of await evaluate('return names();')) { const n = name === 'saveManualMatchDecision (same edition)' ? 60 : name === 'removeManualMatchDecision' || name.includes('different') ? 60 : name.includes('Edition') && !name.includes('Match') ? 101 : name === 'saveOwnershipCorrections' ? count + 1 : name.includes('OwnershipReview') ? 160 : 150; let used = null; for (let extra = 0; extra < 5 && (!used || used.failed); extra++) used = await evaluate(`try{return await counted(${JSON.stringify(name)},${n + extra});}catch(error){await chrome.runtime.sendMessage({type:'BENCH_COUNT',on:false});return {failed:error.message};}`); report.records[name] = used.failed ?? { read: used.read, written: used.written, wholeStores: used.wholeStore }; } }
} finally { await browser.dispose(); }
report.seconds = Math.round((Date.now() - started) / 1000); console.log(JSON.stringify(report, null, 1)); if (option('out')) await writeFile(option('out'), JSON.stringify(report, null, 1) + '\n');
