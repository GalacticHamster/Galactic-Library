// SPDX-License-Identifier: GPL-3.0-or-later
// Local-only storage benchmark for the IndexedDB design (docs/architecture/phase3a).
// Never packaged. Synthetic libraries and disposable browser profiles only.
//
// Released package:  node scripts/benchmark-phase3a-storage.mjs --package=dist/GalacticLibrary-1.3.0.zip --size=10000 [--firefox]
// Design prototype:  node scripts/benchmark-phase3a-storage.mjs --prototype --size=10000 [--firefox]
// Options: --edits=5 (released packages), --seed=77, --dense (40-word titles, worst case), --word-index (prototype: also store word lookups), --out=file.json
import { spawn, execFileSync } from 'node:child_process';
import { access, mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromePipe, freePort, firefoxMarionette } from '../tests/native-protocol.mjs';
import { createRelease, projectRoot, readRuntimeZip, runtimeZip } from './release.mjs';

const args = process.argv.slice(2), option = (name, fallback) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const firefox = args.includes('--firefox'), prototype = args.includes('--prototype'), supplied = option('package');
const size = Number(option('size', '10000')), edits = Number(option('edits', '5')), seed = Number(option('seed', '77'));
if (prototype === Boolean(supplied)) throw Error('Choose either --prototype or --package=<archive>.');
const dense = args.includes('--dense');
const GECKO = { gl: 'galactic-library@galactichamster.com', companion: 'phase3a-companion@example.invalid' };

const files = new Map(supplied ? readRuntimeZip(await readFile(supplied)) : (await createRelease(projectRoot, undefined, firefox ? 'firefox' : 'chrome')).files);
const html = script => Buffer.from(`<!doctype html><html><head><meta charset="utf-8"><title>Storage benchmark</title></head><body><script type="module" src="${script}"></script></body></html>`);
const pages = new URL('./benchmark-phase3a/', import.meta.url), asset = name => readFile(new URL(name, pages));
files.set('phase3a.html', html('phase3a.js'));
files.set('phase3a-library.js', await asset('library.js'));
files.set('phase3a.js', await asset(prototype ? 'prototype-page.js' : 'released-page.js'));
if (prototype) {
  files.set('phase3a-store.js', await asset('prototype-store.js'));
  files.set('phase3a-worker.js', await asset('prototype-worker.js'));
  const manifest = JSON.parse(files.get('manifest.json'));
  manifest.background = firefox ? { scripts: ['phase3a-worker.js'], type: 'module' } : { service_worker: 'phase3a-worker.js', type: 'module' };
  delete manifest.content_scripts; files.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
}
const companion = new Map([
  ['manifest.json', Buffer.from(JSON.stringify({ manifest_version: 3, name: 'Storage benchmark companion', version: '1.0', ...(firefox ? { browser_specific_settings: { gecko: { id: GECKO.companion } } } : {}) }))],
  ['page.html', html('page.js')], ['page.js', Buffer.from('globalThis.ready=true;')],
]);

