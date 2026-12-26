// SPDX-License-Identifier: GPL-3.0-or-later
// Browser part of the personal change tests. Every change runs in the released storage writer, in the
// new operations on the existing backend, and in the same operations on IndexedDB. Synthetic data only.
import { assert, createMemoryStorageArea, inOrder, monolithBackend, random } from './storage-contract.js';
import { inspect } from './indexeddb-adapter-page.js';
import { CLIENT, personalLibrary, randomPersonalChange } from './personal-changes-library.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createIndexedDbStoreAdapter, libraryDatabaseName, writeLibraryGeneration } from '../src/background/indexeddb-library.js';
import { PERSONAL_CHANGES, createPersonalChanges } from '../src/background/personal-changes.js';
import { applyLibraryChanges } from '../src/ui/library-rows.js';
import { equalStoredJson } from '../src/lib/data-equality.js';
import { defaultUiPreferences, validateUiPreferences } from '../src/lib/ui-preferences.js';
import { rebuildCanonicalItems, validateDatabase } from '../src/lib/models.js';

const KEY = 'galacticLibraryDatabase', PREFERENCES = 'galacticLibraryUiPreferences', json = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value))), RealDate = Date, realUuid = crypto.randomUUID.bind(crypto);
const result = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });

/** All storages must see the same time and draw the same references. */
let clock = Date.parse('2026-12-24T10:00:00.000Z');
globalThis.Date = class extends RealDate { constructor(...args) { if (args.length) super(...args); else super(clock); } static now() { return clock; } };
let drawn = 0;
async function drawing(step, work) { drawn = 0; crypto.randomUUID = () => `${String(step).padStart(8, '0')}-0000-4000-8000-${String(++drawn).padStart(12, '0')}`; try { return await work(); } finally { crypto.randomUUID = realUuid; } }
const outcome = async work => { try { return { value: json(await work()) }; } catch (error) { return { error: error.message, native: error instanceof TypeError || error.cause instanceof TypeError, code: error.code }; } };

/** The released operations as the pages call them. A notice is what the browser reports: a changed library value. */
function released(library) {
  const memory = createMemoryStorageArea({ [KEY]: library }); let notices = 0;
  // Chrome returns stored records in the order of their keys.
  const area = { get: async defaults => { const values = await memory.get(defaults); if (values[KEY]) values[KEY] = inOrder(values[KEY]); return values; }, remove: memory.remove, async set(values) { if (values[KEY] && !equalStoredJson(values[KEY], memory.peek(KEY))) notices++; await memory.set(values); } }, writer = createStorageWriter(area, Promise.resolve());
  return { run: (operation, args) => writer.execute(operation, args, null, { responseMode: 'delta' }), library: () => json(inOrder(memory.peek(KEY))), preferences: () => memory.peek(PREFERENCES), notices: () => notices, area };
}
function existingBackend(library) { const { adapter, area, read } = monolithBackend(library), changes = createPersonalChanges({ storage: adapter, area }); return { run: (operation, args) => changes.execute(operation, args), library: async () => json(inOrder(await read())), preferences: () => area.peek(PREFERENCES), adapter }; }
export async function newBackend(library, options = {}) {
  const generation = realUuid(), area = createMemoryStorageArea(), notices = []; await writeLibraryGeneration(indexedDB, generation, library);
  const make = () => createIndexedDbStoreAdapter({ generation, settingsArea: area, onCommitted: notice => notices.push(notice), ...options }), adapter = make();
  // A change that waits for the lookup keys is prepared again. It must then draw the same references as a change that did not wait.
  const storage = { ...adapter, runTransaction(spec, work) { const before = drawn; return adapter.runTransaction(spec, tx => { drawn = before; return work(tx); }); }, exclusively(work) { const before = drawn; return adapter.exclusively(() => { drawn = before; return work(); }); } }, changes = createPersonalChanges({ storage, area });
  return { run: (operation, args) => changes.execute(operation, args), library: async () => { const { library: value, damaged } = await adapter.readLibrary(); assert.equal(damaged.length, 0, 'every record is readable'); return json(value); }, preferences: () => area.peek(PREFERENCES), adapter, storage, changes, area, generation, notices, another: () => createPersonalChanges({ storage: make(), area }) };
}
export async function raw(generation, stores, work, mode = 'readwrite') {
  const database = await result(indexedDB.open(libraryDatabaseName(generation))), tx = database.transaction(stores, mode), finished = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
  try { const value = await work(name => tx.objectStore(name), result); await finished; return value; } finally { database.close(); }
}
/** Take the lookup keys away, leave them unfinished, or leave the state of a build that was stopped. */
const loseKeys = (generation, r) => raw(generation, ['keys', 'meta', 'work'], async (at) => { at('meta').delete('lookupKeys'); if (r.chance(0.5)) at('keys').clear(); else { const all = await result(at('keys').getAllKeys()); for (const key of all.filter(() => r.chance(0.5))) at('keys').delete(key); } });

