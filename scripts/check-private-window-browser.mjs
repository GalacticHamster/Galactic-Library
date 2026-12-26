#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// The library page in a real private window of Firefox, beside the same page in an ordinary window: the same
// library, single changes in both directions, an import, a backup, an ended background and a replaced library.
// Firefox refuses the database to pages in private windows, so the page there reads through the background.
// Synthetic library and disposable profile only.
//   node scripts/check-private-window-browser.mjs        GL_CANDIDATE=<folder> tests finished packages
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { benchmarkLibrary } from '../tests/helpers/benchmark-library.mjs';
import { extensionBrowser } from '../tests/helpers/extension-browser.mjs';
import { developmentFiles } from './package-development.mjs';

const GECKO = 'galactic-library@galactichamster.com', SIZE = 2000, files = await developmentFiles({ firefox: true, sameIdentity: true });
const library = await benchmarkLibrary(SIZE, 1), smaller = await benchmarkLibrary(300, 2);
files.set('test-library.json', Buffer.from(JSON.stringify(library))); files.set('test-smaller.json', Buffer.from(JSON.stringify(smaller)));
files.set('test-hooks.js', await readFile(new URL('./benchmark-phase3b/reading-page.js', import.meta.url)));
files.set('test-place.html', Buffer.from('<!doctype html><meta charset="utf-8"><title>Test</title><script type="module" src="test-place.js"></script>'));
files.set('test-place.js', Buffer.from(`import { libraryStorageArea } from './src/background/private-storage.js';\nconst area = libraryStorageArea(chrome, indexedDB); globalThis.place = async () => { await area.set({ galacticLibraryDatabase: await (await fetch('/test-library.json')).json() }); return true; }; globalThis.info = async () => (await area.get('galacticLibraryStorageInfo')).galacticLibraryStorageInfo; globalThis.ready = true;\n`));

