// SPDX-License-Identifier: GPL-3.0-or-later
// Page of scripts/benchmark-phase3b-jobs.mjs: starts the measured jobs and stays usable meanwhile.
import { createStorageClient } from './src/lib/storage.js';
import { libraryStorageArea } from './src/background/private-storage.js';
import { summary } from './bench-changes.js';
const client = createStorageClient(message => chrome.runtime.sendMessage(message), { responseMode: 'delta' }), area = libraryStorageArea(chrome, indexedDB), sleep = ms => new Promise(done => setTimeout(done, ms));
const job = async (name, ...args) => { const { value, error } = await chrome.runtime.sendMessage({ type: 'BENCH_JOB', job: name, args }); if (error) throw Error(error); return value; };
const call = async (operation, ...args) => { const reply = await chrome.runtime.sendMessage({ type: 'GL_LIBRARY_STORAGE', operation, args }); if (!reply?.ok) throw Error(`${reply?.error?.code}: ${reply?.error?.message}`); return reply.value; };
let books;
Object.assign(globalThis, {
  async prepareJobs(next) { const { database } = await (await fetch('/bench-library.json')).json(); books = Object.values(database.providerItems).filter(item => item.mediaType === 'book'); if (next) await call('clear', { confirmed: true }); await area.set({ galacticLibraryDatabase: database }); if (next) { await call('migrate'); await call('finishLookupKeys'); } else await client.getLibraryRevisionDigest(); return job('prepare'); },
  async repeatJob(name, count, ...args) { const all = []; for (let n = 0; n < count; n++) all.push(await job(name, ...args)); return { ...(all[0].begin === undefined ? {} : { begin: summary(all.map(entry => entry.begin)) }), save: summary(all.map(entry => entry.commit)) }; },
  jobPartTimes: () => job('parts'),
  /** What the background still prepares after a job, so that it does not slow the next measurement. */
  async restAfterJob(next) { const from = performance.now(); if (next) await call('finishLookupKeys'); return Math.round(performance.now() - from); },
  async quietJob(name, ...args) { return { ...await job(name, ...args), edits: summary([0]) }; },
  /** A large job, and edits of a person that are sent while it runs, one after the other. */
  async busyJob(name, ...args) { let done = false; const running = job(name, ...args).finally(() => { done = true; }), waits = []; let error = null; running.catch(reason => { error = reason; }); for (let n = 0; !done && n < 400; n++) { const from = performance.now(); await client.saveTitleAliases(books[n % books.length].recordRef, [`Alias ${n}`]); waits.push(performance.now() - from); await sleep(50); } const result = await running; if (error) throw error; return { ...result, edits: summary(waits) }; },
});
globalThis.ready = true;
