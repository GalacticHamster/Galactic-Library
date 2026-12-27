#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// A browser that is killed during every automatic move, as when it runs out of memory each time. After a limited number of
// attempts the library must stay usable in the old place without a further attempt, and Move now must still move it.
// Synthetic library and disposable profile only. GL_CANDIDATE tests a finished package.
//   node scripts/check-move-interruptions-browser.mjs [--firefox]
import assert from 'node:assert/strict';
import { setTimeout as pause } from 'node:timers/promises';
import { extensionBrowser } from '../tests/helpers/extension-browser.mjs';
import { benchmarkLibrary } from '../tests/helpers/benchmark-library.mjs';
import { validateDatabase } from '../src/lib/models.js';
import { packagedFiles } from './package-development.mjs';

const firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome', started = Date.now(), MOST = 6, size = 6000;
const files = new Map(await packagedFiles(firefox)); files.set('interrupted.json', Buffer.from(JSON.stringify(validateDatabase(await benchmarkLibrary(size, 1))))); files.set('interrupted.html', Buffer.from('<!doctype html><meta charset="utf-8"><title>Test</title><script type="module" src="interrupted.js"></script>'));
files.set('interrupted.js', Buffer.from(`import { libraryStorageArea } from './src/background/private-storage.js';
const area = libraryStorageArea(chrome, indexedDB), KEY = 'galacticLibraryDatabase', NOTE = 'galacticLibraryMigration';
globalThis.place = async () => { while ((await area.get({ [KEY]: null }))[KEY]?.schemaVersion !== 15) await new Promise(done => setTimeout(done, 50)); await area.set({ [KEY]: await (await fetch('/interrupted.json')).json() }); return true; };
globalThis.note = async () => (await area.get({ [NOTE]: null }))[NOTE] ?? null;
globalThis.look = async () => { const value = (await area.get({ [KEY]: null }))[KEY]; return { version: value?.schemaVersion ?? null, titles: Object.keys(value?.providerItems ?? {}).length }; };
globalThis.ready = true;`));
const browser = await extensionBrowser({ files, firefox, geckoId: 'galactic-library@galactichamster.com' }); let attempts = 0, last = null; // the note of a killed attempt is still there at the next start
try {
  let page = await browser.open('interrupted.html'); await page('return await place();'); await pause(1500); await browser.stop();
  for (;;) {
    await browser.start(); page = await browser.open('interrupted.html'); let note, began = false;
    for (const end = Date.now() + 8000; Date.now() < end && !began;) { note = await page('return await note();'); const mark = note?.attempt?.at ?? (note && !('interruptions' in note) && !note.error ? `${note.generation}` : null); began = Boolean(mark) && (mark !== last || !note.attempt); if (began) last = mark; const { version } = await page('return await look();'); if (version === 15) throw Error('The move finished before it could be interrupted. Use a larger library.'); if (!began) { if (note?.error) break; await pause(20); } }
    if (!began) break; attempts++; if (attempts > MOST) throw Error(`${attempts} attempts, and no end: ${JSON.stringify(note)}`); await browser.stop({ kill: true });
  }
  const note = await page('return await note();'); assert.equal(note?.error?.code, 'gave-up', JSON.stringify(note)); assert.deepEqual(await page('return await look();'), { version: 14, titles: size }, 'the library is complete in the old place');
  // A further start begins nothing, and the Settings page says what to do.
  await browser.stop(); await browser.start(); page = await browser.open('interrupted.html'); await pause(2500); assert.equal((await page('return await note();')).attempt, undefined, 'no further attempt');
  await browser.open('interrupted.html').then(async page => { const answer = await page(`const frame = document.createElement('iframe'); frame.src = '/options.html#settings'; document.body.append(frame); for (let round = 0; round < 200; round++) { await new Promise(done => setTimeout(done, 100)); const button = [...frame.contentDocument.querySelectorAll('[data-storage-actions] button')].find(entry => entry.textContent === 'Move now'); if (button) { const text = frame.contentDocument.querySelector('[data-storage-text]').textContent; button.click(); for (let wait = 0; wait < 600; wait++) { await new Promise(done => setTimeout(done, 100)); if ((await look()).version === 15 && !await note()) return { text, moved: true }; } return { text, moved: false }; } } return null;`); assert.match(answer.text, /no longer tried by itself\. Choose Move now/u); assert.equal(answer.moved, true, 'Move now works'); });
  console.log(`PASS ${name}: ${attempts} interrupted attempts, then the library stayed usable in the old place, and Move now moved it (${Math.round((Date.now() - started) / 1000)} s)`);
} catch (error) { console.error(`FAIL ${name}: ${error.stack}`.slice(0, 900)); process.exitCode = 1; } finally { await browser.dispose(); }
