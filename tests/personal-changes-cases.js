// SPDX-License-Identifier: GPL-3.0-or-later
// Targeted cases for personal changes on IndexedDB: outdated and simultaneous changes, unfinished lookup
// keys, failures at every write, damaged neighbours, broad changes, and the number of records used.
import { assert, inOrder, random } from './storage-contract.js';
import { countAccess, inspect } from './indexeddb-adapter-page.js';
import { CLIENT, addGroups, drawing, json, newBackend, outcome, raw, released } from './personal-changes-page.js';
import { personalLibrary, representativeChanges as plan } from './personal-changes-library.js';
import { library as sizedLibrary } from '../bench-library.js';
import { libraryReminders } from '../src/lib/reminders.js';
import { comicCoverage } from '../src/lib/comic-coverage.js';
import { contentsConfirmationToken } from '../src/lib/contents-confirmation.js';
import { coverageResolutionRequest, resolutionCandidates, resolutionStamp } from '../src/lib/coverage-resolution.js';
import { rebuildCanonicalItems, validateDatabase } from '../src/lib/models.js';

const values = Object.values, reading = (progress = 40) => ({ status: 'reading', progress, access: 'unknown', downloaded: false });
const correct = library => { const complete = inOrder({ canonicalItems: rebuildCanonicalItems(library.providerItems, library.manualMatchDecisions, library.canonicalItems, library.editionSeparations) }); assert.deepEqual(json(complete.canonicalItems), library.canonicalItems, 'the editions equal a complete calculation'); assert.deepEqual(json(inOrder(validateDatabase(structuredClone(library)))), library, 'the complete validator changes nothing'); };
const loseKeys = generation => raw(generation, ['keys', 'meta', 'work'], async at => { at('meta').delete('lookupKeys'); at('keys').clear(); at('work').clear(); });
const failure = async work => { try { await work; } catch (error) { return error; } throw Error('Nothing was refused.'); };
const named = key => key.split(':')[0];

