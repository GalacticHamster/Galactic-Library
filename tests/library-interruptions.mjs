// SPDX-License-Identifier: GPL-3.0-or-later
// The background of a development build is really ended, and the browser really killed, while a
// large library is moved, restored and prepared for an older version. Then the browser's own
// storage limit is reached. Synthetic data and disposable profiles only.
//   node tests/library-interruptions.mjs [--firefox] [--size=4000] [--only=move,restore,prepare,full]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { extensionBrowser } from './helpers/extension-browser.mjs';
import { validateDatabase } from '../src/lib/models.js';
import { benchmarkLibrary } from './helpers/benchmark-library.mjs';
import { developmentFiles } from '../scripts/package-development.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome', size = Number(option('size', '2500')), only = option('only', 'move,restore,prepare,full').split(','), started = Date.now(), PAGE = 'library-storage.html'; let failed = 0;
const files = await developmentFiles({ firefox }), geckoId = 'galactic-library-storage-development@example.invalid';
// Made once, so that references and accounts are the same after every start of the browser.
for (const [titles, seed] of [[size, 1], [size, 2], [6000, 1], [6000, 2], [12000, 3]]) files.set(`test-${titles}-${seed}.json`, Buffer.from(JSON.stringify(validateDatabase(await benchmarkLibrary(titles, seed)))));
files.set('src/ui/library-storage.js', Buffer.concat([files.get('src/ui/library-storage.js'), await readFile(new URL('./library-interruptions-page.js', import.meta.url))]));
const report = async (label, work) => { try { console.log(`PASS ${name}: ${label} ${JSON.stringify(await work())}`); } catch (error) { failed++; console.error(`FAIL ${name}: ${label}\n${error.stack.slice(0, 1800)}`); } };
async function withBrowser(work, extra = {}, change = files => files) { const browser = await extensionBrowser({ files: change(files), firefox, geckoId, ...extra }); try { await work(browser); } finally { await browser.dispose(); } }

/** Start the operation again and again, end the background or browser a little later each time, and look at the result. */
async function stopRepeatedly(browser, operation, expected) {
  let evaluate = await browser.open(PAGE); const phases = {}; let rounds = 0, finished = false;
  const setup = () => evaluate(`return await setUp(${JSON.stringify(operation)},${size});`), begin = () => evaluate(`return begin(${JSON.stringify(operation)});`), look = () => evaluate(`return await look(${JSON.stringify(operation)});`);
  await setup(); const duration = await evaluate(`return await duration(${JSON.stringify(operation)});`); await setup();
  for (let round = 0; round < 12; round++) {
    const kill = round % 4 === 3; await begin(); await pause(Math.round(duration * ((round * 0.37) % 1.05)));
    const progress = await Promise.race([evaluate('return lastPhase();'), pause(500, 'unknown')]); phases[progress ?? 'between'] = (phases[progress ?? 'between'] ?? 0) + 1;
    if (kill) { await browser.stop({ kill: true }); await browser.start(); evaluate = await browser.open(PAGE); } else await browser.stopBackground();
    const seen = await look(); rounds++; assert.ok(expected.includes(seen.library), `round ${round}: ${JSON.stringify(seen)}`); assert.ok(seen.databases <= 1, `round ${round}: ${JSON.stringify(seen)}`);
    if (seen.finished) { finished = true; await setup(); }
  }
  await evaluate(`return await finish(${JSON.stringify(operation)});`); const last = await look(); assert.equal(last.finished, true); assert.equal(last.library, expected.at(-1));
  return { titles: size, normalMs: duration, rounds, phases, finishedBeforeTheEnd: finished };
}
const tasks = [];
if (only.includes('move')) tasks.push(() => withBrowser(browser => report('move, ended again and again', () => stopRepeatedly(browser, 'move', ['first']))));
if (only.includes('restore')) tasks.push(() => withBrowser(browser => report('restore, ended again and again', () => stopRepeatedly(browser, 'restore', ['first', 'second']))));
if (only.includes('prepare')) tasks.push(() => withBrowser(browser => report('preparation, ended again and again', () => stopRepeatedly(browser, 'prepare', ['first']))));
// Without the permission for unlimited storage, so that the browser's own limit applies.
if (only.includes('full')) tasks.push(() => withBrowser(browser => report('storage limit of the browser', async () => { const evaluate = await browser.open(PAGE), result = {}; await browser.limitStorage(24 * 2 ** 20); await evaluate('proceed();for(let n=0;!globalThis.ballast&&n<200;n++)await new Promise(done=>setTimeout(done,50));return true;'); await evaluate(`return await setUp('move',6000,false);`);
  result.filledMiB = await evaluate('return await ballast(true);');
  result.refused = await evaluate('return await attempt("move");'); assert.ok(['space', 'space-copy', 'not-saved'].includes(result.refused.code), JSON.stringify(result.refused)); assert.equal(result.refused.library, 'first'); assert.equal(result.refused.kind, 'library'); assert.equal(result.refused.databases, 0);
  await evaluate('return await ballast(false);'); result.later = await evaluate('return await attempt("move");'); assert.equal(result.later.code, null, JSON.stringify(result.later)); assert.equal(result.later.kind, 'marker'); await evaluate('return await ballast(true);');
  result.restore = await evaluate('return await attempt("restore",12000);'); assert.equal(result.restore.code, 'space', JSON.stringify(result.restore)); assert.equal(result.restore.library, 'first'); assert.equal(result.restore.databases, 1); await browser.limitStorage(0); return result; }), { preferences: { 'dom.quotaManager.temporaryStorage.fixedLimit': 307200 } }, all => { const next = new Map(all), manifest = JSON.parse(next.get('manifest.json')); manifest.permissions = manifest.permissions.filter(entry => entry !== 'unlimitedStorage'); next.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
  // Chrome applies a limit only before the storage is used for the first time, so both the page and the background wait for it.
  next.set('src/ui/library-storage.js', Buffer.concat([Buffer.from('globalThis.ready=true;await new Promise(done=>{globalThis.proceed=done;});\n'), next.get('src/ui/library-storage.js')])); const start = 'src/background/development-storage.js', text = next.get(start).toString('utf8'); assert.ok(text.includes('Promise.resolve(ready)')); next.set(start, Buffer.from(text.replace('Promise.resolve(ready)', 'Promise.resolve(ready).then(() => new Promise(done => setTimeout(done, 3000)))'))); return next; }));
await Promise.all([0, 1, 2].map(async () => { for (let task; (task = tasks.shift());) await task(); }));
console.log(`${failed ? failed + ' failed' : 'All passed'} in ${Math.round((Date.now() - started) / 1000)} s.`); if (failed) process.exitCode = 1;
