// SPDX-License-Identifier: GPL-3.0-or-later
// Page of tests/personal-changes-background.mjs. Sends personal changes to the background of a
// development build with the messages of the real pages. Synthetic data in a disposable profile only.
import { createStorageClient } from './src/lib/storage.js';
import { libraryStorageArea } from './src/background/private-storage.js';
import { createLibraryLifecycle } from './src/background/library-lifecycle.js';
import { LIBRARY_CHANGED_MESSAGE } from './src/background/development-storage.js';
import { rebuildCanonicalItems, validateDatabase } from './src/lib/models.js';
import { identityConflicts } from './src/lib/identity.js';
import { equalStoredJson } from './src/lib/data-equality.js';

const area = libraryStorageArea(chrome, indexedDB), KEY = 'galacticLibraryDatabase', LOG = 'test-acknowledged', client = createStorageClient(message => chrome.runtime.sendMessage(message), { responseMode: 'delta' });
const call = async (operation, ...args) => { const reply = await chrome.runtime.sendMessage({ type: 'GL_DEVELOPMENT_STORAGE', operation, args }); if (!reply?.ok) throw Error(`${reply?.error?.code}: ${reply?.error?.message}`); return reply.value; };
const sorted = value => (value && typeof value === 'object' ? Array.isArray(value) ? value.map(sorted) : Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value);
const notices = []; chrome.runtime.onMessage.addListener(message => { if (message?.type === LIBRARY_CHANGED_MESSAGE) notices.push(message); });
/** What is saved now, read directly by this page and not through the background. */
async function stored() {
  const value = (await area.get({ [KEY]: null }))[KEY]; if (!value?.storage) return { place: 'old', library: value };
  const reader = createLibraryLifecycle({ area, writer: {}, locks: null }); try { const { library, damaged } = await (await reader.openLibrary()).readLibrary(); if (damaged.length) throw Error('damaged records'); return { place: 'new', library }; } finally { await reader.close(); }
}
// What was sent and what was confirmed, in a database of its own. An entry is durable before its change is
// sent: localStorage is written late, and a killed browser would leave a log that is older than the library.
const logDatabase = new Promise((done, fail) => { const open = indexedDB.open(LOG, 1); open.onupgradeneeded = () => open.result.createObjectStore('log'); open.onsuccess = () => done(open.result); open.onerror = () => fail(open.error); });
const logged = async (mode, work) => { const transaction = (await logDatabase).transaction('log', mode, { durability: 'strict' }), request = work(transaction.objectStore('log')); return new Promise((done, fail) => { transaction.oncomplete = () => done(request.result); transaction.onabort = () => fail(transaction.error); }); };
const note = (key, value) => logged('readwrite', store => store.put(value, key)), notes = async () => { const keys = await logged('readonly', store => store.getAllKeys()), values = await logged('readonly', store => store.getAll()); return Object.fromEntries(keys.map((key, index) => [key, values[index]])); };
const file = async name => (await fetch(`/test-${name}.json`)).json(), reading = progress => ({ status: 'reading', progress, access: 'unknown', downloaded: false });
Object.assign(globalThis, {
  call, client, stored, notices, area,
  async place(name) { await call('clear', { confirmed: true }); await area.set({ [KEY]: await file(name) }); await logged('readwrite', store => store.clear()); return true; },
  async patient(work) { for (let tries = 0; ; tries++) try { return await work(); } catch (error) { if (tries > 60) throw error; await new Promise(done => setTimeout(done, 200)); } },
  /**
   * Changes one after another until the page is told to stop. What the background confirmed is noted in
   * this page at once. A change without an answer may or may not have been saved; its value is noted too.
   */
  startChanges(names, from = 0) {
    const state = globalThis.running = { stop: false, count: from, unanswered: 0, refused: [] };
    state.done = (async () => {
      const { library } = await stored(), items = Object.values(library.providerItems), books = items.filter(item => item.mediaType === 'book'), alone = items.filter(item => item.mediaType === 'game' && library.canonicalItems[`edition:${item.recordRef}`]?.providerItemIds.length === 1), pairs = [], log = await notes();
      // Pairs without a common title and without conflicting identifiers, so that they may be joined.
      for (let i = 0; i + 1 < alone.length && pairs.length < 12; i++) if (!identityConflicts(alone[i], alone[i + 1]).length) { pairs.push([alone[i], alone[i + 1]]); i++; }
      if (pairs.length < 5) throw Error('Too few titles can be joined.');
      while (!state.stop) {
        const n = state.count++, kind = names[n % names.length], item = items[(n * 7) % items.length], book = books[(n * 5) % books.length], [a, b] = pairs[Math.floor(n / names.length * 2) % pairs.length], pair = `match:${[a.id, b.id].sort().join('\u0000')}`, decision = log[pair]?.last === 'same-edition' ? 'different' : 'same-edition';
        const [key, value, run] = { alias: [`alias:${item.recordRef}`, `Alias ${n}`, () => client.saveTitleAliases(item.recordRef, [`Alias ${n}`])], correction: [`owner:${item.recordRef}`, `Note ${n}`, () => client.saveOwnershipCorrections([{ recordRef: item.recordRef, provider: item.provider, profileId: item.profileId, expectedReviewRef: state.reviews?.[item.recordRef] ?? library.ownershipReviews[item.recordRef]?.reviewRef ?? null }], { ownership: 'owned', note: `Note ${n}` }).then(({ delta }) => { (state.reviews ??= {})[item.recordRef] = delta.ownershipReviews[item.recordRef].reviewRef; })], reading: [`reading:${book.recordRef}`, n % 99, () => client.saveReadingState(book.recordRef, reading(n % 99), state.states?.[book.recordRef] ?? library.readingStates[book.recordRef]?.revisionRef ?? null).then(({ delta }) => { (state.states ??= {})[book.recordRef] = delta.readingStates[book.recordRef].revisionRef; })], join: [pair, decision, () => client.saveManualMatchDecision({ itemIds: [a.id, b.id] }, decision)] }[kind];
        const before = log[key] ?? { last: null, open: [] }; log[key] = { ...before, open: [...before.open, value] }; await note(key, log[key]);
        try { await run(); log[key] = { last: value, open: [] }; }
        // Only an answer of the background means "not saved". Without an answer the change stays open.
        catch (error) { if (/message (?:port|channel) closed|Receiving end|Extension context|did not complete|No answer|connection/iu.test(error.message)) { state.unanswered++; } else { state.refused.push(`${kind}: ${error.message}`); log[key] = before; } }
        await note(key, log[key]);
      }
    })(); return true;
  },
  async stopChanges() { running.stop = true; await Promise.race([running.done, new Promise(done => setTimeout(done, 15000))]); return { count: running.count, unanswered: running.unanswered, refused: running.refused }; },
  /** Every confirmed change is in the library, and the library is complete and correctly grouped. */
  async check() {
    const { place, library } = await stored(), log = await notes(); let confirmed = 0;
    for (const [key, { last, open }] of Object.entries(log)) {
      const at = key.indexOf(':'), kind = key.slice(0, at), ref = key.slice(at + 1), now = { alias: () => library.titleAliases[ref]?.titles[0], owner: () => library.ownershipReviews[ref]?.note, reading: () => library.readingStates[ref]?.progress, match: () => library.manualMatchDecisions[ref]?.decision }[kind]() ?? null;
      if (![last, ...open].includes(now)) throw Error(`${kind} ${ref} holds ${now}, confirmed was ${last}, open were ${open}`); if (last !== null) confirmed++;
    }
    const groups = sorted(rebuildCanonicalItems(sorted(library.providerItems), sorted(library.manualMatchDecisions), sorted(library.canonicalItems), sorted(library.editionSeparations))); if (!equalStoredJson(groups, sorted(library.canonicalItems))) throw Error('The editions differ from a complete calculation.');
    validateDatabase(structuredClone(library)); return { place, confirmed, items: Object.keys(library.providerItems).length };
  },
});
globalThis.ready = true;
