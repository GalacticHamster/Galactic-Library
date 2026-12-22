#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Independent review findings 2, 3 and 5 (UI): in a disposable browser profile with
// the packaged extension, a library whose saved scan details cannot be verified
// stays browsable and matchable, shows the plain-language notice, exports a
// committed-catalog backup and a recovery artifact without secrets, and is
// recovered through Restore backup's confirmed replacement. Synthetic data only.
//
// Usage: node scripts/check-recovery-ui-browser.mjs [--firefox] | --quota (Chrome: a real
// storage quota failure during the valid GL 1.1.0 historical repair, finding 5)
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

const session = await openObservationBrowser({ firefox, faults: quota });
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
try { scenario: {
  if (quota) {
    // Valid historical state from GL 1.1.0 needs a one-time repair on first read.
    const { stored } = JSON.parse(readFileSync(new URL('../tests/fixtures/upgrade/gl-1.1.0-accumulated.json', import.meta.url), 'utf8'));
    await evaluate(`await faultArea.set(${JSON.stringify(stored)});const used=await chrome.storage.local.getBytesInUse(null);await chrome.storage.local.set({syntheticQuotaFill:'x'.repeat(chrome.storage.local.QUOTA_BYTES-used-512)});return true;`);
    await restart(); await openOptions();
    const view = await evaluate(`return {loadError:document.querySelector('#library-load-status').hidden?null:document.querySelector('#library-load-status').textContent,notice:document.querySelector('#library-health-notice').textContent,shown:document.body.innerText.includes('Synthetic upgrade game 620'),schema:(await faultArea.get({galacticLibraryDatabase:null})).galacticLibraryDatabase.schemaVersion};`);
    assert.equal(view.loadError, null); assert.match(view.notice, /could not save a one-time update.*browser storage is full/s); assert.equal(view.shown, true); assert.equal(view.schema, 13, 'the saved library is unchanged');
    pass('a real quota failure during a historical repair keeps the library browsable with a plain notice');
    const match = await evaluate(`return chrome.runtime.sendMessage({type:'MATCH_ITEMS',apiVersion:2,items:[{title:'Synthetic upgrade game 730',mediaType:'game'}]});`);
    assert.equal(match.results[0].owned, true); pass('matching answers during the storage failure');
    await evaluate(`document.querySelector('#export').click();return true;`);
    const exported = JSON.parse(await wait(`return window.__downloads.length>=1&&await window.__downloads[0].text()`, 'backup export'));
    assert.equal(exported.scope, 'committed-catalog'); pass('Export backup works during the storage failure');
    await evaluate(`await chrome.storage.local.remove('syntheticQuotaFill');return true;`);
    await restart(); await openOptions();
    const recovered = await evaluate(`return {notice:document.querySelector('#library-health-notice').hidden,schema:(await faultArea.get({galacticLibraryDatabase:null})).galacticLibraryDatabase.schemaVersion};`);
    assert.deepEqual(recovered, { notice: true, schema: 14 }); pass('after space is freed the repair commits and the notice clears');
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
  const after = await evaluate(`const s=await faultArea.get({galacticLibraryObservations:null,galacticLibraryObservationHead:null,galacticLibraryRecoveryReplacement:null,googleBooksApiKey:null});return {obs:s.galacticLibraryObservations,head:s.galacticLibraryObservationHead,phase:s.galacticLibraryRecoveryReplacement?.phase,kept:s.galacticLibraryRecoveryReplacement?.observations?.kind,apiKey:s.googleBooksApiKey===${JSON.stringify(API_KEY)},notice:document.querySelector('#library-health-notice').hidden,shown:document.body.innerText.includes('Synthetic restored game A')};`);
  assert.equal(after.obs, null); assert.equal(after.head, null); assert.equal(after.phase, 'complete'); assert.equal(after.kept, 'saving'); assert.equal(after.apiKey, true, 'local API key is not replaced');
  assert.equal(after.notice, true); assert.equal(after.shown, true);
  pass('confirmed recovery replaces the library, sets the unverified data aside and clears the notice');
  // After a worker restart the recovered library is healthy and writable.
  await restart(); await openOptions();
  const healthy = await evaluate(`const S2=await import('./src/lib/storage.js');const ref=Object.values((await S2.getDatabase()).providerItems)[0].recordRef;await S2.saveTitleAliases(ref,['Synthetic browser alias']);return {notice:document.querySelector('#library-health-notice').hidden,recovery:document.querySelector('#export-recovery-data').hidden};`);
  assert.deepEqual(healthy, { notice: true, recovery: true }); pass('after a restart the library is healthy and accepts changes');
} } finally { await session.close(); }
