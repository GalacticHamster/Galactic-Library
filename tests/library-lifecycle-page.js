// SPDX-License-Identifier: GPL-3.0-or-later
// Browser part of the library lifecycle tests: moving, restore, clear, repair and the way back.
// Synthetic data in a disposable profile only.
import { assert, validReadingState } from './storage-contract.js';
import { inspect } from './indexeddb-adapter-page.js';
import { libraryStorageArea } from '../src/background/private-storage.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createLibraryLifecycle, KEEP_DAYS, LIFECYCLE_KEYS, libraryKind } from '../src/background/library-lifecycle.js';
import { deleteClearNote, deleteLibraryDatabase, generationState, libraryDatabaseName, listLibraryGenerations, readClearNote } from '../src/background/library-database.js';
import { unpackLibrary } from '../src/lib/library-copy.js';
import { equalStoredJson } from '../src/lib/data-equality.js';
import { validateDatabase } from '../src/lib/models.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';
import { createIndexedDbStoreAdapter } from '../src/background/indexeddb-library.js';
import { completeProviderSnapshot, completedScope } from '../src/lib/provider-snapshot.js';
import { PROVIDER_SOURCES } from '../src/lib/metadata-validation.js';

const real = libraryStorageArea(chrome, indexedDB), KEY = 'galacticLibraryDatabase', DAY = 864e5, PRIVATE = 'galactic-library-private';
const load = async name => (await fetch(`/tests/${name}.json`)).json();
const copy = value => structuredClone(value), json = value => JSON.parse(JSON.stringify(value));
const { info: INFO, migration: MIGRATION, previous: PREVIOUS, returned: RETURNED, clearing: CLEARING, forgetting: FORGETTING } = LIFECYCLE_KEYS;

// --- A background that can stop, or be refused a write, at any single step ---------------------

/** The steps that save something: extension storage, database transactions and deletions. */
let hook = null;
const refused = () => new DOMException('The background has stopped', 'AbortError');
const { transaction } = IDBDatabase.prototype, { deleteDatabase } = IDBFactory.prototype;
const watched = name => name.startsWith('galactic-library-') && name !== PRIVATE;
IDBDatabase.prototype.transaction = function (stores, mode, options) {
  if (!hook || !watched(this.name)) return transaction.call(this, stores, mode, options);
  if (hook.dead) throw refused(); if (mode !== 'readwrite') return transaction.call(this, stores, mode, options);
  const fault = hook.step('database');
  if (fault === 'reject') throw new DOMException('Synthetic full disk', 'QuotaExceededError'); if (fault === 'crash-before') { hook.dead = true; throw refused(); }
  const own = hook, tx = transaction.call(this, stores, mode, options); if (fault === 'crash-after' || fault === 'lost') tx.addEventListener('complete', () => { own.dead = true; }); return tx;
};
IDBFactory.prototype.deleteDatabase = function (name) {
  if (!hook || !watched(name)) return deleteDatabase.call(this, name);
  if (hook.dead) throw refused(); const fault = hook.step('deletion'); if (fault === 'reject') throw refused(); if (fault === 'crash-before') { hook.dead = true; throw refused(); }
  const own = hook, request = deleteDatabase.call(this, name); if (fault) request.addEventListener('success', () => { own.dead = true; }); return request;
};
/** The database pages are closed by the end of the background; the test does it by hand. */
function control(plan = null) { const own = { count: 0, dead: false, log: [], safe: null, writes: [], step(kind) { own.count++; own.log.push(kind); return plan && own.count === plan.step ? plan.mode : null; } }; return own; }
function faultyArea(own) {
  const alive = () => { if (own.dead) throw Error('The background has stopped'); };
  const write = async (label, apply) => { alive(); const fault = own.step(label); if (fault === 'reject') throw Error('Synthetic write failure'); if (fault === 'crash-before') { own.dead = true; alive(); } await apply(); if (fault === 'lost') throw Error('The answer was lost'); if (fault === 'crash-after') { own.dead = true; alive(); } alive(); };
  // A power failure: extension storage keeps what was flushed and any beginning of the later writes, databases and their deletions stay.
  const saved = (label, name, value) => write(label, async () => { await real[name](value); own.writes.push([name, copy(value)]); });
  if (own.safe) return { flush: () => write('flush', async () => { await real.flush?.(); own.safe = await real.get(null); own.writes = []; }), get: async keys => { alive(); return real.get(keys); }, set: values => saved(`set ${Object.keys(values).join()}`, 'set', values), remove: keys => saved(`remove ${[keys].flat().join()}`, 'remove', keys) };
  return { ...(real.flush ? { flush: () => write('flush', () => real.flush()) } : {}), get: async keys => { alive(); return real.get(keys); }, set: values => write(`set ${Object.keys(values).join()}`, () => real.set(values)), remove: keys => write(`remove ${[keys].flat().join()}`, () => real.remove(keys)) };
}
/** `share`: how much of what was not flushed reached the disk by itself. */
async function cutPower(own, share) {
  await real.remove(Object.keys(await real.get(null))); await real.set(own.safe); const kept = Math.floor(own.writes.length * share); for (const [name, value] of own.writes.slice(0, kept)) await real[name](value); return own.writes.length - kept;
}
const running = [];
function boot({ plan = null, safe = null, ...options } = {}) {
  const own = control(plan); own.safe = safe; const area = faultyArea(own), writer = createStorageWriter(area, Promise.resolve(), { observationCompletions: true, appVersion: () => '1.4.0' });
  const life = createLibraryLifecycle({ area, indexedDB, writer, appVersion: () => '1.4.0', storageManager: null, deletePatience: 400, proven: true, ...options }); hook = own;
  const process = { own, area, writer, life, async end() { own.dead = true; hook = null; await life.close(); } }; running.push(process); return process;
}
async function endAll() { for (const process of running.splice(0)) await process.end(); hook = null; }
async function wipe() { await endAll(); await real.remove(Object.keys(await real.get(null))); for (const generation of await listLibraryGenerations(indexedDB)) await deleteLibraryDatabase(indexedDB, generation); await deleteClearNote(indexedDB); }
async function fresh(stored = {}, options) { await wipe(); if (Object.keys(stored).length) await real.set(copy(stored)); const process = boot(options); await process.life.start(); return process; }

