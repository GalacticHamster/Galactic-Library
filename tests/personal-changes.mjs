// SPDX-License-Identifier: GPL-3.0-or-later
// Personal changes through the released operations and through the new ones on both backends, in real
// browsers (Phase 3B, milestone 3). Synthetic data and disposable profiles only. Parts run in parallel.
//   node tests/personal-changes.mjs [--firefox] [--only=compare,cases] [--seeds=1,2,3,4] [--steps=250] [--browsers=4]
import { readFile } from 'node:fs/promises';
import { adapterBrowser } from './indexeddb-adapter.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome';
export const PERSONAL_FILES = ['src/background/personal-changes.js', 'src/lib/library-delta.js', 'tests/personal-changes-library.js', 'tests/personal-changes-page.js', 'tests/personal-changes-cases.js', 'tests/inferred-coverage-fixture.js'];
export const personalFiles = async () => Object.fromEntries((await Promise.all([...PERSONAL_FILES.map(path => [path, path]), ['bench-library.js', 'scripts/benchmark-phase3a/library.js']].map(async ([name, path]) => [name, Buffer.from((await readFile(new URL('../' + path, import.meta.url), 'utf8')).replace(/\r\n/gu, '\n'))]))));
if (process.argv[1]?.endsWith('personal-changes.mjs')) {
  const only = option('only', 'compare,cases').split(','), seeds = option('seeds', '1,2,3,4').split(',').map(Number), steps = Number(option('steps', '250')), started = Date.now(), extra = await personalFiles(); let failed = 0, total = 0;
  const cases = ['stale', 'concurrent', 'unfinished', 'faults', 'damage', 'broad', 'counts'], chosen = option('cases', cases.join()).split(',');
  const queue = [...(only.includes('compare') ? seeds.map(seed => ['compare', { seed, steps }]) : []), ...(only.includes('cases') ? cases.filter(entry => chosen.includes(entry)).map(entry => [entry, {}]) : [])];
  await Promise.all(Array.from({ length: Math.min(queue.length, Number(option('browsers', '4'))) }, async () => {
    const browser = await adapterBrowser({ firefox, extra, script: 'tests/personal-changes-cases.js' });
    try { const evaluate = await browser.open('adapter.html'); for (let task; (task = queue.shift());) try { const { seen, ...found } = await evaluate(`return await runPersonal(${JSON.stringify(task[0])},${JSON.stringify(task[1])});`); total += found.steps ?? 0; console.log(`PASS ${name}: ${task[0]} ${JSON.stringify({ ...task[1], ...found })}`); if (process.argv.includes('--detail')) console.log(JSON.stringify(seen)); } catch (error) { failed++; console.error(`FAIL ${name}: ${task[0]} ${JSON.stringify(task[1])}\n${error.message.slice(0, 2500)}`); } }
    finally { await browser.dispose(); }
  }));
  console.log(`${failed ? failed + ' failed' : 'All passed'}${total ? `, ${total} compared steps` : ''} in ${Math.round((Date.now() - started) / 1000)} s.`); if (failed) process.exitCode = 1;
}
