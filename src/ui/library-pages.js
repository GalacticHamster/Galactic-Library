// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * How the library pages read and follow the new storage. Everything the pages import from
 * lib/storage.js has the same name and the same results here.
 *
 * - A page reads the library directly from its database, in one consistent view, and asks the background
 *   when it cannot see that database (private windows in Firefox), also for the records that changed.
 * - A saved change arrives as its few changed records. Changes of other pages are named in a notice and
 *   read one by one. Only when a notice was missed, or another library became current, is everything read again.
 * - Before the move to the new storage, every call goes to the existing operations.
 */
import { createIndexedDbStoreAdapter } from '../background/indexeddb-library.js';
import { libraryKind, LIFECYCLE_KEYS } from '../background/library-lifecycle.js';
import { PERSONAL_CHANGES } from '../background/personal-changes.js';
import { libraryStorageArea } from '../background/private-storage.js';
import { DATABASE_STORAGE_KEY } from '../lib/constants.js';
import { equalStoredJson } from '../lib/data-equality.js';
import { MUTATION_DELTA_FORMAT } from '../lib/mutation-delta.js';
import * as original from '../lib/storage.js';
import { backupPieces, libraryForPages, profileForPages } from '../lib/library-export.js';
import { UI_PREFERENCES_KEY, defaultUiPreferences, validateUiPreferences } from '../lib/ui-preferences.js';
import { SEEN, withSeen } from '../lib/library-records.js';
import { applyLibraryChanges, editionsOf, recordsByRef, usePrepared } from './library-rows.js';
export * from '../lib/storage.js';

export const LIBRARY_CHANGED_MESSAGE = 'GL_LIBRARY_CHANGED';
/** So long a page waits for a notice that is missing between two others before it reads everything again. */
const GAP_MS = 1500;
const DAMAGED_TEXT = 'Some saved records could not be read, so your library is shown without them. Nothing was deleted, and everything else works. To bring them back, use Restore backup with a recent backup. To continue without them, choose Check and repair under Library storage in Settings.';

let area = null, reader = null;
const storageArea = () => area ??= libraryStorageArea(chrome, globalThis.indexedDB);
const generationIn = revision => { const text = String(revision?.digest ?? ''), at = text.lastIndexOf(':'); return at < 0 ? null : text.slice(0, at); };

/** The database that is current, or `null` when the library is still in the existing storage or not visible here. */
async function currentReader() {
  // A small note is read first: before the move, the library key holds the complete library.
  const { [LIFECYCLE_KEYS.info]: info } = await storageArea().get({ [LIFECYCLE_KEYS.info]: null }); if (!info?.generation) return null;
  const { [DATABASE_STORAGE_KEY]: value } = await storageArea().get({ [DATABASE_STORAGE_KEY]: null }); if (libraryKind(value) !== 'marker') return null;
  if (reader?.generation !== value.generation) { const former = reader; reader = { generation: value.generation, storage: createIndexedDbStoreAdapter({ indexedDB: globalThis.indexedDB, generation: value.generation, appVersion: chrome.runtime.getManifest().version }) }; void former?.storage.close(); }
  return reader;
}
async function preferences() { const stored = await storageArea().get({ [UI_PREFERENCES_KEY]: defaultUiPreferences() }); try { return validateUiPreferences(stored[UI_PREFERENCES_KEY]); } catch { return defaultUiPreferences(); } }
/**
 * Reads from the current library. When it was replaced meanwhile, the new one is read instead. `null`: the
 * background answers, because the library is still in the existing storage or this page cannot read the
 * database (a private window in Firefox). A fault of the database itself is then reported by the background.
 */
async function fromCurrent(work) {
  for (let tries = 0; tries < 5; tries++) {
    let current = null;
    try { current = await currentReader(); if (!current) return null; const result = await work(current); if ((await currentReader())?.generation === current.generation) return result; }
    catch { if (!current || (await currentReader().catch(() => null))?.generation === current.generation) return null; }
  }
  return null;
}

// --- What the page shows --------------------------------------------------------------------

/**
 * `epoch`: every change up to it is shown. `done`: later changes that are shown as well. `seen`: from
 * which change each record comes, so that a late answer never replaces a newer record.
 */