/** The library that a person would see now, found only through what the library key says. */
async function current(process) {
  const value = (await real.get({ [KEY]: null }))[KEY], kind = libraryKind(value);
  if (kind === 'marker') { const { library, damaged } = await (await process.life.openLibrary()).readLibrary(); assert.equal(damaged.length, 0, 'every record is readable'); return library; }
  return kind === 'none' ? null : process.writer.execute('getDatabase');
}
const same = (left, right, message) => { if (!equalStoredJson(json(left), json(right))) { const keys = Object.keys({ ...left, ...right }).filter(key => !equalStoredJson(json(left?.[key] ?? null), json(right?.[key] ?? null))); throw Error(`${message}: differs in ${keys.join() || 'order'}`); } };
const databases = async () => (await listLibraryGenerations(indexedDB)).sort();
async function send(life, backup) { const text = JSON.stringify(backup), { token, maxChunkBytes } = life.beginRestore({ totalBytes: text.length }); for (let at = 0, index = 0; at < text.length; at += maxChunkBytes, index++) life.appendRestore(token, index, text.slice(at, at + maxChunkBytes)); return token; }
async function refuses(work, code) { let error = null; try { await work; } catch (reason) { error = reason; } if (error?.code !== code) throw Error(`expected ${code}, received ${error ? `${error.code}: ${error.stack}` : 'no refusal'}`); }
const YES = { confirmed: true };
/** A changed library stands for work done after the move. */
async function edit(process, progress = 50) {
  const adapter = await process.life.openLibrary(); if (!adapter) throw Object.assign(Error('The library is not in the database.'), { code: 'storage-not-found' }); const item = (await adapter.queryItems({ limit: 1 })).items[0];
  await adapter.runTransaction({ stores: ['userData'], reason: 'test' }, tx => tx.put('userData', { kind: 'readingStates', ref: item.recordRef, value: validReadingState('reading', progress, crypto.randomUUID()) }));
  return (await adapter.readLibrary()).library;
}
async function moved(stored) { const process = await fresh(stored); await process.life.migrate(); return process; }
const damageTitle = async generation => { const database = await new Promise((resolve, reject) => { const request = indexedDB.open(libraryDatabaseName(generation)); request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); try { const tx = transaction.call(database, ['items'], 'readwrite'), store = tx.objectStore('items'), finished = new Promise(done => { tx.oncomplete = done; }); const all = await new Promise(done => { const request = store.getAll(); request.onsuccess = () => done(request.result); }); const row = all.at(-1); store.put({ ...row, title: 42 }); await finished; return row; } finally { database.close(); } };

let states, other;
async function prepare() { states ??= await load('states'); other ??= parseBackup(json(createBackup(validateDatabase((await load('libraries')).current)))); return states; }

const groups = {
  /** State as released versions left it, with pending observations and interrupted work. */
  async moving() {
    const seen = {};
    for (const [version, stored] of Object.entries(await prepare())) {
      const process = await fresh(stored, { now: () => Date.now() + DAY }); let before; try { before = json(await process.writer.execute('getDatabase')); } catch (error) { throw Error(`${version}: ${error.message}`); }
      const settings = await real.get(null); delete settings[KEY];
      const result = await process.life.migrate(); assert.equal(result.moved, true, version);
      const after = json(await current(process)), expected = copy(before); let cancelled = 0;
      for (const holder of [...Object.values(expected.providerProfiles).map(row => row.state), ...Object.values(expected.providers)]) if (holder.syncHealth?.status === 'running') cancelled++;
      if (!cancelled) same(after, expected, `${version}: everything is kept`); else for (const key of Object.keys(expected)) if (!['providers', 'providerProfiles'].includes(key)) same(after[key], expected[key], `${version}: ${key} is kept`);
      const value = await real.get(null); same(await unpackLibrary(value[PREVIOUS]), after, `${version}: the copy equals the library`);
      for (const key of ['galacticLibraryAllowedExternalClientIds', 'googleBooksApiKey', 'galacticPurchaseSync', 'galacticPurchaseSharing', 'galacticHamsterAppearance', 'galacticLibraryInstallSecret', 'galacticLibraryUiPreferences', 'galacticLibraryReminderNotifications']) if (settings[key] !== undefined) same(value[key], settings[key], `${version}: ${key} stays`);
      assert.deepEqual(Object.keys(value).filter(key => /observation|providerChecks/iu.test(key) && value[key] !== null), [], `${version}: settled work is not left behind`);
      await inspect({ generation: value[KEY].generation }); assert.deepEqual(await databases(), [value[KEY].generation]);
      const again = boot(); await again.life.start(); same(await current(again), after, `${version}: unchanged after a restart`); assert.deepEqual(await again.life.migrate(), { moved: false, reason: 'already-moved' });
      await again.life.finishLookupKeys(); await inspect({ generation: value[KEY].generation }); seen[version] = { titles: result.items, cancelled };
    }
    const empty = await fresh(); await empty.life.migrate(); assert.equal(Object.keys((await current(empty)).providerItems).length, 0, 'an empty library can be moved as well');
    return seen;
  },
  async refusals() {
    const stored = (await prepare()).current, library = json(await (await fresh(stored)).writer.execute('getDatabase')), check = async (process, message) => { same(await current(process), library, message); assert.equal(libraryKind((await real.get({ [KEY]: null }))[KEY]), 'library', message); };
    // Work that is still running is not interrupted.
    let process = await fresh({ ...stored, galacticLibraryProviderScans: { steam: { attemptRef: crypto.randomUUID(), startedAt: new Date().toISOString() } } }); await refuses(process.life.migrate(), 'active-work'); await check(process, 'a running scan'); assert.deepEqual(await databases(), []);
    process = await fresh(stored);
    const scanKey = 'galacticLibraryProviderScans', getBeforeScan = process.area.get;
    let concurrentScan;
    process.area.get = async keys => {
      const result = await getBeforeScan(keys);
      if (!concurrentScan && Object.keys(keys ?? {}).length === 1 && Object.hasOwn(keys, scanKey)) {
        const steam = library.providerProfiles[library.providers.steam.activeProfileId];
        // Let the first migration check see its old snapshot, then start a real scan.
        concurrentScan = process.writer.beginProviderScan('steam', steam.nickname, 'full', false, 1, steam.profileId);
        await concurrentScan;
      }
      return result;
    };
    await refuses(process.life.migrate(), 'active-work');
    const startedScan = await concurrentScan;
    assert.equal((await real.get({ [scanKey]: {} }))[scanKey].steam.scanToken, startedScan.scanToken);
    assert.equal(libraryKind((await real.get({ [KEY]: null }))[KEY]), 'library');
    assert.deepEqual(await databases(), []);
    // Not enough space according to the browser, then a browser that does not answer.
    process = await fresh(stored, { storageManager: { estimate: async () => ({ quota: 1000, usage: 900 }) } }); await refuses(process.life.migrate(), 'space'); await check(process, 'too little space'); assert.deepEqual(await databases(), []); assert.equal((await process.life.state()).migration.failures, 1);
    process = await fresh(stored, { storageManager: { estimate: async () => { throw Error('no'); }, persisted: async () => false, persist: async () => false } }); assert.equal((await process.life.migrate()).moved, true); assert.equal((await process.life.state()).protected, false, 'a refused protection is noted and stops nothing');
    process = await fresh(stored, { storageManager: { persisted: async () => false, persist: () => new Promise(() => {}) } }); assert.equal((await process.life.migrate()).moved, true, 'an unanswered protection request stops nothing'); assert.equal((await process.life.state()).protected, null);
    // The library changes during the copy, for example through an older page.
    process = await fresh(stored, { onProgress: ({ phase }) => { if (phase === 'checking') void real.set({ galacticLibraryProviderScans: { gog: { attemptRef: 'late', startedAt: new Date().toISOString() } } }); } }); await refuses(process.life.migrate(), 'changed'); assert.deepEqual(await databases(), []);
    assert.equal(libraryKind((await real.get({ [KEY]: null }))[KEY]), 'library');
    // Three failures end the automatic attempts, not the possibility to try again.
    process = await fresh(stored); let failingStep = 1; { const counting = await fresh(stored); counting.own.count = 0; counting.own.log.length = 0; await counting.life.migrate(); failingStep = counting.own.log.indexOf('database') + 1; process = await fresh(stored); } for (let round = 0; round < 3; round++) { const failing = boot({ plan: { step: failingStep, mode: 'reject' } }); await failing.life.migrate({ automatic: true }).then(() => { throw Error('should fail'); }, () => {}); await check(failing, 'a failed attempt'); }
    process = boot(); await process.life.start(); assert.deepEqual(await process.life.migrate({ automatic: true }), { moved: false, reason: 'failed-before' }); assert.deepEqual(await databases(), [], 'and nothing of them stays'); assert.equal((await process.life.migrate()).moved, true);
    // One operation at a time.
    process = await fresh(stored); const first = process.life.migrate(); await refuses(process.life.clear(YES), 'busy'); await first; await refuses(process.life.clear(), 'needs-confirmation');
    // Without room for the copy the move waits, and continues with a verified complete backup.
    const full = process => { const { set } = process.area; process.area.set = values => (values[PREVIOUS] ? Promise.reject(new DOMException('full', 'QuotaExceededError')) : set(values)); return process; };
    process = full(await fresh(stored)); await refuses(process.life.migrate(), 'space-copy'); await check(process, 'no room for the copy'); assert.deepEqual(await databases(), []);
    await refuses(send(process.life, createBackup(other)).then(backupToken => process.life.migrate({ backupToken })), 'backup-mismatch'); await check(process, 'a different backup');
    assert.equal((await process.life.migrate({ backupToken: await send(process.life, createBackup(library)) })).withoutCopy, true); assert.equal((await process.life.state()).previous, null); same(await current(process), library, 'moved without a copy');
    // A record that was stored differently is noticed before anything is decided, and so is a damaged copy.
    process = await fresh(stored); const { add } = IDBObjectStore.prototype; let altered = 0; IDBObjectStore.prototype.add = function (row) { return add.call(this, this.name === 'items' && !altered++ ? { ...row, title: row.title + ' altered' } : row); };
    try { await refuses(process.life.migrate(), 'verification'); } finally { IDBObjectStore.prototype.add = add; } assert.ok(altered); await check(process, 'a wrong copy'); assert.deepEqual(await databases(), []); assert.equal((await process.life.state()).migration.error.code, 'verification');
    { process = await fresh(stored); const { set } = process.area; process.area.set = values => set(values[PREVIOUS] ? { ...values, [PREVIOUS]: { ...values[PREVIOUS], content: values[PREVIOUS].content.slice(0, -8) } } : values); await refuses(process.life.migrate(), 'verification'); await check(process, 'a damaged copy'); assert.deepEqual(await databases(), []); }
    // Neither the answer of the deciding write nor the stored value can be read: nothing is claimed and nothing is deleted.
    { process = await fresh(stored); const { set, get } = process.area; let silent = false; process.area.set = async values => { await set(values); if (values[KEY]) { silent = true; throw Error('no answer'); } }; process.area.get = async keys => { if (silent) throw Error('no answer'); return get(keys); }; await refuses(process.life.migrate(), 'unconfirmed'); assert.equal((await databases()).length, 1); process = boot(); await process.life.start(); same(await current(process), library, 'what was stored decides'); assert.equal((await process.life.state()).status, 'active'); }
    // Values this version does not know are left alone.
    for (const [kind, value] of [['newer', { schemaVersion: 16 }], ['newer', { schemaVersion: 15, storage: 'other' }], ['unknown', { providerItems: {} }], ['unknown', 'text']]) { process = await fresh({ [KEY]: value }); assert.equal((await process.life.state()).status, kind); await refuses(process.life.migrate(), 'not-movable'); same((await real.get({ [KEY]: null }))[KEY], value, 'unchanged'); await process.life.restore(await send(process.life, createBackup(other)), YES); same(await current(process), other, 'and never stand in the way of a restore'); }
    return {};
  },
  /** Every single saved step of every operation, refused, answered too late, or the last one before the end. */
  async interruptions({ operation, modes = ['reject', 'lost', 'crash-before', 'crash-after'], power = false }) {
    const shares = [0, 0.5, 0.99]; if (power) modes = shares.map(share => `power, ${share} saved`); let lost = 0; const safely = async () => (power ? { safe: await real.get(null) } : {});
    const stored = (await prepare()).current, base = json(await (await fresh(stored)).writer.execute('getDatabase')), backup = createBackup(other), nothing = null;
    const operations = {
      migrate: { setup: () => fresh(stored), run: process => process.life.migrate(), before: () => base, after: () => base, end: 'marker' },
      restore: { setup: () => moved(stored), run: async process => process.life.restore(await send(process.life, backup), { ...YES, expected: await process.life.currentToken() }), before: () => base, after: () => other, end: 'marker' },
      'restore-old': { setup: () => fresh(stored), run: async process => process.life.restore(await send(process.life, backup), YES), before: () => base, after: () => other, end: 'marker' },
      clear: { setup: () => moved(stored), run: process => process.life.clear(YES), before: () => base, after: () => nothing, end: 'none' },
      prepare: { setup: async () => { const process = await moved(stored); process.changed = json(await edit(process)); return process; }, run: async (process, { changed }) => process.life.prepareForOlderVersion(await send(process.life, createBackup(changed)), YES), before: ({ changed }) => changed, after: ({ changed }) => changed, end: 'library' },
      previous: { setup: async () => { const process = await moved(stored); process.changed = json(await edit(process)); return process; }, run: process => process.life.restorePrevious(YES), before: ({ changed }) => changed, after: () => base, end: 'marker' },
      repair: { setup: async () => { const process = await moved(stored); await process.life.close(); process.lost = await damageTitle((await real.get({ [KEY]: null }))[KEY].generation); return process; }, run: async process => { const { expected } = await process.life.previewRepair(); return process.life.repair({ ...YES, expected }); }, before: null, after: null, end: 'marker' },
      'older-clear': { setup: async () => { const process = await moved(stored); await real.remove([KEY]); return process; }, run: process => process.life.start(), before: () => nothing, after: () => nothing, end: 'none' },
    }[operation];
    const { setup, run, before, after, end } = operations, counting = await setup(), first = boot(await safely()); await run(first, counting); const steps = first.own.count, log = first.own.log; let decided = 0, returned = 0, cases = 0;
    for (const mode of modes) for (let step = 1; step <= steps + (power ? 1 : 0); step++) {
      const context = await setup(), label = `${operation}, step ${step} of ${steps} (${log[step - 1]}), ${mode}`; await context.life.close(); running.splice(running.indexOf(context), 1);
      const process = boot({ plan: { step, mode: power ? 'crash-after' : mode }, ...await safely() }); let outcome; try { outcome = { value: await run(process, context) }; } catch (error) { outcome = { error }; if (!error.code && !/stopped|failure|lost|disk/iu.test(error.message)) throw Error(`${label}: ${error.stack}`); }
      await endAll(); cases++; if (power) lost += await cutPower(process.own, shares[modes.indexOf(mode)]);
      try {
        const next = boot(); await next.life.start(); let kind = libraryKind((await real.get({ [KEY]: null }))[KEY]);
        if (before) {
          const found = await current(next), isAfter = kind === end && (operation !== 'clear' || found === null) && (after(context) === null ? found === null : equalStoredJson(json(found), json(after(context))));
          if (!isAfter) { same(found, before(context), 'the library before the operation'); returned++; } else decided++;
          if (outcome.value && !isAfter && !(power && process.own.dead)) throw Error('reported as finished, but it was not');
          if (outcome.error && outcome.error.code !== 'unconfirmed' && isAfter && ['reject', 'lost'].includes(mode) && end !== 'none' && !process.own.dead) throw Error(`reported as failed (${outcome.error.message}), but it was finished`);
          if (!isAfter) { if (end !== 'none' || kind !== 'none') await run(next, context); kind = libraryKind((await real.get({ [KEY]: null }))[KEY]); const last = await current(next); if (after(context) === null) assert.equal(last, null); else same(last, after(context), 'repeating finishes the operation'); }
        } else {
          let now = await (await next.life.openLibrary()).readLibrary(); if (now.damaged.length || context.lost && now.library.providerItems[context.lost.id] !== undefined) { await run(next, context); now = await (await next.life.openLibrary()).readLibrary(); returned++; } else decided++;
          assert.equal(Object.keys(now.library.providerItems).length, Object.keys(base.providerItems).length - 1, 'every readable title is kept');
          const { rows } = await inspect({ generation: (await real.get({ [KEY]: null }))[KEY].generation }); assert.equal(rows.quarantine.filter(row => row.store === 'items' && row.value.recordRef === context.lost.recordRef).length, 1, 'the damaged record is kept once'); assert.ok((await next.life.state()).previous, 'and so is the earlier copy');
        }
        assert.equal(kind, end); const value = await real.get(null);
        await next.life.finishPreparation(); const last = boot(); await last.life.start(); assert.deepEqual(await databases(), end === 'marker' ? [value[KEY].generation] : [], 'no other database is left');
        for (const key of [CLEARING, MIGRATION]) assert.equal((await real.get({ [key]: null }))[key], null, `${key} is finished`); if (end === 'none') for (const key of [INFO, PREVIOUS]) assert.equal((await real.get({ [key]: null }))[key], null);
        if (end === 'marker') await inspect({ generation: value[KEY].generation }); if (operation === 'clear') assert.deepEqual(Object.keys(await real.get(null)).filter(key => !/Observation|observation|galacticPurchaseSharing|galacticHamsterAppearance|InstallSecret|ConsoleBindingMigration|Clearing|Cleared|StorageInfo/u.test(key) && (value[key] ?? null) !== null), [], 'nothing of the library is left');
      } catch (error) { throw Error(`${label}: ${error.message}\n${outcome.error?.message ?? 'finished'}\n${error.stack}`); }
    }
    return { steps, cases, before: returned, after: decided, ...(power ? { lostWrites: lost } : {}) };
  },
  /** An account that is removed also leaves the copy of the previous library and a library that is only kept, wherever the background ends. */
  async forgetting({ modes = ['reject', 'lost', 'crash-before', 'crash-after'], power = false } = {}) {
    const shares = [0, 0.5, 0.99]; if (power) modes = shares.map(share => `power, ${share} saved`); const safely = async () => (power ? { safe: await real.get(null) } : {});
    const stored = (await prepare()).current, base = json(await (await fresh(stored)).writer.execute('getDatabase')), account = Object.values(base.providerProfiles).find(entry => Object.values(base.providerItems).some(item => item.profileId === entry.profileId)), { profileId } = account;
    // One library was moved, an older version saved one again, and that one was moved as well: a current library, a copy, and a library that is only kept.
    const setup = async () => { const first = await moved(stored); await first.life.close(); await real.set({ [KEY]: base }); const next = boot(); await next.life.start(); await next.life.migrate(); assert.equal((await databases()).length, 2); await endAll(); };
    const run = async process => { const operations = await process.life.operations(), { dependencyStamp } = await operations.execute('previewProviderProfileRemoval', [profileId]); await operations.execute('removeProviderProfile', [profileId, dependencyStamp, true]); await process.life.settled(); };
    const places = async process => { const value = await real.get(null), copied = value[PREVIOUS] ? JSON.stringify(await unpackLibrary(value[PREVIOUS])).includes(profileId) : false, kept = []; for (const generation of await databases()) if (generation !== value[KEY].generation) { const adapter = createIndexedDbStoreAdapter({ indexedDB, generation, settingsArea: real }); try { kept.push(JSON.stringify((await adapter.readLibrary()).library).includes(profileId)); } finally { await adapter.close(); } } return { current: JSON.stringify(await current(process)).includes(profileId), copied, kept: kept.some(Boolean), note: Boolean(value[FORGETTING]) }; };
    await setup(); const counting = boot(await safely()); await counting.life.start(); counting.own.count = 0; await run(counting); const steps = counting.own.count; assert.deepEqual(await places(counting), { current: false, copied: false, kept: false, note: false }); assert.ok((await counting.life.state()).previous, 'the copy stays, without the account'); let before = 0, after = 0;
    for (const mode of modes) for (let step = 1; step <= steps + (power ? 1 : 0); step++) {
      await setup(); const process = boot({ plan: { step, mode: power ? 'crash-after' : mode }, ...await safely() }); let finished = false; await run(process).then(() => { finished = true; }, () => {}); await endAll(); if (power) await cutPower(process.own, shares[modes.indexOf(mode)]); const next = boot(); await next.life.start(); const found = await places(next), about = `step ${step} of ${steps}, ${mode}: ${JSON.stringify(found)}`; if (finished && !process.own.dead) assert.equal(found.current, false, `reported as removed; ${about}`);
      if (found.current) { before++; assert.deepEqual(found, { current: true, copied: true, kept: true, note: false }, about); await run(next); assert.deepEqual(await places(next), { current: false, copied: false, kept: false, note: false }, about); } else { after++; assert.deepEqual(found, { current: false, copied: false, kept: false, note: false }, about); }
      const last = boot(); await last.life.start(); assert.equal((await places(last)).current, false, about);
    }
    return { steps, cases: before + after, before, after };
  },
  /** Unfinished work when the library is repaired or prepared for an older version. */
  async jobs() {
    const stored = (await prepare()).current, SCANS = 'galacticLibraryProviderScans', titles = 900;
    const interrupted = async () => {
      const first = await moved(stored), operations = await first.life.operations(), library = await current(first), account = Object.values(library.providerProfiles).find(entry => entry.provider === 'steam' && library.providers.steam.activeProfileId === entry.profileId); const scan = await operations.execute('beginProviderScan', ['steam', account.nickname, 'full', false, 1, account.profileId]);
      const values = Array.from({ length: titles }, (_, n) => ({ provider: 'steam', providerItemId: String(900000 + n), title: `Imported ${n}`, mediaType: 'game', ownership: 'owned', metadata: { source: PROVIDER_SOURCES.steam, steamAppId: String(900000 + n) } })), at = new Date().toISOString(), args = ['steam', values, { syncMode: 'full', fullSyncAt: at }, completeProviderSnapshot('steam', values, [completedScope('library', titles, titles, 'reported-count')]), scan.scanToken, 1]; await endAll();
      return { args, before: Object.keys(library.providerItems).length };
    };
    const planned = async process => (await (await process.life.openLibrary()).readMany({ rows: (tx, answer) => answer(tx.objectStore('work').getAllKeys()) }, ['work'])).rows.filter(key => key[0] === 'import').length;
    // The background ends when the whole result is saved as a plan and some titles have arrived.
    const { args, before } = await interrupted(); let step = 3, process; for (;; step++) { process = boot({ plan: { step, mode: 'crash-after' } }); await (await process.life.operations()).execute('commitProviderScan', structuredClone(args)).then(() => { throw Error('It did not stop.'); }, () => {}); await endAll(); process = boot(); await process.life.start(); if (await planned(process) && Object.keys((await current(process)).providerItems).length > before) break; }
    const between = Object.keys((await current(process)).providerItems).length; assert.ok(between < before + titles);
    // Preparing for an older version first finishes what was completely received.
    const text = json(await current(process)); await refuses(send(process.life, createBackup(text)).then(token => process.life.prepareForOlderVersion(token, YES)), 'backup-mismatch'); assert.equal(await planned(process), 0); const complete = json(await current(process)); assert.equal(Object.values(complete.providerItems).filter(item => item.title.startsWith('Imported ')).length, titles); assert.equal(complete.providers.steam.syncHealth.status, 'succeeded');
    await process.life.prepareForOlderVersion(await send(process.life, createBackup(complete)), YES); const value = await real.get(null); assert.equal(libraryKind(value[KEY]), 'library'); assert.deepEqual(value[SCANS] ?? {}, {}); same(await current(process), complete, 'and the older version finds it');
    // A repair keeps the state of a paused job and gives nothing back from an older state.
    process = await moved(stored); let operations = await process.life.operations(); const job = await operations.execute('startGoogleBooksEnrichmentJob', []); await process.life.close(); await damageTitle((await real.get({ [KEY]: null }))[KEY].generation); await endAll(); process = boot(); await process.life.start(); const { expected } = await process.life.previewRepair(); await process.life.repair({ ...YES, expected }); operations = await process.life.operations(); same(await operations.execute('getGoogleBooksEnrichmentJob', []), job, 'the job is still there');
    // A running scan is not interrupted by the preparation.
    process = await moved(stored); operations = await process.life.operations(); const now = await current(process), steam = now.providerProfiles[now.providers.steam.activeProfileId]; await operations.execute('beginProviderScan', ['steam', steam.nickname, 'full', false, 1, steam.profileId]); await refuses(send(process.life, createBackup(json(await current(process)))).then(token => process.life.prepareForOlderVersion(token, YES)), 'active-work'); return { step, between: between - before };
  },
  /** Data that must never come back by itself. */
  async leftovers() {
    const stored = (await prepare()).current; let process = await moved(stored); const base = json(await edit(process)), former = (await real.get({ [KEY]: null }))[KEY].generation; await process.life.close();
    // An older version restored a different library without preparation.
    await real.set({ [KEY]: json(other) }); process = boot(); assert.deepEqual(await process.life.start(), { leftovers: 1 }); same(await current(process), other, 'the restored library decides'); let state = await process.life.state(); assert.equal(state.leftovers[0].generation, former); assert.equal(state.previous, null, 'the copy of the replaced library is gone');
    await process.life.migrate({ automatic: true }); same(await current(process), other, 'and is the one that is moved'); assert.equal((await process.life.state()).leftovers.length, 1);
    same(validateDatabase((await process.life.exportLeftover(former)).database).providerItems, base.providerItems, 'the leftover can be exported'); await refuses(process.life.restoreLeftover(former), 'needs-confirmation');
    await process.life.restoreLeftover(former, YES); same(await current(process), base, 'and restored when asked'); assert.equal((await databases()).length, 1);
    // Restored with the older controls while the background runs: found once, not read again for every operation, and moved again when asked.
    { const one = await moved(stored); await real.set({ [KEY]: json(other) }); const { get } = one.area; let reads = 0; one.area.get = keys => { if (JSON.stringify(keys).includes(KEY)) reads++; return get(keys); };
      for (let round = 0; round < 3; round++) for (const ask of ['personalChanges', 'matching', 'operations', 'currentStorage']) assert.equal(await one.life[ask](), null, 'the restored library decides at once');
      assert.equal(reads, 1, 'the complete library is read once'); const asked = []; let moving = true; const during = (async () => { while (moving) { asked.push(await one.life.currentStorage()); await new Promise(done => setTimeout(done)); } })();
      await one.life.migrate(); moving = false; await during; assert.ok(await one.life.currentStorage(), 'the moved library is found again'); assert.ok(await one.life.operations()); same(await current(one), other, 'and is the restored one'); }
    // It disappears by itself after its time, and at once when asked.
    const again = async () => { const one = await moved(stored), generation = (await real.get({ [KEY]: null }))[KEY].generation; await one.life.close(); await real.set({ [KEY]: json(other) }); const next = boot(); await next.life.start(); return generation; };
    await again(); process = boot({ now: () => Date.now() + (KEEP_DAYS - 1) * DAY }); await process.life.start(); assert.equal((await databases()).length, 1, 'kept until then'); process = boot({ now: () => Date.now() + (KEEP_DAYS + 1) * DAY }); await process.life.start(); assert.deepEqual(await databases(), []); same(await current(process), other, 'nothing else changed');
    const generation = await again(); process = boot(); await process.life.deleteLeftover(generation, YES); assert.deepEqual(await databases(), []);
    // Cleared in the older version afterwards: nothing may return.
    await again(); await real.remove([KEY]); process = boot(); assert.equal((await process.life.start()).finished, 'older-clear'); assert.deepEqual(await databases(), []); assert.equal((await process.life.state()).status, 'empty');
    // The browser lost its extension storage, but the database is still there.
    process = await moved(stored); await process.life.close(); await real.remove(Object.keys(await real.get(null))); process = boot(); await process.life.start(); state = await process.life.state(); assert.equal(state.status, 'empty'); assert.equal(state.leftovers.length, 1, 'offered, not used');
    // The marker of a restore was lost with the power: it names the former database, which is deleted. The restored one is offered.
    process = await moved(stored); { const former = await real.get(null); await process.life.restore(await send(process.life, createBackup(other)), YES); await process.life.close(); await real.set({ [KEY]: former[KEY], [INFO]: former[INFO] }); process = boot(); await process.life.start(); const lost = await process.life.state(); assert.equal(lost.status, 'missing'); assert.equal(lost.leftovers.length, 1); await process.life.restoreLeftover(lost.leftovers[0].generation, YES); same(await current(process), other, 'the restored library is still there'); }
    // A move that ended before the marker, followed by a clear in the older version.
    process = await fresh(stored); const half = boot({ plan: { step: 8, mode: 'crash-after' } }); await half.life.migrate().catch(() => {}); await endAll(); await real.remove([KEY]); process = boot(); await process.life.start(); assert.deepEqual(await databases(), []); const value = await real.get(null); assert.ok(!value[MIGRATION] && !value[PREVIOUS], 'no trace of the cleared library');
    // The copy expires.
    process = await moved(stored); assert.ok((await process.life.state()).previous); same(validateDatabase((await process.life.exportPrevious()).database).providerItems, validateDatabase((await current(process))).providerItems, 'the copy can be exported'); process = boot({ now: () => Date.now() + (KEEP_DAYS + 1) * DAY }); await process.life.start(); assert.equal((await process.life.state()).previous, null); await refuses(process.life.restorePrevious(YES), 'missing');
    process = await moved(stored); await process.life.deletePrevious(YES); assert.equal((await process.life.state()).previous, null);
    return {};
  },
  /** A database that does not open is not the same as one that is gone or damaged. */
  async access() {
    const stored = (await prepare()).current; let process = await moved(stored); const base = json(await current(process)), { generation } = (await real.get({ [KEY]: null }))[KEY], key = json((await real.get({ [KEY]: null }))[KEY]); await process.life.close();
    const refusing = { open: () => { const request = {}; setTimeout(() => { request.error = new DOMException('Internal error opening backing store', 'UnknownError'); request.onerror?.({}); }, 1); return request; }, deleteDatabase: name => indexedDB.deleteDatabase(name), databases: () => indexedDB.databases() };
    process = boot({ indexedDB: refusing }); await process.life.start(); assert.equal((await process.life.state()).status, 'unavailable'); await refuses(process.life.previewRepair(), 'unavailable'); same((await real.get({ [KEY]: null }))[KEY], key, 'nothing is changed'); assert.deepEqual(await databases(), [generation], 'nothing is deleted'); assert.ok((await real.get({ [PREVIOUS]: null }))[PREVIOUS], 'the copy stays');
    process = boot(); await process.life.start(); same(await current(process), base, 'and the library is complete when the browser answers again');
    // Missing.
    await process.life.close(); await deleteLibraryDatabase(indexedDB, generation); process = boot(); await process.life.start(); assert.equal((await process.life.state()).status, 'missing'); assert.deepEqual(await databases(), [], 'no empty library is created'); await refuses(process.life.previewRepair(), 'missing'); assert.ok((await process.life.state()).previous); await process.life.restorePrevious(YES); same(await current(process), base, 'the earlier copy replaces a missing library when asked');
    // Emptied, then written by a newer version.
    process = await moved(stored); const second = (await real.get({ [KEY]: null }))[KEY].generation; await process.life.close(); const emptied = await new Promise(done => { const request = indexedDB.open(libraryDatabaseName(second)); request.onsuccess = () => done(request.result); }); const tx = transaction.call(emptied, ['meta'], 'readwrite'); tx.objectStore('meta').clear(); await new Promise(done => { tx.oncomplete = done; }); emptied.close();
    process = boot(); await process.life.start(); assert.equal((await process.life.state()).status, 'damaged'); const preview = await process.life.previewRepair(); assert.equal(preview.items, Object.keys(base.providerItems).length); await process.life.repair({ ...YES, expected: preview.expected }); assert.equal((await process.life.state()).status, 'active'); same((await current(process)).providerItems, base.providerItems, 'titles survive a lost beginning');
    process = await moved(stored); const third = (await real.get({ [KEY]: null }))[KEY].generation; await process.life.close(); await new Promise(done => { const request = indexedDB.open(libraryDatabaseName(third), 99); request.onsuccess = () => { request.result.close(); done(); }; }); process = boot(); await process.life.start(); assert.equal((await process.life.state()).status, 'newer'); assert.deepEqual(await databases(), [third]);
    await process.life.restore(await send(process.life, createBackup(other)), YES); same(await current(process), other, 'a newer database does not block a restore'); assert.equal((await databases()).length, 1);
    return {};
  },
  /** Attempts that end without an answer. The library stays usable in the old place, and the budget survives every restart. */
  async attempts() {
    const stored = (await prepare()).current; let process = await fresh(stored); const base = json(await process.writer.execute('getDatabase')), note = async () => (await real.get({ [MIGRATION]: null }))[MIGRATION], seen = {};
    process.own.count = 0; process.own.log.length = 0; await process.life.migrate(); const log = [...process.own.log], firstNote = log.findIndex(name => name.includes(MIGRATION)) + 1; assert.equal(firstNote, 1, `the attempt is noted before anything else: ${log.join()}`);
    // The background ends right after the note, as when it runs out of memory while reading. Nobody ever answers.
    process = await fresh(stored); let rounds = 0; for (; rounds < 20; rounds++) { process = boot({ plan: { step: 1, mode: 'crash-after' } }); let answer = null; await process.life.migrate({ automatic: true }).then(value => { answer = value; }, () => {}); if (answer) break; await endAll(); process = boot(); await process.life.start(); same(await current(process), base, 'the library stays usable'); await endAll(); }
    assert.equal(rounds, 3, 'three attempts without progress'); assert.equal((await note()).failures, 3); await endAll(); process = boot(); await process.life.start(); let state = await process.life.state(); assert.equal(state.status, 'old'); assert.equal(state.migration.paused, true); assert.equal(state.migration.error.code, 'gave-up'); assert.deepEqual(await databases(), [], 'nothing of them stays');
    for (let round = 0; round < 3; round++) { await endAll(); process = boot(); await process.life.start(); assert.deepEqual(await process.life.migrate({ automatic: true }), { moved: false, reason: 'failed-before' }, 'a restart does not renew the budget'); }
    assert.equal((await note()).failures, 3); assert.equal((await process.writer.execute('getDatabase')).schemaVersion, 14); assert.equal((await process.life.migrate()).moved, true, 'Move now still works'); same(await current(process), base, 'everything is moved'); assert.equal(await note(), null); seen.withoutProgress = rounds;
    // A copy that gets further each time is worth another attempt, but not without end. Here every attempt saves a little more and is then ended.
    process = await fresh(stored); rounds = 0; for (; rounds < 20; rounds++) { const before = await note(); if (before) await real.set({ [MIGRATION]: { ...before, attempt: { ...before.attempt, written: -1 } } }); process = boot(); await process.life.start(); await endAll(); process = boot({ plan: { step: log.findIndex(name => name === 'database') + 1, mode: 'crash-after' } }); let answer = null; await process.life.migrate({ automatic: true }).then(value => { answer = value; }, () => {}); await endAll(); if (answer) break; assert.ok((await note()).attempt, 'the open attempt is noted'); }
    assert.equal(rounds, 6, 'six interruptions in all'); process = boot(); await process.life.start(); state = await process.life.state(); assert.equal(state.migration.interruptions, 6); assert.equal(state.migration.paused, true); same(await current(process), base, 'still the complete library'); seen.withProgress = rounds;
    // An ordinary end that says nothing about the next attempt costs nothing, and neither does a move that succeeds.
    process = await fresh(stored); for (let round = 0; round < 4; round++) { await real.set({ galacticLibraryProviderScans: { steam: { attemptRef: 'x', startedAt: new Date().toISOString() } } }); await refuses(process.life.migrate({ automatic: true }), 'active-work'); assert.equal(await note(), null); }
    await real.set({ galacticLibraryProviderScans: {} }); assert.equal((await process.life.migrate({ automatic: true })).moved, true); assert.equal(await note(), null);
    // Without the note nothing is started.
    process = await fresh(stored); { const { set } = process.area; process.area.set = values => (values[MIGRATION] ? Promise.reject(new DOMException('full', 'QuotaExceededError')) : set(values)); process.own.log.length = 0; await refuses(process.life.migrate({ automatic: true }), 'not-saved'); assert.ok(!process.own.log.includes('database')); same(await current(process), base, 'nothing happened'); }
    return seen;
  },
  /** A browser that stops answering, at every kind of request a move makes. */
  async stalls() {
    const stored = (await prepare()).current; let process = await fresh(stored); const base = json(await process.writer.execute('getDatabase')), stallMs = 600, never = () => new Promise(() => {}), seen = [];
    const usable = async (process, about) => { const began = performance.now(); await Promise.race([process.writer.runExclusive(async () => {}), new Promise((_, reject) => { setTimeout(() => reject(Error(`${about}: the library is still locked`)), 3000); })]); same(await current(process), base, about); return performance.now() - began; };
    // Extension storage: the request arrives late or never.
    for (const [about, holds] of [['the copy is never confirmed', values => values[PREVIOUS]], ['the note of the copy is never confirmed', values => values[MIGRATION]?.source]]) for (const late of [false, true]) {
      process = await fresh(stored, { stallMs }); const { set } = process.area; let release = null, held = 0; process.area.set = values => { if (!holds(values) || held++) return set(values); return late ? new Promise(done => { release = () => done(set(values)); }) : never(); };
      const from = performance.now(); await refuses(process.life.migrate({ automatic: true }), 'stalled'); assert.ok(performance.now() - from < 8000, about); await usable(process, about); const note = (await real.get({ [MIGRATION]: null }))[MIGRATION]; assert.equal(note.failures, 1, about); assert.equal(note.attempt, undefined); assert.equal(note.generation, undefined, 'a stuck copy is not continued');
      if (release) { release(); await new Promise(done => setTimeout(done, 300)); await usable(process, `${about}, then arrives late`); }
      process.area.set = set; assert.equal((await process.life.migrate()).moved, true); same(await current(process), base, `${about}: moved afterwards`); await endAll(); process = boot(); await process.life.start(); assert.equal((await databases()).length, 1, about); seen.push(about);
    }
    // The database: a transaction that neither completes nor fails. Its connection is let go and the unfinished copy is never used.
    for (const phase of ['copying', 'checking']) { process = await fresh(stored, { stallMs }); const { getAll, put } = IDBObjectStore.prototype; let held = 0;
      IDBObjectStore.prototype[phase === 'copying' ? 'put' : 'getAll'] = function (...args) { const own = phase === 'copying' ? put : getAll, request = own.apply(this, args); if (watched(this.transaction.db.name) && !held && (phase === 'copying' ? args[0]?.key === 'load' : this.name === 'items')) { held = 1; const tx = this.transaction; const spin = () => { try { const next = tx.objectStore('meta' === this.name ? 'meta' : this.name).count(); next.onsuccess = spin; } catch { /* given up */ } }; spin(); if (phase === 'checking') return { set onsuccess(_) {}, set onerror(_) {} }; } return request; };
      try { await refuses(process.life.migrate({ automatic: true }), 'stalled'); } finally { Object.assign(IDBObjectStore.prototype, { getAll, put }); } assert.equal(held, 1); await usable(process, phase); await new Promise(done => setTimeout(done, 300)); assert.deepEqual(await databases(), [], `${phase}: the unfinished copy is gone`); assert.equal((await process.life.migrate()).moved, true); same(await current(process), base, phase); seen.push(phase); }
    // The deciding write: it may still arrive, so nothing is let go and nothing else is written before the answer.
    { const phases = []; process = await fresh(stored, { stallMs, onProgress: ({ phase }) => phases.push(phase) }); const { set } = process.area; let release; process.area.set = values => (values[KEY] ? new Promise(done => { release = () => done(set(values)); }) : set(values)); const moving = process.life.migrate({ automatic: true }); let ended = false; void moving.then(() => { ended = true; }, () => { ended = true; }); for (let round = 0; round < 100 && !phases.includes('waiting'); round++) await new Promise(done => setTimeout(done, 100)); assert.ok(phases.includes('waiting'), 'the page is told'); let written = false; const other = process.writer.runExclusive(async () => { written = true; }); await new Promise(done => setTimeout(done, 300)); assert.equal(ended, false); assert.equal(written, false, 'the lock is kept while the write can still arrive'); release(); assert.equal((await moving).moved, true); await other; same(await current(process), base, 'one library'); seen.push('deciding'); }
    // After the decision a browser that does not answer holds nothing up.
    { process = await fresh(stored, { stallMs }); let decided = false; const { set, flush } = process.area; process.area.set = async values => { if (decided && values.galacticLibraryFlush) return never(); await set(values); if (values[KEY]) decided = true; }; if (flush) process.area.flush = () => (decided ? never() : flush()); assert.equal((await process.life.migrate()).moved, true); same(await current(process), base, 'moved'); await endAll(); process = boot(); await process.life.start(); same(await current(process), base, 'and tidied up at the next start'); assert.equal((await generationState(indexedDB, (await databases())[0])).state.activatedAt !== undefined, true); seen.push('afterwards'); }
    // Slow, but alive: every step takes most of the permitted time, together many times as much.
    { process = await fresh(stored, { stallMs: 2400 }); const { set, get } = process.area, slow = work => new Promise(done => setTimeout(done, 250)).then(work); process.area.set = values => slow(() => set(values)); process.area.get = keys => slow(() => get(keys)); const from = performance.now(); assert.equal((await process.life.migrate()).moved, true); const took = performance.now() - from; assert.ok(took > 2 * 2400, `${took}`); same(await current(process), base, 'a slow move is not given up'); seen.push('slow'); }
    return { seen: seen.length };
  },
  /** Copies that cannot be freed from a removed account at once. */
  async withheld() {
    const stored = (await prepare()).current, base = json(await (await fresh(stored)).writer.execute('getDatabase')), { profileId } = Object.values(base.providerProfiles).find(entry => Object.values(base.providerItems).some(item => item.profileId === entry.profileId)), note = async () => (await real.get({ [FORGETTING]: null }))[FORGETTING];
    const setup = async () => { const first = await moved(stored); await first.life.close(); await real.set({ [KEY]: base }); const next = boot(); await next.life.start(); await next.life.migrate(); const now = (await real.get({ [KEY]: null }))[KEY].generation; return { process: next, kept: (await databases()).find(id => id !== now) }; };
    const remove = async process => { const operations = await process.life.operations(), { dependencyStamp } = await operations.execute('previewProviderProfileRemoval', [profileId]); await operations.execute('removeProviderProfile', [profileId, dependencyStamp, true]); await process.life.settled(); };
    const open = id => new Promise(done => { const request = indexedDB.open(libraryDatabaseName(id)); request.onsuccess = () => done(request.result); });
    // The kept library is locked, so it cannot be cleaned, and another page holds it, so it cannot be deleted.
    let { process, kept } = await setup(); await generationState(indexedDB, kept, { frozen: 'x' }); let page = await open(kept); await remove(process);
    const held = await note(); assert.deepEqual(held.accounts.map(({ profileId, confirmed, copies }) => ({ profileId, confirmed, copies })), [{ profileId, confirmed: true, copies: [kept] }], 'the obligation stays');
    assert.ok(!JSON.stringify(await current(process)).includes(profileId)); const checkRefused = async process => { await refuses(process.life.exportLeftover(kept), 'withheld'); await refuses(process.life.restoreLeftover(kept, YES), 'withheld'); }; await checkRefused(process); page.close(); await endAll();
    // The same with a database that opens but refuses changes and its deletion, over several starts.
    ({ process, kept } = await setup()); const { deleteDatabase: remover } = IDBFactory.prototype, { delete: erase, put } = IDBObjectStore.prototype; const stubborn = () => { IDBObjectStore.prototype.delete = function (...args) { if (this.transaction.db.name === libraryDatabaseName(kept)) throw new DOMException('Locked', 'InvalidStateError'); return erase.apply(this, args); }; IDBFactory.prototype.deleteDatabase = function (name) { if (name === libraryDatabaseName(kept)) throw new DOMException('Locked', 'InvalidStateError'); return remover.call(this, name); }; }, restored = () => { IDBObjectStore.prototype.delete = erase; IDBObjectStore.prototype.put = put; IDBFactory.prototype.deleteDatabase = remover; };
    stubborn(); try {
      await remove(process); assert.deepEqual((await note()).accounts[0].copies, [kept]); assert.equal((await process.life.state()).leftovers.find(entry => entry.generation === kept).withheld, true); await checkRefused(process); assert.ok(!(await process.life.state()).leftovers.some(entry => entry.generation === kept && !entry.withheld), 'never offered');
      const copied = await process.life.exportPrevious(); assert.ok(!JSON.stringify(copied).includes(profileId), 'the copy that was cleaned can be used'); assert.ok(Object.keys(validateDatabase(copied.database).providerItems).length > 0, 'with the other accounts');
      for (let round = 0; round < 2; round++) { await endAll(); process = boot(); await process.life.start(); assert.deepEqual((await note()).accounts[0].copies, [kept], 'after a restart as well'); await checkRefused(process); }
      // The account is added again meanwhile. The old copy is not free from it because of that.
      const adapter = await process.life.openLibrary(); await adapter.runTransaction({ stores: ['accounts'], reason: 'test' }, tx => tx.put('accounts', base.providerProfiles[profileId])).catch(() => {}); await endAll(); process = boot(); await process.life.start(); await checkRefused(process);
    } finally { restored(); }
    await endAll(); process = boot(); await process.life.start(); assert.equal(await note(), null, 'done as soon as it is possible'); assert.ok(!(await databases()).includes(kept) || !JSON.stringify((await process.life.exportLeftover(kept)).database).includes(profileId));
    // A passing fault costs the kept library nothing: it is cleaned at the next attempt, with every other account.
    ({ process, kept } = await setup()); const others = Object.values(base.providerItems).filter(item => item.profileId !== profileId).length; stubborn(); try { await remove(process); } finally { restored(); } await endAll(); process = boot(); await process.life.start(); assert.equal(await note(), null); const left = validateDatabase((await process.life.exportLeftover(kept)).database); assert.ok(!JSON.stringify(left).includes(profileId)); assert.equal(Object.keys(left.providerItems).length, others, 'every other account is kept');
    return { others };
  },
  /** A browser that is not known to save in time: nothing that was replaced is deleted before its time, and a finished Clear cannot be undone by the power. */
  async settling() {
    const stored = (await prepare()).current, options = { proven: false, settleMs: 1500 }; let process = await fresh(stored, options); await process.life.migrate(); const base = json(await current(process)), former = (await real.get({ [KEY]: null }))[KEY].generation;
    await process.life.restore(await send(process.life, createBackup(other)), YES); same(await current(process), other, 'restored'); assert.ok((await databases()).includes(former), 'the replaced database is still there'); assert.deepEqual((await process.life.state()).leftovers, [], 'but not offered');
    await endAll(); process = boot(options); await process.life.start(); assert.ok((await databases()).includes(former), 'also after a restart'); await new Promise(done => setTimeout(done, 2600)); assert.ok(!(await databases()).includes(former), 'then it goes by itself'); same(await current(process), other, 'nothing else changed');
    // Preparing for an older version: not reported as complete before.
    const generation = (await real.get({ [KEY]: null }))[KEY].generation; assert.deepEqual(await process.life.prepareForOlderVersion(await send(process.life, createBackup(await current(process))), YES), { prepared: true, complete: false }); let state = await process.life.state(); assert.equal(state.status, 'prepared-unfinished'); assert.ok(state.waitUntil); assert.equal(await process.life.finishPreparation(), false); assert.ok((await databases()).includes(generation));
    await new Promise(done => setTimeout(done, 2200)); state = await process.life.state(); assert.equal(state.status, 'prepared'); assert.equal(state.waitUntil, undefined); assert.deepEqual(await databases(), []);
    // Kept instead: the database that was still waiting is not offered as an earlier library.
    process = await fresh(stored, options); await process.life.migrate(); await process.life.prepareForOlderVersion(await send(process.life, createBackup(await current(process))), YES); await process.life.cancelPreparation(); await process.life.migrate(); assert.deepEqual((await process.life.state()).leftovers, []); same(await current(process), base, 'kept');
    // For 1.2.0 as well: the state names the unfinished deletion although the conversion is complete.
    process = await fresh(stored, options); await process.life.migrate(); await process.life.prepareForOlderVersion(await send(process.life, createBackup(await current(process))), { ...YES, version: '1.2.0' }); await real.set({ galacticLibraryDowngradePrepared: { format: 1, transactionId: crypto.randomUUID(), preparedAt: new Date().toISOString() } }); assert.equal((await process.life.state()).status, 'prepared-legacy-unfinished'); await new Promise(done => setTimeout(done, 2200)); assert.equal((await process.life.state()).status, 'prepared-legacy');
    if (real.flush) return { firefox: true };
    // Cleared, reported, and then the power takes everything back that extension storage was told since.
    for (const place of ['new', 'old']) { process = await fresh(stored, options); if (place === 'new') await process.life.migrate(); await process.life.close(); const before = await real.get(null); process = boot(options); await process.life.start(); assert.deepEqual(await process.life.clear(YES), { cleared: true, remaining: 0 }); assert.ok(await readClearNote(indexedDB)); await endAll(); await real.remove(Object.keys(await real.get(null))); await real.set(before); process = boot(options); assert.equal((await process.life.start()).finished, 'clear', place); assert.equal(await current(process), null, `${place}: it stays cleared`); assert.deepEqual(await databases(), []); assert.equal((await process.life.state()).previous, null);
      // A library that is started afterwards is safe, and the note ends.
      await real.set({ [KEY]: json(other) }); await endAll(); process = boot(options); await process.life.start(); same(await current(process), other, 'a new library is not cleared'); await new Promise(done => setTimeout(done, 1700)); await endAll(); process = boot(options); await process.life.start(); assert.equal(await readClearNote(indexedDB), null); same(await current(process), other, 'nor later'); }
    process = await moved(stored); await process.life.clear(YES); assert.equal(await readClearNote(indexedDB), null, 'a proven browser needs it only during the Clear'); return {};
  },
  async concurrency() {
    const stored = (await prepare()).current; let process = await moved(stored); const base = json(await current(process)), { generation } = (await real.get({ [KEY]: null }))[KEY];
    // A page that does not let go of its connection.
    const page = await new Promise(done => { const request = indexedDB.open(libraryDatabaseName(generation)); request.onsuccess = () => done(request.result); });
    await process.life.restore(await send(process.life, createBackup(other)), YES); same(await current(process), other, 'a blocked deletion does not undo a restore'); assert.equal((await real.get({ [INFO]: null }))[INFO].cleanup[0], generation, 'the rest stays listed');
    page.close(); await new Promise(done => setTimeout(done, 200)); process = boot(); await process.life.start(); assert.equal((await databases()).length, 1); assert.deepEqual((await real.get({ [INFO]: null }))[INFO].cleanup, []);
    const second = (await real.get({ [KEY]: null }))[KEY].generation, holding = await new Promise(done => { const request = indexedDB.open(libraryDatabaseName(second)); request.onsuccess = () => done(request.result); });
    assert.deepEqual(await process.life.clear(YES), { cleared: true, remaining: 1 }); assert.equal(await current(process), null); await real.set({ [KEY]: base }); process = boot(); await process.life.start(); same(await current(process), base, 'a library started meanwhile is not cleared again'); holding.close(); await new Promise(done => setTimeout(done, 200)); process = boot(); await process.life.start(); assert.deepEqual(await databases(), []); same(await current(process), base, 'nor later');
    // Preparing while a page is open: the older version should not be installed yet.
    process = await moved(stored); const third = (await real.get({ [KEY]: null }))[KEY].generation, open = await new Promise(done => { const request = indexedDB.open(libraryDatabaseName(third)); request.onsuccess = () => done(request.result); });
    assert.deepEqual(await process.life.prepareForOlderVersion(await send(process.life, createBackup(await current(process))), YES), { prepared: true, complete: false }); assert.equal((await process.life.state()).status, 'prepared-unfinished'); open.close(); await new Promise(done => setTimeout(done, 200)); assert.equal(await process.life.finishPreparation(), true); assert.equal((await process.life.state()).status, 'prepared');
    // Changes from another page while the library is replaced: saved before the review, or refused, never lost silently.
    let refusedSaves = 0, savedBefore = 0;
    for (let round = 0; round < 6; round++) {
      process = await moved(stored); const token = await send(process.life, createBackup(await current(process))), expected = await process.life.currentToken(), writes = []; let going = true;
      const saving = (async () => { while (going) { try { await edit(process); writes.push('saved'); } catch (error) { if (!['storage-conflict', 'storage-aborted', 'storage-not-found'].includes(error.code)) throw error; writes.push('refused'); if (error.code === 'storage-not-found') return; } await new Promise(done => setTimeout(done, round)); } })().catch(error => writes.push(error));
      let outcome; try { outcome = round % 2 ? await process.life.prepareForOlderVersion(token, YES) : await process.life.restore(token, { ...YES, expected }); } catch (error) { outcome = error; } going = false; await saving;
      assert.ok(!writes.some(entry => entry instanceof Error), `unexpected: ${writes.find(entry => entry instanceof Error)?.stack}`);
      if (outcome instanceof Error) { assert.ok(['changed', 'backup-mismatch', 'interrupted'].includes(outcome.code), outcome.stack); savedBefore++; same((await current(boot())).providerItems, base.providerItems, 'the library is intact'); await edit(running.at(-1)); } else refusedSaves += writes.filter(entry => entry === 'refused').length;
    }
    // A change prepared during the lock and saved after it must not bring the lock back.
    process = await moved(stored); { const { generation: id } = (await real.get({ [KEY]: null }))[KEY], adapter = await process.life.openLibrary(), item = (await adapter.queryItems({ limit: 1 })).items[0]; await generationState(indexedDB, id, { frozen: 'test' }); await adapter.runTransaction({ stores: ['userData'], reason: 'test' }, async tx => { await tx.get('userData', { kind: 'readingStates', ref: item.recordRef }).catch(() => {}); await tx.put('userData', { kind: 'readingStates', ref: item.recordRef, value: validReadingState() }); await generationState(indexedDB, id, { frozen: null }); }).catch(() => {}); assert.equal((await generationState(indexedDB, id)).state.frozen, null); await edit(process); }
    // While the deciding write is being secured, companion connections are renewed, but no library change is confirmed.
    process = await moved(stored); { const token = await send(process.life, createBackup(other)), order = [], step = process.own.step; let steps = null, change = null; const { flush } = process.area;
      const during = () => { if (steps) return; steps = [1, 2, 3].map(n => process.life.connections(async () => { const { notes = [] } = await process.area.get({ notes: [] }); await new Promise(done => setTimeout(done, 5)); await process.area.set({ notes: [...notes, n] }); order.push('connection'); })); change = process.writer.runExclusive(async () => { order.push('library'); }); };
      // The browser reports the deciding write to its listeners before it is confirmed.
      process.own.step = kind => { if (kind.startsWith('set ') && kind.includes(KEY)) during(); if (kind === 'flush' || kind.includes('galacticLibraryFlush')) { order.push('securing'); during(); } return step(kind); };
      if (flush) process.area.flush = async () => { order.push('securing'); during(); await new Promise(done => setTimeout(done, 60)); return flush(); };
      await process.life.restore(token, YES); await Promise.all([...steps, change]); assert.ok(order.indexOf('securing') < order.length - 1, order.join()); assert.equal(order.at(-1), 'library', order.join()); assert.equal(order.filter(entry => entry === 'connection').length, 3); assert.deepEqual((await real.get({ notes: [] })).notes, [1, 2, 3], 'one after the other');
      same(await current(process), other, 'restored'); let last = false; await Promise.all([process.writer.runExclusive(async () => { await new Promise(done => setTimeout(done, 20)); last = true; }), process.life.connections(async () => { assert.equal(last, true, 'afterwards they wait like everything else'); })]); }
    // A companion that answers is connected again before the write is secured. One that does not answer is not waited for.
    for (const answers of [true, false]) {
      process = await moved(stored); const account = Object.values(other.providerProfiles).find(entry => entry.provider === 'humble').profileId, link = { id: crypto.randomUUID(), peerId: crypto.randomUUID(), localId: account, remoteId: crypto.randomUUID(), confirmed: true, remoteConfirmed: true, status: 'synced', epoch: 1 }, order = [], step = process.own.step;
      await process.area.set({ galacticPurchaseSync: { humble: link } }); const token = await send(process.life, createBackup(other)); let renewal = null;
      const securing = () => order.push('securing'), { flush } = process.area; if (flush) process.area.flush = () => { securing(); return flush(); };
      process.own.step = kind => { if (kind.includes('galacticLibraryFlush')) securing(); if (answers && !renewal && kind.startsWith('set ') && kind.includes(KEY)) renewal = process.life.connections(async () => { const { galacticPurchaseSync: links } = await process.area.get({ galacticPurchaseSync: {} }); await process.area.set({ galacticPurchaseSync: { humble: { ...links.humble, recovery: false, confirmed: true } } }); order.push('renewed'); }); return step(kind); };
      const from = performance.now(); await process.life.restore(token, YES); await renewal; assert.equal(order[0], answers ? 'renewed' : 'securing', order.join()); assert.ok(performance.now() - from < 8000); const { humble } = (await real.get({ galacticPurchaseSync: {} })).galacticPurchaseSync; assert.notEqual(humble.id, link.id, 'the former connection is revoked'); assert.equal(humble.confirmed, answers); same(await current(process), other, 'restored');
    }
    // A connection that ends with a restore or with its account. The companion is told, but never waited for.
    for (const step of ['restore', 'remove']) {
      const { profileId } = Object.values(other.providerProfiles).find(entry => entry.provider === 'humble'), told = []; process = await fresh(stored, { onPurchaseSyncInvalidated: events => { told.push(...events); return new Promise(() => {}); } });
      await process.life.migrate(); await process.life.restore(await send(process.life, createBackup(other)), YES);
      await process.area.set({ galacticPurchaseSync: { humble: { id: crypto.randomUUID(), peerId: crypto.randomUUID(), localId: step === 'restore' ? crypto.randomUUID() : profileId, remoteId: crypto.randomUUID(), confirmed: true, remoteConfirmed: true, status: 'synced', epoch: 1 } } });
      const work = step === 'restore' ? send(process.life, createBackup(other)).then(token => process.life.restore(token, YES)) : process.life.operations().then(async operations => { const { dependencyStamp } = await operations.execute('previewProviderProfileRemoval', [profileId]); return operations.execute('removeProviderProfile', [profileId, dependencyStamp, true]); });
      assert.notEqual(await Promise.race([work, new Promise(done => setTimeout(() => done('waited'), 15000))]), 'waited', `${step} waited for a companion`); await new Promise(done => setTimeout(done, 50)); assert.equal(told.length, 1, `${step}: ${json(told)}`); await process.life.settled();
    }
    // Two backgrounds, which a browser may start for a moment during an update.
    process = await fresh(stored); const twin = boot(), results = await Promise.allSettled([process.life.migrate(), twin.life.migrate()]); assert.ok(results.filter(entry => entry.status === 'fulfilled').length === 1 && results.find(entry => entry.reason).reason.code === 'busy', results.map(entry => entry.reason?.stack ?? 'fulfilled').join('\n')); const last = boot(); await last.life.start(); same(await current(last), base, 'two movers leave one complete library'); const left = await databases();
    return { savedBefore, refusedSaves, twins: results.map(entry => entry.status), databases: left.length };
  },
  /** The new restore and clear leave the same library and settings as the existing ones. */
  async parity() {
    const stored = (await prepare()).current, extra = { ...stored, galacticLibraryKindleContentsRefresh: null }, preferences = { comicCoverageStarts: {} }, backup = { ...createBackup(other), ...preferences };
    const outside = async () => { const value = await real.get(null), result = {}; for (const [key, entry] of Object.entries(value)) if (![KEY, ...Object.values(LIFECYCLE_KEYS)].includes(key) && !/Observation|ProfileHints/u.test(key) && entry !== null && !(typeof entry === 'object' && !Object.keys(entry).length)) result[key] = entry; return result; };
    let process = await fresh(extra); const text = JSON.stringify(backup), session = await process.writer.execute('beginBackupRestore', [{ totalBytes: text.length }]); for (let at = 0, index = 0; at < text.length; at += session.maxChunkBytes, index++) await process.writer.execute('appendBackupRestoreChunk', [session.restoreToken, index, text.slice(at, at + session.maxChunkBytes)]);
    await process.writer.execute('validateBackupRestore', [session.restoreToken]); await process.writer.execute('commitBackupRestore', [session.restoreToken]); const oldLibrary = json(await process.writer.execute('getDatabase')), oldOutside = await outside();
    process = await fresh(extra); await process.life.migrate(); await process.life.restore(await send(process.life, backup), YES); const comparable = value => { const next = copy(value); for (const [key, entry] of Object.entries(next)) if (/InstallSecret/iu.test(key)) next[key] = Object.keys(entry); for (const peer of Object.values(next.galacticPurchaseSync ?? {})) peer.id = 'renewed'; return next; };
    same(await current(process), oldLibrary, 'the same library'); const newOutside = await outside(); assert.deepEqual(Object.keys(newOutside).sort(), Object.keys(oldOutside).sort()); same(Object.fromEntries(Object.entries(comparable(newOutside)).sort()), Object.fromEntries(Object.entries(comparable(oldOutside)).sort()), 'the same settings');
    process = await fresh(extra); await process.writer.execute('clearDatabase'); const oldCleared = await outside(); process = await fresh(extra); await process.life.migrate(); await process.life.clear(YES); const newCleared = await outside(); assert.deepEqual(Object.keys(newCleared).sort(), Object.keys(oldCleared).sort(), 'clearing removes the same values');
    return { settings: Object.keys(newOutside).length, afterClear: Object.keys(newCleared) };
  },
};
globalThis.runLifecycle = async (name, options = {}) => { const started = performance.now(); try { return { ...await groups[name](options), seconds: +((performance.now() - started) / 1000).toFixed(1) }; } finally { await wipe(); } };
globalThis.ready = true;