const groups = {
  /** Thousands of random changes: same answers, same errors, same library, same notices, and groups as a complete calculation finds them. */
  async compare({ seed, steps, titles = 70 }) {
    const r = random(seed); let library = personalLibrary(r, titles); const writer = released(library), old = existingBackend(library), next = await newBackend(library), seen = {}, counts = { saved: 0, refused: 0, rebuilt: 0 }; let widest = 0, preferences = defaultUiPreferences();
    assert.deepEqual(await next.library(), json(library), 'the divided library equals its source'); library = json(library);
    for (let step = 1; step <= steps; step++) {
      clock += 1000; const planned = await randomPersonalChange(r, library, preferences); if (!planned) continue; const { operation, args } = planned, about = `seed ${seed}, step ${step}: ${operation} ${JSON.stringify(args).slice(0, 400)}`, run = subject => drawing(step, () => outcome(() => subject.run(operation, structuredClone(args))));
      if (r.chance(0.02)) { await loseKeys(next.generation, r); counts.rebuilt++; }
      const revision = await next.adapter.getRevision(), noticed = next.notices.length, expectedNotices = writer.notices(), expected = await run(writer), mono = await run(old), actual = await run(next), after = writer.library(), now = await next.library();
      const entry = seen[operation] ??= { saved: 0, refused: 0 }; entry[expected.error === undefined ? 'saved' : 'refused']++; counts[expected.error === undefined ? 'saved' : 'refused']++;
      // The wording of a mistake in the program itself, after arguments no page sends, is not part of the behavior.
      if (expected.native) assert.ok(actual.error && mono.error, about); else { assert.equal(actual.error, expected.error, about); assert.equal(mono.error, expected.error, about); }
      assert.deepEqual(now, after, `${about}: library`); assert.deepEqual(await old.library(), after, `${about}: library, existing backend`);
      assert.deepEqual(json(next.preferences()) ?? null, json(writer.preferences()) ?? null, `${about}: display settings`); assert.deepEqual(json(old.preferences()) ?? null, json(writer.preferences()) ?? null, about);
      if (expected.error === undefined) {
        if (!operation.endsWith('ComicCoverageMerge')) {
          assert.deepEqual(json(inOrder(applyLibraryChanges(library, actual.value))), after, `${about}: the short answer describes the whole change`);
          assert.deepEqual(json(inOrder(applyLibraryChanges(library, mono.value))), after, `${about}: the short answer of the existing backend`);
          if (expected.value.delta) { const { revision: told, ...value } = actual.value; assert.deepEqual(value, expected.value, `${about}: answer`); assert.deepEqual(told, await next.adapter.getRevision(), `${about}: the answer names its revision`); } else if (operation === 'confirmContentsSuggestions') assert.deepEqual(actual.value.results, expected.value.results, `${about}: results`);
        } else assert.deepEqual(actual.value, expected.value, `${about}: answer`);
      }
      const changed = !equalStoredJson(library, after), reached = await next.adapter.getRevision(), sent = next.notices.slice(noticed).filter(notice => notice.changed.length);
      assert.equal(reached.epoch - revision.epoch <= 1, true, `${about}: at most one revision`); if (changed) assert.equal(reached.epoch, revision.epoch + 1, `${about}: one revision`); if (expected.error !== undefined) assert.equal(reached.epoch, revision.epoch, `${about}: a refused change has no revision`);
      assert.equal(sent.length, changed ? 1 : 0, `${about}: notices`); assert.equal(writer.notices() - expectedNotices, changed ? 1 : 0, about); if (sent.length) assert.equal(sent[0].revision.epoch, reached.epoch, about);
      if (step % 5 === 0) assert.deepEqual(json(inOrder({ canonicalItems: rebuildCanonicalItems(now.providerItems, now.manualMatchDecisions, now.canonicalItems, now.editionSeparations) })), { canonicalItems: now.canonicalItems }, `${about}: complete calculation`);
      if (step % 50 === 0) { await next.adapter.finishLookupKeys(); await inspect(next); assert.deepEqual(json(inOrder(validateDatabase(structuredClone(now)))), now, 'the library passes the complete validator unchanged'); }
      library = now; preferences = writer.preferences() ? validateUiPreferences(writer.preferences()) : defaultUiPreferences(); for (const edition of Object.values(now.canonicalItems)) widest = Math.max(widest, edition.providerItemIds.length);
    }
    return { steps, titles: Object.keys(library.providerItems).length, ...counts, widestEdition: widest, operations: Object.keys(seen).length, seen };
  },
};
export const addGroups = more => Object.assign(groups, more);
export { clock, drawing, outcome, json, released, CLIENT, PERSONAL_CHANGES };
export const tick = (ms = 1000) => { clock += ms; };
globalThis.runPersonal = async (name, options = {}) => { const started = performance.now(); try { return { ...await groups[name](options), seconds: +((performance.now() - started) / 1000).toFixed(1) }; } catch (error) { throw Error(String(error.stack).split("\n").slice(0, 7).join("\n")); } };
globalThis.personalReady = true;
