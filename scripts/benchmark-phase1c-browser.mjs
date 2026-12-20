// Local-only Phase 1C real-browser Large-Library IPC & Chunked Backup Restore acceptance suite.
// Never packaged in release archives; synthetic data only; zero network calls.
// Usage: node scripts/benchmark-phase1c-browser.mjs [--firefox] [--sizes=10000,25000,50000,75000,100000]
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { access, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromePipe, freePort, firefoxMarionette } from '../tests/native-protocol.mjs';
import { createRelease, projectRoot } from './release.mjs';

const args = process.argv.slice(2);
const firefox = args.includes('--firefox');
const sizesArg = args.find(a => a.startsWith('--sizes='))?.split('=')[1] ?? '10000,25000,50000,75000,100000';
const sizes = sizesArg.split(',').map(Number).filter(n => Number.isInteger(n) && n >= 100 && n <= 100000);
const outDir = resolve(projectRoot, 'audit-artifacts', 'phase1c-benchmarks');
await mkdir(outDir, { recursive: true });
const outFile = join(outDir, firefox ? 'phase1c-firefox.json' : 'phase1c-chrome.json');

const release = await createRelease(projectRoot, undefined, firefox ? 'firefox' : 'chrome');
const files = new Map(release.files);

// Add disposable benchmark page inside temp build only (uses real unmodified service worker).
files.set('phase1c-bench.html', Buffer.from('<!doctype html><html><head><meta charset="utf-8"><title>GL Phase 1C IPC Bench</title></head><body><script type="module" src="phase1c-bench.js"></script></body></html>'));
files.set('phase1c-bench.js', Buffer.from(`
import { createEmptyDatabase, normalizeProviderItem, rebuildCanonicalItems } from './src/lib/models.js';
import { createStorageClient, createBackup, readCommittedLibraryView, exportBackupBlobFromClient, BACKUP_RESTORE_CHUNK_BYTES } from './src/lib/storage.js';
import { applyMutationDelta, MUTATION_DELTA_FORMAT } from './src/lib/mutation-delta.js';

const PROVIDERS = ['steam','gog','epic','kindle','kobo','audible','fanatical','humble','amazon-video','fandango-at-home'];
const MEDIA = { steam:'game', gog:'game', epic:'game', kindle:'book', kobo:'book', audible:'audiobook', fanatical:'game', humble:'book', 'amazon-video':'movie', 'fandango-at-home':'movie' };
const WORDS = ['shadow','crystal','iron','silent','northern','emerald','ember','fallen','rising','echo','hollow','silver','obsidian','amber','broken','sacred','velvet','cobalt','astral','crimson','golden','ancient','storm','harbor','horizon','winter','summer','atlas','chronicle','odyssey','frontier','signal','citadel','labyrinth','nexus','sanctum','vanguard','bastion','meridian','aurora'];
function rng(seed){let s=seed>>>0;return()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296;};}
function makeDb(count, seed=77){
  const r=rng(seed), db=createEmptyDatabase(), items={};
  for(let i=0;i<count;i++){
    const provider=PROVIDERS[i%PROVIDERS.length], mediaType=MEDIA[provider];
    const w1=WORDS[Math.floor(r()*WORDS.length)], w2=WORDS[Math.floor(r()*WORDS.length)], w3=WORDS[Math.floor(r()*WORDS.length)];
    const title=(w1[0].toUpperCase()+w1.slice(1))+' '+w2+' '+w3+' '+((i%200)+1)+(i%5===0?' Vol. '+((i%12)+1):'');
    const n=normalizeProviderItem({provider,providerItemId:'c1-'+i,title,mediaType,ownership:i%20===0?'subscription':'owned',metadata:{source:'bench-'+provider,...(mediaType==='book'?{authors:['Author '+(i%200)]}:{})},acquiredAt:new Date(Date.UTC(2018+(i%8),i%12,1+(i%28))).toISOString()});
    items[n.id]=n;
  }
  db.providerItems=items;
  db.canonicalItems=rebuildCanonicalItems(items);
  return db;
}
function heapMb(){return typeof performance.memory?.usedJSHeapSize==='number'?+(performance.memory.usedJSHeapSize/(1024*1024)).toFixed(2):null;}

let ipcLog = [];
const instrumentedSend = async (message) => {
  const reqBytes = new TextEncoder().encode(JSON.stringify(message)).length;
  const t0 = performance.now();
  const response = await chrome.runtime.sendMessage(message);
  const ms = +(performance.now() - t0).toFixed(2);
  const resBytes = new TextEncoder().encode(JSON.stringify(response)).length;
  ipcLog.push({ operation: message.operation, responseMode: message.responseMode ?? 'full', reqBytes, resBytes, ms });
  return response;
};
const fullClient = createStorageClient(instrumentedSend);
const compactClient = createStorageClient(instrumentedSend, { responseMode: 'delta' });

globalThis.__p1c = {
  async runSize(size) {
    ipcLog = [];
    const buildT0 = performance.now();
    const db = makeDb(size);
    const backupText = JSON.stringify(createBackup(db));
    const backupBytes = new TextEncoder().encode(backupText).length;
    const bookRow = Object.values(db.providerItems).find(i => i.mediaType === 'book');
    const buildMs = +(performance.now() - buildT0).toFixed(1);

    // 1. Real chunked worker-side backup restore over chrome.runtime.sendMessage.
    const r0 = performance.now();
    const beforeDigest = (await fullClient.getLibraryRevisionDigest()).digest;
    const { restoreToken, maxChunkBytes } = await fullClient.beginBackupRestore({ totalBytes: backupBytes });
    const step = Math.min(BACKUP_RESTORE_CHUNK_BYTES, maxChunkBytes);
    let chunks = 0;
    for (let off = 0; off < backupText.length; off += step) {
      await fullClient.appendBackupRestoreChunk(restoreToken, chunks++, backupText.slice(off, off + step));
    }
    const v0 = performance.now();
    const validated = await fullClient.validateBackupRestore(restoreToken);
    const validateMs = +(performance.now() - v0).toFixed(1);
    const c0 = performance.now();
    const committed = await fullClient.commitBackupRestore(restoreToken, { expectedDigest: beforeDigest });
    const commitMs = +(performance.now() - c0).toFixed(1);
    const restoreTotalMs = +(performance.now() - r0).toFixed(1);
    if (!validated.valid || !committed.restored || committed.itemCount !== size) {
      throw Error('Chunked restore count mismatch: ' + JSON.stringify({ validated, committed, size }));
    }
    const restoreMessages = ipcLog.slice();
    const restoreMaxReqBytes = Math.max(...restoreMessages.map(m => m.reqBytes));
    const restoreMaxResBytes = Math.max(...restoreMessages.map(m => m.resBytes));

    // 2. Compact delta mutations over real chrome.runtime.sendMessage (ownership policy + reading state).
    ipcLog = [];
    let uiDb = db;
    const p0 = performance.now();
    const policyRes = await compactClient.saveOwnershipPolicy({ allOwned: true });
    const policyMs = +(performance.now() - p0).toFixed(1);
    if (policyRes.format !== MUTATION_DELTA_FORMAT) throw Error('Expected compact delta for saveOwnershipPolicy');
    uiDb = applyMutationDelta(uiDb, policyRes);

    const rs0 = performance.now();
    const readRes = await compactClient.saveReadingState(bookRow.recordRef, { status: 'reading', progress: 45, downloaded: true, access: 'accessible' }, null);
    const readingMs = +(performance.now() - rs0).toFixed(1);
    if (readRes.format !== MUTATION_DELTA_FORMAT) throw Error('Expected compact delta for saveReadingState');
    uiDb = applyMutationDelta(uiDb, readRes);

    const mutMessages = ipcLog.slice();
    const mutMaxReqBytes = Math.max(...mutMessages.map(m => m.reqBytes));
    const mutMaxResBytes = Math.max(...mutMessages.map(m => m.resBytes));

    // 3. Revision digest check after mutations.
    const afterDigest = await fullClient.getLibraryRevisionDigest();
    if (afterDigest.itemCount !== size) throw Error('Post-mutation digest itemCount mismatch');

    // 4. Chunked readCommittedLibraryView over real chrome.runtime.sendMessage.
    ipcLog = [];
    const vr0 = performance.now();
    const committedView = await readCommittedLibraryView(fullClient);
    const viewReadMs = +(performance.now() - vr0).toFixed(1);
    if (Object.keys(committedView.database.providerItems).length !== size) throw Error('Chunked readCommittedLibraryView itemCount mismatch');
    const viewMessages = ipcLog.slice();
    const viewMaxResBytes = Math.max(...viewMessages.map(m => m.resBytes));

    // 5. Chunked exportBackupBlobFromClient over real chrome.runtime.sendMessage.
    ipcLog = [];
    const ex0 = performance.now();
    const exportedBlob = await exportBackupBlobFromClient(fullClient);
    const exportMs = +(performance.now() - ex0).toFixed(1);
    const exportMessages = ipcLog.slice();
    const exportMaxResBytes = Math.max(...exportMessages.map(m => m.resBytes));
    const parsedExport = JSON.parse(await exportedBlob.text());
    if (Object.keys(parsedExport.database.providerItems).length !== size || parsedExport.database.ownershipPolicy.allOwned !== true) {
      throw Error('Chunked backup export verification mismatch');
    }

    return {
      size,
      backupBytes,
      backupMiB: +(backupBytes / (1024 * 1024)).toFixed(2),
      buildMs,
      restore: {
        chunks,
        totalMs: restoreTotalMs,
        validateMs,
        commitMs,
        messageCount: restoreMessages.length,
        maxReqBytes: restoreMaxReqBytes,
        maxResBytes: restoreMaxResBytes,
        under16MiB: restoreMaxReqBytes <= 16 * 1024 * 1024 && restoreMaxResBytes <= 16 * 1024 * 1024
      },
      compactMutations: {
        policyMs,
        readingMs,
        messageCount: mutMessages.length,
        maxReqBytes: mutMaxReqBytes,
        maxResBytes: mutMaxResBytes,
        under16MiB: mutMaxReqBytes <= 16 * 1024 * 1024 && mutMaxResBytes <= 16 * 1024 * 1024
      },
      chunkedViewRead: {
        ms: viewReadMs,
        chunks: viewMessages.filter(m => m.operation === 'readChunkedSlice').length,
        messageCount: viewMessages.length,
        maxResBytes: viewMaxResBytes,
        under16MiB: viewMaxResBytes <= 16 * 1024 * 1024
      },
      chunkedBackupExport: {
        ms: exportMs,
        blobBytes: exportedBlob.size,
        chunks: exportMessages.filter(m => m.operation === 'readChunkedSlice').length,
        messageCount: exportMessages.length,
        maxResBytes: exportMaxResBytes,
        under16MiB: exportMaxResBytes <= 16 * 1024 * 1024
      },
      heapMb: heapMb()
    };
  },
  async negativeControls() {
    // Malformed backup rejected without mutating DB.
    const before = await fullClient.getLibraryRevisionDigest();
    const s1 = await fullClient.beginBackupRestore({ totalBytes: 20 });
    await fullClient.appendBackupRestoreChunk(s1.restoreToken, 0, '{"bad":true}');
    let malformedRejected = false;
    try { await fullClient.validateBackupRestore(s1.restoreToken); } catch { malformedRejected = true; }
    // Stale digest rejected.
    const tiny = JSON.stringify(createBackup(makeDb(5, 99)));
    const s2 = await fullClient.beginBackupRestore({ totalBytes: tiny.length });
    await fullClient.appendBackupRestoreChunk(s2.restoreToken, 0, tiny);
    await fullClient.validateBackupRestore(s2.restoreToken);
    let staleRejected = false;
    try { await fullClient.commitBackupRestore(s2.restoreToken, { expectedDigest: 'stale-digest' }); } catch { staleRejected = true; }
    // Abort cleans up cleanly.
    const s3 = await fullClient.beginBackupRestore({ totalBytes: 10 });
    await fullClient.abortBackupRestore(s3.restoreToken);
    let abortedRejected = false;
    try { await fullClient.appendBackupRestoreChunk(s3.restoreToken, 0, 'x'); } catch { abortedRejected = true; }
    const after = await fullClient.getLibraryRevisionDigest();
    return { malformedRejected, staleRejected, abortedRejected, unchanged: before.digest === after.digest };
  }
};
`));

