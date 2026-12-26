#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Scans, imports, purchases and metadata in the background of the development build or of a released package:
// local work and saving only, without stores or network, and personal changes while a large import is saved.
// `--profile` also measures the parts of each job, `--only` runs some of them. `--alone` leaves out those personal changes. Synthetic library and disposable profile only; never packaged.
//   node scripts/benchmark-phase3b-jobs.mjs [--firefox] [--size=10000] [--added=5000] [--count=8] [--subject=next|1.3.0|1.2.0] [--alone] [--profile] [--only=import,remove] [--dist=../dist] [--out=file.json]
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extensionBrowser } from '../tests/helpers/extension-browser.mjs';
import { benchmarkLibrary } from '../tests/helpers/benchmark-library.mjs';
import { validateDatabase } from '../src/lib/models.js';
import { createBackup } from '../src/lib/storage.js';
import { developmentFiles } from './package-development.mjs';
import { readRuntimeZip } from './release.mjs';
import { addProfile } from './benchmark-phase3b/profile.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), size = Number(option('size', '10000')), added = Number(option('added', String(Math.min(20000, size / 2)))), count = Number(option('count', '8')), subject = option('subject', 'next'), next = subject === 'next', PAGE = 'library-storage.html', started = Date.now();
const files = next ? await developmentFiles({ firefox, sameIdentity: true }) : new Map(readRuntimeZip(await readFile(fileURLToPath(new URL(`${option('dist', '../dist')}/GalacticLibrary-${subject}${firefox ? '-firefox' : ''}.zip`, import.meta.url))))), local = path => readFile(new URL(path, import.meta.url));
const profile = process.argv.includes('--profile') && next, only = option('only', '').split(',').filter(Boolean), wants = name => !only.length || only.includes(name); if (profile) addProfile(files);
const library = validateDatabase(await benchmarkLibrary(size, 1)); const backup = createBackup(library); if (subject === '1.2.0') backup.database.schemaVersion = 13;
files.set('bench-library.json', Buffer.from(JSON.stringify(backup))); files.set('bench-changes.js', Buffer.from(`const round = value => +value.toFixed(1);\n${(await local('./benchmark-phase3b/changes-page.js')).toString('utf8').match(/^export const summary = .*$/mu)[0]}`)); files.set('bench.js', await local('./benchmark-phase3b/jobs-page.js'));
files.set(PAGE, Buffer.from('<!doctype html><meta charset="utf-8"><title>Benchmark</title><script type="module" src="bench.js"></script>')); const worker = 'src/background/service-worker.js'; files.set(worker, Buffer.concat([files.get(worker), Buffer.from('\n'), await local('./benchmark-phase3b/jobs-worker.js')]));
const browser = await extensionBrowser({ files, firefox, geckoId: 'galactic-library@galactichamster.com', timeoutMs: 1500000 }), report = { browser: await browser.version(), subject, size, added, count };
/** Private memory of the disposable browser with all its processes. */
const memory = () => { const list = execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.PrivatePageCount)" }'], { windowsHide: true, encoding: 'utf8' }).trim().split(/\r?\n/u).map(line => line.split(' ').map(Number)), own = new Set([browser.pid]); for (let grown = true; grown;) { grown = false; for (const [id, parent] of list) if (own.has(parent) && !own.has(id)) { own.add(id); grown = true; } } return Math.round(list.filter(([id]) => own.has(id)).reduce((sum, row) => sum + row[2], 0) / 1048576); };
try {
  const evaluate = await browser.open(PAGE), parts = {}, noteParts = async name => { if (profile) parts[name] = await evaluate('return await jobPartTimes();'); }, run = (name, times, ...args) => evaluate(`return await repeatJob(${JSON.stringify(name)},${times},...${JSON.stringify(args)});`); report.titles = await evaluate(`return await prepareJobs(${next});`);
  const slow = size >= 50000 && !next, some = slow ? Math.min(3, count) : count; report.firstCompleteScan = await run('full', 1, 'gog'); await run('full', 1, 'epic'); report.memoryBeforeMB = memory();
  await noteParts('start');
  if (wants('scan')) { report.repeatedScan = await run('full', Math.min(3, some), 'gog'); await noteParts('repeatedScan'); }
  if (wants('quick')) { report.quickScan = await run('quick', some, 'gog'); await noteParts('quickScan'); }
  if (wants('purchase')) { report.purchase = await run('purchase', some); await noteParts('purchase'); }
  if (wants('metadata')) { report.metadata = await run('metadata', some); await noteParts('metadata'); }
  if (wants('import')) { report.largeImport = await evaluate(`return await ${process.argv.includes('--alone') ? 'quietJob' : 'busyJob'}('full','epic',${added});`); await noteParts('largeImport'); report.memoryAfterMB = memory(); report.indexingAfterwardsMs = await evaluate(`return await restAfterJob(${next});`); await noteParts('indexingAfterwards'); }
  if (wants('remove')) { report.removeAccount = await run('remove', 1, 'epic'); await noteParts('removeAccount'); }
  if (profile) { delete parts.start; report.parts = parts; }
} finally { await browser.dispose(); }
report.seconds = Math.round((Date.now() - started) / 1000); console.log(JSON.stringify(report)); if (option('out')) await writeFile(option('out'), JSON.stringify(report, null, 1) + '\n');
