#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Purchase sharing of one companion while Galactic Library moves to the new storage, restores a backup, goes
// back to a released version and is updated again. The companion stays installed throughout; a purchase saved
// there in every phase must arrive exactly once. Released packages, disposable profile, synthetic data only.
//   node scripts/check-phase3b-sharing-browser.mjs --development=<package> [--companion=fanatical|humble] [--older=1.3.0] [--dist=../dist] [--firefox]
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { extensionLab } from '../tests/helpers/extension-lab.mjs';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), suffix = firefox ? '-firefox' : '', provider = option('companion', 'fanatical'), older = option('older', '1.3.0'), started = Date.now();
const local = path => fileURLToPath(new URL(`${path}`, import.meta.url)), dist = option('dist', '../dist'), fan = provider === 'fanatical';
const lab = await extensionLab({ firefox, packages: { first: local(`${dist}/GalacticLibrary-1.3.0${suffix}.zip`), older: option('older-package', local(`${dist}/GalacticLibrary-${older}${suffix}.zip`)), next: option('development'), companion: option('companion-package') } }), { evaluate, until, open, install } = lab;
const HELP = `const call=async(operation,...args)=>{const r=await chrome.runtime.sendMessage({type:'GL_DEVELOPMENT_STORAGE',operation,args});if(!r?.ok)throw Error(r?.error?.code+': '+r?.error?.message);return r.value;};const send=async text=>{const {token,maxChunkBytes:size}=await call('beginRestore',{totalBytes:text.length});for(let at=0,i=0;at<text.length;at+=size,i++)await call('appendRestore',token,i,text.slice(at,at+size));return token;};const S=await import('./src/lib/storage.js');const backup=async()=>JSON.stringify(S.createBackup(await S.getDatabase()));`;
const bought = [];
/** A purchase saved in the companion, as its import saves it. */
async function buy(title) {
  const n = bought.length; bought.push(title); const item = fan ? { source: 'fanatical', sourceItemId: `product_${n}`, title, mediaType: 'book', bundle: { sourceItemId: `bundle_${n}`, title: `Synthetic bundle ${n}` } } : { title, kind: 'book', source: 'humble', purchaseKey: `order-${n}`, providerItemId: `order-${n}:product:x`, sourceBundle: `Synthetic bundle ${n}`, entitlement: 'direct-download' };
  await open('companion'); await evaluate(`const key='${fan ? 'fanaticalLibraryItems' : 'libraryItems'}',saved=await chrome.storage.local.get({[key]:[]});await chrome.storage.local.set({[key]:[...saved[key],${JSON.stringify(item)}]});return true;`);
}
async function arrived(label) {
  await open('gl', 'options.html');
  await until(`${label}: purchases`, `const S=await import('./src/lib/storage.js');const titles=Object.values((await S.getDatabase()).providerItems).filter(i=>i.provider==='${provider}').map(i=>i.title);return ${JSON.stringify(bought)}.every(title=>titles.includes(title));`, 90);
  const { state, titles, history } = await until(`${label}: settled`, `const s=(await chrome.runtime.sendMessage({type:'GH_PURCHASE_ACTION',action:'syncState',provider:'${provider}'})).state;if(s?.status!=='synced'||s.pending)return null;const S=await import('./src/lib/storage.js'),d=await S.getDatabase();return {state:{id:s.id,localId:s.localId},titles:Object.values(d.providerItems).filter(i=>i.provider==='${provider}').map(i=>i.title).sort(),history:Object.keys(d.providerHistory).length};`, 90);
  assert.deepEqual(titles, [...bought].sort(), `${label}: every purchase once`); assert.equal(history, 0); console.log(`PASS ${firefox ? 'Firefox' : 'Chrome'} ${provider}: ${label}, ${titles.length} purchases`); return state;
}
try {
  await install('gl', 'first', 'options.html'); await install('companion', 'companion');
  // Disposable profiles have identities of their own, so each extension is told the other one's, as in Advanced settings.
  await open('gl', 'options.html'); await evaluate(`const S=await import('./src/lib/storage.js');await S.addAllowedExternalClientId(${JSON.stringify(lab.extensions.companion.id)});return true;`);
  await open('companion'); await evaluate(`await chrome.runtime.sendMessage({type:'${fan ? 'FANATICAL_STORE' : 'HCL_STORE'}',operation:'patch',args:[{galacticLibraryExtensionId:${JSON.stringify(lab.extensions.gl.id)}}]});return true;`);
  await buy('Bought with 1.3.0'); const first = await arrived('released version');
  await buy('Bought before the move'); await install('gl', 'next', 'library-storage.html'); await until('move', `${HELP}return (await call('state')).status==='active';`, 60); let state = await arrived('waiting purchase after the move'); assert.deepEqual(state, first, 'the same connection and account');
  await buy('Bought with the new storage'); await arrived('new storage');
  // A backup is restored; a later purchase that the backup does not hold comes from the companion again.
  await open('gl', 'library-storage.html'); const text = await evaluate(`${HELP}return await backup();`); await buy('Bought after the backup'); await arrived('before the restore');
  await open('gl', 'library-storage.html'); await evaluate(`${HELP}await call('restore',await send(${JSON.stringify(text)}),{confirmed:true,expected:await call('currentToken')});return true;`); await buy('Bought after the restore'); await arrived('after a restore');
  // Back to a released version and forward again.
  await open('gl', 'library-storage.html'); await evaluate(`${HELP}const done=await call('prepareForOlderVersion',await send(await backup()),{confirmed:true,version:'${older}'});for(let n=0;n<20&&(await call('state')).status!=='prepared';n++)await call('finishPreparation');return done;`); await buy('Bought while prepared');
  assert.equal(await install('gl', 'older', 'options.html'), older); await arrived(`back in ${older}`); await buy(`Bought with ${older} again`); await arrived(`used in ${older}`);
  await install('gl', 'next', 'library-storage.html'); await until('second move', `${HELP}const s=await call('state');if(s.status==='old')await call('migrate').catch(()=>{});return (await call('state')).status==='active';`, 60); await buy('Bought after the second update'); await arrived('updated again');
  console.log(`All passed in ${Math.round((Date.now() - started) / 1000)} s.`);
} catch (error) { console.error(`FAIL ${firefox ? 'Firefox' : 'Chrome'} ${provider}\n${error.stack.slice(0, 1500)}`); process.exitCode = 1; } finally { await lab.dispose(); }