const browser = await extensionBrowser({ files, firefox: true, geckoId: GECKO });
let passed = 0; const pass = text => { passed++; console.log(`PASS ${text}`); };
const value = reply => { const result = reply.value ?? reply; if (result?.failure) throw Error(result.failure); return result?.value; };
const script = (code, args = []) => ({ script: `const args=[...arguments],finish=args.pop();(async()=>{${code}})().then(value=>finish({value}),error=>finish({failure:String(error?.message??error)+' '+(error?.stack??'')}));`, args });
const privileged = async (code, args) => { await browser.send('Marionette:SetContext', { value: 'chrome' }); try { return value(await browser.send('WebDriver:ExecuteAsyncScript', { ...script(code, args), newSandbox: true })); } finally { await browser.send('Marionette:SetContext', { value: 'content' }); } };
const inside = async (handle, code, args) => { await browser.send('WebDriver:SwitchToWindow', { handle, focus: true }); return value(await browser.send('WebDriver:ExecuteAsyncScript', { ...script(code, args), newSandbox: false })); };
const until = async (what, test, ms = 20000) => { for (const from = Date.now(); ; await pause(50)) { const found = await test().catch(error => { if (Date.now() - from > ms) throw error; return null; }); if (found) return found; if (Date.now() - from > ms) throw Error(`Waited too long: ${what}`); } };
const handles = async () => { const reply = await browser.send('WebDriver:GetWindowHandles'); return reply.value ?? reply; };
// Counts what the page asks the background for, from now on.
const COUNT = `if(!window.asked){window.asked=[];const send=chrome.runtime.sendMessage.bind(chrome.runtime);chrome.runtime.sendMessage=message=>{window.asked.push(message?.type==='GL_LIBRARY_RECORDS'?'records:'+message.read:message?.operation??message?.type);return send(message);};}window.asked.length=0;return true;`;
const LOADED = `return document.querySelector('#library-load-status').hidden&&document.querySelector('#library-items').children.length>0;`;
const SHOWN = `return {text:[...document.querySelectorAll('#library-items > *')].map(row=>row.querySelector('summary')?.innerText??row.innerText),count:document.querySelector('#library-count, #library-summary, [data-library-count]')?.innerText??''};`;
try {
  let evaluate = await browser.open('test-place.html'); await evaluate('return await place();');
  await browser.send('WebDriver:Navigate', { url: 'about:blank' });
  // The permission "Run in Private Windows", as a person grants it on the page of the add-on. The add-on restarts and moves the library.
  await privileged('const {ExtensionPermissions}=ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs"),{AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");await ExtensionPermissions.add(args[0],{permissions:["internal:privateBrowsingAllowed"],origins:[]});await (await AddonManager.getAddonByID(args[0])).reload();return true;', [GECKO]);
  evaluate = await browser.open('test-place.html'); await until('the move', () => evaluate('return Boolean((await info())?.generation);'), 60000);
  const url = await evaluate(`return chrome.runtime.getURL('options.html');`), before = await handles(), ordinary = before[0]; await browser.send('WebDriver:Navigate', { url });
  await until('the ordinary page', () => inside(ordinary, LOADED));
  await privileged('const window=Services.wm.getMostRecentWindow("navigator:browser").OpenBrowserWindow({private:true});return Boolean(window);', []);
  const hidden = await until('the private window', async () => (await handles()).find(handle => !before.includes(handle)));
  await browser.send('WebDriver:SwitchToWindow', { handle: hidden, focus: true }); await browser.send('WebDriver:Navigate', { url }); await until('the private page', () => inside(hidden, LOADED), 60000);
  const facts = await inside(hidden, `const open=async()=>{for(const entry of await indexedDB.databases())return 'visible: '+entry.name;return 'none visible';};return {incognito:chrome.extension.inIncognitoContext,database:await open().catch(error=>error.name)};`); assert.equal(facts.incognito, true);
  assert.deepEqual(await inside(hidden, SHOWN), await inside(ordinary, SHOWN)); pass(`a real private window shows the same library (database there: ${facts.database})`);

  const setup = `const tag=document.createElement('script');tag.type='module';tag.src='/test-hooks.js';document.body.append(tag);await new Promise(done=>tag.addEventListener('load',done));${COUNT}`; await inside(hidden, setup); await inside(ordinary, setup);
  const row = title => `const all=[...document.querySelectorAll('#library-items > *')];return all.some(row=>row.innerText.includes(${JSON.stringify(title)}));`;
  const search = text => `const field=document.querySelector('#search');field.value=${JSON.stringify(text)};field.dispatchEvent(new Event('input',{bubbles:true}));return true;`;
  const first = await inside(ordinary, `const S=await import('/src/lib/storage.js');const d=await S.getDatabase();const item=Object.values(d.providerItems).find(item=>item.mediaType==='book');await S.saveTitleAliases(item.recordRef,['Renamed in the ordinary window']);return {ref:item.recordRef,title:item.title};`).catch(error => { throw Error(`First change: ${error.message}`); });
  await inside(hidden, search('Renamed in the ordinary window')); await until('the change in the private window', () => inside(hidden, row(first.title)));
  let asked = await inside(hidden, 'return window.asked;'); assert(asked.includes('records:readRecords'), String(asked)); assert(!asked.some(name => /getDatabase|getCommitted|View/u.test(name)), `The private page read everything again: ${asked}`); pass(`a change of the ordinary window appears there by reading the changed records only (${asked.join(', ')})`);

  await inside(hidden, 'window.asked.length=0;return true;'); const times = await inside(hidden, `return await window.bench.edit(3);`); assert.equal(times.length, 3); asked = await inside(hidden, 'return window.asked;'); assert(!asked.some(name => /getDatabase|getCommitted|View/u.test(name)), `Read again after its own change: ${asked}`);
  await until('the same access in both windows', async () => { for (const handle of [ordinary, hidden]) await inside(handle, search('a')); return JSON.stringify(await inside(ordinary, SHOWN)) === JSON.stringify(await inside(hidden, SHOWN)); }); pass(`three changes made there are saved and shown in both windows (${times.join(', ')} ms)`);

  await inside(hidden, 'window.asked.length=0;return true;');
  await inside(ordinary, `const S=await import('/src/lib/storage.js');const {normalizeProviderItem}=await import('/src/lib/models.js');const d=await S.getDatabase(),scope=d.providers.steam;await S.mergeProviderItems('steam',Array.from({length:40},(_,n)=>({provider:'steam',providerItemId:'99'+(10000+n),title:'Imported meanwhile '+n,mediaType:'game',ownership:'owned',metadata:{}})),{profileId:scope.activeProfileId,profileLabel:scope.profileLabel,syncMode:'incremental'});return true;`);
  await inside(hidden, search('Imported meanwhile')); await until('the import in the private window', () => inside(hidden, row('Imported meanwhile'))); asked = await inside(hidden, 'return window.asked;'); assert(!asked.some(name => /getDatabase|getCommitted|View/u.test(name)), `Read everything after the import: ${asked}`); pass('40 imported titles appear there without reading the library again');

  const whole = `const S=await import('/src/lib/storage.js');const {database}=await (await import('/src/ui/library-pages.js')).getCommittedLibraryView();const sort=value=>value&&typeof value==='object'&&!Array.isArray(value)?Object.fromEntries(Object.keys(value).sort().map(key=>[key,sort(value[key])])):Array.isArray(value)?value.map(sort):value;const bytes=new TextEncoder().encode(JSON.stringify(sort(database)));return {titles:Object.keys(database.providerItems).length,digest:[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('')};`;
  const a = await inside(hidden, whole), b = await inside(ordinary, whole); assert.deepEqual(a, b); assert.equal(a.titles, SIZE + 40); pass(`both windows hold the same ${a.titles} titles with every detail`);
  const exported = `const P=await import('/src/ui/library-pages.js');const backup=JSON.parse(await (await P.exportBackupBlob()).text());return {titles:Object.keys(backup.database?.providerItems??backup.data?.providerItems??{}).length,size:JSON.stringify({...backup,exportedAt:0}).length};`; assert.deepEqual(await inside(hidden, exported), await inside(ordinary, exported)); pass('a backup exported there is as complete as an ordinary one');

  await browser.stopBackground(); await inside(ordinary, `const S=await import('/src/lib/storage.js');await S.saveTitleAliases(${JSON.stringify(first.ref)},['Known after the background ended']);return true;`); await inside(hidden, search('Known after the background')); await until('the change after the background ended', () => inside(hidden, row(first.title))); pass('changes still arrive after the background was ended');

  await inside(ordinary, `const S=await import('/src/lib/storage.js');await S.restoreDatabase(await (await fetch('/test-smaller.json')).json());return true;`); for (const handle of [hidden, ordinary]) await inside(handle, search(''));
  await until('the replaced library', async () => JSON.stringify(await inside(hidden, whole)) === JSON.stringify(await inside(ordinary, whole)) && (await inside(hidden, whole)).titles === 300); await until('the same list', async () => JSON.stringify(await inside(hidden, SHOWN)) === JSON.stringify(await inside(ordinary, SHOWN))); pass('a restored backup replaces the library in both windows');
  console.log(`${passed} private-window checks passed (Firefox ${await browser.version()}).`);
} finally { await browser.dispose(); }
