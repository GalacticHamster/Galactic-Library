#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Purchase sharing of one companion while Galactic Library moves to the new storage, restores a backup, goes
// back to a released version and is updated again. The companion stays installed throughout; a purchase saved
// there in every phase must arrive exactly once. Released packages, disposable profile, synthetic data only.
//   node scripts/check-phase3b-sharing-browser.mjs [--companion=fanatical|humble|humble,fanatical] [--older=1.3.0] [--firefox]
//   --restores=20 only repeats a restore with purchases before and after it, and counts the failures. With
//   GL_RUNTIME_PACKAGE this also measures a released version.
// GL_RUNTIME_PACKAGE, HB_RUNTIME_PACKAGE and FAN_RUNTIME_PACKAGE test other archives. The released companions are used unchanged.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRelease } from './release.mjs';
import { extensionLab } from '../tests/helpers/extension-lab.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), suffix = firefox ? '-firefox' : '', providers = option('companion', 'fanatical').split(','), label = providers.join(' and '), older = option('older', '1.3.0'), started = Date.now();
const local = path => fileURLToPath(new URL(`${path}`, import.meta.url)), folder = await mkdtemp(join(tmpdir(), 'gl-sharing-')), next = process.env.GL_RUNTIME_PACKAGE ?? join(folder, 'next.zip');
if (!process.env.GL_RUNTIME_PACKAGE) await writeFile(next, (await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome')).zip);
const lab = await extensionLab({ firefox, packages: { first: local(`../dist/GalacticLibrary-1.3.0${suffix}.zip`), older: local(`../dist/GalacticLibrary-${older}${suffix}.zip`), next, humble: process.env.HB_RUNTIME_PACKAGE ?? local(`../../HB/dist/Humble-Comic-Library-1.3.0${suffix}.zip`), fanatical: process.env.FAN_RUNTIME_PACKAGE ?? local(`../../Fanatical/dist/FanaticalLibrary-1.2.0${suffix}.zip`) } }), { evaluate, until, open, install } = lab;
const HELP = `const call=async(operation,...args)=>{const r=await chrome.runtime.sendMessage({type:'GL_LIBRARY_STORAGE',operation,args});if(!r?.ok)throw Error(r?.error?.code+': '+r?.error?.message);return r.value;};const send=async text=>{const {token,maxChunkBytes:size}=await call('beginRestore',{totalBytes:text.length});for(let at=0,i=0;at<text.length;at+=size,i++)await call('appendRestore',token,i,text.slice(at,at+size));return token;};const S=await import('./src/lib/storage.js');const backup=async()=>JSON.stringify(S.createBackup(await S.getDatabase()));`;
const bought = [];
/** A purchase saved in every companion, as its import saves it. */
async function buy(title) {
  const n = bought.length; bought.push(title);
  for (const provider of providers) {
    const fan = provider === 'fanatical', item = fan ? { source: 'fanatical', sourceItemId: `product_${n}`, title, mediaType: 'book', bundle: { sourceItemId: `bundle_${n}`, title: `Synthetic bundle ${n}` } } : { title, kind: 'book', source: 'humble', purchaseKey: `order-${n}`, providerItemId: `order-${n}:product:x`, sourceBundle: `Synthetic bundle ${n}`, entitlement: 'direct-download' };
    await open(provider); await evaluate(`const key='${fan ? 'fanaticalLibraryItems' : 'libraryItems'}',saved=await chrome.storage.local.get({[key]:[]});await chrome.storage.local.set({[key]:[...saved[key],${JSON.stringify(item)}]});return true;`);
  }
}
async function arrived(label, seconds = 90) {
  await open('gl', 'options.html'); const states = {};
  for (const provider of providers) {
    await until(`${label}: ${provider} purchases`, `const S=await import('./src/lib/storage.js');const titles=Object.values((await S.getDatabase()).providerItems).filter(i=>i.provider==='${provider}').map(i=>i.title);return ${JSON.stringify(bought)}.every(title=>titles.includes(title));`, seconds);
    const { state, titles, history } = await until(`${label}: ${provider} settled`, `const s=(await chrome.runtime.sendMessage({type:'GH_PURCHASE_ACTION',action:'syncState',provider:'${provider}'})).state;if(s?.status!=='synced'||s.pending)return null;const S=await import('./src/lib/storage.js'),d=await S.getDatabase();return {state:{id:s.id,localId:s.localId},titles:Object.values(d.providerItems).filter(i=>i.provider==='${provider}').map(i=>i.title).sort(),history:Object.keys(d.providerHistory).length};`, 90);
    assert.deepEqual(titles, [...bought].sort(), `${label}: every purchase once`); assert.equal(history, 0); states[provider] = state;
  }
  // The companions ask which titles are owned: through the library that is current now.
  const reply = await evaluate(`return chrome.runtime.sendMessage({type:'MATCH_ITEMS',apiVersion:2,items:[{title:${JSON.stringify(bought[0])},mediaType:'book'},{title:'Never bought',mediaType:'book'}]});`); assert.deepEqual(reply.results.map(result => result.owned), [true, false], `${label}: matching`);
  console.log(`PASS ${firefox ? 'Firefox' : 'Chrome'} ${providers.join(' and ')}: ${label}, ${bought.length} purchases each`); return states;
}
/** What each extension saved about the connection, to tell a known defect from a new one. */
async function states() { for (const role of ['gl', ...providers]) { await open(role); console.log(role, await evaluate(`const all=await chrome.storage.local.get(null);const {libraryStorageArea}=await import('./src/background/private-storage.js').catch(()=>({}));const own=libraryStorageArea?await libraryStorageArea(chrome,indexedDB).get(null):all;return JSON.stringify({at:new Date().toISOString(),sync:own.galacticPurchaseSync??all.galacticPurchaseSync,sharing:own.galacticPurchaseSharing??all.galacticPurchaseSharing}).slice(0,1800);`)); } }
try {
  await install('gl', 'first', 'options.html'); for (const provider of providers) await install(provider, provider);
  // Disposable profiles have identities of their own, so each extension is told the other one's, as in Advanced settings.
  for (const provider of providers) {
    await open('gl', 'options.html'); await evaluate(`const S=await import('./src/lib/storage.js');await S.addAllowedExternalClientId(${JSON.stringify(lab.extensions[provider].id)});return true;`);
    await open(provider); await evaluate(`await chrome.runtime.sendMessage({type:'${provider === 'fanatical' ? 'FANATICAL_STORE' : 'HCL_STORE'}',operation:'patch',args:[{galacticLibraryExtensionId:${JSON.stringify(lab.extensions.gl.id)}}]});return true;`);
  }
  await buy('Bought with 1.3.0'); const first = await arrived('released version');
  const restores = Number(option('restores', '0')); if (restores) {
    await install('gl', 'next', 'options.html'); await until('library', `return document.querySelector('#library-load-status').hidden`, 60); let missing = 0, done = 0;
    for (let n = 0; n < restores; n++) {
      done++;
      await open('gl', 'options.html'); const text = await evaluate(`${HELP}return await backup();`); await buy(`Round ${n}, after the backup`); await arrived(`round ${n}, before`); await open('gl', 'options.html');
      await evaluate(`${HELP}const text=${JSON.stringify(text)},{restoreToken}=await S.beginBackupRestore({totalBytes:new TextEncoder().encode(text).length});for(let at=0,i=0;at<text.length;at+=1e6,i++)await S.appendBackupRestoreChunk(restoreToken,i,text.slice(at,at+1e6));await S.commitBackupRestore(restoreToken,{confirmed:true,expectedDigest:(await S.getLibraryRevisionDigest()).digest});return true;`); await buy(`Round ${n}, after the restore`);
      try { await arrived(`round ${n}, after`, 30); } catch (error) {
        missing++; console.log(`MISSING in round ${n}: ${error.message.slice(0, 90)}`);
        await states();
        // Whether it recovers by itself, and how long that takes.
        const since = Date.now(); console.log(await arrived(`round ${n}, later`, 150).then(() => `recovered after another ${Math.round((Date.now() - since) / 1000)} s`, () => 'did not recover in 150 s')); break;
      }
    }
    console.log(`${missing} of ${done} restores lost the connection.`); if (missing) process.exitCode = 1; throw Object.assign(Error('repeated'), { finished: true });
  }
  await buy('Bought before the move'); await install('gl', 'next', 'options.html'); await until('move', `${HELP}return (await call('state')).status==='active';`, 60); let state = await arrived('waiting purchase after the move'); assert.deepEqual(state, first, 'the same connection and account');
  await buy('Bought with the new storage'); await arrived('new storage');
  // A backup is restored; a later purchase that the backup does not hold comes from the companion again.
  await open('gl', 'options.html'); const text = await evaluate(`${HELP}return await backup();`); await buy('Bought after the backup'); await arrived('before the restore');
  await open('gl', 'options.html'); await evaluate(`${HELP}await call('restore',await send(${JSON.stringify(text)}),{confirmed:true,expected:await call('currentToken')});return true;`); await buy('Bought after the restore'); await arrived('after a restore');
  // Back to a released version and forward again.
  await open('gl', 'options.html'); await evaluate(`${HELP}const done=await call('prepareForOlderVersion',await send(await backup()),{confirmed:true,version:'${older}'});for(let n=0;n<20&&(await call('state')).status!=='prepared';n++)await call('finishPreparation');return done;`); await buy('Bought while prepared');
  assert.equal(await install('gl', 'older', 'options.html'), older); await arrived(`back in ${older}`); await buy(`Bought with ${older} again`); await arrived(`used in ${older}`);
  await install('gl', 'next', 'options.html'); await until('second move', `${HELP}const s=await call('state');if(s.status==='old')await call('migrate').catch(()=>{});return (await call('state')).status==='active';`, 60); await buy('Bought after the second update'); await arrived('updated again');
  console.log(`All passed in ${Math.round((Date.now() - started) / 1000)} s.`);
} catch (error) { if (!error.finished) { console.error(`FAIL ${firefox ? 'Firefox' : 'Chrome'} ${label}\n${error.stack.slice(0, 1500)}`); process.exitCode = 1; await states().catch(() => {}); } } finally { await lab.dispose(); }