const temporary = await mkdtemp(join(tmpdir(), 'gl-phase1c-bench-'));
let child, driver, exited;
try {
  const profile = join(temporary, 'profile');
  await mkdir(profile);
  const extDir = join(temporary, 'extension');
  await mkdir(extDir);
  let evalPage, verifyOptionsUi;
  const optionsCheckScript = `
    const t0 = performance.now();
    const deadline = t0 + 180000;
    while (performance.now() < deadline) {
      const loadStatus = document.getElementById('library-load-status');
      const items = document.querySelectorAll('#library-items > li');
      const summary = document.getElementById('library-summary')?.textContent?.trim() ?? '';
      if (loadStatus?.hidden && items.length > 0 && summary.length > 0) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const loadMs = +(performance.now() - t0).toFixed(1);
    const loadHidden = Boolean(document.getElementById('library-load-status')?.hidden);
    const initialCards = document.querySelectorAll('#library-items > li').length;
    const initialSummary = document.getElementById('library-summary')?.textContent?.trim() ?? '';
    if (!loadHidden || initialCards === 0) throw Error('Options UI failed to load: ' + JSON.stringify({ loadHidden, initialCards, initialSummary }));
    // Exercise real search input filtering.
    const search = document.getElementById('search');
    const s0 = performance.now();
    search.value = 'Shadow';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const searchDeadline = performance.now() + 60000;
    let filteredSummary = initialSummary;
    while (performance.now() < searchDeadline) {
      filteredSummary = document.getElementById('library-summary')?.textContent?.trim() ?? '';
      if (filteredSummary !== initialSummary && filteredSummary.length > 0) break;
      await new Promise(r => setTimeout(r, 50));
    }
    const searchMs = +(performance.now() - s0).toFixed(1);
    const filteredCards = document.querySelectorAll('#library-items > li').length;
    if (filteredSummary === initialSummary) throw Error('Options UI search did not update summary: ' + initialSummary);
    return { loadMs, initialCards, initialSummary, searchMs, filteredCards, filteredSummary };
  `;
  if (firefox) {
    const xpi = join(temporary, 'gl.xpi');
    const { runtimeZip } = await import('./release.mjs');
    await writeFile(xpi, runtimeZip(files));
    let binary = process.env.FIREFOX_BIN || 'C:/Program Files/Mozilla Firefox/firefox.exe';
    if (process.platform === 'win32' && !process.env.FIREFOX_BIN) {
      const loc = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], { windowsHide: true, encoding: 'utf8' }).trim();
      if (loc) binary = join(loc, 'VFS/ProgramFiles/Firefox Package Root/firefox.exe');
    }
    await access(binary);
    const port = await freePort();
    await writeFile(join(profile, 'user.js'), `user_pref("marionette.port",${port});\nuser_pref("browser.shell.checkDefaultBrowser",false);\nuser_pref("extensions.update.enabled",false);\n`);
    child = spawn(binary, ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank'], { windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    exited = new Promise(done => child.once('exit', done));
    driver = await firefoxMarionette(port, { timeoutMs: 300000 });
    await driver.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { browserName: 'firefox' } } });
    await driver.send('WebDriver:SetTimeouts', { script: 300000 });
    await driver.send('Addon:Install', { path: xpi, temporary: true });
    await driver.send('Marionette:SetContext', { value: 'chrome' });
    const urlRes = await driver.send('WebDriver:ExecuteScript', { script: 'return WebExtensionPolicy.getByID(arguments[0]).getURL("phase1c-bench.html");', args: ['galactic-library@galactichamster.com'], newSandbox: true });
    const optionsUrlRes = await driver.send('WebDriver:ExecuteScript', { script: 'return WebExtensionPolicy.getByID(arguments[0]).getURL("options.html");', args: ['galactic-library@galactichamster.com'], newSandbox: true });
    await driver.send('Marionette:SetContext', { value: 'content' });
    await driver.send('WebDriver:Navigate', { url: urlRes.value ?? urlRes });
    const benchHandle = (await driver.send('WebDriver:GetWindowHandle', {})).value;
    evalPage = async (code) => {
      const r = await driver.send('WebDriver:ExecuteAsyncScript', { script: '(async()=>{' + code + '})().then(arguments[arguments.length-1],e=>arguments[arguments.length-1]({__err:String(e.message??e)}));', args: [], newSandbox: false });
      const v = r.value ?? r;
      if (v && typeof v === 'object' && v.__err) throw Error(v.__err);
      return v;
    };
    verifyOptionsUi = async () => {
      const nw = await driver.send('WebDriver:NewWindow', { type: 'tab' });
      const optHandle = nw.handle ?? nw.value?.handle;
      await driver.send('WebDriver:SwitchToWindow', { handle: optHandle });
      try {
        await driver.send('WebDriver:Navigate', { url: optionsUrlRes.value ?? optionsUrlRes });
        return await evalPage(optionsCheckScript);
      } finally {
        await driver.send('WebDriver:CloseWindow', {});
        await driver.send('WebDriver:SwitchToWindow', { handle: benchHandle });
      }
    };
  } else {
    for (const [rel, buf] of files) {
      const full = join(extDir, rel);
      await mkdir(resolve(full, '..'), { recursive: true });
      await writeFile(full, buf);
    }
    const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
    await access(chrome);
    child = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
    exited = new Promise(done => child.once('exit', done));
    driver = chromePipe(child, { timeoutMs: 300000 });
    const installed = await driver.send('Extensions.loadUnpacked', { path: extDir });
    const url = `chrome-extension://${installed.id}/phase1c-bench.html`;
    const optionsUrl = `chrome-extension://${installed.id}/options.html`;
    const target = await driver.send('Target.createTarget', { url });
    const { sessionId } = await driver.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    evalPage = async (code) => {
      const r = await driver.send('Runtime.evaluate', { expression: '(async()=>{' + code + '})()', awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
      return r.result.value;
    };
    verifyOptionsUi = async () => {
      const optTarget = await driver.send('Target.createTarget', { url: optionsUrl });
      const { sessionId: optSession } = await driver.send('Target.attachToTarget', { targetId: optTarget.targetId, flatten: true });
      try {
        for (let i = 0; i < 100; i++) {
          try {
            const ready = await driver.send('Runtime.evaluate', { expression: 'location.pathname.endsWith("/options.html") && Boolean(document.getElementById("library-load-status"))', returnByValue: true }, optSession);
            if (ready?.result?.value === true) break;
          } catch {}
          await pause(100);
        }
        const r = await driver.send('Runtime.evaluate', { expression: '(async()=>{' + optionsCheckScript + '})()', awaitPromise: true, returnByValue: true }, optSession);
        if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 600));
        return r.result.value;
      } finally {
        await driver.send('Target.closeTarget', { targetId: optTarget.targetId });
      }
    };
  }

  for (let i = 0; i < 100; i++) {
    try { if (await evalPage('return Boolean(globalThis.__p1c);')) break; } catch {}
    await pause(50);
  }

  const bySize = [];
  for (const size of sizes) {
    const res = await evalPage(`return await globalThis.__p1c.runSize(${size});`);
    if (size >= 50000 || args.includes('--ui')) {
      res.optionsUi = await verifyOptionsUi();
    }
    bySize.push(res);
    const uiNote = res.optionsUi ? ` uiLoad=${res.optionsUi.loadMs}ms search=${res.optionsUi.searchMs}ms` : '';
    console.log(`[${firefox ? 'Firefox' : 'Chrome'}] ${size}: backup=${res.backupMiB}MiB restore=${res.restore.totalMs}ms viewRead=${res.chunkedViewRead.ms}ms(${res.chunkedViewRead.chunks}ch) export=${res.chunkedBackupExport.ms}ms(${res.chunkedBackupExport.chunks}ch) maxMsg=${(Math.max(res.restore.maxReqBytes, res.chunkedViewRead.maxResBytes, res.chunkedBackupExport.maxResBytes) / (1024 * 1024)).toFixed(2)}MiB${uiNote}`);
  }
  const negativeControls = await evalPage('return await globalThis.__p1c.negativeControls();');
  assert.deepEqual(negativeControls, { malformedRejected: true, staleRejected: true, abortedRejected: true, unchanged: true });

  const report = { browser: firefox ? 'Firefox' : 'Chrome', generatedAt: new Date().toISOString(), bySize, negativeControls };
  await writeFile(outFile, JSON.stringify(report, null, 2) + '\n', 'utf8');
  console.log(`Saved ${outFile}`);
} finally {
  if (firefox && driver) try { await driver.send('Marionette:Quit', { flags: ['eForceQuit'] }); } catch {}
  child?.kill();
  driver?.close?.();
  if (exited) await exited;
  const target = resolve(temporary), base = resolve(tmpdir());
  if (target.startsWith(base + sep) && target.slice(base.length + 1).startsWith('gl-phase1c-bench-')) await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
