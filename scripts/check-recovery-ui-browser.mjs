#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Independent review findings 2, 3 and 5 (UI): in a disposable browser profile with
// the packaged extension, a library whose saved scan details cannot be verified
// stays browsable and matchable, shows the plain-language notice, exports a
// committed-catalog backup and a recovery artifact without secrets, and is
// recovered through Restore backup's confirmed replacement. Synthetic data only.
//
// Usage: node scripts/check-recovery-ui-browser.mjs [--firefox] | --quota (Chrome: a real
// storage quota failure during the valid GL 1.1.0 historical repair, finding 5; the
// setup measures storage and verifies that the repair, not the setup, hit the quota)
// --existing-storage: the same in a browser without a database for the library, where everything stays in the
// released storage. The settlement of interrupted recoveries is tested there.
// GL_RUNTIME_PACKAGE runs an existing archive instead of the working tree.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openObservationBrowser } from './observation-browser-harness.mjs';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { providerCheckDigest } from '../src/lib/provider-scan-checks.js';
import { activeObservationEnvelope, OBSERVATION_REGISTRATION } from '../src/lib/observation-transactions.js';
import { createBackup } from '../src/lib/storage.js';

const firefox = process.argv.includes('--firefox'), quota = process.argv.includes('--quota'), browser = firefox ? 'Firefox' : 'Chrome';
if (quota && firefox) throw Error('The quota scenario uses Chrome storage quotas.');
const AT = '2026-10-01T00:00:00.000Z', uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const API_KEY = 'AIzaSyntheticBrowserCanary0123456789', SECRET = { version: 1, secretId: uuid(77), secretHex: 'ab'.repeat(32), createdAt: AT };
function library(titles) {
  const steam = newProviderProfile('steam', 'Main'), db = createEmptyDatabase();
  steam.state = { connected: true, lastSync: AT, fullSyncAt: AT, syncMode: 'full', recordCount: titles.length };
  db.providerProfiles[steam.profileId] = steam; db.providers.steam = { ...steam.state, activeProfileId: steam.profileId };
  titles.forEach((title, n) => { const item = normalizeProviderItem({ provider: 'steam', profileId: steam.profileId, providerItemId: String(100 + n), title, mediaType: 'game', ownership: 'owned' }, AT, { profileKeySpace: steam.keySpace }); db.providerItems[item.id] = item; });
  return validateDatabase(db);
}
// An interrupted save whose catalog matches neither side (recovery cannot decide),
// journaling rollback copies of the API key and installation secret.
const current = library(['Synthetic shown game']), before = structuredClone(current); Object.values(before.providerItems)[0].title = 'Synthetic earlier game';
const digest = await providerCheckDigest(validateDatabase(before));
const seeded = {
  galacticLibraryDatabase: current, galacticLibraryObservationHead: OBSERVATION_REGISTRATION, googleBooksApiKey: API_KEY, galacticLibraryInstallSecret: SECRET,
  galacticLibraryObservations: { format: 2, kind: 'saving', before: activeObservationEnvelope(digest, null, uuid(5), []), afterDigest: 'd'.repeat(64), afterEpoch: uuid(6), reset: true, completion: null, updates: {}, removals: ['googleBooksApiKey', 'galacticLibraryInstallSecret'],
    previous: { googleBooksApiKey: { present: true, value: API_KEY }, galacticLibraryInstallSecret: { present: true, value: SECRET } } },
};
const backup = JSON.stringify(createBackup(library(['Synthetic restored game A', 'Synthetic restored game B'])));
const canaries = [API_KEY, SECRET.secretHex, SECRET.secretId];
const pass = message => console.log(`PASS ${browser}: ${message}`);

