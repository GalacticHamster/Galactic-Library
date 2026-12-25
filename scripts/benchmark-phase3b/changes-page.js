// SPDX-License-Identifier: GPL-3.0-or-later
// Page of scripts/benchmark-phase3b-changes.mjs: personal changes through the messages of the real pages,
// timed from the message to the confirmed answer. Synthetic library in a disposable profile only.
import { createStorageClient } from './src/lib/storage.js';
import { libraryStorageArea } from './src/background/private-storage.js';
import { identityConflicts } from './src/lib/identity.js';
import { resolutionStamp } from './src/lib/coverage-resolution.js';
import { libraryReminders } from './src/lib/reminders.js';

const client = createStorageClient(message => chrome.runtime.sendMessage(message), { responseMode: 'delta' }), area = libraryStorageArea(chrome, indexedDB), values = Object.values, round = value => +value.toFixed(1);
const call = async (operation, ...args) => { const reply = await chrome.runtime.sendMessage({ type: 'GL_DEVELOPMENT_STORAGE', operation, args }); if (!reply?.ok) throw Error(`${reply?.error?.code}: ${reply?.error?.message}`); return reply.value; };
export const summary = all => { const s = [...all].sort((a, b) => a - b); return { n: s.length, median: round(s[Math.floor(s.length / 2)]), p95: round(s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]), max: round(s.at(-1)) }; };
const timed = async work => { const from = performance.now(), value = await work(); return [performance.now() - from, value]; };
const text = async () => (await fetch('/bench-library.json')).text();
let given, items, books, games, pairs, groups, reminders;
const revisions = {}, reading = progress => ({ status: 'reading', progress, access: 'unknown', downloaded: false }), review = n => ({ ownership: 'owned', note: `Note ${n}`, evidenceDate: '2026-12-01', sourceUrl: '', expiresAt: null });
async function saveReading(n) { const { recordRef } = books[n % books.length], { delta } = await client.saveReadingState(recordRef, reading(n % 99), revisions[recordRef] ?? null); revisions[recordRef] = delta.readingStates[recordRef].revisionRef; }
/** Every operation as [prepare, measured]; operations that take something back follow what they take back. */
const operations = {
  saveReadingState: saveReading, removeReadingState: n => { const { recordRef } = books[n % books.length], known = revisions[recordRef]; delete revisions[recordRef]; return client.removeReadingState(recordRef, known); },
  saveReadingOrder: async n => { const { orderRef, delta } = await client.saveReadingOrder(null, `Order ${n}`, [0, 1, 2].map(i => books[(n * 3 + i) % books.length].recordRef)); orders[n] = [orderRef, delta.readingOrders[orderRef].revisionRef]; }, removeReadingOrder: n => client.removeReadingOrder(...orders[n]),
  saveReminderReview: n => reminders[n] && client.saveReminderReview(reminders[n].reminderRef, 'dismissed', reminders[n].basis),
  saveOwnershipPolicy: n => client.saveOwnershipPolicy({ allOwned: n % 2 === 0 }), saveOwnershipReview: async n => { const { recordRef } = games[n], { delta } = await client.saveOwnershipReview(recordRef, review(n), null); reviews[n] = delta.ownershipReviews[recordRef].reviewRef; }, removeOwnershipReview: n => client.removeOwnershipReview(games[n].recordRef, reviews[n]),
  saveOwnershipCorrections: async n => { await client.saveOwnershipCorrections(games.slice(200 + n * 20, 220 + n * 20).map(({ recordRef, provider, profileId }) => ({ recordRef, provider, profileId, expectedReviewRef: null })), { ownership: 'returned' }); },
  saveTitleAliases: n => client.saveTitleAliases(games[n].recordRef, [`Alias ${n}`]), saveContentReview: n => client.saveContentReview(books[n].id, { entries: [], statement: `Checked ${n}`, source: 'manual-review', status: 'rejected' }), removeContentReview: n => client.removeContentReview(books[n].id),
  savePreferredDisplayTitle: n => { const group = groups[n], item = given.providerItems[group.providerItemIds.at(-1)]; return client.savePreferredDisplayTitle(group.id, { recordRef: item.recordRef, title: item.title }); },
  'saveManualMatchDecision (same edition)': n => client.saveManualMatchDecision({ itemIds: pairs[n] }, 'same-edition'), removeManualMatchDecision: n => client.removeManualMatchDecision([...pairs[n]].sort().join('\u0000')), 'saveManualMatchDecision (different)': n => client.saveManualMatchDecision({ itemIds: pairs[n] }, 'different'),
  separateEdition: async n => { const { delta } = await client.separateEdition(groups[n + 100].providerItemIds[0]); separations[n] = Object.keys(delta.editionSeparations)[0]; }, undoEditionSeparation: n => client.undoEditionSeparation(separations[n]),
}, reviews = [], orders = [], separations = [];
function choose() {
  items = values(given.providerItems); books = items.filter(item => item.mediaType === 'book'); games = items.filter(item => item.mediaType === 'game'); groups = values(given.canonicalItems).filter(edition => edition.providerItemIds.length > 1);
  const alone = games.filter(item => given.canonicalItems[`edition:${item.recordRef}`]?.providerItemIds.length === 1); pairs = []; for (let i = 0; i + 1 < alone.length && pairs.length < 100; i += 2) if (!identityConflicts(alone[i], alone[i + 1]).length) pairs.push([alone[i].id, alone[i + 1].id]); reminders = libraryReminders(given, Date.now(), true);
}
Object.assign(globalThis, {
  /** The library of 1.3.0 in the old place; the development build then moves it. */
  async prepare(next, file) { const { database } = JSON.parse(await text()); given = database; choose(); if (next) await call('clear', { confirmed: true }); await area.set({ galacticLibraryDatabase: database }); if (!next) { await client.getLibraryRevisionDigest(); return { items: items.length }; } return { items: items.length, ...await globalThis.after('migrate') }; },
  /** Three separate times: until the library is active, until changes work, and until the lookup keys are complete. */
  async after(operation, ...args) {
    const from = performance.now(), at = () => round(performance.now() - from), kept = call(operation, ...args); await kept; const active = at();
    await saveReading(0); const ordinary = at(), more = []; const grouping = client.saveManualMatchDecision({ itemIds: pairs[99] }, 'same-edition').then(at); let going = true; const keys = call('finishLookupKeys').then(() => { going = false; return at(); });
    for (let n = 1; going || n < 20; n++) { more.push((await timed(() => saveReading(n)))[0]); if (more.length > 5000) break; }
    return { activeMs: active, firstOrdinaryEditMs: ordinary, firstGroupingEditMs: await grouping, lookupKeysCompleteMs: await keys, ordinaryEditsMeanwhile: summary(more) };
  },
  async restoreAgain() {
    const content = await text(), started = performance.now(), expected = await call('currentToken'), { token, maxChunkBytes } = await call('beginRestore', { totalBytes: new TextEncoder().encode(content).length }); for (let at = 0, index = 0; at < content.length; at += maxChunkBytes, index++) await call('appendRestore', token, index, content.slice(at, at + maxChunkBytes)); await call('checkRestore', token); const before = round(performance.now() - started); for (const key of Object.keys(revisions)) delete revisions[key];
    const result = await globalThis.after('restore', token, { confirmed: true, expected }); await client.removeManualMatchDecision([...pairs[99]].sort().join('\u0000')); return { transferAndCheckMs: before, ...result };
  },
  names: () => Object.keys(operations),
  async measure(name, count, from = 0) { const all = []; for (let n = from; n < from + count; n++) { const [ms, done] = await timed(() => operations[name](n)); if (done !== undefined || !name.startsWith('saveReminder')) all.push(ms); } return all.map(round); },
  /** Operations on contents. Each is taken back before the next round; some of them compare all books. */
  async broad(rounds, next) {
    const calls = await (await fetch('/bench-broad.json')).json(), all = {}; let merge = null;
    for (let n = 0; n < rounds; n++) for (const name of ['confirmContentsSuggestions', ...(next ? ['saveCoverageReferenceDecision'] : []), 'saveCoverageResolutions']) {
      // The request names the state it was made for, as the real pages do.
      const args = structuredClone(calls[name]), request = args[0].targets?.[0] ?? args[0]; if (request.recordRef) request.expected = resolutionStamp(items.find(item => item.recordRef === request.recordRef), given); if (name === 'saveCoverageReferenceDecision' && n % 2) request.reason = 'restore';
      const [ms, answer] = await timed(() => client[name](...args)); (all[name] ??= []).push(ms); const saved = (answer?.delta ?? answer)?.contentReviews ?? (await client.getDatabase()).contentReviews; // 1.3.0 may answer without the review
      if (name === 'saveCoverageReferenceDecision') for (const [id, value] of Object.entries(saved)) if (value) given.contentReviews[id] = value; else delete given.contentReviews[id];
      if (name !== 'saveCoverageReferenceDecision') for (const id of Object.keys(saved)) if (!given.contentReviews[id]) await client.removeContentReview(id);
    }
    for (const args of calls.merges) { try { await client.saveComicCoverageMerge(...args); merge = args; break; } catch { /* these runs must stay separate */ } } if (!merge) throw Error('No series can be joined.');
    for (let n = 0; n < rounds; n++) { const [undo] = await timed(() => client.removeComicCoverageMerge(merge[1])); (all.removeComicCoverageMerge ??= []).push(undo); const [ms] = await timed(() => client.saveComicCoverageMerge(...merge)); (all.saveComicCoverageMerge ??= []).push(ms); }
    return Object.fromEntries(Object.entries(all).map(([name, list]) => [name, summary(list)]));
  },
  async counted(name, n) { await chrome.runtime.sendMessage({ type: 'BENCH_COUNT', on: true }); await operations[name](n); return chrome.runtime.sendMessage({ type: 'BENCH_COUNT', on: false }); },
  summary, call,
});
globalThis.ready = true;