let shown = null, pending = 0, idle = [];
const own = async work => { pending++; try { return await work(); } finally { if (!--pending) { const waiting = idle; idle = []; for (const go of waiting) go(); } } };
const settled = () => (pending ? new Promise(done => idle.push(done)) : null);

/** The few reads that follow a change, for a page that cannot open the database. */
const remote = Object.fromEntries(['getRevision', 'readRecords', 'listCompanionFeeds'].map(read => [read, async names => { const answer = await chrome.runtime.sendMessage({ type: 'GL_LIBRARY_RECORDS', read, names }); if (!answer?.value) throw Error('The background did not answer.'); return answer.value; }]));
/**
 * The complete library from the background. When nothing changed while it was read, its revision is known
 * and later changes are taken over record by record. Otherwise the next change reads everything again.
 */
async function throughBackground(diagnosticLookupId) {
  shown = null; const before = await remote.getRevision().catch(() => null), view = await original.getCommittedLibraryView(diagnosticLookupId), after = before && await remote.getRevision().catch(() => null), generation = generationIn(after);
  if (generation && generation === generationIn(before) && after.epoch === before.epoch) { reader = { generation, storage: remote }; shown = { generation, epoch: after.epoch, database: view.database, seen: new Map(), done: new Set() }; }
  return view;
}
export async function getCommittedLibraryView(diagnosticLookupId = null) {
  const view = await fromCurrent(async ({ generation, storage }) => ({ generation, ...await storage.readView() }));
  if (!view) return throughBackground(diagnosticLookupId);
  const database = usePrepared(libraryForPages(view.library), view.entries); shown = { generation: view.generation, epoch: view.revision.epoch, database, seen: new Map(), done: new Set() };
  return { database, preferences: await preferences(), ...(view.damaged ? { libraryHealth: { kind: 'damaged-records', text: DAMAGED_TEXT } } : {}) };
}
export const getDatabase = async () => (await getCommittedLibraryView()).database;

