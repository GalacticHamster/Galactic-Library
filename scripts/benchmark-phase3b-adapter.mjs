// SPDX-License-Identifier: GPL-3.0-or-later
// Speed of the IndexedDB storage adapter. Synthetic libraries, disposable profiles, never packaged.
//   node scripts/benchmark-phase3b-adapter.mjs --size=10000 [--count=200] [--seed=77] [--firefox] [--out=file.json]
// Compare with released versions: node scripts/benchmark-phase3a-storage.mjs --package=<archive>
import { readFile, writeFile } from 'node:fs/promises';
import { adapterBrowser } from '../tests/indexeddb-adapter.mjs';
const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox');
const size = Number(option('size', '10000')), count = Number(option('count', '200')), script = 'scripts/benchmark-phase3b/page.js', file = path => readFile(new URL('../' + path, import.meta.url));
const browser = await adapterBrowser({ firefox, script, extra: { [script]: await file(script), 'phase3a-library.js': await file('scripts/benchmark-phase3a/library.js') } });
try {
  const evaluate = await browser.open('adapter.html'), report = { browser: firefox ? 'Firefox' : 'Chrome', version: await browser.version(), size };
  Object.assign(report, await evaluate(`return await setUp(${size},${Number(option('seed', '77'))});`), await evaluate(`return await measure(${count});`));
  const cold = []; for (let i = 0; i < 12; i++) { await browser.stopBackground(); cold.push(await evaluate(`return await coldEdit(${i});`)); } report.firstEditAfterBackgroundStart = await evaluate(`return summaryOf(${JSON.stringify(cold)});`);
  Object.assign(report, await evaluate('return await wholeLibrary();'));
  console.log(JSON.stringify(report)); if (option('out')) await writeFile(option('out'), JSON.stringify(report, null, 1) + '\n');
} finally { await browser.dispose(); }