// Fails removal of the recovery records at the browser's storage interface while a
// session flag is set. The extension's own code is unchanged and runs as shipped.
const failRecoveryRemoval = files => {
  const path = 'src/background/service-worker.js';
  files.set(path, Buffer.from(files.get(path).toString() + `
;{let failing=false;const flag='syntheticFailRecoveryRemoval',recovery=key=>String(key).startsWith('galacticLibraryRecovery');
chrome.storage.session.get(flag).then(value=>{failing=value[flag]===true;});
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='session'&&changes[flag])failing=changes[flag].newValue===true;});
${firefox
    ? "const remove=IDBObjectStore.prototype.delete;IDBObjectStore.prototype.delete=function(key){if(failing&&recovery(key))throw new DOMException('Synthetic disk failure.','UnknownError');return remove.call(this,key);};"
    : "const local=chrome.storage.local,remove=local.remove.bind(local);local.remove=keys=>failing&&[keys].flat().some(recovery)?Promise.reject(Error('Synthetic disk failure.')):remove(keys);"}}`));
};
const existing = process.argv.includes('--existing-storage');
const withoutDatabase = files => { const path = 'src/background/library-service.js', text = files.get(path).toString(), check = "typeof globalThis.indexedDB?.open !== 'function'"; assert(text.includes(check)); files.set(path, Buffer.from(text.replace(check, 'true'))); };
const session = await openObservationBrowser({ firefox, faults: quota, transformFiles: quota ? null : files => { failRecoveryRemoval(files); if (existing) withoutDatabase(files); } });
const { evaluate, rawEvaluate, restart } = session;
// The extension page loads after the target opens.
for (let n = 0; n < 200 && !(await rawEvaluate(`return typeof chrome!=='undefined'&&typeof chrome.runtime?.getURL==='function'&&document.readyState==='complete'`).catch(() => false)); n++) await new Promise(done => setTimeout(done, 100));
const wait = (condition, label, ms = 20000) => evaluate(`const until=Date.now()+${ms};for(;;){const v=await (async()=>{${condition}})();if(v)return v;if(Date.now()>until)throw Error(${JSON.stringify('Timed out: ' + label)});await new Promise(r=>setTimeout(r,100));}`);
const openOptions = async () => {
  await evaluate(`location.href=chrome.runtime.getURL('options.html');return true;`).catch(() => { });
  await new Promise(done => setTimeout(done, 500));
  await wait(`return document.readyState==='complete'&&document.querySelector('#library-load-status')?(document.querySelector('#library-load-status').hidden||/Could not load/.test(document.querySelector('#library-load-status').textContent)):false`, 'Options load');
  // Capture downloads instead of saving files.
  await evaluate(`window.__downloads=[];const create=URL.createObjectURL.bind(URL);URL.createObjectURL=blob=>{window.__downloads.push(blob);return create(blob);};HTMLAnchorElement.prototype.click=function(){};return true;`);
};
// Seed a library with almost no storage left. The library and the filler go in one
// write, so the worker can never see the library while there is room to repair it.
// The filler is then sized from what storage reports, not from an estimate: stored
// sizes include encoding overhead, and the worker may write small values meanwhile.
const HEADROOM = 256;
const fillStorage = stored => `
  const stored=${JSON.stringify(stored)},area=chrome.storage.local,quota=area.QUOTA_BYTES,key='syntheticQuotaFill';
  const free=async()=>quota-await area.getBytesInUse(null),isQuota=e=>/quota/i.test(e.message);
  let size=Math.floor(await free()-new TextEncoder().encode(JSON.stringify(stored)).length),margin=64;
  for(let seeded=false;!seeded;){
    try{await area.set({...stored,[key]:'x'.repeat(size-margin)});size-=margin;seeded=true;}
    catch(e){if(!isQuota(e)||margin>65536)throw Error('Setup could not seed the library: '+e.message);margin*=2;}
  }
  for(let n=0;n<20;n++){
    const left=await free();if(left<=${HEADROOM})break;
    // Leave a little less than allowed; if another write got in first, measure again.
    try{size+=left-${HEADROOM / 2};await area.set({[key]:'x'.repeat(size)});}catch(e){size-=left-${HEADROOM / 2};if(!isQuota(e))throw e;}
  }
  const saved=await area.get(['galacticLibraryDatabase',key]);
  if(saved.galacticLibraryDatabase?.schemaVersion!==stored.galacticLibraryDatabase.schemaVersion)throw Error('Setup failed: the repair ran before storage was full.');
  return {free:await free(),filler:saved[key].length};`;
