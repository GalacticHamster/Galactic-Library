// SPDX-License-Identifier: GPL-3.0-or-later
// Personal changes through the background and messages of a development build (Phase 3B, milestone 3):
// before, during and after the move, right after a restore, while the background or the browser is ended,
// with a full storage, and in the real Settings page after a move that failed.
// Synthetic data and disposable profiles only. Parts run in parallel, each in its own browser.
//   node tests/personal-changes-background.mjs [--firefox] [--only=routing,moving,ended,full,failed]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { extensionBrowser } from './helpers/extension-browser.mjs';
import { benchmarkLibrary } from './helpers/benchmark-library.mjs';
import { developmentFiles } from '../scripts/package-development.mjs';
import { validateDatabase } from '../src/lib/models.js';

const option = (name, fallback) => process.argv.find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback, firefox = process.argv.includes('--firefox'), name = firefox ? 'Firefox' : 'Chrome', only = option('only', 'routing,moving,ended,full,failed').split(','), started = Date.now(), PAGE = 'library-storage.html', geckoId = 'galactic-library-storage-development@example.invalid'; let failed = 0;
const files = await developmentFiles({ firefox }), page = await readFile(new URL('./personal-changes-background-page.js', import.meta.url));
for (const [label, size, seed] of [['small', 300, 1], ['large', 3000, 2]]) files.set(`test-${label}.json`, Buffer.from(JSON.stringify(validateDatabase(await benchmarkLibrary(size, seed)))));
files.set('personal.js', page); files.set(PAGE, Buffer.from('<!doctype html><meta charset="utf-8"><title>Personal changes</title><script type="module" src="personal.js"></script>'));
files.set('src/ui/options.js', Buffer.concat([files.get('src/ui/options.js'), Buffer.from('\nglobalThis.ready=true;\n')]));
const report = async (label, work) => { try { console.log(`PASS ${name}: ${label} ${JSON.stringify(await work() ?? {})}`); } catch (error) { failed++; console.error(`FAIL ${name}: ${label}\n${error.stack.slice(0, 1800)}`); } };
async function withBrowser(work, { change = value => value, ...extra } = {}) { const browser = await extensionBrowser({ files: change(new Map(files)), firefox, geckoId, ...extra }); try { await work(browser); } finally { await browser.dispose(); } }
/** Changes the development build only: one text in one file, which must exist exactly once. */
const patched = (path, from, to) => all => { const parts = all.get(path).toString('utf8').split(from); assert.equal(parts.length, 2, path); all.set(path, Buffer.from(parts.join(to))); return all; };

