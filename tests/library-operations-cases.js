// SPDX-License-Identifier: GPL-3.0-or-later
// Targeted cases for scans and imports on the new storage: a stop after every transaction, repeated and
// superseded requests, changes between the groups of a large import, failures at every write, and accounts
// that are removed. Synthetic data only.
import { assert, inOrder, random } from './storage-contract.js';
import { inspect } from './indexeddb-adapter-page.js';
import { addGroups, drawing, json, raw, tick } from './personal-changes-page.js';
import { listed, mixedLibrary, newLibrary, releasedLibrary } from './library-operations-page.js';
import { providerSyncSnapshot, providerSyncValue } from './provider-sync-fixture.js';
import { GROUP, RECEIPTS_KEY, SCANS_KEY, createLibraryOperations, mergeTitle, removeRetainedAccount } from '../src/background/library-operations.js';
import { normalizeProviderItem, rebuildCanonicalItems, validateDatabase } from '../src/lib/models.js';
import { parseLibroFmCsv } from '../src/lib/libro-fm-csv.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';
import { refuseUnsupportedLegacyProviders } from '../src/lib/legacy-backup.js';
import '../src/providers/storybundle.js';
import '../src/providers/neon-ichiban.js';

const values = Object.values, entries = Object.entries, failure = async work => { try { await work(); } catch (error) { return error; } throw Error('Nothing was refused.'); };
const complete = library => json(inOrder({ canonicalItems: rebuildCanonicalItems(library.providerItems, library.manualMatchDecisions, library.canonicalItems, library.editionSeparations) })).canonicalItems;
const sound = async next => { await next.adapter.finishLookupKeys(); await inspect(next); const library = await next.library(); assert.deepEqual(json(inOrder(validateDatabase(structuredClone(library)))), library, 'the library passes the complete validator'); assert.deepEqual(complete(library), library.canonicalItems, 'every edition is as a complete calculation finds it'); return library; };
const value = (provider, id, title, extra = {}) => { const sample = providerSyncValue(provider); return { ...sample, providerItemId: id, title, metadata: { ...sample.metadata, ...extra } }; };
const active = (library, provider) => library.providerProfiles[library.providers[provider].activeProfileId], titles = (library, id) => values(library.providerItems).filter(item => item.profileId === id);
const beginArgs = (provider, account, mode) => [provider, account.nickname, mode, false, 1, account.profileId, false, null], commitArgs = (provider, found, scan, mode = scan.mode, at = new Date().toISOString()) => [provider, found, { syncMode: mode, ...(mode === 'full' ? { fullSyncAt: at } : { quickSyncAt: at }) }, mode === 'full' ? providerSyncSnapshot(provider, found) : undefined, scan.scanToken, 1, false, null];
/** Every saving step of the operations, in order. `before` may stop the work, as the end of the background does. */
const watched = (adapter, before) => ({ ...adapter, async saveResult(result) { await before(result); return adapter.saveResult(result); } });
const operationsOn = (next, before = async () => {}, more = {}) => createLibraryOperations({ storage: watched(next.storage, before), area: next.area, ...more });

