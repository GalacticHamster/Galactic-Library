#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Libraries that released versions saved but could no longer open (more than 1,000 reading orders, 100,000
// titles in them, or 100,000 reminder reviews). The released package goes over its own limit with its own
// save operation, refuses the library, and is replaced by the current version, which must show, change,
// export and restore it. Released packages, disposable profiles and synthetic data only.
//   node scripts/check-saved-limits-browser.mjs [--firefox] [--case=orders,entries,reviews,older,full]
// GL_RUNTIME_PACKAGE tests an existing archive instead of the working tree.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extensionLab } from '../tests/helpers/extension-lab.mjs';
import { currentLibrary, SETTINGS } from '../tests/downgrade-fixture.mjs';
import { createRelease } from './release.mjs';

const firefox = process.argv.includes('--firefox'), browser = firefox ? 'Firefox' : 'Chrome', suffix = firefox ? '-firefox' : '', here = path => fileURLToPath(new URL(path, import.meta.url)), only = process.argv.find(value => value.startsWith('--case='))?.slice(7).split(','), folder = await mkdtemp(join(tmpdir(), 'gl-limits-')), started = Date.now();
const packages = { released: here(`../dist/GalacticLibrary-1.3.0${suffix}.zip`), older: here(`../dist/GalacticLibrary-1.2.0${suffix}.zip`), next: process.env.GL_RUNTIME_PACKAGE ? resolve(process.env.GL_RUNTIME_PACKAGE) : join(folder, 'next.zip') };
if (!process.env.GL_RUNTIME_PACKAGE) await writeFile(packages.next, (await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome')).zip);
const accumulated = JSON.parse(await readFile(here('../tests/fixtures/upgrade/gl-1.2.0-accumulated.json'), 'utf8')).stored, used = structuredClone((await currentLibrary()).values);
const CODE = `const S=await import('./src/lib/storage.js'),{libraryStorageArea}=await import('./src/background/private-storage.js'),area=libraryStorageArea(chrome,indexedDB),KEY='galacticLibraryDatabase',AT='2026-10-01T00:00:00.000Z',uuid=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const facts=d=>JSON.stringify((sort=>sort({items:Object.values(d.providerItems).map(i=>[i.id,i.recordRef,i.title]).sort(),orders:d.readingOrders,reviews:d.reminderReviews,states:d.readingStates,aliases:d.titleAliases,history:Object.keys(d.providerHistory).sort(),accounts:Object.keys(d.providerProfiles).sort()}))(function sort(v){return Array.isArray(v)?v.map(sort):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,sort(v[k])])):v;}));
const digest=async text=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))].map(b=>b.toString(16).padStart(2,'0')).join('');
const reminders=async d=>(await import('./src/lib/reminders.js')).libraryReminders(d);`;
/** Fills the library up to its opening limit, through the released restore, so that it is an ordinary saved library. */
const fill = (count, titles, reviews) => `${CODE}const d=await S.getDatabase();const books=Object.values(d.providerItems).filter(i=>i.mediaType==='book').map(i=>i.recordRef);d.readingOrders=Object.fromEntries(Array.from({length:${count}},(_,n)=>[uuid(1000000+n),{title:'Order '+n,revisionRef:uuid(2000000+n),recordRefs:${titles}?Array.from({length:${titles}},(_,at)=>uuid(5000000+at)):books.slice(0,n%2),updatedAt:AT}]));
for(let n=Object.keys(d.reminderReviews).length;n<${reviews};n++)d.reminderReviews[uuid(3000000+n)+':activation']={action:'dismissed',basis:'synthetic',until:null,updatedAt:AT};
const text=JSON.stringify(S.createBackup(d)),{restoreToken}=await S.beginBackupRestore({totalBytes:new TextEncoder().encode(text).length});const step=1048576;for(let n=0;n*step<text.length;n++)await S.appendBackupRestoreChunk(restoreToken,n,text.slice(n*step,(n+1)*step));await S.commitBackupRestore(restoreToken);return true;`;
const CERTIFICATES = /indexedDB\.open\('([^']+)'/.exec(await readFile(here('../src/lib/validation-certificate.js'), 'utf8'))[1];
/** A mark for every setting. Version 1.3.0 adds its installation secret when it first runs. */
const settings = `${CODE}const all=await area.get(null),out={};for(const key of Object.keys(all))if(/ApiKey|Appearance|Preferences|Secret/.test(key))out[key]=await digest(JSON.stringify(all[key]));return out;`;
const pass = message => console.log(`PASS ${browser}: ${message}`);

async function run(name, { from = 'released', version = '1.3.0', count = 3, titles = 0, reviews = 0, over, message, refused, opens = false }) {
  if (only && !only.includes(name)) return; const lab = await extensionLab({ firefox, packages }), { evaluate, until, open, install } = lab;
  const loaded = () => until('library load', `const p=document.querySelector('#library-load-status');return p.hidden?'loaded':p.querySelector('span').getAttribute('aria-busy')==='false'?p.querySelector('span').textContent:''`, 60), again = async () => { await lab.reload(); await open('gl'); return loaded(); };
  const button = (selector, status, pattern) => evaluate(`document.querySelector('${selector}').click();return true;`).then(() => until(`${selector}: ${pattern}`, `const t=document.querySelector('${status}').textContent;return ${pattern}.test(t)&&t;`, 60));
  try {
    assert.equal(await install('gl', from), version); await loaded(); const seed = structuredClone(from === 'older' ? { ...accumulated, ...SETTINGS } : used); delete seed.galacticPurchaseSync; seed.galacticLibraryAllowedExternalClientIds = []; seed.galacticLibraryReminderNotifications = { enabled: false, lastNotifiedDay: '' };
    await evaluate(`${CODE}await area.set(${JSON.stringify(seed)});return true;`); assert.equal(await again(), 'loaded'); await evaluate(fill(count, titles, reviews)); assert.equal(await again(), 'loaded', 'the released version opens the library at its limit');
    // One more with the released save operation, and other changes that the released version still accepted.
    await evaluate(`${CODE}const d=await S.getDatabase();${over}return true;`);
    const before = await evaluate(`${CODE}return digest(facts((await area.get({[KEY]:null}))[KEY]));`), kept = await evaluate(settings);
    if (!opens) {
      // Everything that runs the complete check fails at once: matching decisions, scans, export.
      for (const work of [`const games=Object.values((await S.getDatabase()).providerItems).filter(i=>i.mediaType==='game');await S.saveManualMatchDecision({itemIds:[games[0].id,games[1].id]},'different');`, 'await S.exportBackupBlob();']) assert.match(await evaluate(`${CODE}try{${work}return 'worked';}catch(error){return error.message;}`), message);
      // It still opens while the saved proof of its last complete check applies. An update to 1.3.0 ends that, and so does losing the proof.
      if (from === 'older') assert.equal(await install('gl', 'released'), '1.3.0'); else await evaluate(`await new Promise((done,fail)=>{const request=indexedDB.deleteDatabase('${CERTIFICATES}');request.onsuccess=done;request.onerror=()=>fail(request.error);request.onblocked=()=>{};});return true;`);
      assert.match(from === 'older' ? await loaded() : await again(), message); pass(`${name}: ${version} saved the library, then refuses scans, matching decisions and export; ${from === 'older' ? 'after the update to 1.3.0' : 'without the proof of the last check'} it no longer opens`);
    }
    // The update.
    assert.equal(await install('gl', 'next'), JSON.parse(await readFile(here('../manifest.json'), 'utf8')).version); assert.equal(await loaded(), 'loaded');
    assert.equal(await evaluate(`${CODE}return digest(facts(await S.getDatabase()));`), before, 'nothing entered by the person changed'); assert.ok(Object.keys(kept).length > 1); assert.deepEqual({ ...await evaluate(settings), ...kept }, await evaluate(settings), 'settings are unchanged');
    assert.ok(await evaluate(`return document.querySelectorAll('#library-items > li').length;`) > 0); pass(`${name}: the update opens it with everything in it, without restoring or scanning`);
    // Changes of every kind the limit concerns, then a restart.
    const changed = await evaluate(`${CODE}const d=await S.getDatabase(),book=Object.values(d.providerItems).find(i=>i.mediaType==='book'),[ref,order]=Object.entries(d.readingOrders)[1],last=Object.entries(d.readingOrders).at(-1);await S.saveReadingOrder(ref,'Renamed after the update',order.recordRefs,order.revisionRef);await S.removeReadingOrder(last[0],last[1].revisionRef);await S.saveReadingOrder(null,'Added after the update',[book.recordRef]);await S.saveReadingState(book.recordRef,{status:'reading',progress:30,access:'unknown',downloaded:false},d.readingStates[book.recordRef]?.revisionRef??null);await S.saveTitleAliases(book.recordRef,['Alias after the update']);const next=(await reminders(await S.getDatabase()))[0];if(next)await S.saveReminderReview(next.reminderRef,'dismissed',next.basis);return digest(facts(await S.getDatabase()));`);
    assert.equal(await again(), 'loaded'); assert.equal(await evaluate(`${CODE}return digest(facts(await S.getDatabase()));`), changed); assert.deepEqual(await evaluate(`${CODE}return Object.values((await S.getDatabase()).readingOrders).map(o=>o.title).filter(t=>/after the update/.test(t)).sort();`), ['Added after the update', 'Renamed after the update']); pass(`${name}: changes are saved and survive a restart`);
    // Export with the button, clear, restore the file.
    await evaluate(`window.__files=[];const create=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{window.__files.push(blob);return create(blob);};HTMLAnchorElement.prototype.click=function(){};window.confirm=()=>true;return true;`);
    await evaluate(`document.querySelector('#export').click();return true;`); await until('backup', 'return window.__files.length===1;', 60);
    await evaluate(`document.querySelector('#settings-workspace').hidden=false;document.querySelector('#older-version-tools').open=true;return true;`);
    if (refused) { assert.match(await button('#export-legacy', '#older-version-status', /at most|handed to your browser/), refused); pass(`${name}: a backup for older versions is refused with the reason`); } else assert.match(await button('#export-legacy', '#older-version-status', /at most|handed to your browser/), /handed to your browser/);
    await evaluate(`${CODE}window.__text=await window.__files[0].text();await S.clearDatabase();const text=window.__text,step=1048576,{restoreToken}=await S.beginBackupRestore({totalBytes:new TextEncoder().encode(text).length});for(let n=0;n*step<text.length;n++)await S.appendBackupRestoreChunk(restoreToken,n,text.slice(n*step,(n+1)*step));await S.commitBackupRestore(restoreToken);return true;`);
    assert.equal(await again(), 'loaded'); assert.equal(await evaluate(`${CODE}return digest(facts(await S.getDatabase()));`), changed); pass(`${name}: its backup restores the same library`);
    if (!refused) {
      // The way back is prepared first, with the backup that was just restored.
      await evaluate(`${CODE}const text=await (await S.exportBackupBlob()).text(),{restoreToken}=await S.beginBackupRestore({totalBytes:new TextEncoder().encode(text).length});for(let n=0,step=1048576;n*step<text.length;n++)await S.appendBackupRestoreChunk(restoreToken,n,text.slice(n*step,(n+1)*step));const {digest:reviewed}=await S.checkDowngradeBackup(restoreToken,'1.3.0');await S.prepareLibraryForDowngrade(restoreToken,{confirmed:true,expectedDigest:reviewed,version:'1.3.0'});return true;`);
      assert.equal(await install('gl', 'released'), '1.3.0'); assert.equal(await loaded(), 'loaded'); assert.equal(await evaluate(`${CODE}return digest(facts(await S.getDatabase()));`), changed); pass(`${name}: 1.3.0 still opens a library within its limits after this version used it`); }
  } catch (error) { process.exitCode = 1; console.error(`FAIL ${browser}: ${name}: ${error.stack}`.slice(0, 2500)); } finally { await lab.dispose(); }
}

const addOrder = `await S.saveReadingOrder(null,'One too many',[]);`, book = `const book=Object.values(d.providerItems).find(i=>i.mediaType==='book').recordRef;`;
try {
  await Promise.all([
    run('orders', { count: 1000, over: addOrder, message: /Too many reading orders/, refused: /at most 1,000 reading orders\. Yours has 1,001/ }),
    run('entries', { count: 200, titles: 500, over: `${book}await S.saveReadingOrder(null,'One too many',[book]);`, message: /contain too many entries/, refused: /at most 100,000 titles in all reading orders together/ }),
    run('reviews', { reviews: 100000, over: `const next=(await reminders(d))[0];await S.saveReminderReview(next.reminderRef,'dismissed',next.basis);`, message: /Too many reminder reviews/, refused: /at most 100,000 dismissed or snoozed reminders/ }),
  ]);
  await Promise.all([
    run('older', { from: 'older', version: '1.2.0', count: 1000, over: addOrder, message: /Too many reading orders/, refused: /at most 1,000 reading orders/ }),
    run('full', { count: 900, over: addOrder, opens: true }),
  ]);
} finally { await rm(folder, { recursive: true, force: true }); }
console.log(`${browser}: finished in ${Math.round((Date.now() - started) / 1000)} s`);
