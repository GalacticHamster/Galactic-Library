#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Time and memory of the automatic move after a browser start, with nothing else open: the case a person meets once after
// the update. Several versions in turns. Synthetic libraries and disposable profiles only; never packaged.
//   node scripts/benchmark-phase3b-move.mjs [--firefox] [--size=10000] [--rounds=3] [--subjects=dist/1.4.0-rc4,next] [--out=file.json]
import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { extensionBrowser } from '../tests/helpers/extension-browser.mjs';
import { benchmarkLibrary } from '../tests/helpers/benchmark-library.mjs';
import { createBackup } from '../src/lib/storage.js';
import { validateDatabase } from '../src/lib/models.js';
import { developmentFiles } from './package-development.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), size = Number(option('size', '10000')), rounds = Number(option('rounds', '3')), subjects = option('subjects', 'next').split(','), PAGE = 'bench-move.html';
const library = JSON.stringify(createBackup(validateDatabase(await benchmarkLibrary(size, 1))).database);
const page = `import { libraryStorageArea } from './src/background/private-storage.js';
const area = libraryStorageArea(chrome, indexedDB), KEY = 'galacticLibraryDatabase';
globalThis.place = async () => { while ((await area.get({ [KEY]: null }))[KEY]?.schemaVersion !== 15) await new Promise(done => setTimeout(done, 50)); await area.set({ [KEY]: await (await fetch('/bench.json')).json() }); return true; };
globalThis.info = async () => { const { galacticLibraryStorageInfo: info, galacticLibraryMigration: note, galacticLibraryPreviousLibrary: copy } = await area.get({ galacticLibraryStorageInfo: null, galacticLibraryMigration: null, galacticLibraryPreviousLibrary: null }); return { generation: info?.generation ?? null, note, copied: copy?.generation ?? null }; };
globalThis.ready = true;`;
const packages = new Map(); for (const subject of subjects) {
  if (subject === 'next') delete process.env.GL_CANDIDATE; else process.env.GL_CANDIDATE = subject;
  const files = await developmentFiles({ firefox, sameIdentity: true, testPage: false }); files.set('bench.json', Buffer.from(library)); files.set('bench-move.js', Buffer.from(page)); files.set(PAGE, Buffer.from('<!doctype html><meta charset="utf-8"><title>Benchmark</title><script type="module" src="bench-move.js"></script>')); packages.set(subject, files);
}
/** Private memory in MiB of the whole browser and of its largest process, about three times a second. Windows only. */
function memory(pid) {
  const script = `$root=${pid};while($true){$all=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,PrivatePageCount;$ids=@{$root=$true};for($i=0;$i -lt 4;$i++){foreach($p in $all){if($ids[[int]$p.ParentProcessId]){$ids[[int]$p.ProcessId]=$true}}};$sum=0;$top=0;foreach($p in $all){if($ids[[int]$p.ProcessId]){$sum+=$p.PrivatePageCount;if($p.PrivatePageCount -gt $top){$top=$p.PrivatePageCount}}};[Console]::Out.WriteLine(('{0} {1}' -f [math]::Round($sum/1MB),[math]::Round($top/1MB)));Start-Sleep -Milliseconds 100}`;
  const child = spawn('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }), seen = []; child.stdout.on('data', data => { for (const line of String(data).split(/\r?\n/u)) { const [all, top] = line.split(' ').map(Number); if (all && top) seen.push([all, top]); } });
  return { stop: () => { child.kill(); return { browser: Math.max(...seen.map(([all]) => all)), process: Math.max(...seen.map(([, top]) => top)), samples: seen.length }; } };
}
async function measure(subject) {
  const browser = await extensionBrowser({ files: packages.get(subject), firefox, geckoId: 'galactic-library@galactichamster.com' }); let meter = null;
  try {
    let evaluate = await browser.open(PAGE); await evaluate('return await place();'); const { generation } = await evaluate('return await info();'); await pause(3000); await browser.stop(); await browser.start();
    meter = memory(browser.pid); const from = Date.now(); evaluate = await browser.open(PAGE); let state; do { await pause(200); state = await evaluate('return await info();'); } while ((state.generation === generation || !state.generation || state.note) && Date.now() - from < 600000);
    if (state.copied !== state.generation) throw Error(`The move did not finish: ${JSON.stringify(state)}`); const ms = Date.now() - from; await pause(500); return { subject, ms, memoryMiB: meter.stop() };
  } finally { meter?.stop(); await browser.dispose(); }
}
const all = []; for (let round = 0; round < rounds; round++) for (const subject of round % 2 ? [...subjects].reverse() : subjects) { const result = await measure(subject); all.push(result); console.log(JSON.stringify(result)); }
const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)], summary = Object.fromEntries(subjects.map(subject => { const own = all.filter(entry => entry.subject === subject); return [subject, { ms: median(own.map(entry => entry.ms)), browserMiB: median(own.map(entry => entry.memoryMiB.browser)), processMiB: median(own.map(entry => entry.memoryMiB.process)) }]; }));
const report = { browser: firefox ? 'Firefox' : 'Chrome', size, libraryMiB: +(library.length / 2 ** 20).toFixed(1), rounds, summary }; console.log(JSON.stringify(report)); if (option('out')) await writeFile(option('out'), JSON.stringify({ ...report, all }, null, 1) + '\n');