/** A library with one connected GOG account and a scan that adds, changes and misses titles. */
async function largeScan(seed, { added = 950, kept = 0.8 } = {}) {
  const r = random(seed), library = mixedLibrary(r, 60), account = active(library, 'gog'), old = await releasedLibrary(library), next = await newLibrary(library), both = async (step, operation, args) => { const expected = await drawing(step, () => old.run(operation, structuredClone(args))), actual = await drawing(step, () => next.operations.execute(operation, structuredClone(args))); return { expected, actual }; };
  // A title is retired when a second complete scan in a row does not list it, so one of them already misses some.
  for (const step of [1, 2]) { tick(); const { expected } = await both(step * 10, 'beginProviderScan', beginArgs('gog', account, 'full')), current = titles(old.library(), account.profileId).map(listed), found = step === 1 ? [...current, ...Array.from({ length: 40 }, (_, n) => value('gog', `first${n}`, `Iron Crystal ${n}`))] : current.filter((_, n) => n % 10 < kept * 10); tick(); await both(step * 10 + 1, 'commitProviderScan', commitArgs('gog', found, { ...expected, mode: 'full' })); }
  tick(); const { expected: scan } = await both(30, 'beginProviderScan', beginArgs('gog', account, 'full')), before = json(old.library()), saved = titles(before, account.profileId), missed = saved.filter(item => item.observedAt !== before.providerProfiles[account.profileId].state.fullSyncAt), stay = saved.filter(item => !missed.includes(item)).map(listed), found = [...stay.map((entry, n) => (n % 3 ? entry : { ...entry, title: `${entry.title} Deluxe` })), ...Array.from({ length: added }, (_, n) => value('gog', `many${n}`, `${['Shadow', 'Iron', 'Ember'][n % 3]} ${['Crystal', 'Silent'][n % 2]} ${n % 170}`))]; tick();
  assert.deepEqual(await next.library(), before, 'the same library before the scan'); assert.ok(missed.length > 3); return { r, old, next, account, before, found, scan: { ...scan, mode: 'full' }, args: commitArgs('gog', found, { ...scan, mode: 'full' }), missing: missed.length };
}
/** The released result with editions in stored order (see `jobs`). Editions that grew over several groups can keep another name for the same titles. */
const settled = (before, after) => ({ ...after, canonicalItems: json(inOrder({ canonicalItems: rebuildCanonicalItems(after.providerItems, after.manualMatchDecisions, before.canonicalItems, after.editionSeparations) })).canonicalItems });
const members = library => values(library.canonicalItems).map(entry => entry.providerItemIds.join()).sort();
function same(now, expected, about, groups = false) { if (groups) { const { canonicalItems, ...rest } = now, { canonicalItems: editions, ...others } = expected; assert.deepEqual(rest, others, about); assert.deepEqual(members(now), members(expected), `${about}: editions`); } else assert.deepEqual(now, expected, about); }
const removed = (before, now) => Object.keys(before.providerItems).filter(id => !now.providerItems[id]);