/** Takes over changed records. Returns whether anything differs from what the page showed before. */
function take(epoch, delta, at = epoch) {
  const { database, seen, done } = shown, changed = {}; let any = false;
  for (const [part, patch] of Object.entries(delta)) {
    if (part === 'ownershipPolicy' || part === 'legacyProfileNamespaces' || part === 'unresolvedProfileState') { if ((seen.get(part) ?? 0) <= at) { seen.set(part, at); if (!equalStoredJson(database[part], patch)) { changed[part] = patch; any = true; } } continue; }
    for (let [key, value] of Object.entries(patch)) { const name = `${part}\0${key}`; if ((seen.get(name) ?? 0) > at) continue; seen.set(name, at); if (part === 'providerProfiles') value = profileForPages(value); if (equalStoredJson(database[part]?.[key] ?? null, value ?? null)) continue; (changed[part] ??= {})[key] = value ?? null; any = true; }
  }
  if (any) shown.database = applyLibraryChanges(database, { format: MUTATION_DELTA_FORMAT, delta: changed });
  if (epoch > shown.epoch) done.add(epoch); while (done.delete(shown.epoch + 1)) shown.epoch++; for (const value of done) if (value <= shown.epoch) done.delete(value); return any;
}
/** Takes the place of the packaged function of this name: applies the answer to a change of this page. */
export function applyMutationDelta(database, response) {
  if (!shown || response?.format !== MUTATION_DELTA_FORMAT || !response.revision) return applyLibraryChanges(database, response);
  if (generationIn(response.revision) !== shown.generation) { follower?.again(); return shown.database; }
  if (Object.hasOwn(response, 'changed') && !Object.hasOwn(response, 'at')) { follower?.again(); return shown.database; }
  take(response.revision.epoch, response.delta, response.at); follower?.gap(); return shown.database;
}
/** Scans, imports and jobs name their changed records; the page reads them from the database. */
async function withRecords(answer) {
  if (answer?.format !== MUTATION_DELTA_FORMAT || !Object.hasOwn(answer, 'changed') || !shown || generationIn(answer.revision) !== shown.generation) return answer;
  const from = shown, found = answer.changed && await changedRecords(answer.changed); return found && shown === from ? { ...answer, delta: found.delta, at: found.at } : answer;
}
const applied = async (name, answer) => {
  if (name === 'commitEnrichmentBatch') return { ...answer, database: await applied('', answer.database) };
  if (answer?.format !== MUTATION_DELTA_FORMAT) return answer;
  if (Object.hasOwn(answer, 'changed')) { const full = await withRecords(answer); if (full === answer) return (await getCommittedLibraryView()).database; answer = full; }
  const database = shown ? applyMutationDelta(shown.database, answer) : (await getCommittedLibraryView()).database; return name === 'confirmContentsSuggestions' ? { ...answer, database } : database;
};
// Operations that answer with the complete library today. With the new storage the answer is short and is applied here.
const JOBS = ['cancelProviderScan', 'selectProviderProfile', 'renameProviderProfile', 'removeProviderProfile', 'resetProviderProfileBaseline', 'removeCompanionFeed', 'commitEnrichmentBatch', 'saveOpenLibraryEnrichment', 'saveEnrichmentReview', 'dismissEnrichmentReview', 'undoEnrichmentSelection', 'applyReviewedEnrichments', 'dismissEnrichmentReviews', 'undoEnrichmentSelections', 'importPurchaseEvidence', 'refreshPurchaseEvidence', 'applyPurchaseEvidence', 'dismissPurchaseEvidence', 'saveGoogleBooksEnrichments', 'saveGoogleBooksGenreHints'];
const personal = Object.fromEntries([...PERSONAL_CHANGES, ...JOBS].map(name => [name, (...args) => own(async () => applied(name, await original[name](...args)))]));
export const {
  saveReadingState, removeReadingState, saveReadingOrder, removeReadingOrder, saveReminderReview, saveOwnershipPolicy, saveOwnershipReview, removeOwnershipReview, saveOwnershipCorrections, saveTitleAliases, savePreferredDisplayTitle,
  saveManualMatchDecision, removeManualMatchDecision, separateEdition, undoEditionSeparation, saveContentReview, confirmContentsSuggestions, removeContentReview, saveCoverageResolutions, saveCoverageReferenceDecision, saveComicCoverageMerge, removeComicCoverageMerge,
  cancelProviderScan, selectProviderProfile, renameProviderProfile, removeProviderProfile, resetProviderProfileBaseline, removeCompanionFeed, commitEnrichmentBatch, saveOpenLibraryEnrichment, saveEnrichmentReview, dismissEnrichmentReview, undoEnrichmentSelection, applyReviewedEnrichments,
  dismissEnrichmentReviews, undoEnrichmentSelections, importPurchaseEvidence, refreshPurchaseEvidence, applyPurchaseEvidence, dismissPurchaseEvidence, saveGoogleBooksEnrichments, saveGoogleBooksGenreHints,
} = personal;
export const compactStorage = Object.freeze({ ...original.compactStorage, ...Object.fromEntries([...PERSONAL_CHANGES, ...JOBS].map(name => [name, (...args) => own(async () => withRecords(await original.compactStorage[name](...args)))])) });

// --- Changes of other pages and of the background -----------------------------------------------