const parts = {
  routing: () => withBrowser(browser => report('the same messages before and after the move', async () => {
    const evaluate = await browser.open(PAGE); await evaluate(`return await place('small');`);
    const steps = `const {library}=await stored(),book=Object.values(library.providerItems).find(item=>item.mediaType==='book');const from=notices.length;const {delta}=await client.saveReadingState(book.recordRef,{status:'reading',progress:12,access:'unknown',downloaded:false},library.readingStates[book.recordRef]?.revisionRef??null);let refused='';try{await client.saveReadingState(book.recordRef,{status:'reading',progress:13,access:'unknown',downloaded:false},null);}catch(error){refused=error.message;}await new Promise(done=>setTimeout(done,150));const now=await stored();return {ref:book.recordRef,place:now.place,answer:delta.readingStates[book.recordRef].progress,saved:now.library.readingStates[book.recordRef].progress,refused,notices:notices.slice(from)};`;
    const before = await evaluate(steps); assert.deepEqual({ ...before, ref: undefined, notices: before.notices.length }, { ref: undefined, place: 'old', answer: 12, saved: 12, refused: 'Reading state changed. Refresh before saving.', notices: 0 });
    await evaluate(`return await call('migrate');`); const after = await evaluate(steps); assert.deepEqual({ ...after, ref: undefined, notices: after.notices.length }, { ref: undefined, place: 'new', answer: 12, saved: 12, refused: 'Reading state changed. Refresh before saving.', notices: 1 });
    // One notice for the saved change, none for the refused one, and it names records without their content.
    assert.deepEqual(after.notices[0].changed, [['userData', ['readingStates', after.ref]]]); assert.ok(Number.isSafeInteger(after.notices[0].revision.epoch)); assert.deepEqual(Object.keys(after.notices[0]).sort(), ['changed', 'revision', 'type']);
    // An operation that is not a personal change is not redirected. The existing storage refuses the moved library and changes nothing.
    const other = await evaluate(`try{await client.importPurchaseEvidence([{}]);return 'saved';}catch(error){return error.message;}`); assert.notEqual(other, 'saved');
    const { place, confirmed } = await evaluate('startChanges(["alias","reading","correction","join"]);await new Promise(done=>setTimeout(done,4000));const {refused}=await stopChanges();if(refused.length)throw Error(refused[0]);return await check();'); assert.equal(place, 'new'); assert.ok(confirmed > 10); return { confirmed };
  })),
  moving: () => withBrowser(browser => report('changes while the library is moved', async () => {
    const evaluate = await browser.open(PAGE); await evaluate(`return await place('large');`); await evaluate(`return startChanges(['alias','reading','correction','join']);`); let attempts = 0, changed = 0;
    // A move never overtakes a change: it notices the change and leaves the library where it is.
    for (;;) { attempts++; const answer = await evaluate(`try{return await call('migrate');}catch(error){return error.message;}`); if (answer?.moved) break; assert.match(String(answer), /^changed: /); changed++; if (attempts === 3) { await evaluate('running.stop=true;await running.done;return true;'); const during = evaluate(`return await call('migrate');`); await pause(150); await evaluate(`return startChanges(['alias','reading'],running.count);`); const last = await during.catch(error => error); if (last?.moved) break; assert.match(String(last), /changed: /); await evaluate('running.stop=true;await running.done;return true;'); assert.ok((await evaluate(`return await call('migrate');`)).moved); await evaluate(`return startChanges(['alias','reading'],running.count);`); break; } }
    await pause(2500); const { refused, count } = await evaluate('return await stopChanges();'); const found = await evaluate('return await check();'); assert.equal(found.place, 'new'); assert.ok(found.confirmed > 20); return { attempts, changedMeanwhile: changed, changes: count, refused: refused.length, ...found };
  })),
  ended: () => withBrowser(browser => report('background ended and browser killed while changes are saved', async () => {
    let evaluate = await browser.open(PAGE), count = 0, unanswered = 0; await evaluate(`await place('large');await call('migrate');return true;`); const reached = [];
    for (let round = 0; round < 10; round++) {
      // The first rounds fall into the building of the lookup keys, which has to continue after each end.
      await evaluate(`return startChanges(['alias','join','reading','correction','join'],${count});`); await pause(round < 4 ? 250 + round * 90 : 500 + round * 83);
      if (round % 5 === 4) { await browser.stop({ kill: true }); await browser.start(); evaluate = await browser.open(PAGE); count += 400; } else { await browser.stopBackground(); await pause(150); await browser.stopBackground(); await pause(300); const state = await evaluate('return await stopChanges();'); count = state.count; unanswered += state.unanswered; for (const text of state.refused) assert.match(text, /changed|same edition|identity/i, text); }
      const found = await evaluate('return await patient(check);'); assert.equal(found.place, 'new'); reached.push(found.confirmed); if (process.argv.includes('--detail')) console.log(name, 'round', round, Math.round((Date.now() - started) / 1000), 's', JSON.stringify(found));
    }
    assert.ok(reached.at(-1) > 30, `${reached}`); await evaluate(`await patient(()=>call('finishLookupKeys'));return true;`); assert.equal((await evaluate(`return await patient(()=>call('state'));`)).lookup.ready, true); return { rounds: 10, unanswered, confirmed: reached };
  })),
  full: () => withBrowser(browser => report('a full storage refuses a change and keeps everything', async () => {
    const evaluate = await browser.open(PAGE); await evaluate(`await place('small');await call('migrate');await call('finishLookupKeys');return true;`); const answers = await evaluate(`const {library}=await stored(),items=Object.values(library.providerItems),books=items.filter(item=>item.mediaType==='book'),[a,b]=items.filter(item=>item.mediaType==='game');const out=[];await chrome.storage.local.set({'test-refuse':1});await new Promise(done=>setTimeout(done,200));for(const run of [()=>client.saveTitleAliases(a.recordRef,['x']),()=>client.saveReadingState(books[0].recordRef,{status:'reading',progress:3,access:'unknown',downloaded:false},null),()=>client.saveManualMatchDecision({itemIds:[a.id,b.id]},'same-work')])try{await run();out.push('saved');}catch(error){out.push(error.message);}const during=JSON.stringify((await stored()).library)===JSON.stringify(library);await chrome.storage.local.set({'test-refuse':0});await new Promise(done=>setTimeout(done,200));await client.saveTitleAliases(a.recordRef,['x']);return {out,during,alias:(await stored()).library.titleAliases[a.recordRef].titles[0],notices:notices.length};`);
    assert.deepEqual(answers, { out: Array(3).fill('There is not enough storage space. Nothing was changed.'), during: true, alias: 'x', notices: 1 });
  }), { change: patched('src/background/library-database.js', 'export function openDatabase(factory, name, create) {', `// Test only: the database refuses every write while a note says so.
{ const { put } = IDBObjectStore.prototype; let refuse = false; chrome.storage.onChanged.addListener(changes => { if (changes['test-refuse']) refuse = changes['test-refuse'].newValue === 1; }); IDBObjectStore.prototype.put = function (...args) { if (refuse && this.transaction.db.name.startsWith('galactic-library-') && this.transaction.db.name !== 'galactic-library-private') throw new DOMException('Synthetic full disk', 'QuotaExceededError'); return Reflect.apply(put, this, args); }; }
export function openDatabase(factory, name, create) {`) }),
  /** The library stays in the old place, and the real page keeps working with it. */
  failed: () => withBrowser(browser => report('the Settings page after a move that failed', async () => {
    let evaluate = await browser.open(PAGE); await evaluate(`return await place('small');`); for (let round = 0; round < 3; round++) assert.match(await evaluate(`try{await call('migrate');return 'moved';}catch(error){return error.message;}`), /not enough browser storage|did not match|interrupted/); const state = await evaluate(`return await call('state');`); assert.equal(state.status, 'old'); assert.equal(state.migration.failures, 3);
    evaluate = await browser.open('options.html'); const until = async (what, code) => { for (let tries = 0; tries < 200; tries++) { const value = await evaluate(code).catch(() => null); if (value) return value; await pause(100); } throw Error(`${what} did not happen: ${await evaluate('return document.body.innerText.slice(0,600);')}`); };
    const loaded = () => until('library load', `return document.querySelector('#library-load-status').hidden;`); await loaded(); const open = panel => evaluate(`document.querySelector('[data-workspace="${panel}"]').click();return true;`);
    // Ownership preference
    await open('settings'); await evaluate(`const box=document.querySelector('#assume-all-owned');box.checked=true;box.dispatchEvent(new Event('change'));return true;`); await until('ownership preference', `return /^Saved/.test(document.querySelector('#ownership-policy-status').textContent);`);
    // Reading order
    await open('reading');
    await until('reading tools', `const workbench=document.querySelector('#reading-workbench');if(!workbench)return false;if(!workbench.open)workbench.querySelector('summary').click();return workbench.open&&Boolean(workbench.querySelector('[aria-label="Reading order title"]'));`);
    await evaluate(`const title=document.querySelector('[aria-label="Reading order title"]');title.value='After the failed move';title.dispatchEvent(new Event('input',{bubbles:true}));[...document.querySelectorAll('#reading-workbench button')].find(button=>button.textContent==='Create reading order').click();return true;`);
    await until('reading order', `return [...document.querySelectorAll('[aria-label="Selected reading order"] option')].some(option=>option.textContent==='After the failed move');`);
    // After closing the page and ending the background everything is still there, and nothing was moved.
    await browser.stopBackground(); evaluate = await browser.open('options.html'); await loaded(); assert.equal(await evaluate(`return document.querySelector('#assume-all-owned').checked;`), true); evaluate = await browser.open(PAGE);
    const { place, policy, orders } = await evaluate(`const {place,library}=await stored();return {place,policy:library.ownershipPolicy.allOwned,orders:Object.values(library.readingOrders).map(order=>order.title)};`); assert.deepEqual({ place, policy, orders }, { place: 'old', policy: true, orders: ['After the failed move'] });
    // The cause is gone: the move, asked for by the person, takes everything along.
    await evaluate(`return await area.set({'test-allow':1});`); assert.equal((await evaluate(`return await patient(()=>call('migrate'));`)).moved, true); const moved = await evaluate(`const {place,library}=await stored();return [place,library.ownershipPolicy.allOwned,Object.values(library.readingOrders)[0].title];`); assert.deepEqual(moved, ['new', true, 'After the failed move']); return { failures: 3 };
  }), { change: patched('src/background/library-lifecycle.js', "report('activating'); const activatedAt = at(); guard.decide();\n        await decide({ ...retired", "if (!(await area.get({ 'test-allow': 0 }))['test-allow']) throw new DOMException('Synthetic full disk', 'QuotaExceededError'); report('activating'); const activatedAt = at(); guard.decide();\n        await decide({ ...retired") }),
};
const queue = Object.keys(parts).filter(part => only.includes(part)); await Promise.all([0, 1, 2].map(async () => { for (let part; (part = queue.shift());) await parts[part](); }));
console.log(`${failed ? failed + ' failed' : 'All passed'} in ${Math.round((Date.now() - started) / 1000)} s.`); if (failed) process.exitCode = 1;
