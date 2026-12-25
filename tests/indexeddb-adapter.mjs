// SPDX-License-Identifier: GPL-3.0-or-later
// IndexedDB storage adapter in real browsers (Phase 3B). Synthetic data and disposable profiles only.
//   node tests/indexeddb-adapter.mjs [--firefox] [--only=contract,random] [--seeds=1,2,3] [--steps=300]
import { DEVELOPMENT_MODULES } from '../scripts/package-development.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { extensionBrowser } from './helpers/extension-browser.mjs';
import { createRelease, projectRoot } from '../scripts/release.mjs';
import { accumulatedLibraries } from './storage-libraries.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox');
const GECKO = 'indexeddb-adapter@example.invalid', name = firefox ? 'Firefox' : 'Chrome';
export async function adapterFiles({ firefox, extra = {}, unlimited = true }) {
  const { files } = await createRelease(projectRoot, undefined, firefox ? 'firefox' : 'chrome'), worker = 'tests/indexeddb-adapter-worker.js', sources = [...DEVELOPMENT_MODULES, 'tests/storage-contract.js', 'tests/indexeddb-adapter-page.js', worker, ...Object.keys(extra)];
  const all = new Map([...files].filter(([path]) => /^(?:src|shared)\/.*\.js$/u.test(path)));
  for (const path of [...new Set(sources)]) all.set(path, extra[path] ?? Buffer.from((await readFile(new URL('../' + path, import.meta.url), 'utf8')).replace(/\r\n/gu, '\n')));
  all.set('manifest.json', Buffer.from(JSON.stringify({ manifest_version: 3, name: 'Storage adapter test', version: '1.0', permissions: ['storage', ...(unlimited ? ['unlimitedStorage'] : [])], background: firefox ? { scripts: [worker], type: 'module' } : { service_worker: worker, type: 'module' }, ...(firefox ? { browser_specific_settings: { gecko: { id: GECKO } } } : {}) })));
  return all;
}
const page = script => Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><title>Storage adapter</title></head><body><script type="module" src="${script}"></script></body></html>`);
export async function adapterBrowser({ firefox, unlimited, preferences, extra = {}, script = 'tests/indexeddb-adapter-page.js' }) {
  const files = await adapterFiles({ firefox, unlimited, extra }); files.set('adapter.html', page(script)); return extensionBrowser({ files, firefox, geckoId: GECKO, preferences });
}

if (process.argv[1]?.endsWith('indexeddb-adapter.mjs')) {
  const seeds = option('seeds', '1,2,3').split(',').map(Number), steps = Number(option('steps', '150')), only = option('only', 'contract,lifecycle,accumulated,random,faults,concurrency,damage,full,interrupted').split(','), started = Date.now();
  const extra = { 'tests/libraries.json': Buffer.from(JSON.stringify(await accumulatedLibraries())) }; let failed = 0;
  const report = async (label, work) => { try { console.log(`PASS ${name}: ${label} ${JSON.stringify(await work())}`); } catch (error) { failed++; console.error(`FAIL ${name}: ${label}\n${error.message.slice(0, 1800)}`); } };
  const browser = await adapterBrowser({ firefox, extra });
  try {
    console.log(`${name} ${await browser.version()}`);
    let evaluate = await browser.open('adapter.html');
    for (const group of ['contract', 'lifecycle', 'accumulated', 'faults', 'concurrency', 'damage'].filter(entry => only.includes(entry))) await report(group, () => evaluate(`return await runGroup(${JSON.stringify(group)});`));
    if (only.includes('random')) for (const seed of seeds) await report(`random comparison, seed ${seed}`, () => evaluate(`return await runGroup('random',${JSON.stringify({ seed, steps, titles: 60 + (seed % 4) * 40 })});`));
    if (only.includes('interrupted')) {
      const generation = JSON.stringify(await evaluate('return await prepareInterrupt();')), check = `return await checkInterrupted(${generation});`;
      // A stop must fall into the middle of the work, also on a slow computer.
      const progress = async () => { const before = await evaluate(`return await savedBatch(${generation});`); for (let i = 0; i < 300; i++) { await pause(100); if (await evaluate(`return await savedBatch(${generation});`) > before) return; } throw Error('The background saved nothing for 30 seconds.'); };
      await report('background ended while writing', async () => { const reached = []; for (let round = 0; round < 8; round++) { await evaluate(`return keepWriting(${generation});`); await progress(); await pause(round * 97); await browser.stopBackground(); reached.push(await evaluate(check)); } assert(reached.at(-1) > reached[0], `the background continued: ${reached}`); return { batches: reached }; });
      await report('browser killed while writing, then started again', async () => { const reached = []; for (let round = 0; round < 2; round++) { await evaluate(`return keepWriting(${generation});`); await pause(400 + round * 130); await browser.stop({ kill: true }); await browser.start(); evaluate = await browser.open('adapter.html'); reached.push(await evaluate(check)); } return { batches: reached }; });
      await report('normal browser restart keeps every change', async () => { const before = await evaluate(check); await browser.stop(); await browser.start(); evaluate = await browser.open('adapter.html'); assert.equal(await evaluate(check), before); return { batches: before }; });
    }
  } finally { await browser.dispose(); }
  if (only.includes('full')) {
    // Without the permission for unlimited storage, so that the browser's own limit applies.
    const small = await adapterBrowser({ firefox, extra, unlimited: false, preferences: { 'dom.quotaManager.temporaryStorage.fixedLimit': 20480 } });
    try { const evaluate = await small.open('adapter.html'); await small.limitStorage(12 * 2 ** 20); await report('real storage limit', async () => { const found = evaluate(`return await runGroup('full',{cleanup:${firefox}});`); if (!firefox) for (let done = false; !done;) { await Promise.race([found, pause(200)]); if (await evaluate('return globalThis.needsSpace===true;')) { await small.limitStorage(0); await evaluate('globalThis.needsSpace=false;return true;'); done = true; } } return found; }); } finally { await small.dispose(); }
  }
  console.log(`${failed ? failed + ' failed' : 'All passed'} in ${Math.round((Date.now() - started) / 1000)} s.`); if (failed) process.exitCode = 1;
}