/** The changed records in the form of an answer, or `null` when only the complete library tells the difference. */
async function changedRecords(names) {
  if (names.some(([store, key]) => !['items', 'accounts', 'providers', 'editions', 'userData', 'history', 'feeds'].includes(store) && !(store === 'meta' && (key === 'members' || /^(?:part|seen):/u.test(key))))) return null;
  // When an edition goes, its titles stand alone again: their editions follow from the titles themselves.
  const { database } = shown, wanted = [...names], listed = new Set(names.map(name => JSON.stringify(name)));
  for (const [store, key] of names) if (store === 'editions') for (const id of database.canonicalItems[key]?.providerItemIds ?? []) { const ref = database.providerItems[id]?.recordRef, name = ['items', ref]; if (ref && !listed.has(JSON.stringify(name))) { listed.add(JSON.stringify(name)); wanted.push(name); } }
  const { rows, implied, revision } = await reader.storage.readRecords(wanted); if (generationIn(revision) !== shown.generation) return null;
  const delta = {}, put = (part, key, value) => { (delta[part] ??= {})[key] = value; };
  wanted.forEach(([store, key], index) => {
    const row = rows[index];
    if (store === 'items') { const old = recordsByRef(database, [key])[0]; if (old && old.id !== row?.id) put('providerItems', old.id, null); if (row) put('providerItems', row.id, row); }
    else if (store === 'accounts') put('providerProfiles', key, row); else if (store === 'providers') put('providers', key, row?.state ?? null);
    else if (store === 'editions') put('canonicalItems', key, row); else if (store === 'feeds' || key === 'members') return;
    // Unchanged titles only have a new date. The page calculates it as the database does.
    else if (store === 'meta' && key.startsWith(SEEN)) { if (row) for (const item of Object.values(database.providerItems)) if (item.profileId === key.slice(SEEN.length)) { const now = withSeen(item, row); if (now !== item && !delta.providerItems?.[item.id]) put('providerItems', item.id, now); } }
    else if (store === 'meta') delta[key.slice(5)] = row?.value ?? {}; else put(key[0], key[1], row?.value ?? null);
  });
  const clients = new Set(names.filter(([store]) => store === 'feeds').map(([, key]) => key[0]));
  if (clients.size) { const feeds = new Map((await reader.storage.listCompanionFeeds()).map(({ id, ...feed }) => [id, feed])); for (const client of clients) put('companionFeeds', client, feeds.get(client) ?? null); }
  for (const edition of implied) put('canonicalItems', edition.id, edition);
  // A title belongs to one edition. What it belonged to before is replaced or gone.
  const editions = delta.canonicalItems ?? {}, moved = Object.values(editions).filter(Boolean).flatMap(edition => edition.providerItemIds), gone = Object.entries(delta.providerItems ?? {}).filter(([, item]) => !item).map(([id]) => id);
  for (const edition of editionsOf(database, [...moved, ...gone].map(id => ({ id })))) if (!Object.hasOwn(editions, edition.id)) put('canonicalItems', edition.id, null);
  return { delta, at: revision.epoch };
}

let follower = null;
/** `show(database)` draws the given library, `reload()` reads everything again. */
export function followLibrary({ show, reload }) {
  let queue = Promise.resolve(), timer = null, reloading = null, readFrom = 0;
  const again = () => { if (reloading) return; readFrom = performance.now(); clearTimeout(timer); timer = null; reloading = Promise.resolve().then(reload).catch(() => { /* the page shows the failure and offers another try */ }).finally(() => { reloading = null; }); };
  const gap = () => { if (!shown?.done.size) { clearTimeout(timer); timer = null; } else timer ??= setTimeout(() => { timer = null; if (shown?.done.size) again(); }, GAP_MS); };
  const notice = async ({ revision, changed }, arrived = performance.now()) => {
    await settled(); await reloading;
    // A page that reads through the background does not know its revision: it reads again unless it began after the notice.
    if (!shown) { if (arrived > readFrom) again(); return; }
    if (generationIn(revision) !== shown.generation) { if ((await currentReader().catch(() => null))?.generation !== shown.generation) again(); return; }
    if (revision.epoch <= shown.epoch || shown.done.has(revision.epoch)) return; const from = shown;
    const found = changed && await changedRecords(changed); if (shown !== from) return; if (!found) { again(); return; }
    if (take(revision.epoch, found.delta, found.at)) await show(shown.database); gap();
  };
  chrome.runtime.onMessage.addListener((message, sender) => { if (message?.type === LIBRARY_CHANGED_MESSAGE && (!sender?.id || sender.id === chrome.runtime.id)) { const arrived = performance.now(); queue = queue.then(() => notice(message, arrived)).catch(again); } return undefined; });
  /** A page in the background can miss notices, for example while the computer sleeps. */
  const check = () => { if (document.visibilityState === 'hidden') return; queue = queue.then(async () => { await settled(); if (!shown || !reader) return; const before = shown, revision = await reader.storage.getRevision(); if (shown === before && (generationIn(revision) !== before.generation || revision.epoch > before.epoch)) setTimeout(() => { queue = queue.then(() => { if (shown === before && revision.epoch > before.epoch) again(); }); }, 250); }).catch(again); };
  document.addEventListener('visibilitychange', check); globalThis.addEventListener('focus', check);
  follower = { again, gap }; return { check, state: () => shown && { generation: shown.generation, epoch: shown.epoch, waiting: shown.done.size } };
}

// --- Export -----------------------------------------------------------------------------------

export async function exportBackupBlob() {
  const pieces = await fromCurrent(async ({ storage }) => backupPieces((await storage.readLibrary()).library, await preferences())); return pieces ? new Blob(pieces, { type: 'application/json' }) : original.exportBackupBlob();
}