try { scenario: {
  if (quota) {
    // Valid historical state from GL 1.1.0 needs a one-time repair on first read.
    const { stored } = JSON.parse(readFileSync(new URL('../tests/fixtures/upgrade/gl-1.1.0-accumulated.json', import.meta.url), 'utf8'));
    const full = await evaluate(fillStorage(stored));
    assert(full.free >= 0 && full.free <= HEADROOM, `setup left ${full.free} bytes free`);
    await restart(); await openOptions();
    // The boundary was reached for the intended reason: storage itself still
    // refuses a small write, and a change reports the repair's own quota error.
    const boundary = await evaluate(`const S2=await import('./src/lib/storage.js');const free=chrome.storage.local.QUOTA_BYTES-await chrome.storage.local.getBytesInUse(null);const probe=await chrome.storage.local.set({syntheticQuotaProbe:'x'.repeat(${HEADROOM + 1024})}).then(()=>'stored',e=>e.message);const save=await S2.saveTitleAliases(${JSON.stringify(Object.values(stored.galacticLibraryDatabase.providerItems)[0].recordRef)},['x']).then(()=>'saved',e=>e.message);return {free,probe,save};`);
    assert.match(boundary.probe, /quota/i, 'storage must really be full'); assert.match(boundary.save, /could not save a one-time update.*quota/is, 'the repair must fail on that quota');
    pass(`the one-time repair fails on a real storage quota error (${boundary.free} bytes free)`);
    const view = await evaluate(`return {loadError:document.querySelector('#library-load-status').hidden?null:document.querySelector('#library-load-status').textContent,notice:document.querySelector('#library-health-notice').textContent,shown:document.body.innerText.includes('Synthetic upgrade game 620'),schema:(await faultArea.get({galacticLibraryDatabase:null})).galacticLibraryDatabase.schemaVersion};`);
    assert.equal(view.loadError, null); assert.match(view.notice, /could not save a one-time update.*browser storage is full/s); assert.equal(view.shown, true); assert.equal(view.schema, 13, 'the saved library is unchanged');
    pass('a real quota failure during a historical repair keeps the library browsable with a plain notice');
    const match = await evaluate(`return chrome.runtime.sendMessage({type:'MATCH_ITEMS',apiVersion:2,items:[{title:'Synthetic upgrade game 730',mediaType:'game'}]});`);
    assert.equal(match.results[0].owned, true); pass('matching answers during the storage failure');
    await evaluate(`document.querySelector('#export').click();return true;`);
    const exported = JSON.parse(await wait(`return window.__downloads.length>=1&&await window.__downloads[0].text()`, 'backup export'));
    assert.equal(exported.scope, 'committed-catalog'); pass('Export backup works during the storage failure');
    await evaluate(`await chrome.storage.local.remove('syntheticQuotaFill');if(await chrome.storage.local.getBytesInUse('syntheticQuotaFill'))throw Error('Space was not freed');return true;`);
    await restart(); await openOptions();
    const recovered = await evaluate(`return {notice:document.querySelector('#library-health-notice').hidden,schema:(await faultArea.get({galacticLibraryDatabase:null})).galacticLibraryDatabase.schemaVersion};`);
    assert.deepEqual(recovered, { notice: true, schema: 15 }); pass('after space is freed the repair commits, the notice clears and the library moves');
    break scenario;
  }
  await evaluate(`await faultArea.set(${JSON.stringify(seeded)});return true;`);
  await restart(); await openOptions();
  // Browsing and the notice.
  const state = await evaluate(`return {loadError:document.querySelector('#library-load-status').hidden?null:document.querySelector('#library-load-status').textContent,notice:document.querySelector('#library-health-notice').hidden?null:document.querySelector('#library-health-notice').textContent,shown:document.body.innerText.includes('Synthetic shown game'),recovery:!document.querySelector('#export-recovery-data').hidden};`);
  assert.equal(state.loadError, null, 'no load error'); assert.match(state.notice ?? '', /shown as it was last fully saved.*To resume changes, use Restore backup/s); assert.equal(state.shown, true); assert.equal(state.recovery, true);
  pass('library stays browsable with the plain-language notice and the recovery export offered');
  // Matching from a Library page.
  const match = await evaluate(`return chrome.runtime.sendMessage({type:'MATCH_ITEMS',apiVersion:2,items:[{title:'Synthetic shown game',mediaType:'game'}]});`);
  assert.equal(match.results[0].owned, true); pass('storefront matching answers from the saved catalog');
  // Export backup: a restorable committed-catalog backup.
  await evaluate(`document.querySelector('#export').click();return true;`);
  const exported = await wait(`return window.__downloads.length>=1&&await window.__downloads[0].text()`, 'backup export');
  const parsed = JSON.parse(exported);
  assert.equal(parsed.scope, 'committed-catalog'); assert.equal(Object.values(parsed.database.providerItems)[0].title, 'Synthetic shown game');
  for (const canary of canaries) assert(!exported.includes(canary), 'backup leaks a secret');
  pass('Export backup produces a committed-catalog backup without secrets');
  // Export recovery data: labelled, not restorable, no secrets.
  await evaluate(`document.querySelector('#export-recovery-data').click();return true;`);
  const raw = await wait(`return window.__downloads.length>=2&&await window.__downloads[1].text()`, 'recovery export');
  const artifact = JSON.parse(raw);
  assert.equal(artifact.kind, 'recovery-artifact'); assert.equal(artifact.restorable, false); assert.equal(artifact.observations.kind, 'saving');
  for (const canary of canaries) assert(!raw.includes(canary), 'recovery data leaks a secret');
  assert.match(await evaluate(`return document.querySelector('#backup-status').textContent;`), /not a backup and cannot be restored/);
  pass('Export recovery data produces a labelled, non-restorable artifact without secrets');
  // Restore backup refuses the recovery artifact with a plain explanation.
  const choose = text => evaluate(`const input=document.querySelector('#import'),dt=new DataTransfer();dt.items.add(new File([${JSON.stringify(text)}],'chosen.json',{type:'application/json'}));input.files=dt.files;input.dispatchEvent(new Event('change'));return true;`);
  await choose(raw);
  await wait(`return /recovery data exported as it was stored, not a backup/.test(document.querySelector('#backup-status').textContent)`, 'artifact refusal');
  pass('Restore backup refuses recovery data and explains why');
  // Recovery replacement through the ordinary Restore backup control.
  await wait(`return !document.querySelector('#import').disabled`, 'restore ready');
  await choose(backup);
  const dialog = await wait(`const d=document.querySelector('dialog.confirmation-dialog');return d&&{title:d.querySelector('h3').textContent,buttons:[...d.querySelectorAll('button')].map(b=>b.textContent)}`, 'confirmation');
  assert.equal(dialog.title, 'Replace library to recover it?'); assert.deepEqual(dialog.buttons, ['Cancel', 'Export recovery data', 'Replace library']);
  await evaluate(`[...document.querySelectorAll('dialog.confirmation-dialog button')].find(b=>b.textContent==='Replace library').click();return true;`);
  await wait(`return /replaced from the backup/.test(document.querySelector('#backup-status').textContent)`, 'recovery completion', 30000);
  const after = await evaluate(`const s=await faultArea.get({galacticLibraryObservations:null,galacticLibraryObservationHead:null,galacticLibraryRecoveryReplacement:null,galacticLibraryRecoveryPending:null,galacticLibraryRecoveryCommit:null,googleBooksApiKey:null});return {pending:s.galacticLibraryRecoveryPending,commit:s.galacticLibraryRecoveryCommit,transaction:s.galacticLibraryRecoveryReplacement?.transactionId,obs:s.galacticLibraryObservations,head:s.galacticLibraryObservationHead,phase:s.galacticLibraryRecoveryReplacement?.phase,kept:s.galacticLibraryRecoveryReplacement?.observations?.kind,apiKey:s.googleBooksApiKey===${JSON.stringify(API_KEY)},notice:document.querySelector('#library-health-notice').hidden,shown:document.body.innerText.includes('Synthetic restored game A')};`);
  assert.equal(after.obs, null); assert.equal(after.head, null); assert.equal(after.phase, 'complete'); assert.match(after.transaction, /^[0-9a-f-]{36}$/u); assert.deepEqual([after.pending, after.commit], [null, null], 'the transaction is settled'); assert.equal(after.kept, 'saving'); assert.equal(after.apiKey, true, 'local API key is not replaced');
  assert.equal(after.notice, true); assert.equal(after.shown, true);
  pass('confirmed recovery replaces the library, sets the unverified data aside and clears the notice');
  // After a worker restart the recovered library is healthy and writable.
  await restart(); await openOptions();
  const healthy = await evaluate(`const S2=await import('./src/lib/storage.js');const ref=Object.values((await S2.getDatabase()).providerItems)[0].recordRef;await S2.saveTitleAliases(ref,['Synthetic browser alias']);return {notice:document.querySelector('#library-health-notice').hidden,recovery:document.querySelector('#export-recovery-data').hidden};`);
  assert.deepEqual(healthy, { notice: true, recovery: true }); pass('after a restart the library is healthy and accepts changes');
  // A recovery interrupted on either side of its commit point, with a backup equal
  // to the library, settles from its marker; the completed quarantine survives.
  const settle = committed => evaluate(`const D=await import('./src/lib/provider-scan-checks.js');const s=await faultArea.get({galacticLibraryDatabase:null,galacticLibraryRecoveryReplacement:null});const digest=await D.providerCheckDigest(s.galacticLibraryDatabase);const obs={format:2,kind:'active',epoch:'${uuid(8)}',baseDigest:'${'c'.repeat(64)}',packet:null,completions:[]},head={format:2,registered:true},transactionId='${uuid(9)}';await faultArea.set({galacticLibraryObservations:obs,galacticLibraryObservationHead:head,galacticLibraryRecoveryPending:{format:2,transactionId,phase:'pending',previousDatabaseDigest:digest,targetDigest:digest,observations:obs,observationHead:head,providerChecks:null},...(${committed}?{galacticLibraryRecoveryCommit:{transactionId}}:{})});return s.galacticLibraryRecoveryReplacement.transactionId;`);
  const settled = () => evaluate(`const s=await faultArea.get({galacticLibraryObservations:null,galacticLibraryRecoveryReplacement:null,galacticLibraryRecoveryPending:null,galacticLibraryRecoveryCommit:null});return {epoch:s.galacticLibraryObservations?.epoch??null,pending:s.galacticLibraryRecoveryPending,commit:s.galacticLibraryRecoveryCommit,transaction:s.galacticLibraryRecoveryReplacement.transactionId,notice:document.querySelector('#library-health-notice').hidden};`);
  const earlier = existing ? await settle(false) : null; if (existing) { await restart(); await openOptions();
  assert.deepEqual(await settled(), { epoch: uuid(8), pending: null, commit: null, transaction: earlier, notice: false }); pass('an uncommitted recovery is undone after a restart; active data and the earlier quarantine are kept');
  await settle(true); await restart(); await openOptions();
  assert.deepEqual(await settled(), { epoch: null, pending: null, commit: null, transaction: uuid(9), notice: true }); pass('a committed recovery is completed after a restart');
  }
  // Clear library removes every recovery record and the secrets they hold, and
  // keeps appearance, panel state and automatic-sharing preferences.
  const kept = { galacticHamsterAppearance: { mode: 'light' }, galacticPurchaseSharing: { version: 1, humble: false, fanatical: true }, syntheticPanelState: { collapsed: true } };
  const held = { format: 2, transactionId: uuid(9), phase: 'complete', observations: seeded.galacticLibraryObservations };
  await evaluate(`await faultArea.set(${JSON.stringify({ ...kept, galacticLibraryRecoveryReplacement: held, galacticLibraryRecoveryPending: { ...held, transactionId: uuid(10), phase: 'pending' }, galacticLibraryRecoveryCommit: { transactionId: uuid(10) } })});return true;`);
  assert(canaries.every(canary => JSON.stringify(held).includes(canary)), 'precondition: the quarantine holds the secrets');
  // The library is removed, but the browser then refuses to remove the recovery
  // records: the failure is reported, survives a reload and can be retried.
  const status = () => evaluate(`return document.querySelector('#backup-status').textContent;`);
  const recoveryKeys = ['galacticLibraryRecoveryReplacement', 'galacticLibraryRecoveryPending', 'galacticLibraryRecoveryCommit'];
  const shownTitles = () => evaluate(`const S2=await import('./src/lib/storage.js');return {items:Object.keys((await S2.getDatabase()).providerItems).length,shown:/Synthetic restored game/.test(document.body.innerText),loadError:!document.querySelector('#library-load-status').hidden};`);
  assert.equal((await shownTitles()).items, 2, 'precondition: the library has titles');
  await evaluate(`await chrome.storage.session.set({syntheticFailRecoveryRemoval:true});await new Promise(done=>setTimeout(done,300));window.confirm=()=>true;document.querySelector('#clear').click();return true;`);
  await wait(`return /Choose Clear library again to finish/.test(document.querySelector('#backup-status').textContent)`, 'partial clear failure');
  const partialStatus = await status();
  assert.match(partialStatus, /Your library was cleared, but data set aside by an earlier recovery could not be removed from this browser\. Choose Clear library again to finish\./);
  assert(!/Local library cleared/.test(partialStatus), 'a partial clear must not report success');
  await wait(`return document.querySelector('#library-load-status').hidden`, 'library view after a partial clear');
  assert.deepEqual(await shownTitles(), { items: 0, shown: false, loadError: false }, 'the page shows the cleared library');
  assert.equal(await evaluate(`return !document.querySelector('#clear').disabled;`), true, 'Clear library can be chosen again');
  const partial = await evaluate('return faultArea.get(null);');
  if (existing) assert.equal(partial.galacticLibraryDatabase, undefined); else assert.equal(await evaluate(`const names=(await indexedDB.databases()).map(d=>d.name).filter(n=>/^galactic-library-[0-9a-f]{8}-/.test(n));return names.length;`) <= 1, true, 'the databases are deleted all the same'); assert.equal(partial.galacticLibraryClearing ?? null, null, 'a library that is started now is not deleted later'); assert.equal(partial.googleBooksApiKey, undefined);
  assert(recoveryKeys.every(key => partial[key] !== undefined), 'the records that could not be removed are still stored');
  pass('a Clear library that cannot remove recovery data says so, shows the cleared library and offers a retry');
  await openOptions();
  assert.deepEqual(await shownTitles(), { items: 0, shown: false, loadError: false });
  pass('after a page reload the library is still cleared and opens without an error');
  await evaluate(`await chrome.storage.session.remove('syntheticFailRecoveryRemoval');await new Promise(done=>setTimeout(done,300));window.confirm=()=>true;document.querySelector('#clear').click();return true;`);
  await wait(`return /Local library cleared/.test(document.querySelector('#backup-status').textContent)`, 'clear completion');
  await restart(); await openOptions();
  const cleared = await evaluate('return faultArea.get(null);'), clearedText = JSON.stringify(cleared);
  for (const canary of canaries) assert(!clearedText.includes(canary), 'a secret remains after Clear library');
  if (!existing) assert.equal(await evaluate(`const S2=await import('./src/lib/storage.js');return Object.keys((await S2.getDatabase()).providerItems).length;`), 0);
  for (const key of [...(existing ? ['galacticLibraryDatabase'] : []), 'galacticLibraryRecoveryReplacement', 'galacticLibraryRecoveryPending', 'galacticLibraryRecoveryCommit']) assert.equal(cleared[key], undefined, key);
  for (const [key, value] of Object.entries(kept)) assert.deepEqual(cleared[key], value, key);
  pass('Clear library removes the recovery records and their secrets and keeps appearance and sharing preferences');
} } finally { await session.close(); }
