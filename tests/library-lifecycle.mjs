// SPDX-License-Identifier: GPL-3.0-or-later
// Moving, restoring, clearing, repairing and preparing the library in real browsers (Phase 3B, milestone 2).
// Synthetic data and disposable profiles only. Groups run in separate browsers, two at a time unless --browsers says otherwise.
//   node tests/library-lifecycle.mjs [--firefox] [--only=moving,restore]  [--browsers=3]
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { adapterBrowser } from './indexeddb-adapter.mjs';
import { accumulatedLibraries } from './storage-libraries.mjs';
import { currentLibrary } from './downgrade-fixture.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome';
// The storage modules are part of the ordinary package that every test browser gets.
export const NEW_MODULES = [];
/** The stored state of released versions as it was, including unfinished work. */
export async function storedStates() {
  const read = version => JSON.parse(readFileSync(new URL(`./fixtures/upgrade/gl-${version}-accumulated.json`, import.meta.url), 'utf8')).stored;
  const current = (await currentLibrary()).values; return { '1.0.7': read('1.0.7'), '1.1.0': read('1.1.0'), '1.2.0': read('1.2.0'), current };
}
export async function lifecycleFiles(page) {
  const file = async path => Buffer.from((await readFile(new URL('../' + path, import.meta.url), 'utf8')).replace(/\r\n/gu, '\n'));
  return { ...Object.fromEntries(await Promise.all([...NEW_MODULES, page].map(async path => [path, await file(path)]))), 'tests/states.json': Buffer.from(JSON.stringify(await storedStates())), 'tests/libraries.json': Buffer.from(JSON.stringify(await accumulatedLibraries())) };
}
if (process.argv[1]?.endsWith('library-lifecycle.mjs')) {
  const interrupted = ['migrate', 'restore', 'restore-old', 'clear', 'prepare', 'previous', 'repair', 'older-clear'], all = ['moving', 'refusals', 'leftovers', 'access', 'concurrency', 'parity', 'forgetting', 'forgetting-ended', 'jobs', 'attempts', 'stalls', 'withheld', 'settling', ...interrupted, ...interrupted.map(name => 'power-' + name), 'power-forgetting'], only = option('only', all.join()).split(','), started = Date.now(), script = 'tests/library-lifecycle-page.js', extra = await lifecycleFiles(script); let failed = 0;
  const queue = all.filter(group => only.includes(group)), limit = (label, work) => { let timer; return Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(Error(`${label} did not finish in 120 seconds.`)), 120000); })]).finally(() => clearTimeout(timer)); };
  await Promise.all(Array.from({ length: Math.min(Number(option('browsers', '2')), queue.length) }).map(async () => {
    const browser = await adapterBrowser({ firefox, extra, script });
    try { const evaluate = await browser.open('adapter.html'); for (let group; (group = queue.shift());) try { console.log(`PASS ${name}: ${group} ${JSON.stringify(await limit(group, evaluate(`return await runLifecycle(${JSON.stringify(interrupted.includes(group.replace('power-', '')) ? 'interruptions' : group.replace('power-', '').replace('-ended', ''))},${JSON.stringify({ operation: group.replace('power-', ''), ...(group === 'forgetting' ? { modes: ['reject', 'lost'] } : group === 'forgetting-ended' ? { modes: ['crash-before', 'crash-after'] } : {}), ...(group.startsWith('power-') ? { power: true } : {}) })});`)))}`); } catch (error) { failed++; console.error(`FAIL ${name}: ${group}\n${error.message.slice(0, 1800)}`); } }
    finally { await browser.dispose(); }
  }));
  console.log(`${failed ? failed + ' failed' : 'All passed'} in ${Math.round((Date.now() - started) / 1000)} s.`); if (failed) process.exitCode = 1;
}