const temporary = await mkdtemp(join(tmpdir(), 'gl-phase3a-bench-'));
let child, driver, exited; const started = Date.now();
try {
  const profile = join(temporary, 'profile'); await mkdir(profile);
  let ids = {}, open, restart;
  if (firefox) {
    let binary = process.env.FIREFOX_BIN ?? 'C:/Program Files/Mozilla Firefox/firefox.exe';
    try { await access(binary); } catch { binary = join(execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], { windowsHide: true, encoding: 'utf8' }).trim(), 'VFS/ProgramFiles/Firefox Package Root/firefox.exe'); }
    const port = await freePort();
    await writeFile(join(profile, 'user.js'), `user_pref("marionette.port",${port});\nuser_pref("browser.shell.checkDefaultBrowser",false);\nuser_pref("extensions.update.enabled",false);\nuser_pref("dom.max_script_run_time",0);\n`);
    child = spawn(binary, ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank'], { windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, stdio: 'ignore' });
    exited = new Promise(done => child.once('exit', done)); driver = await firefoxMarionette(port, { timeoutMs: 600000 });
    await driver.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { browserName: 'firefox' } } }); await driver.send('WebDriver:SetTimeouts', { script: 600000 });
    for (const [role, content] of [['companion', companion], ['gl', files]]) { const path = join(temporary, role + '.xpi'); await writeFile(path, runtimeZip(content)); const r = await driver.send('Addon:Install', { path, temporary: true }); ids[role] = r.value ?? r; }
    open = async (role, path) => {
      await driver.send('Marionette:SetContext', { value: 'chrome' });
      const r = await driver.send('WebDriver:ExecuteScript', { script: 'return WebExtensionPolicy.getByID(arguments[0]).getURL(arguments[1]);', args: [ids[role], path], newSandbox: true }), url = r.value ?? r;
      await driver.send('Marionette:SetContext', { value: 'content' });
      const from = Date.now(); await driver.send('WebDriver:Navigate', { url });
      const evaluate = async code => { const r = await driver.send('WebDriver:ExecuteAsyncScript', { script: '(async()=>{' + code + '})().then(arguments[arguments.length-1],e=>arguments[arguments.length-1]({failure:String(e.message??e)+" "+e.stack}));', args: [], newSandbox: false }), v = r.value ?? r; if (v?.failure) throw Error(v.failure); return v; };
      return { evaluate, from };
    };
    restart = async () => { await driver.send('WebDriver:Navigate', { url: 'about:blank' }); await driver.send('Marionette:SetContext', { value: 'chrome' }); await driver.send('WebDriver:ExecuteAsyncScript', { script: 'const done=arguments[arguments.length-1];const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");AddonManager.getAddonByID(arguments[0]).then(a=>a.reload()).then(()=>done(true),e=>done(String(e)));', args: [ids.gl], newSandbox: true }); await driver.send('Marionette:SetContext', { value: 'content' }); await pause(1500); };
  } else {
    child = spawn(process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', `--user-data-dir=${profile}`, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
    exited = new Promise(done => child.once('exit', done)); driver = chromePipe(child, { timeoutMs: 600000 });
    for (const [role, content] of [['companion', companion], ['gl', files]]) { const path = join(temporary, role); for (const [name, data] of content) { const file = join(path, name); await mkdir(dirname(file), { recursive: true }); await writeFile(file, data); } ids[role] = (await driver.send('Extensions.loadUnpacked', { path })).id; }
    let last;
    open = async (role, path) => {
      const from = Date.now(), target = await driver.send('Target.createTarget', { url: `chrome-extension://${ids[role]}/${path}` }), { sessionId } = await driver.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      if (last) await driver.send('Target.closeTarget', { targetId: last }).catch(() => {}); last = target.targetId; open.session = sessionId;
      const evaluate = async code => { const r = await driver.send('Runtime.evaluate', { expression: '(async()=>{' + code + '})()', awaitPromise: true, returnByValue: true }, sessionId); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails).slice(0, 900)); return r.result.value; };
      return { evaluate, from };
    };
    restart = async () => { await driver.send('ServiceWorker.enable', {}, open.session); await driver.send('ServiceWorker.stopAllWorkers', {}, open.session); await pause(500); };
  }
  const ready = async page => { for (let n = 0; n < 400; n++) { if (await page.evaluate('return globalThis.ready===true;').catch(() => false)) return page; await pause(50); } throw Error('Benchmark page did not load.'); };
  const version = await driver.send(firefox ? 'WebDriver:GetCapabilities' : 'Browser.getVersion').then(v => firefox ? v.capabilities?.browserVersion : v.product).catch(() => null);
  const benchmarkPage = 'phase3a.html' + (args.includes('--word-index') ? '?words' : '');
  const report = { subject: prototype ? 'prototype' : supplied, browser: firefox ? 'Firefox' : 'Chrome', version, size, seed, titles: dense ? 'dense' : 'realistic', ...(prototype ? { wordIndex: args.includes('--word-index') } : {}) };
  let page = await ready(await open('gl', benchmarkPage));
  report.page = await page.evaluate(`return await globalThis.run(${JSON.stringify({ size, edits, seed, firefox, dense, companion: ids.companion })});`);
  if (prototype) {
    await restart(); page = await ready(await open('gl', benchmarkPage));
    report.cold = await page.evaluate(`return await globalThis.cold(${JSON.stringify(report.page.queries)}, ${size});`); delete report.page.queries;
  } else {
    const ask = `const ask=async(n,items)=>{const request={type:'MATCH_ITEMS',apiVersion:1,items:Array.from({length:n},(_,i)=>items[i%items.length])};let t,r;for(let k=0;;k++){t=performance.now();try{r=await chrome.runtime.sendMessage(${JSON.stringify(ids.gl)},request);break;}catch(e){if(k===20)throw e;globalThis.reconnects=(globalThis.reconnects??0)+1;await new Promise(d=>setTimeout(d,1000));}}if(!r?.ok)throw Error(JSON.stringify(r));return +(performance.now()-t).toFixed(1);};const items=${JSON.stringify(report.page.queries)};`;
    delete report.page.queries;
    page = await ready(await open('companion', 'page.html')); report.matchAfterEdit = await page.evaluate(ask + 'return {first20:await ask(20,items),warm20:[await ask(20,items),await ask(20,items),await ask(20,items)],warm500:[await ask(500,items),await ask(500,items)]};');
    await restart(); if (firefox) page = await ready(await open('companion', 'page.html'));
    report.cold = await page.evaluate(ask + 'return {cold20:await ask(20,items),warm20:await ask(20,items),reconnects:globalThis.reconnects??0};');
    await restart(); const ui = await open('gl', 'options.html');
    report.ui = { loadMs: await ui.evaluate(`const end=Date.now()+300000;while(Date.now()<end){const s=document.getElementById('library-load-status');if(s?.hidden&&document.querySelectorAll('#library-items > li').length&&document.getElementById('library-summary')?.textContent.trim())return Date.now()-${ui.from};await new Promise(r=>setTimeout(r,10));}throw Error('Library did not load.');`) };
    report.ui.searchMs = await ui.evaluate(`const summary=document.getElementById('library-summary'),before=summary.textContent,search=document.getElementById('search'),t=performance.now();search.value='Shadow';search.dispatchEvent(new Event('input',{bubbles:true}));while(summary.textContent===before&&performance.now()-t<60000)await new Promise(r=>setTimeout(r,5));return +(performance.now()-t).toFixed(1);`);
  }
  report.wallSeconds = Math.round((Date.now() - started) / 1000);
  if (option('out')) { await mkdir(dirname(resolve(option('out'))), { recursive: true }); await writeFile(option('out'), JSON.stringify(report, null, 1) + '\n'); }
  console.log(JSON.stringify(report));
} finally {
  if (firefox && driver) await driver.send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => {});
  driver?.close?.(); child?.kill(); if (exited) await Promise.race([exited, pause(5000)]);
  const target = resolve(temporary), base = resolve(tmpdir());
  if (target.startsWith(base + sep) && target.slice(base.length + 1).startsWith('gl-phase3a-bench-')) await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
}