addGroups({
  async 'expansion-books'() {
    const dom = html => new DOMParser().parseFromString(html, 'text/html');
    const accountUrl = 'https://storybundle.com/users/42';
    const index = dom('<a href="/logout">Log Out</a><table><tr><td><label>Synthetic bundle</label><em>Purchased on May 3, 2025</em><a href="/downloads/fixture-capability-one">Open</a></td></tr></table>');
    const [purchase] = GalacticStoryBundle.readIndex(index, accountUrl);
    assert.equal(purchase.acquiredAt, '2025-05-03T00:00:00.000Z');
    assert.ok(/fixture-capability-one$/.test(purchase.page), 'private URL is used only inside acquisition');
    const detail = dom('<div class="section_container"><h4>Synthetic bundle</h4><ul>' +
      '<li class="book"><a href="/books/35/download/fixture-capability-two"><img src="/system/book_covers/42/profile/cover.jpg?123"><div class="title"><label>First ebook</label></div></a></li>' +
      '<li><a href="/books/36/download/fixture-capability-two"><img src="https://elsewhere.invalid/private.jpg?token=fixture"><div class="title">Second ebook</div></a></li>' +
      '<li class="book"><a href="/downloads/fixture-capability-three"><div class="title">Unlicensed advertisement</div></a></li></ul></div>');
    const story = GalacticStoryBundle.readBundle(detail, purchase);
    assert.equal(story.items.length, 2);
    assert.equal(story.unresolved, 1);
    assert.ok(!JSON.stringify(story).includes('fixture-capability'));
    assert.equal(story.items[1].metadata.imageUrl, undefined);

    const variant = { uuid:'11111111-aaaa-4444-9999-111111111111', full_title:'Synthetic comic #2', series_run:{title:'Synthetic comic'},
      variant_identifier:'Variant A', has_remarqued_editions:true, owned_editions_count:2,
      creators:[{creator:{display_name:'Synthetic Writer'},creator_role:'Writer'}] };
    const lists = GalacticNeonIchiban.parsePage({ pages_count:1,total_count:3,books:[
      variant, { ...variant, uuid:'22222222-aaaa-4444-9999-111111111111', variant_identifier:'Variant B' },
      { ...variant, uuid:'33333333-aaaa-4444-9999-111111111111', owned_editions_count:0 }
    ]});
    assert.equal(lists.items.length, 2);
    assert.equal(lists.unresolved, 1);
    assert.equal(lists.items[0].metadata.issue, '2');
    const old = await releasedLibrary(mixedLibrary(random(8), 10));
    const next = await newLibrary(old.library());
    for (const [provider,found] of [['storybundle',story.items],['neon-ichiban',lists.items]]) {
      const begin = () => next.operations.execute('beginProviderScan',[provider,'Fixture account','full',false,12]);
      const commit = async (items, incomplete) => {
        const scan = await begin();
        return next.operations.execute('commitProviderScan',[provider,items,{syncMode:'full',fullSyncAt:'2026-01-01T00:00:00.000Z',scanDiagnostics:{incomplete}},undefined,scan.scanToken,12]);
      };
      await commit(found,false);
      const initial = (await next.library()), before = values(initial.providerItems).filter(i=>i.provider===provider);
      const first = before.find(i=>i.providerItemId===found[0].providerItemId);
      await next.run('saveReadingState',[first.recordRef,{status:'reading',progress:41,access:'unknown',downloaded:false}]);
      const upgraded = provider==='storybundle'?{...found[0],metadata:{...found[0].metadata,storyBundleOrigins:[{title:'Second synthetic purchase',acquiredAt:'2026-01-01'}]}}:found[0];
      await commit([upgraded],true);
      const saved = parseBackup(createBackup(await next.library()));
      const after = values(saved.providerItems).filter(i=>i.provider===provider);
      assert.deepEqual(after.map(i=>i.recordRef).sort(),before.map(i=>i.recordRef).sort());
      assert.equal(saved.readingStates[first.recordRef].progress,41);
      assert.deepEqual(saved.providerHistory,{});
      if(provider==='storybundle')assert.equal(after.find(i=>i.recordRef===first.recordRef).metadata.storyBundleOrigins.length,2);
      else assert.deepEqual(after.map(i=>i.metadata.neonVariant).sort(),['Variant A','Variant B']);
      let downgradeError;
      try { refuseUnsupportedLegacyProviders(saved); } catch (error) { downgradeError = error.code; }
      assert.equal(downgradeError,'unsupported-provider');
      const another = await next.operations.execute('beginProviderScan',[provider,'Second fixture account','full',true,18]);
      await next.operations.execute('commitProviderScan',[provider,[found[0]],{syncMode:'full'},undefined,another.scanToken,18]);
      const separated = values((await next.library()).providerItems).filter(item => item.provider===provider&&item.providerItemId===first.providerItemId);
      assert.equal(separated.length,2);
      assert.equal(new Set(separated.map(item=>item.profileId)).size,2);
    }
    return { distinctSources:2, preservedReadingProgress:41 };
  },

  async 'libro-identities'() {
    const provider = 'libro-fm', date = '2026-01-01T00:00:00.000Z';
    const { items:[csv] } = parseLibroFmCsv('Audiobook name,Author(s),Narrator(s)\nSynthetic book,Writer,Reader');
    csv.providerItemId = csv.metadata.csvImportKey;
    const old = await releasedLibrary(mixedLibrary(random(6), 10));
    await old.run('mergeProviderItems', [provider, [csv], { fullSyncAt:date }]);
    const initial = old.library();
    const record = values(initial.providerItems).find(item => item.provider === provider);
    await old.run('saveReadingState', [record.recordRef, { status:'reading', progress:32, access:'unknown', downloaded:false }]);
    const next = await newLibrary(old.library());
    const account = active(initial, provider), title = { ...csv, providerItemId:'9780593152386', metadata:{ ...csv.metadata, audiobookIsbn13:'9780593152386' } };
    for (const mode of ['incremental','full']) {
      const begun = await next.operations.execute('beginProviderScan', beginArgs(provider,account,mode));
      assert.equal(begun.forceFull, false);
      await next.operations.execute('commitProviderScan', [provider,[title],{syncMode:mode},undefined,begun.scanToken,1,false,null]);
      const stored = await next.library(), books = values(stored.providerItems).filter(item => item.provider === provider);
      assert.equal(books.length, 1, 'one stored edition');
      assert.equal(books[0].recordRef, record.recordRef, 'original reading identity');
      assert.equal(books[0].metadata.audiobookIsbn13, title.providerItemId);
      assert.equal(stored.readingStates[record.recordRef].progress,32);
    }
    return { sameIdentity:true, readingProgress:32 };
  },

  /** The background ends after each transaction of a large import. The next start completes it, and nothing is retired early. */
  async stopped({ from = 1, every = 3, added = 950 } = {}) {
    let total = Infinity, tested = 0, partial = 0;
    for (let stop = from; stop <= total; stop += every) {
      const { old, next, before, args, account } = await largeScan(5, { added }); await drawing(31, () => old.run('commitProviderScan', structuredClone(args))); const expected = settled(before, json(old.library())); assert.ok(removed(before, expected).length > 3, 'the scan retires titles');
      let saves = 0; const ended = Error('The background ended.'), operations = operationsOn(next, async () => { if (++saves >= stop) throw ended; });
      const finished = await drawing(31, () => operations.execute('commitProviderScan', structuredClone(args)).then(() => true, error => { assert.equal(error, ended); return false; })); if (finished) { total = saves; if (from !== 1) break; }
      if (!finished) {
        const now = await next.library(), scan = (await next.work())[SCANS_KEY].gog; assert.deepEqual(removed(before, now), [], `stop ${stop}: nothing is retired before the end`); assert.equal(now.providerProfiles[account.profileId].state.syncHealth.status, 'running', `stop ${stop}`); assert.equal(now.providerProfiles[account.profileId].state.fullSyncAt, before.providerProfiles[account.profileId].state.fullSyncAt, `stop ${stop}: no completed scan`); assert.ok(scan, `stop ${stop}: the scan is not finished`); assert.equal((await next.work())[RECEIPTS_KEY]?.gog?.scanToken === scan.scanToken, false, `stop ${stop}: no receipt`);
        const count = titles(now, account.profileId).length; assert.equal(now.providerProfiles[account.profileId].state.recordCount, count, `stop ${stop}: the number of titles is true`); assert.deepEqual(complete(now), now.canonicalItems, `stop ${stop}: editions`); if (count > titles(before, account.profileId).length) partial++;
        // A new background: another adapter, nothing remembered.
        const again = next.restarted(); await again.operations.resume(); if ((await next.work())[SCANS_KEY].gog) await drawing(31, () => again.operations.execute('commitProviderScan', structuredClone(args)));
      }
      same(await next.library(), expected, `stop ${stop}: the complete result`, true); assert.deepEqual((await next.work())[SCANS_KEY], {}, `stop ${stop}`); assert.equal((await raw(next.generation, ['work'], (at, result) => result(at('work').getAll()), 'readonly')).filter(row => row.kind === 'import').length, 0, `stop ${stop}: no plan is left`); tested++;
    }
    return { from, tested, partial };
  },

  /** The same request again, another result for a finished scan, and a scan that finds nothing new. */
  async repeated() {
    const { next, args, scan, account } = await largeScan(6, { added: 300 }), run = (operation, list) => next.operations.execute(operation, structuredClone(list));
    // The page sends its result twice, because it did not wait for the first answer.
    const both = await Promise.all([run('commitProviderScan', args), run('commitProviderScan', args).catch(error => error)]); assert.ok(!(both[1] instanceof Error) || /superseded/u.test(both[1].message), both[1]?.message);
    const first = await sound(next), revision = await next.adapter.getRevision(); await run('commitProviderScan', args); assert.deepEqual(await next.adapter.getRevision(), revision, 'a repeated request changes nothing'); assert.deepEqual(await next.library(), first);
    const other = structuredClone(args); other[1].pop(); other[3] = providerSyncSnapshot('gog', other[1]); assert.ok(/different results/u.test((await failure(() => run('commitProviderScan', other))).message)); assert.deepEqual(await next.library(), first);
    assert.equal(await run('failProviderScan', ['gog', scan.scanToken, 1, { code: 'network' }]), false, 'a finished scan does not fail afterwards');
    // Nothing new: no title is written, and still every title has the date of this scan.
    tick(60000); const begun = await run('beginProviderScan', beginArgs('gog', account, 'full')), found = titles(first, account.profileId).map(listed), noticed = next.notices.length; await run('commitProviderScan', commitArgs('gog', found, { ...begun, mode: 'full' })); const names = next.notices.slice(noticed).flatMap(notice => notice.changed).map(([store]) => store); assert.equal(names.includes('items'), false, `no title is written: ${names}`); assert.equal(names.includes('editions'), false);
    const after = await sound(next); assert.ok(titles(after, account.profileId).every(item => item.observedAt === after.providerProfiles[account.profileId].state.fullSyncAt)); return { titles: found.length };
  },

  /** Edits, other scans and purchases are saved between the groups, also for titles the import changes. */
  async between({ added = 950 } = {}) {
    const { next, args, before, account } = await largeScan(7, { added }), operations = operationsOn(next, undefined, { pause: async () => { await work.shift()?.(); } }), other = active(before, 'kobo'), books = values(before.providerItems).filter(item => item.mediaType === 'book'), own = titles(before, account.profileId), done = [];
    const change = (name, ...list) => async () => { await next.changes.execute(name, list); done.push(name); }, target = own[0];
    const work = [change('saveReadingState', books[0].recordRef, { status: 'reading', progress: 12, access: 'unknown', downloaded: false }, before.readingStates[books[0].recordRef]?.revisionRef ?? null), change('saveTitleAliases', target.recordRef, ['My own name']), change('saveOwnershipCorrections', [{ recordRef: target.recordRef, provider: 'gog', profileId: account.profileId, expectedReviewRef: before.ownershipReviews[target.recordRef]?.reviewRef ?? null }], { ownership: 'returned' }),
      async () => { const scan = await operations.execute('beginProviderScan', beginArgs('kobo', other, 'incremental')); await operations.execute('commitProviderScan', commitArgs('kobo', [value('kobo', 'fresh', 'A fresh book')], { ...scan, mode: scan.forceFull ? 'full' : 'incremental' })).catch(error => { throw Error(`kobo: ${error.message}`); }); done.push('scan'); }];
    await operations.execute('commitProviderScan', structuredClone(args)); assert.deepEqual(done, ['saveReadingState', 'saveTitleAliases', 'saveOwnershipCorrections', 'scan']); const now = await sound(next);
    assert.equal(now.readingStates[books[0].recordRef].progress, 12); assert.deepEqual(now.titleAliases[target.recordRef].titles, ['My own name']); assert.equal(now.ownershipReviews[target.recordRef].ownership, 'returned'); assert.ok(values(now.providerItems).some(item => item.providerItemId === 'fresh')); assert.equal(titles(now, account.profileId).length, args[1].length, 'and the import is complete');
    // A very large import leaves the prepared blocks for later. Meanwhile everything is found without them, and afterwards they are complete.
    if (added >= 2000) assert.equal((await next.adapter.blocksState()).ready, false); await next.adapter.finishBlocks(); const { ready, total } = await next.adapter.blocksState(); assert.equal(ready, true); const view = await next.adapter.readView(); assert.equal(view.entries.size, total); assert.equal(total, values(now.providerItems).length); return { groups: Math.ceil(args[1].length / GROUP) };
  },

  /** A scan that is cancelled, replaced, or whose account changes while its groups are saved: titles that arrived stay, nothing is retired. */
  async superseded() {
    const seen = {}; for (const [name, act] of entries({
      cancel: (operations, scan) => operations.execute('cancelProviderScan', ['gog', scan.attemptRef]), rename: (operations, scan, account) => operations.execute('renameProviderProfile', [account.profileId, 'Renamed']), reset: (operations, scan, account) => operations.execute('resetProviderProfileBaseline', [account.profileId, true]),
      remove: async (operations, scan, account) => { const { dependencyStamp } = await operations.execute('previewProviderProfileRemoval', [account.profileId]); return operations.execute('removeProviderProfile', [account.profileId, dependencyStamp, true]); },
    })) {
      const { next, args, before, account } = await largeScan(8, { added: 700 }), lease = (await next.work())[SCANS_KEY].gog; let count = 0; const operations = operationsOn(next, undefined, { pause: async () => { if (++count === 2) await act(operations, lease, account); } });
      assert.ok(/superseded/u.test((await failure(() => operations.execute('commitProviderScan', structuredClone(args)))).message), name); const now = await sound(next); assert.equal((await raw(next.generation, ['work'], (at, result) => result(at('work').getAll()), 'readonly')).filter(row => row.kind === 'import').length, 0, `${name}: no plan is left`); assert.equal(Boolean((await next.work())[SCANS_KEY].gog), false, name);
      if (name === 'remove') assert.equal(titles(now, account.profileId).length, 0); else { assert.deepEqual(removed(before, now), [], `${name}: nothing is retired`); const state = now.providerProfiles[account.profileId].state; assert.equal(state.syncHealth.status, 'cancelled', name); assert.equal(state.recordCount, titles(now, account.profileId).length, name); }
      // A fresh scan then gives the complete result.
      if (name !== 'remove') { tick(); const scan = await next.operations.execute('beginProviderScan', beginArgs('gog', now.providerProfiles[account.profileId], 'full')); await next.operations.execute('commitProviderScan', commitArgs('gog', args[1], { ...scan, mode: 'full' })); assert.equal(titles(await sound(next), account.profileId).length, args[1].length, name); } seen[name] = titles(now, account.profileId).length;
    }
    return seen;
  },

  /** Quota errors and stopped transactions at every write of small and large results. */
  async faults({ from: added = 30 } = {}) {
    const put = IDBObjectStore.prototype.put; let count = 0;
    for (let at = 1; ; at += added === 30 ? 7 : 61) {
      const { old, next, before, args } = await largeScan(9, { added }); let writes = 0, hit = false; await next.adapter.finishLookupKeys();
      IDBObjectStore.prototype.put = function (...list) { if (++writes === at) { hit = true; throw new DOMException('Synthetic full disk', 'QuotaExceededError'); } return Reflect.apply(put, this, list); }; let error = null;
      try { await drawing(31, () => next.operations.execute('commitProviderScan', structuredClone(args))); } catch (caught) { error = caught; } finally { IDBObjectStore.prototype.put = put; }
      if (!hit) break; count++; if (error) { assert.ok(/storage space/iu.test(error.message), error.message); assert.deepEqual(removed(before, await next.library()), [], 'nothing is retired by a failed scan'); if (added === 30) assert.deepEqual(await next.library(), before, 'a failed small result changes nothing'); await drawing(31, () => next.operations.execute('commitProviderScan', structuredClone(args))); }
      await drawing(31, () => old.run('commitProviderScan', structuredClone(args))); same(await next.library(), settled(before, json(old.library())), `write ${at}: the repeated request gives the complete result`, added > GROUP);
    }
    return { faults: count };
  },

  // The name of an edition is a random reference that can come from its first title. It stays with the titles of other accounts, as in the released version.
  /** An account that is removed leaves no title, reference, job or note behind, here and in a retained library. */
  async forgotten({ from: added = 0 } = {}) {
    const r = random(12), library = mixedLibrary(r, 80), account = active(library, 'humble');
    if (added) { for (let n = 0; n < added; n++) { const item = normalizeProviderItem({ provider: 'humble', profileId: account.profileId, providerItemId: `order-${n}:product:p${n}`, title: `Many titles ${n}`, mediaType: 'game', ownership: 'owned', metadata: { purchaseId: `order-${n}` } }, '2026-12-20T00:00:00.000Z', { profileKeySpace: account.keySpace }); library.providerItems[item.id] = item; } Object.assign(library, json(inOrder(validateDatabase({ ...library, canonicalItems: rebuildCanonicalItems(library.providerItems, library.manualMatchDecisions, library.canonicalItems, library.editionSeparations) })))); }
    const next = await newLibrary(library), gone = titles(library, account.profileId); assert.ok(gone.length > 3 + added - 1);
    const kept = await newLibrary(library); await removeRetainedAccount(kept.adapter, account.profileId); const { dependencyStamp } = await next.operations.execute('previewProviderProfileRemoval', [account.profileId]);
    if (added) {
      // The background ends before the lookup keys are gone. They lead nowhere, and the next start deletes them.
      const operations = createLibraryOperations({ storage: { ...next.storage, dropStaleKeys: async () => {} }, area: next.area, forgetAccount: async (...list) => { next.forgotten.push(list); } }); await operations.execute('removeProviderProfile', [account.profileId, dependencyStamp, true]); const left = async () => (await raw(next.generation, ['keys'], (at, result) => result(at('keys').getAll()), 'readonly')).filter(row => gone.some(item => item.recordRef === row.ref)).length; assert.equal(await left(), gone.length);
      assert.equal(titles(await next.library(), account.profileId).length, 0); assert.deepEqual(await next.adapter.sharingKeys([gone[0]]), []); assert.deepEqual(await next.adapter.queryByIdentifier('game', 'steamAppId', '1'), []); const { adapter } = next.restarted(); await adapter.finishLookupKeys(); await adapter.close(); assert.equal(await left(), 0);
    } else await next.operations.execute('removeProviderProfile', [account.profileId, dependencyStamp, true]);
    assert.equal(next.forgotten[0][1], 'before'); assert.equal(next.forgotten.at(-1)[1], 'after'); const looked = {}; for (const [name, subject] of entries({ next, kept })) { await sound(subject); const text = JSON.stringify(await raw(subject.generation, ['accounts', 'providers', 'items', 'editions', 'userData', 'history', 'feeds', 'keys', 'meta', 'work', 'blocks'].filter(store => store !== 'blocks'), async (at, result) => { const out = {}; for (const store of ['accounts', 'providers', 'items', 'editions', 'userData', 'history', 'feeds', 'keys', 'meta', 'work']) out[store] = await result(at(store).getAll()); return out; }, 'readonly')).replace(/edition:[0-9a-f-]{36}/gu, ''); assert.equal(text.includes(account.profileId), false, `${name}: the account`); for (const item of gone) assert.equal(text.includes(item.recordRef) || text.includes(item.id), false, `${name}: ${item.id}`); looked[name] = text.length; }
    return { titles: gone.length, looked };
  },

  /** A damaged title elsewhere does not stop a scan; a damaged title of the account does, and nothing is lost. */
  async damaged() {
    const { next, args, before, account } = await largeScan(13, { added: 40 }), other = values(before.providerItems).find(item => item.provider === 'steam'), own = titles(before, account.profileId)[0], spoil = ref => raw(next.generation, ['items'], async (at, result) => { const row = await result(at('items').get(ref)); at('items').put({ ...row, title: 7 }); }), look = ref => raw(next.generation, ['items'], (at, result) => result(at('items').get(ref)), 'readonly');
    await next.adapter.finishLookupKeys(); await spoil(own.recordRef); const kept = await look(own.recordRef); assert.ok(/damaged/u.test((await failure(() => next.operations.execute('commitProviderScan', structuredClone(args)))).message)); assert.deepEqual(await look(own.recordRef), kept, 'the damaged title is kept');
    await raw(next.generation, ['items'], at => { at('items').put({ ...kept, title: own.title }); }); await spoil(other.recordRef); const far = await look(other.recordRef); await next.operations.execute('commitProviderScan', structuredClone(args)); assert.deepEqual(await look(other.recordRef), far); return {};
  },

  /** What a scan and an edit changed in the same title at the same time. */
  async merged() {
    const base = { title: 'Old', metadata: { publisher: 'One', enrichment: { a: 1 }, purchaseOrigins: [{ occurrenceRef: 'x', keyStatus: 'unrevealed' }] } }, next = { title: 'New', metadata: { publisher: 'Two', purchaseOrigins: [{ occurrenceRef: 'x', keyStatus: 'revealed' }, { occurrenceRef: 'y' }], enrichment: { a: 1 } } }, now = { title: 'Old', metadata: { publisher: 'One', enrichment: { a: 2, b: 3 }, purchaseOrigins: [{ occurrenceRef: 'x', keyStatus: 'unrevealed', keyReview: { action: 'active' } }] } };
    assert.deepEqual(mergeTitle(base, next, now), { title: 'New', metadata: { publisher: 'Two', enrichment: { a: 2, b: 3 }, purchaseOrigins: [{ occurrenceRef: 'x', keyStatus: 'revealed', keyReview: { action: 'active' } }, { occurrenceRef: 'y' }] } }); assert.deepEqual(mergeTitle(base, next, base), next); assert.deepEqual(mergeTitle(base, base, now), now); return {};
  },
});
