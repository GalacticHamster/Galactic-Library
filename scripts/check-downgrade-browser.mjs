#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Downgrade and return in a real browser, through the ordinary controls: the
// current library is exported for older versions, prepared, opened by the
// finalized GL 1.2.0 installed over it, used there, and taken back. Humble
// Library stays installed throughout, so its saved connection is proven by
// purchases that keep arriving. Then a library saved by a newer version is
// replaced and cleared, and the older-version backup is restored in GL 1.2.0.
// Disposable profile and synthetic data only.
//
// Usage: node scripts/check-downgrade-browser.mjs [--firefox]
// GL_RUNTIME_PACKAGE tests an existing archive instead of the working tree.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { chromePipe, firefoxMarionette, freePort } from '../tests/native-protocol.mjs';
import { currentLibrary } from '../tests/downgrade-fixture.mjs';
import { createRelease } from './release.mjs';

const firefox = process.argv.includes('--firefox'), browser = firefox ? 'Firefox' : 'Chrome', suffix = firefox ? '-firefox' : '', started = Date.now();
const here = path => fileURLToPath(new URL(path, import.meta.url)), temporary = await mkdtemp(join(tmpdir(), 'gl-downgrade-check-')), profile = join(temporary, 'profile');
const packages = { old: here(`../dist/GalacticLibrary-1.2.0${suffix}.zip`), new: process.env.GL_RUNTIME_PACKAGE ? resolve(process.env.GL_RUNTIME_PACKAGE) : join(temporary, 'current.zip'), hb: process.env.HB_RUNTIME_PACKAGE ?? here(`../../HB/dist/1.3.0-rc1/Humble-Comic-Library-1.3.0${suffix}.zip`) };
if (!process.env.GL_RUNTIME_PACKAGE) await writeFile(packages.new, (await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome')).zip);
const pass = message => console.log(`PASS ${browser}: ${message}`);
let child, exited, driver; const extensions = { gl: {}, hb: {} }; let role = 'gl';
const unpack = async (archive, target) => { await rm(target, { recursive: true, force: true }); await mkdir(target, { recursive: true }); execFileSync(process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar', ['-xf', archive, '-C', target], { windowsHide: true }); };
const privileged = async (script, args = []) => { await driver.send('Marionette:SetContext', { value: 'chrome' }); const reply = await driver.send('WebDriver:ExecuteAsyncScript', { script: 'const done=arguments[arguments.length-1];' + script, args, newSandbox: true }); await driver.send('Marionette:SetContext', { value: 'content' }); return reply.value ?? reply; };
const ADDONS = 'const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");';
async function evaluate(script) {
  if (firefox) { const reply = await driver.send('WebDriver:ExecuteAsyncScript', { script: `(async()=>{${script}})().then(arguments[arguments.length-1],e=>arguments[arguments.length-1]({__error:e.message+"\\n"+e.stack}));`, args: [], newSandbox: false }), value = reply && Object.hasOwn(reply, 'value') ? reply.value : reply; if (value?.__error) throw Error(value.__error); return value; }
  const reply = await driver.send('Runtime.evaluate', { expression: `(async()=>{${script}})()`, awaitPromise: true, returnByValue: true }, extensions[role].session); if (reply.exceptionDetails) throw Error(JSON.stringify(reply.exceptionDetails).slice(0, 900)); return reply.result.value;
}
async function until(label, script, seconds = 30) { let last; for (const end = Date.now() + seconds * 1000; Date.now() < end; await pause(100)) try { const value = await evaluate(script); if (value) return value; } catch (error) { last = error; } throw Error(`Timed out: ${label}. ${last?.message ?? ''} ${await evaluate(`return JSON.stringify({load:document.querySelector('#library-load-status')?.textContent.slice(0,300),backup:document.querySelector('#backup-status')?.textContent,older:document.querySelector('#older-version-status')?.textContent,sync:await chrome.runtime.sendMessage({type:'GH_PURCHASE_ACTION',action:'syncState',provider:'humble'}).catch(e=>e.message)})`).catch(() => '')}`); }
async function open(name) {
  role = name; const extension = extensions[name], page = name === 'gl' ? 'options.html' : extension.page;
  if (firefox) { await driver.send('WebDriver:Navigate', { url: await privileged('done(WebExtensionPolicy.getByID(arguments[0]).getURL(arguments[1]));', [extension.id, page]) }); }
  else { const { targetId } = await driver.send('Target.createTarget', { url: `chrome-extension://${extension.id}/${page}` }); extension.session = (await driver.send('Target.attachToTarget', { targetId, flatten: true })).sessionId; }
  await until('page', `return document.readyState==='complete'&&Boolean(globalThis.chrome?.runtime?.id)`);
}
/** Installs a package over the same extension, as replacing an unpacked folder or add-on file does. */
async function install(name, which) {
  const extension = extensions[name], stage = join(temporary, 'extension-' + name);
  if (firefox) { await driver.send('WebDriver:Navigate', { url: 'about:blank' }); const reply = await driver.send('Addon:Install', { path: resolve(packages[which]), temporary: true }); extension.id = reply.value ?? reply; if (name === 'hb') { await unpack(packages[which], stage); } }
  else { await unpack(packages[which], stage); const { id } = await driver.send('Extensions.loadUnpacked', { path: stage }); if (extension.id) assert.equal(id, extension.id, 'the extension identity is kept'); extension.id = id; }
  if (name === 'hb') extension.page = JSON.parse(await readFile(join(stage, 'manifest.json'), 'utf8')).options_page;
  await open(name); return evaluate('return chrome.runtime.getManifest().version');
}
/** Reload without changing the installed files. */
async function reload() {
  if (firefox) { await driver.send('WebDriver:Navigate', { url: 'about:blank' }); assert.equal(await privileged(ADDONS + 'AddonManager.getAddonByID(arguments[0]).then(a=>a.reload()).then(()=>done(true),e=>done(e.message));', [extensions.gl.id]), true); }
  else await driver.send('Extensions.loadUnpacked', { path: join(temporary, 'extension-gl') });
  await open('gl');
}
const AREA = `const {libraryStorageArea}=await import('./src/background/private-storage.js');const area=libraryStorageArea(chrome,indexedDB);`;
const stored = () => evaluate(AREA + 'return JSON.stringify(await area.get(null));').then(JSON.parse), store = values => evaluate(AREA + `await area.set(${JSON.stringify(values)});return true;`);
const loaded = () => until('library load', `const p=document.querySelector('#library-load-status');return p.hidden?'loaded':p.querySelector('span').getAttribute('aria-busy')==='false'?p.querySelector('span').textContent:''`);
const facts = () => evaluate(`const S=await import('./src/lib/storage.js'),d=await S.getDatabase(),sorted=v=>JSON.stringify(v,(k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(n=>[n,x[n]])):x);return {schema:d.schemaVersion,refs:Object.values(d.providerItems).map(i=>i.recordRef+i.title).sort().join(),profiles:Object.values(d.providerProfiles).map(p=>p.profileId+p.nickname).sort().join(),reading:sorted(d.readingStates),reviews:sorted(d.ownershipReviews),decisions:sorted(d.manualMatchDecisions),aliases:d.titleAliases}`);
const user = value => ({ ...value, schema: 0, aliases: 0 });
const capture = () => evaluate(`window.__downloads=[];const create=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{window.__downloads.push(blob);return create(blob);};HTMLAnchorElement.prototype.click=function(){window.__names=[...(window.__names??[]),this.download];};window.confirm=()=>true;return true;`);
const download = async button => { const before = await evaluate(`const n=window.__downloads.length;document.querySelector('${button}').click();return n;`); return until('download', `return window.__downloads.length>${before}&&await window.__downloads[${before}].text()`); };
// Everything here is the way to version 1.2.0; scripts/check-library-settings-browser.mjs covers 1.3.1 and 1.3.0.
const choose = (input, text) => evaluate(`const target=document.querySelector('#older-version');if(target)target.value='1.2.0';const i=document.querySelector('${input}'),d=new DataTransfer();d.items.add(new File([${JSON.stringify(text)}],'backup.json',{type:'application/json'}));i.files=d.files;i.dispatchEvent(new Event('change',{bubbles:true}));return true;`);
const dialog = label => until('dialog ' + label, `const d=document.querySelector('dialog.confirmation-dialog'),b=[...d.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(label)});const text=d.textContent;b.click();return text;`);
const says = (element, pattern) => until(`${element} ${pattern}`, `const t=document.querySelector('${element}').textContent;return ${pattern}.test(t)&&t;`);
const alias = text => evaluate(`const S=await import('./src/lib/storage.js'),d=await S.getDatabase(),i=Object.values(d.providerItems).find(i=>i.providerItemId==='730');await S.saveTitleAliases(i.recordRef,[${JSON.stringify(text)}]);return true;`);
// Humble Library: a purchase saved there must reach GL through the saved connection.
const purchases = [];
async function buy(title) {
  const key = 'order-' + purchases.length; purchases.push({ title, kind: 'book', source: 'humble', purchaseKey: key, providerItemId: `${key}:product:x`, sourceBundle: 'Synthetic bundle ' + key, entitlement: 'direct-download', purchasedAt: '2020-01-01T00:00:00.000Z' });
  await open('hb'); await evaluate(`const saved=await chrome.storage.local.get({libraryItems:[],purchaseSummaries:[]});await chrome.storage.local.set({libraryItems:[...saved.libraryItems,${JSON.stringify(purchases.at(-1))}],purchaseSummaries:[...saved.purchaseSummaries,${JSON.stringify({ purchaseKey: key, sourceBundle: 'Synthetic bundle ' + key, itemCount: 1 })}]});return true;`);
}
const arrived = async title => { await open('gl'); await until('purchase ' + title, `const S=await import('./src/lib/storage.js');return Object.values((await S.getDatabase()).providerItems).some(i=>i.title===${JSON.stringify(title)});`, 60); return until('settled connection', `const s=(await chrome.runtime.sendMessage({type:'GH_PURCHASE_ACTION',action:'syncState',provider:'humble'})).state;return s?.status==='synced'&&!s.pending&&s;`, 60); };

async function run() {
  // Current version with accumulated, used state and a connected Humble Library.
  const library = structuredClone((await currentLibrary()).values); delete library.galacticPurchaseSync; library.galacticLibraryAllowedExternalClientIds = [];
  const seed = { ...library, galacticLibraryReminderNotifications: { enabled: false, lastNotifiedDay: '' }, galacticPurchaseSharing: { version: 1, humble: true, fanatical: false } };
  await install('gl', 'new'); await loaded(); await store(seed); await reload(); assert.equal(await loaded(), 'loaded');
  // The accounts pair automatically while Humble Library is still empty, as they do after installing it.
  await install('hb', 'hb'); await open('gl'); await evaluate(`const S=await import('./src/lib/storage.js');await S.addAllowedExternalClientId(${JSON.stringify(extensions.hb.id)});return true;`);
  await open('hb'); await evaluate(`await chrome.runtime.sendMessage({type:'HCL_STORE',operation:'patch',args:[{galacticLibraryExtensionId:${JSON.stringify(extensions.gl.id)}}]});return true;`);
  await until('automatic connection', `const {state}=await chrome.runtime.sendMessage({type:'GH_PURCHASE_ACTION',action:'syncState',provider:'humble'});return state?.confirmed&&state.remoteConfirmed&&state.status==='synced'&&!state.pending;`, 60);
  await buy('Synthetic Humble book one');
  const connected = await arrived('Synthetic Humble book one'); pass('Humble Library is connected and its purchase arrived');
  const original = await facts();

  // Exports.
  await open('gl'); await loaded(); await capture(); await evaluate(`document.querySelector('#settings-workspace').hidden=false;document.querySelector('#older-version-tools').open=true;return true;`);
  const legacy = await download('#export-legacy'); await says('#older-version-status', /handed to your browser.*not changed/); const limits = await evaluate(`return document.querySelector('#legacy-export-limits').textContent;`);
  assert.equal(JSON.parse(legacy).database.schemaVersion, 13); assert.match(limits, /Xbox \(Console\)/); assert.equal((await facts()).schema, 14);
  assert.deepEqual(await evaluate('return window.__names;'), ['galactic-library-backup-for-1.2.0-and-earlier.json']); pass('Export for an older version saves a format 13 copy, lists what it leaves out and changes nothing');
  const wrong = structuredClone(JSON.parse(legacy)); await choose('#downgrade-backup', JSON.stringify(wrong)); await says('#older-version-status', /not a complete backup.*Nothing was changed/); pass('preparation refuses a file that is not a complete current backup');
  const full = await download('#downgrade-export'); assert.equal(JSON.parse(full).database.schemaVersion, 14);
  await choose('#downgrade-backup', full); await dialog('Cancel'); await says('#older-version-status', /cancelled. Your library was not changed/); assert.equal((await facts()).schema, 14); pass('preparation can be cancelled before anything changes');

  // Prepare; this version must not take the library back by itself.
  const settings = values => Object.fromEntries(['galacticHamsterAppearance', 'galacticPurchaseSharing', 'googleBooksApiKey', 'galacticLibraryAllowedExternalClientIds', 'galacticLibraryProviderDiagnostics', 'galacticLibraryUiPreferences', 'galacticLibraryReminderNotifications'].map(key => [key, values[key]]));
  const before = await stored(); await choose('#downgrade-backup', full); assert.match(await dialog('Prepare library'), /What the older version will not have.*Xbox \(Console\)/s); await says('#older-version-status', /prepared for Galactic Library 1\.2\.0/);
  await until('paused page', `return /prepared for an older version/.test(document.querySelector('#library-load-status').textContent)&&!document.querySelector('#keep-current-version').hidden`);
  let now = await stored(); assert.equal(now.galacticLibraryDatabase.schemaVersion, 13); assert.deepEqual(settings(now), settings(before)); assert.equal(now.galacticLibraryObservations ?? null, null);
  await buy('Synthetic Humble book two'); await reload(); assert.match(await loaded(), /prepared for an older version/); await pause(2500); now = await stored();
  assert.equal(now.galacticLibraryDatabase.schemaVersion, 13, 'a reload and companion activity do not migrate the library'); assert.equal(now.galacticPurchaseSync.humble.id, connected.id); assert.equal(now.galacticPurchaseSync.humble.confirmed, true);
  pass('the prepared library is paused, survives a reload and companion activity, and keeps settings and the connection');

  // GL 1.2.0 over the top: use it.
  assert.equal(await install('gl', 'old'), '1.2.0'); assert.equal(await loaded(), 'loaded'); const there = await facts(); assert.equal(there.schema, 13);
  for (const key of ['profiles', 'reading', 'reviews', 'decisions']) assert.equal(there[key], original[key], key); for (const ref of original.refs.split(',')) assert(there.refs.includes(ref));
  await alias('Added in 1.2.0'); const synced = await arrived('Synthetic Humble book two'); assert.equal(synced.id, connected.id, 'the same connection'); now = await stored(); assert.deepEqual(settings(now), settings(before));
  await capture(); const exported = JSON.parse(await download('#export')); assert.equal(exported.database.schemaVersion, 13); assert(JSON.stringify(exported).includes('Added in 1.2.0')); await reload(); assert.equal(await loaded(), 'loaded');
  pass('GL 1.2.0 opens the prepared library, edits, exports and receives new Humble purchases over the same connection');

  // Return.
  const last = await facts(); await install('gl', 'new'); await until('library resumed', `return document.querySelector('#library-load-status').hidden`, 20); const returned = await facts(); assert.equal(returned.schema, 14); assert.deepEqual(user(returned), user(last)); assert.deepEqual(returned.aliases, last.aliases);
  now = await stored(); assert.equal(now.galacticLibraryDowngradePrepared, undefined); assert.deepEqual(settings(now), settings(before)); await buy('Synthetic Humble book three'); assert.equal((await arrived('Synthetic Humble book three')).id, connected.id);
  pass('returning resumes by itself with the changes made in 1.2.0, settings and the connection');

  // Change of mind without installing anything: first with the saved backup, then without it.
  await open('gl'); await loaded(); await capture(); const again = await download('#export'); const kept = await facts(), full14 = JSON.parse(again).database;
  await choose('#downgrade-backup', again); await dialog('Prepare library'); await says('#older-version-status', /prepared for Galactic Library 1\.2\.0/); await until('restore control', `return !document.querySelector('#restore-full-library').hidden&&!document.querySelector('#keep-current-version').hidden&&!document.querySelector('#keep-current-version').disabled`);
  await choose('#full-library-backup', legacy); await says('#older-version-status', /not the backup that was checked.*Nothing was changed/); assert.equal((await stored()).galacticLibraryDatabase.schemaVersion, 13);
  await choose('#full-library-backup', again); await says('#older-version-status', /Your full library is back/); await until('library back', `return document.querySelector('#library-load-status').hidden&&document.querySelector('#restore-full-library').hidden`);
  assert.deepEqual(await facts(), kept); assert.deepEqual(JSON.parse(await download('#export')).database, full14, 'a new backup is identical'); now = await stored(); assert.deepEqual(settings(now), settings(before)); assert.equal(now.galacticPurchaseSync.humble.id, connected.id);
  await buy('Synthetic Humble book four'); assert.equal((await arrived('Synthetic Humble book four')).id, connected.id); pass('Restore full library brings back the identical library, settings and connection, and refuses another file');
  await open('gl'); await loaded(); await capture(); const latest = await download('#export'), final = await facts(); await choose('#downgrade-backup', latest); await dialog('Prepare library'); const keep = () => until('keep button', `const b=document.querySelector('#keep-current-version');if(b.hidden||b.disabled)return false;b.click();return true;`);
  await keep(); assert.match(await dialog('Cancel'), /does not bring them back.*Restore full library.*Xbox \(Console\)/s); assert.equal((await stored()).galacticLibraryDatabase.schemaVersion, 13); await keep(); await dialog('Keep using this version'); await until('library back', `return document.querySelector('#library-load-status').hidden&&document.querySelector('#keep-current-version').hidden`);
  assert.deepEqual(await facts(), final); await until('moved again', AREA + `return (await area.get({galacticLibraryDatabase:null})).galacticLibraryDatabase.schemaVersion===15;`); pass('Keep using this version explains what stays missing, can be cancelled, and returns the library without reinstalling');

  // A library saved by a newer version, with supporting storage in unknown shapes.
  const newer = async () => { await store({ galacticLibraryDatabase: { schemaVersion: 15, shards: [1, { two: 2 }] }, galacticLibraryObservations: { format: 3, parts: [] }, galacticLibraryObservationHead: { format: 3 }, galacticLibraryInstallSecret: { version: 2, keys: [] }, galacticLibraryProviderScans: { steam: { format: 9 } } }); await reload(); assert.match(await loaded(), /saved by a newer version.*Nothing was changed.*Restore backup.*Clear local library/s); await capture(); };
  await newer(); await choose('#import', again); assert.match(await dialog('Replace library'), /saved by a newer version of Galactic Library.*permanently removes/s); await says('#backup-status', /Library replaced from the backup/); assert.deepEqual(user(await facts()), user(kept)); await alias('After the restore'); await reload(); assert.equal(await loaded(), 'loaded');
  pass('Restore backup replaces a library from a newer version and ordinary use resumes');
  await newer(); if (firefox) { await evaluate(`setTimeout(()=>document.querySelector('#clear').click(),50);return true;`); await pause(700); await driver.send('WebDriver:AcceptAlert', {}).catch(() => { }); } else await evaluate(`document.querySelector('#clear').click();return true;`);
  await says('#backup-status', /Local library cleared/); now = await stored(); assert(now.galacticLibraryDatabase === undefined || now.galacticLibraryDatabase.storage === 'indexeddb-v1'); assert.equal((await facts()).refs, ''); for (const key of ['galacticLibraryObservations', 'galacticLibraryObservationHead', 'galacticLibraryInstallSecret', 'googleBooksApiKey']) assert.equal(now[key], undefined, key); assert.deepEqual(now.galacticHamsterAppearance, before.galacticHamsterAppearance); assert.deepEqual(now.galacticPurchaseSharing, before.galacticPurchaseSharing);
  pass('Clear local library removes a library from a newer version and keeps unrelated preferences');

  // The other route: remove the extension, install GL 1.2.0 and restore the older-version backup.
  if (firefox) { await driver.send('WebDriver:Navigate', { url: 'about:blank' }); assert.equal(await privileged(ADDONS + 'AddonManager.getAddonByID(arguments[0]).then(a=>a.uninstall()).then(()=>done(true),e=>done(e.message));', [extensions.gl.id]), true); } else await driver.send('Extensions.uninstall', { id: extensions.gl.id });
  await pause(1000); await install('gl', 'old'); assert.equal(await loaded(), 'loaded'); await capture(); // The companion can connect again at this moment. GL 1.2.0 then asks to select the file again, which a person would do.
  await choose('#import', legacy); await dialog('Replace library').catch(async error => { if (!/Select the backup again/.test(await evaluate(`return document.querySelector('#backup-status').textContent;`))) throw error; console.log('GL 1.2.0 asked to select the backup again, because the companion had just connected.'); await choose('#import', legacy); await dialog('Replace library'); }); await says('#backup-status', /Backup restored/);
  const restored = await facts(); assert.equal(restored.schema, 13); assert.deepEqual(user(restored), user(original)); await alias('After reinstalling'); await reload(); assert.equal(await loaded(), 'loaded'); await install('gl', 'new'); assert.equal(await loaded(), 'loaded'); assert.deepEqual(user(await facts()), user(original));
  pass('a new GL 1.2.0 installation restores the older-version backup, edits it, and upgrades again');
}
try {
  await mkdir(profile);
  if (firefox) {
    let binary = process.env.FIREFOX_BIN ?? 'C:/Program Files/Mozilla Firefox/firefox.exe'; try { await access(binary); } catch { const location = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], { windowsHide: true, encoding: 'utf8' }).trim(); if (location) binary = join(location, 'VFS/ProgramFiles/Firefox Package Root/firefox.exe'); }
    const port = await freePort(); await writeFile(join(profile, 'user.js'), `user_pref("marionette.port",${port});\nuser_pref("extensions.update.enabled",false);\nuser_pref("browser.shell.checkDefaultBrowser",false);\n`);
    child = spawn(binary, ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank'], { windowsHide: true, env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, stdio: 'ignore' }); exited = new Promise(done => child.once('exit', done));
    driver = await firefoxMarionette(port, { timeoutMs: 70000 }); await driver.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { browserName: 'firefox', unhandledPromptBehavior: 'ignore' } } });
  } else {
    child = spawn(process.env.CHROME_PATH ?? 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--user-data-dir=' + profile, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }); exited = new Promise(done => child.once('exit', done));
    driver = chromePipe(child, { timeoutMs: 70000 });
  }
  await run(); console.log(`${browser}: finished in ${Math.round((Date.now() - started) / 1000)} s`);
} catch (error) { console.error(`FAIL ${browser}: ${error.stack}`.slice(0, 4000)); process.exitCode = 1; }
finally {
  if (firefox) await driver?.send('Marionette:Quit', { flags: ['eForceQuit'] }).catch(() => { });
  child?.kill(); await Promise.race([exited, pause(4000)]); await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => { }); process.exit();
}
