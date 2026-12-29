// SPDX-License-Identifier: GPL-3.0-or-later
// Scans, imports and jobs through the released storage and the new one, in real browsers (Phase 3B, milestone 5).
// Synthetic data and disposable profiles only. Parts run in parallel.
//   node tests/library-operations.mjs [--firefox] [--only=jobs,cases,removals] [--removals=12] [--seeds=1,2,3,4] [--steps=250] [--browsers=4]
import { readFile } from 'node:fs/promises';
import { adapterBrowser } from './indexeddb-adapter.mjs';
import { personalFiles } from './personal-changes.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome';
export const operationFiles = async () => ({ ...await personalFiles(), ...Object.fromEntries(await Promise.all(['tests/library-operations-page.js', 'tests/library-operations-cases.js', 'tests/provider-sync-fixture.js'].map(async path => [path, Buffer.from((await readFile(new URL('../' + path, import.meta.url), 'utf8')).replace(/\r\n/gu, '\n'))]))) });
if (process.argv[1]?.endsWith('library-operations.mjs')) {
  const seeds = option('seeds', '1,2,3,4').split(',').map(Number), steps = Number(option('steps', '250')), only = option('only', 'jobs,cases,removals').split(','), extra = await operationFiles(), started = Date.now(), total = {}; let failed = 0;
  const cases = ['stopped:1', 'stopped:2', 'stopped:3', 'stopped:2:2300', 'between:0:2300', 'repeated', 'between', 'superseded', 'faults:30', 'faults:320', 'forgotten', 'forgotten:400', 'damaged', 'merged', 'libro-identities', 'expansion-books'], chosen = option('cases', cases.join()).split(','), queue = [...(only.includes('removals') ? Array.from({ length: Number(option('removals', '12')) }, (_, n) => ['jobs', { seed: 500 + n, steps: 14, titles: 40 + 20 * (n % 4), focus: 'remove' }]) : []), ...(only.includes('jobs') ? seeds.map(seed => ['jobs', { seed, steps }]) : []), ...(only.includes('cases') ? cases.filter(entry => chosen.includes(entry)).map(entry => (([name, from, added]) => [name, { ...(Number(from) ? { from: Number(from) } : {}), ...(added ? { added: Number(added) } : {}) }])(entry.split(':'))) : [])];
  const planned = queue.length;
  await Promise.all(Array.from({ length: Math.min(queue.length, Number(option('browsers', '4'))) }, async () => {
    const browser = await adapterBrowser({ firefox, extra, script: 'tests/library-operations-cases.js' });
    try { const evaluate = await browser.open('adapter.html'); for (let task; (task = queue.shift());) try { const { seen = {}, ...found } = await evaluate(`return await runPersonal(${JSON.stringify(task[0])},${JSON.stringify(task[1])});`); for (const [operation, entry] of Object.entries(seen)) { const sum = total[operation] ??= { saved: 0, refused: 0, errors: {} }; sum.saved += entry.saved; sum.refused += entry.refused; for (const [text, count] of Object.entries(entry.errors)) sum.errors[text] = (sum.errors[text] ?? 0) + count; } console.log(`PASS ${name}: ${task[0]} ${JSON.stringify({ ...task[1], ...found })}`); } catch (error) { failed++; console.error(`FAIL ${name}: ${task[0]} ${JSON.stringify(task[1])}\n${error.message.slice(0, 2500)}`); } }
    finally { await browser.dispose(); }
  }));
  if (!planned || queue.length) { failed++; console.log('FAIL Some checks did not run.'); }
  if (process.argv.includes('--detail')) for (const [operation, { errors, ...entry }] of Object.entries(total).sort()) console.log(operation, JSON.stringify(entry), JSON.stringify(errors).slice(0, 400));
  console.log(`${failed ? failed + ' failed' : 'All passed'} in ${Math.round((Date.now() - started) / 1000)} s.`); if (failed) process.exitCode = 1;
}