addGroups({
  /** Two pages change the same record: the first wins, the second is refused and changes nothing. */
  async stale() {
    const r = random(21), library = personalLibrary(r, 60), next = await newBackend(library), books = values(library.providerItems).filter(item => item.mediaType === 'book'), ref = books[0].recordRef, go = (operation, ...args) => next.changes.execute(operation, args); let refused = 0;
    const refuses = async (work, pattern) => { const before = await next.library(), revision = await next.adapter.getRevision(), notices = next.notices.length, error = await failure(work); assert.ok(pattern.test(error.message), error.message); assert.deepEqual(await next.library(), before); assert.deepEqual(await next.adapter.getRevision(), revision); assert.equal(next.notices.length, notices); refused++; };
    const first = (await go('saveReadingState', ref, reading(10))).delta.readingStates[ref]; await refuses(go('saveReadingState', ref, reading(20)), /Reading state changed/); await refuses(go('removeReadingState', ref, null), /Reading state changed/);
    const second = (await go('saveReadingState', ref, reading(20), first.revisionRef)).delta.readingStates[ref]; await refuses(go('removeReadingState', ref, first.revisionRef), /Reading state changed/); await go('removeReadingState', ref, second.revisionRef);
    const { orderRef, delta } = await go('saveReadingOrder', null, 'Next', [ref]); await refuses(go('saveReadingOrder', orderRef, 'Later', [ref]), /Reading order changed/); await refuses(go('removeReadingOrder', orderRef, null), /Reading order changed/); await go('removeReadingOrder', orderRef, delta.readingOrders[orderRef].revisionRef); await refuses(go('removeReadingOrder', orderRef, delta.readingOrders[orderRef].revisionRef), /Reading order changed/);
    const review = { ownership: 'owned', note: 'Checked', evidenceDate: '2026-12-01', sourceUrl: '', expiresAt: null }; await go('saveOwnershipReview', ref, review); await refuses(go('saveOwnershipReview', ref, review), /Ownership evidence changed/); await refuses(go('removeOwnershipReview', ref, null), /Ownership evidence changed/);
    await refuses(go('saveOwnershipCorrections', books.slice(0, 3).map(({ recordRef, provider, profileId }) => ({ recordRef, provider, profileId, expectedReviewRef: null })), { ownership: 'returned' }), /Ownership evidence changed/);
    // The same through the logical interface: an outdated revision is refused before anything happens.
    const revision = await next.adapter.getRevision(); await go('saveTitleAliases', ref, ['One']); const error = await failure(next.adapter.runTransaction({ stores: ['userData'], expectedRevision: revision }, tx => tx.delete('userData', `titleAliases:${ref}`))); assert.equal(error.code, 'storage-conflict'); assert.equal(error.retryable, true);
    correct(await next.library()); return { refused };
  },

  /** Two backgrounds without a common queue, as during an update of the add-on. */
  async concurrent() {
    const r = random(22), library = personalLibrary(r, 90), next = await newBackend(library), other = next.another(), items = values(library.providerItems), books = items.filter(item => ['book', 'audiobook'].includes(item.mediaType)), both = [next.changes, other];
    // Different records: every change arrives, on both sides and in every kind.
    await Promise.all(items.slice(0, 60).map((item, index) => both[index % 2].execute('saveTitleAliases', [item.recordRef, [`Alias ${index}`]])));
    await Promise.all(books.slice(0, 20).map((item, index) => both[index % 2].execute('saveReadingState', [item.recordRef, reading(index)])));
    let now = await next.library(); items.slice(0, 60).forEach((item, index) => assert.equal(now.titleAliases[item.recordRef].titles[0], `Alias ${index}`)); books.slice(0, 20).forEach((item, index) => assert.equal(now.readingStates[item.recordRef].progress, index));
    // One record: exactly one of two simultaneous changes is accepted.
    for (let round = 0; round < 10; round++) { const ref = books[0].recordRef, expected = (await next.library()).readingStates[ref].revisionRef, answers = await Promise.allSettled(both.map((side, index) => side.execute('saveReadingState', [ref, reading(50 + index), expected]))); assert.equal(answers.filter(answer => answer.status === 'fulfilled').length, 1, `round ${round}`); assert.ok(/Reading state changed/.test(answers.find(answer => answer.status === 'rejected').reason.message)); }
    // Relationships that depend on each other, at the same time. The result is one that a complete calculation confirms.
    const games = items.filter(item => item.mediaType === 'game').slice(0, 24); let joined = 0;
    for (let round = 0; round < 6; round++) { const pairs = Array.from({ length: 4 }, () => [r.pick(games), r.pick(games)]).filter(([a, b]) => a !== b); const answers = await Promise.allSettled(pairs.map(([a, b], index) => both[index % 2].execute('saveManualMatchDecision', [{ itemIds: [a.id, b.id] }, r.pick(['same-edition', 'same-edition', 'different'])]))); for (const answer of answers) if (answer.status === 'rejected') assert.ok(!answer.reason.retryable, answer.reason.message); else joined++; correct(await next.library()); await inspect(next); }
    return { joined, revision: (await next.adapter.getRevision()).epoch };
  },

  /** Right after a move or restore: ordinary changes at once, changes of editions after the lookup keys, nothing on partial keys. */
  async unfinished() {
    const library = json(inOrder(validateDatabase(sizedLibrary(9000, 5)))), next = await newBackend(library), items = values(library.providerItems), books = items.filter(item => item.mediaType === 'book'), games = items.filter(item => item.mediaType === 'game'), go = (operation, ...args) => next.changes.execute(operation, args); await loseKeys(next.generation);
    const alone = games.filter(item => library.canonicalItems[`edition:${item.recordRef}`]?.providerItemIds.length === 1), group = values(library.canonicalItems).find(edition => edition.providerItemIds.length > 1), member = library.providerItems[group.providerItemIds[0]];
    // These need no lookup keys, although two of them are about editions.
    const independent = [['saveReadingState', books[0].recordRef, reading()], ['saveTitleAliases', games[0].recordRef, ['Another title']], ['saveOwnershipPolicy', { allOwned: true }], ['saveManualMatchDecision', { itemIds: [alone[0].id, alone[1].id] }, 'same-work'], ['saveManualMatchDecision', { itemIds: [alone[0].id, alone[1].id] }, 'different'], ['savePreferredDisplayTitle', group.id, { recordRef: member.recordRef, title: member.title }]];
    for (const [operation, ...args] of independent) { await go(operation, ...args); assert.equal((await next.adapter.lookupState()).done, 0, `${operation} did not start the lookup keys`); }
    // These do. They wait, outside the queue, and everything else is saved meanwhile.
    const order = [], started = performance.now(), waiting = go('saveManualMatchDecision', { itemIds: [alone[2].id, alone[3].id] }, 'same-edition').then(answer => { order.push('join'); return answer; }), apart = go('separateEdition', member.id).then(answer => { order.push('separate'); return answer; }); let shown = null, during = 0, slowest = 0;
    while (!order.length) { const from = performance.now(); await go('saveReadingState', books[1 + during].recordRef, reading(during % 90)); slowest = Math.max(slowest, performance.now() - from); if (order.length) break; during++; const state = await next.adapter.lookupState(); if (!state.ready && state.waiting) shown = state; }
    const { delta } = await waiting; await apart; const waitMs = Math.round(performance.now() - started); assert.ok(during >= 3, `other changes were saved meanwhile: ${during}`); assert.ok(shown.waiting === 2 && shown.total === items.length, JSON.stringify(shown)); assert.ok(values(delta.canonicalItems).some(edition => edition?.providerItemIds.length === 2));
    const now = await next.library(); correct(now); await inspect(next); assert.equal(Object.keys(now.readingStates).length, during + 2 - (order.length && now.readingStates[books[1 + during]?.recordRef] ? 0 : 1), 'no change was lost');
    // Stopped in the middle, continued by another background, and two backgrounds at once.
    await loseKeys(next.generation); await next.adapter.buildLookupKeys(500); await next.adapter.buildLookupKeys(500); assert.equal((await next.adapter.lookupState()).done, 1000); await raw(next.generation, ['work'], async at => at('work').count(), 'readonly');
    const other = next.another(); await Promise.all([next.changes.execute('separateEdition', [alone[2].id]), other.execute('saveManualMatchDecision', [{ itemIds: [alone[4].id, alone[5].id] }, 'same-edition'])]); await inspect(next); correct(await next.library());
    return { duringTheWait: during, slowestMs: Math.round(slowest), waitMs };
  },

  /** Every operation with a failure at every single write: nothing is kept, nothing is announced, and it can be repeated. */
  async faults() {
    const library = json(personalLibrary(random(23), 70)), calls = await plan(library), put = IDBObjectStore.prototype.put, remove = IDBObjectStore.prototype.delete, tested = {}; let count = 0, stop = Infinity, mode = '';
    const wrap = original => function (...args) { if (!this.transaction.db.name.startsWith('galactic-library-')) return Reflect.apply(original, this, args); if (++count === stop) { if (mode === 'full') throw new DOMException('Synthetic quota', 'QuotaExceededError'); this.transaction.abort(); } return Reflect.apply(original, this, args); };
    for (const [key, args] of Object.entries(calls)) {
      assert.ok(args, `${key} has an example`); const next = await newBackend(library), before = await next.library(), revision = await next.adapter.getRevision(); await next.adapter.finishLookupKeys(); const probe = await newBackend(library); await probe.adapter.finishLookupKeys();
      IDBObjectStore.prototype.put = wrap(put); IDBObjectStore.prototype.delete = wrap(remove); let writes;
      try {
        count = 0; stop = Infinity; await probe.changes.execute(named(key), structuredClone(args)); writes = count; assert.ok(writes >= 2, `${key} writes ${writes}`);
        for (mode of ['full', 'abort']) for (let n = 1; n <= writes; n++) { count = 0; stop = n; const error = await failure(next.changes.execute(named(key), structuredClone(args))); stop = Infinity; assert.ok(mode === 'full' ? /not enough storage space/.test(error.message) : error.code === 'storage-aborted', `${key}, ${mode} at ${n}: ${error.message}`); assert.deepEqual(await next.adapter.getRevision(), revision, key); assert.equal(next.notices.length, 0, `${key}: no notice`); }
      } finally { IDBObjectStore.prototype.put = put; IDBObjectStore.prototype.delete = remove; stop = Infinity; }
      assert.deepEqual(await next.library(), before, `${key}: nothing is kept`); await next.changes.execute(named(key), structuredClone(args)); assert.equal(next.notices.length, 1, key); await inspect(next); correct(await next.library()); tested[key] = writes; await next.adapter.close(); await probe.adapter.close();
    }
    return { writes: tested };
  },

  /** Damaged records next to a change stay, or are set aside with their content. They never stop an unrelated change. */
  async damage() {
    const library = json(personalLibrary(random(24), 70)), next = await newBackend(library), items = values(library.providerItems), games = items.filter(item => item.mediaType === 'game'), books = items.filter(item => item.mediaType === 'book'), go = (operation, ...args) => next.changes.execute(operation, args);
    const [badGame] = games, badBook = books.at(-1), { title: _title, ...untitled } = badGame, badReview = { kind: 'readingStates', ref: books[0].recordRef, subjects: [books[0].recordRef], value: 'broken' }, badAlias = { kind: 'titleAliases', ref: games[3].recordRef, subjects: [games[3].recordRef], value: 7 };
    await raw(next.generation, ['items', 'userData'], async at => { at('items').put(untitled); at('items').put({ ...badBook, metadata: 'broken' }); at('userData').put(badReview); at('userData').put(badAlias); });
    // Unrelated records and other kinds of information about the same title.
    await go('saveReadingState', books[1].recordRef, reading()); await go('saveTitleAliases', books[0].recordRef, ['Alias']); await go('saveOwnershipPolicy', { allOwned: true }); await go('saveOwnershipReview', games[3].recordRef, { ownership: 'owned', note: 'Checked', evidenceDate: '2026-12-01', sourceUrl: '', expiresAt: null });
    // The damaged records themselves are reported and kept as they are.
    for (const work of [go('saveTitleAliases', badGame.recordRef, ['x']), go('saveReadingState', books[0].recordRef, reading()), go('saveTitleAliases', games[3].recordRef, []), go('saveManualMatchDecision', { itemIds: [badGame.id, games[1].id] }, 'different')]) assert.ok(/damaged. Its content was kept/.test((await failure(work)).message));
    const { damaged } = await next.adapter.readLibrary(); assert.equal(damaged.length, 4, 'nothing was changed or lost'); assert.deepEqual(damaged.find(row => row.store === 'userData' && row.value.kind === 'readingStates').value, badReview);
    // Grouping next to a damaged title: the title is set aside with its content, the change is saved.
    const sibling = values(library.canonicalItems).filter(edition => edition.providerItemIds.length > 1 && edition.mediaType === 'game').map(edition => edition.providerItemIds.map(id => library.providerItems[id])).find(members => members.every(member => member !== badGame)), victim = sibling[1]; await raw(next.generation, ['items'], async at => { at('items').put({ ...victim, metadata: 'broken' }); });
    const separated = await go('separateEdition', sibling[0].id); assert.ok(Object.keys(separated.delta.editionSeparations).length === 1); const kept = await next.adapter.listQuarantine(); assert.ok(kept.some(row => row.key === victim.recordRef && row.value.metadata === 'broken'), 'the damaged neighbour is kept'); assert.ok(kept.every(row => [victim.recordRef, badGame.recordRef].includes(row.key)), 'only neighbours are set aside');
    const { library: rest } = await next.adapter.readLibrary(), lost = new Set([badGame.recordRef, badBook.recordRef, victim.recordRef]); for (const item of items) if (!lost.has(item.recordRef)) assert.deepEqual(rest.providerItems[item.id], item, 'unrelated titles are unchanged'); assert.equal(rest.ownershipPolicy.allOwned, true); assert.equal(rest.titleAliases[books[0].recordRef].titles[0], 'Alias');
    return { reported: damaged.length, setAside: kept.length };
  },

  /** Changes that compare all books, while other changes keep arriving. */
  async broad() {
    const library = json(personalLibrary(random(25), 70)), calls = await plan(library), next = await newBackend(library), reference = released(library), books = values(library.providerItems).filter(item => item.mediaType === 'book' && !item.title.startsWith('Collection')); let running = true, others = 0;
    const busy = (async () => { while (running) { await next.changes.execute('saveTitleAliases', [books[others % books.length].recordRef, [`Alias ${others}`]]); others++; } })(), args = calls.saveCoverageResolutions;
    await drawing(1, () => reference.run('saveCoverageResolutions', structuredClone(args))); const { delta } = await next.changes.execute('saveCoverageResolutions', structuredClone(args)), after = reference.library(), id = Object.keys(delta.contentReviews)[0];
    const groups = comicCoverage(library, {}).groups, [left, right] = groups.flatMap(a => groups.filter(b => b !== a && a.series === b.series && a.unitType === b.unitType && a.language === b.language && a.run !== b.run).map(b => [a, b]))[0], merge = [left.id, right.id, 'Alpha', true], expected = await outcome(() => reference.run('saveComicCoverageMerge', merge)), merged = await outcome(() => next.changes.execute('saveComicCoverageMerge', merge));
    running = false; await busy; assert.deepEqual([merged.value, merged.error], [expected.value, expected.error], 'the merge has the released answer'); const now = await next.library(); assert.deepEqual({ ...now.contentReviews[id], verifiedAt: null }, { ...after.contentReviews[id], verifiedAt: null }); assert.deepEqual({ ...now, titleAliases: {}, contentReviews: {} }, { ...after, titleAliases: {}, contentReviews: {} }); assert.ok(others > 5); correct(now);
    // Refused as before when the reviewed contents changed meanwhile.
    assert.ok(/Saved contents or access changed/.test((await failure(next.changes.execute('saveCoverageResolutions', structuredClone(args)))).message)); return { changesMeanwhile: others, merge: merged.error ?? 'saved' };
  },

  /** The number of records of a single change does not grow with the library. */
  async counts() {
    const table = {}; for (const size of [1000, 4000]) {
      const library = json(inOrder(validateDatabase(sizedLibrary(size, 6)))), next = await newBackend(library), items = values(library.providerItems), books = items.filter(item => item.mediaType === 'book'), games = items.filter(item => item.mediaType === 'game'), alone = games.filter(item => library.canonicalItems[`edition:${item.recordRef}`]?.providerItemIds.length === 1); await next.adapter.finishLookupKeys();
      const reminders = libraryReminders(library, Date.now(), true), pair = [alone[0].id, alone[1].id].sort(); let separation = null;
      for (const [operation, make] of [['saveReadingState', () => [books[0].recordRef, reading()]], ['saveReadingOrder', () => [null, 'Next', books.slice(0, 3).map(book => book.recordRef)]], ['saveReminderReview', () => [reminders[0].reminderRef, 'dismissed', reminders[0].basis]], ['saveOwnershipPolicy', () => [{ allOwned: true }]], ['saveOwnershipReview', () => [games[2].recordRef, { ownership: 'owned', note: 'Checked', evidenceDate: '2026-12-01', sourceUrl: '', expiresAt: null }]], ['saveTitleAliases', () => [games[3].recordRef, ['Alias']]], ['saveContentReview', () => [books[1].id, { entries: [], statement: 'x', source: 'manual-review', status: 'rejected' }]], ['removeContentReview', () => [books[1].id]], ['saveManualMatchDecision', () => [{ itemIds: pair }, 'same-edition']], ['removeManualMatchDecision', () => [pair.join('\u0000')]], ['separateEdition', () => [values(library.canonicalItems).find(edition => edition.providerItemIds.length === 2).providerItemIds[0]]], ['undoEditionSeparation', () => [separation]]]) {
        let answer; const used = await countAccess(async () => { answer = await next.changes.execute(operation, make()); }); if (operation === 'separateEdition') [separation] = Object.keys(answer.delta.editionSeparations); assert.equal(used.wholeStore, 0, `${operation} reads no whole store`); (table[operation] ??= []).push([used.read, used.written]);
      }
    }
    for (const [operation, [small, large]] of Object.entries(table)) { assert.ok(large[0] <= Math.max(small[0] * 2, small[0] + 40), `${operation}: ${small} / ${large}`); assert.ok(large[1] <= 16, `${operation} writes ${large[1]}`); } return { readAndWritten: table };
  },
});

