#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Complete restore in released packages and in the development build, in turns, and the time, memory
// and space of moving a library. Synthetic libraries and disposable profiles only; never packaged.
//   node scripts/benchmark-phase3b-migration.mjs [--firefox] [--size=10000] [--rounds=3] [--subjects=1.2.0,1.3.0,next] [--out=file.json]
import { execFileSync, spawn } from 'node:child_process';
import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { extensionBrowser } from '../tests/helpers/extension-browser.mjs';
import { benchmarkLibrary } from '../tests/helpers/benchmark-library.mjs';
import { createBackup } from '../src/lib/storage.js';
import { validateDatabase } from '../src/lib/models.js';
import { developmentFiles } from './package-development.mjs';
import { readRuntimeZip } from './release.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), size = Number(option('size', '10000')), rounds = Number(option('rounds', '3')), subjects = option('subjects', '1.2.0,1.3.0,next').split(','), PAGE = 'library-storage.html';
const [first, second] = await Promise.all([1, 2].map(async seed => JSON.stringify(createBackup(validateDatabase(await benchmarkLibrary(size, seed))))));
async function filesFor(subject) {
  const files = subject === 'next' ? await developmentFiles({ firefox, sameIdentity: true }) : new Map(readRuntimeZip(await readFile(fileURLToPath(new URL(`../dist/GalacticLibrary-${subject}${firefox ? '-firefox' : ''}.zip`, import.meta.url)))));
  // 1.2.0 reads format 13 only. The synthetic library holds nothing that format 13 lacks.
  const readable = text => Buffer.from(subject === '1.2.0' ? text.replace('"schemaVersion":14', '"schemaVersion":13') : text); files.set('bench-first.json', readable(first)); files.set('bench-second.json', readable(second)); files.set('bench.js', await readFile(new URL('./benchmark-phase3b/migration-page.js', import.meta.url)));
  // Only this page may send storage messages in the development build.
  files.set(PAGE, Buffer.from('<!doctype html><meta charset="utf-8"><title>Benchmark</title><script type="module" src="bench.js"></script>')); return files;
}
/** Largest memory of all processes of this browser. Windows only; other systems report null. */
function memory(pid) {
  if (process.platform !== 'win32') return { stop: () => null, base: async () => null };
  const script = `$root=${pid};while($true){$all=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,PrivatePageCount;$ids=@{$root=$true};for($i=0;$i -lt 4;$i++){foreach($p in $all){if($ids[[int]$p.ParentProcessId]){$ids[[int]$p.ProcessId]=$true}}};$sum=0;foreach($p in $all){if($ids[[int]$p.ProcessId]){$sum+=$p.PrivatePageCount}};[Console]::Out.WriteLine([math]::Round($sum/1MB));Start-Sleep -Milliseconds 150}`;
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }), seen = []; child.stdout.on('data', data => seen.push(...String(data).split(/\s+/u).filter(Boolean).map(Number)));
  return { mark: () => seen.length, peak: from => Math.max(...seen.slice(from)), last: () => seen.at(-1), stop: () => child.kill() };
}
async function folderSize(folder) { let sum = 0; for (const entry of await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => [])) if (entry.isFile() && /IndexedDB|Local Extension Settings|storage[\\/]default|storage[\\/]permanent/u.test(entry.parentPath ?? entry.path)) sum += (await stat(join(entry.parentPath ?? entry.path, entry.name)).catch(() => ({ size: 0 }))).size; return sum; }

async function measure(subject) {
  const browser = await extensionBrowser({ files: await filesFor(subject), firefox, geckoId: 'galactic-library@galactichamster.com' }), result = { subject };
  const meter = memory(browser.pid), withPeaks = async work => { await pause(1200); const base = meter.last?.() ?? null, mark = meter.mark?.() ?? 0, before = await folderSize(browser.profile); let most = before, going = true; const sizes = (async () => { while (going) { most = Math.max(most, await folderSize(browser.profile)); await pause(250); } })(); const value = await work(); going = false; await sizes; await pause(300); return { ...value, memoryMiB: base === null ? null : { base, peak: meter.peak(mark) }, diskMiB: { before: +(before / 2 ** 20).toFixed(1), peak: +(most / 2 ** 20).toFixed(1), after: +(await folderSize(browser.profile) / 2 ** 20).toFixed(1) } }; };
  try {
    const evaluate = await browser.open(PAGE), next = subject === 'next';
    if (next) { await evaluate('return await settle();'); }
    result.restoreIntoEmpty = await withPeaks(() => evaluate(`return await restore('first',${next});`)); result.restoreOverExisting = await withPeaks(() => evaluate(`return await restore('second',${next});`));
    if (next) { await evaluate('return await placeOld();'); result.move = await withPeaks(() => evaluate('return await move();')); result.export = await evaluate('return await exported();'); }
  } finally { meter.stop(); await browser.dispose(); }
  return result;
}
const load = () => { try { return process.platform === 'win32' ? Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average'], { windowsHide: true, encoding: 'utf8' })) : null; } catch { return null; } };
const all = [], started = Date.now(), before = load();
for (let round = 0; round < rounds; round++) for (const subject of round % 2 ? [...subjects].reverse() : subjects) { const result = await measure(subject); all.push(result); console.log(JSON.stringify(result)); }
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)], summary = Object.fromEntries(subjects.map(subject => { const own = all.filter(entry => entry.subject === subject); return [subject, Object.fromEntries(['restoreIntoEmpty', 'restoreOverExisting', 'move'].filter(part => own[0][part]).map(part => [part, { medianMs: median(own.map(entry => entry[part].ms)), all: own.map(entry => entry[part].ms), memoryPeakMiB: median(own.map(entry => entry[part].memoryMiB?.peak ?? 0)) }]))]; }));
const report = { browser: firefox ? 'Firefox' : 'Chrome', size, backupMiB: +(first.length / 2 ** 20).toFixed(1), cpus: cpus().length, loadBeforePercent: before, seconds: Math.round((Date.now() - started) / 1000), summary }; console.log(JSON.stringify(report, null, 1)); if (option('out')) await writeFile(option('out'), JSON.stringify({ ...report, all }, null, 1) + '\n');
