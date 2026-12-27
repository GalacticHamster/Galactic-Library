// SPDX-License-Identifier: GPL-3.0-or-later
// Page of tests/library-jobs-background.mjs. The jobs run in the background (scripts/benchmark-phase3b/jobs-worker.js).
import './personal.js';
import { equalStoredJson } from './src/lib/data-equality.js';
import { createStorageClient } from './src/lib/storage.js';
const sorted = value => (value && typeof value === 'object' ? Array.isArray(value) ? value.map(sorted) : Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value);
const pages = [], sleep = ms => new Promise(done => setTimeout(done, ms));
Object.assign(globalThis, {
  sortedLibrary: sorted,
  /** Clear library, as the Settings page does it. */
  clearAll: () => createStorageClient(request => chrome.runtime.sendMessage(request)).clearDatabase(),
  async job(name, ...args) { const reply = await chrome.runtime.sendMessage({ type: 'BENCH_JOB', job: name, args }); if (!reply) throw Error('No answer from the background.'); if (reply.error) throw Error(reply.error); return reply.value; },
  /** The real library page, several times, inside this page. */
  async openPages(count) { for (let n = 0; n < count; n++) { const frame = document.createElement('iframe'); frame.src = '/options.html'; document.body.append(frame); pages.push(frame); } for (const frame of pages) for (let n = 0; !frame.contentDocument?.querySelector('#library-load-status')?.hidden || !frame.contentWindow.testDatabase; n++) { if (n > 300) throw Error('A library page did not open.'); await sleep(100); } },
  /** How many open pages show exactly what is saved, without being opened again. */
  async pagesEqual() {
    const { library } = await stored(), wanted = sorted(JSON.parse(JSON.stringify({ items: library.providerItems, editions: library.canonicalItems, aliases: library.titleAliases, profiles: library.providerProfiles }))); let equal = 0;
    for (const frame of pages) for (let n = 0; n < 100; n++) { const now = frame.contentWindow.testDatabase; if (equalStoredJson(sorted(JSON.parse(JSON.stringify({ items: now.providerItems, editions: now.canonicalItems, aliases: now.titleAliases, profiles: now.providerProfiles }))), wanted)) { equal++; break; } await sleep(100); }
    return equal;
  },
});
