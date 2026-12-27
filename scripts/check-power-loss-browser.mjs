#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// A power failure with the files of the installed Chrome. Chrome confirms saved values before they are on the disk.
// This check kills the browser during and right after each step that deletes a library database, removes everything
// that Chrome had not synchronized (the log of its extension storage), and opens the library again. The deletion
// itself is assumed to have reached the disk, which is the worst case. Firefox writes its private storage with the
// strict durability of its database; the same failures are covered there by the "power" groups of
// tests/library-lifecycle.mjs. Disposable profiles and synthetic data only.
//   node scripts/check-power-loss-browser.mjs [--only=move,restore,clear,prepare,account]
//   --without-flush removes the protection from the tested copy. Then the check must fail.
//   --unproven tests a Chrome whose storage no longer works as expected, and which is not listed as proven: nothing is
//     synchronized at all. Then no library may be lost and a finished Clear must stay, because replaced data waits.
// The browser that is tested counts as proven here. When the check has passed, add its version to PROVEN_CHROME.
import assert from 'node:assert/strict';
import { readdir, stat, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { currentLibrary } from '../tests/downgrade-fixture.mjs';
import { extensionBrowser } from '../tests/helpers/extension-browser.mjs';
import { createRelease } from './release.mjs';

const only = process.argv.find(value => value.startsWith('--only='))?.slice(7).split(','), started = Date.now(), quote = JSON.stringify;
const files = new Map((await createRelease(undefined, undefined, 'chrome')).files), stored = structuredClone((await currentLibrary()).values); delete stored.galacticPurchaseSync;
const unproven = process.argv.includes('--unproven');
files.set('src/background/storage-flush.js', Buffer.from(files.get('src/background/storage-flush.js').toString('utf8').replace("if (typeof area?.flush === 'function') return true;", 'return true;')));
if (unproven || process.argv.includes('--without-flush')) files.set('src/background/storage-flush.js', Buffer.from(`export const FLUSH_KEY='galacticLibraryFlush',SETTLE_MS=120000,flushIsProven=()=>${!unproven};` + "export async function flushStorage(area){if(globalThis.document){const f=' '.repeat(4.4*2**20);await area.set({x:'1'+f});await area.set({x:'2'+f});await area.set({x:0});}}"));
files.set('test-power.html', Buffer.from('<!doctype html><meta charset="utf-8"><script type="module" src="test-power.js"></script>'));
files.set('test-power.js', Buffer.from(`import * as S from './src/lib/storage.js';import {createLibraryLifecycle} from './src/background/library-lifecycle.js';import {unpackLibrary} from './src/lib/library-copy.js';import {flushStorage} from './src/background/storage-flush.js';
const area=chrome.storage.local,KEY='galacticLibraryDatabase',life=()=>createLibraryLifecycle({area,indexedDB,writer:{},locks:null}),value=async()=>(await area.get(KEY))[KEY];
const databases=async()=>(await indexedDB.databases()).map(d=>d.name).filter(n=>/^galactic-library-[0-9a-f]{8}-/.test(n));
const wait=async(label,test,ms=30000)=>{for(const end=performance.now()+ms;performance.now()<end;await new Promise(d=>setTimeout(d,50)))if(await test())return true;throw Error('Timed out: '+label+' '+JSON.stringify(await value())?.slice(0,200));};
const send=async text=>{const {restoreToken}=await S.beginBackupRestore({totalBytes:new Blob([text]).size});for(let at=0,n=0;at<text.length;at+=1e6,n++)await S.appendBackupRestoreChunk(restoreToken,n,text.slice(at,at+1e6));return restoreToken;};
const backup=async()=>{const one=life();try{return JSON.stringify((await one.exportCurrent()).backup);}finally{await one.close();}};
const read=async()=>{const now=await value(),kind=now===undefined||now===null?'none':now.schemaVersion===15?'database':'old';let library=null;if(kind==='database'){const one=life();try{const {library:found,damaged}=await(await one.openLibrary()).readLibrary();if(damaged.length)throw Error('damaged records');library=found;}finally{await one.close();}}else if(kind==='old')library=now;
  const copy=(await area.get('galacticLibraryPreviousLibrary')).galacticLibraryPreviousLibrary,text=JSON.stringify(library);return{kind,titles:Object.keys(library?.providerItems??{}).length,alias:/Changed after the move/.test(text),account:text.includes(globalThis.removed??'\\u0000'),copied:copy?JSON.stringify(await unpackLibrary(copy)).includes(globalThis.removed??'\\u0000'):null,databases:(await databases()).length};};
// The library of a released version, certainly on the disk, before this version starts for the first time.
const place=async values=>{await area.clear();await area.set(values);for(const name of await databases())await new Promise((y,n)=>{const r=indexedDB.deleteDatabase(name);r.onsuccess=y;r.onerror=n;});await flushStorage(area);return true;};
Object.assign(globalThis,{S,sync:()=>flushStorage(area),place,area,value,databases,wait,send,backup,read,moved:()=>wait('moved',async()=>(await value())?.schemaVersion===15&&!(await area.get('galacticLibraryMigration')).galacticLibraryMigration),ready:true});`));

const change = `const d=await S.getDatabase();await S.saveTitleAliases(Object.values(d.providerItems)[0].recordRef,['Changed after the move']);`;
/** `run` performs the step. `gone`: the moment at which a database was deleted. `after`: what a person was told. */
const steps = {
  move: { starts: true, before: found => found.titles > 0, after: found => found.kind === 'database' && found.titles > 0 },
  restore: { prepare: change + `globalThis.file=await backup();const other=JSON.parse(file);other.database.titleAliases={};globalThis.file=JSON.stringify(other);`, run: `const token=await send(file);await S.commitBackupRestore(token,{confirmed:true,expectedDigest:(await S.getLibraryRevisionDigest()).digest});`, before: found => found.titles > 0 && found.alias, after: found => found.titles > 0 && !found.alias },
  clear: { prepare: change, run: `await S.clearDatabase();`, before: found => found.titles > 0 && found.alias, after: found => found.titles === 0 && !found.alias && found.copied === null },
  prepare: { prepare: change + `globalThis.file=await backup();`, run: `const token=await send(file),{digest}=await S.checkDowngradeBackup(token,'1.3.1');await S.prepareLibraryForDowngrade(token,{confirmed:true,expectedDigest:digest,version:'1.3.1'});`, before: found => found.titles > 0 && found.alias, after: found => found.kind === 'old' && found.alias && found.databases === 0 },
  account: { prepare: change + `globalThis.removed=${quote(Object.values(stored.galacticLibraryDatabase.providerProfiles).find(profile => Object.values(stored.galacticLibraryDatabase.providerItems).some(item => item.profileId === profile.profileId)).profileId)};`, run: `const {dependencyStamp}=await S.previewProviderProfileRemoval(removed);await S.removeProviderProfile(removed,dependencyStamp,true);`, before: found => found.account, after: found => !found.account && !found.copied },
};
async function cut(browser) {
  const root = join(browser.profile, 'Default', 'Local Extension Settings'); let lost = 0;
  for (const id of await readdir(root)) for (const name of await readdir(join(root, id))) if (/^\d+\.log$/u.test(name)) { const path = join(root, id, name); lost += (await stat(path)).size; await truncate(path, 0); }
  return lost;
}
async function check(name, step, moment) {
  const browser = await extensionBrowser({ files }); try {
    let evaluate = await browser.open('test-power.html'); const start = async () => { await browser.start(); evaluate = await browser.open('test-power.html'); };
    await evaluate(`await moved();return place(${quote(stored)});`); await browser.stop({ kill: true });
    if (!step.starts) { await start(); await evaluate(`await moved();await wait('titles',async()=>(await read()).titles>0);${step.prepare ?? ''}${unproven ? 'await sync();' : ''}return true;`); } // Without the protection, only the tested step may be lost, not what is older.
    const removed = step.prepare?.includes('globalThis.removed') ? step.prepare.slice(step.prepare.indexOf('globalThis.removed')) : '';
    if (moment === 'control') { await evaluate(`await area.set({powerControl:'new'});return true;`); await browser.stop({ kill: true }); await cut(browser); await start(); return assert.equal(await evaluate(`return (await area.get('powerControl')).powerControl??null;`), null, 'the simulation removes what was not synchronized'); }
    if (step.starts) { if (moment === 'finished') { await start(); await evaluate('return moved();'); } else { await browser.start(); await new Promise(done => setTimeout(done, 250)); } }
    else if (moment === 'finished') await evaluate(step.run + 'return true;');
    else await evaluate(`const first=await databases();globalThis.work=(async()=>{${step.run}})().catch(()=>{});for(;;){const now=await databases();if(first.some(name=>!now.includes(name)))return true;if(await Promise.race([work.then(()=>true),new Promise(d=>setTimeout(d,2,false))]))return false;}`);
    await browser.stop({ kill: true }); const lost = await cut(browser); await start();
    // An unfinished step is finished by the next start; then the library is read as any page reads it.
    const found = await evaluate(`${removed}await wait('a library',async()=>{const now=await value();return now?.schemaVersion===15||now?.schemaVersion===14&&(await area.get('galacticLibraryReturnPrepared')).galacticLibraryReturnPrepared;});await new Promise(d=>setTimeout(d,400));return read();`);
    if (moment === 'finished' && (!unproven || name === 'clear')) assert(step.after(found), `${name}, finished: ${quote(found)}`); else assert(step.after(found) || step.before(found), `${name}, ${moment}: ${quote(found)}`); assert(unproven || found.databases <= 1, quote(found));
    console.log(`PASS Chrome: ${name}, power lost ${moment === 'finished' ? 'right after it finished' : step.starts ? 'during the work' : 'while a database is deleted'}: ${step.after(found) ? 'the new state' : 'the state before'} is complete (${lost} unsynchronized bytes removed)`);
  } finally { await browser.dispose(); }
}
const queue = [['control', steps.clear, 'control'], ...Object.entries(steps).filter(([name]) => (only ? only.includes(name) : !unproven || name !== 'account')).flatMap(([name, step]) => [[name, step, 'finished'], ...(name === 'account' || unproven && !['move', 'clear'].includes(name) ? [] : [[name, step, 'deleting']])])]; let failed = 0;
await Promise.all([0, 1, 2].map(async () => { for (let next; (next = queue.shift());) try { await check(...next); if (next[0] === 'control') console.log('PASS Chrome: a value that was only confirmed is lost, as after a real power failure'); } catch (error) { failed++; console.error(`FAIL Chrome: ${next[0]}, ${next[2]}: ${error.stack}`.slice(0, 500)); } }));
console.log(`Chrome${unproven ? ', not proven' : ''}: ${failed ? failed + ' failed' : 'all passed'} in ${Math.round((Date.now() - started) / 1000)} s`); process.exit(failed ? 1 : 0);
