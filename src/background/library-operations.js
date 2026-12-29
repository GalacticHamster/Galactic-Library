// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Scans, imports, accounts, purchases, metadata and Kindle contents on the IndexedDB library
 * (docs/architecture/phase3b-scans-and-jobs.md).
 *
 * The rules are not written a second time. The existing storage writer calculates every result, on a
 * library that holds only the records the operation concerns. This module chooses those records, and
 * saves what the writer changed, together with the state of the job, in one transaction.
 *
 * A scan with many changed titles is first saved as a plan and then carried out in groups. New and changed
 * titles appear group by group. Titles are retired, and the scan counts as successful, only in the last
 * transaction. Every group checks that the scan is still the current one.
 */
import '../../shared/purchase-adapters.js';
import { FEED_UPLOAD_KEY } from '../lib/companion-entitlements.js';
import { DATABASE_STORAGE_KEY, DOWNGRADE_STORAGE_KEY, GOOGLE_BOOKS_ENRICHMENT_JOB_STORAGE_KEY as GOOGLE_JOB } from '../lib/constants.js';
import { equalStoredJson } from '../lib/data-equality.js';
import { KINDLE_REFRESH_ARCHIVES_KEY, KINDLE_REFRESH_KEY } from '../lib/kindle-contents-refresh.js';
import { HISTORY_KINDS, SEEN, USER_KINDS, createAssembler, historyRow, keyRow, providerRow, readable, seenAt, splitLibrary, userRow } from '../lib/library-records.js';
import { providerItemKey, rebuildCanonicalItems, validateDatabase } from '../lib/models.js';
import { profileCounts, profileDependencies, removeProfileData } from '../lib/profile-management.js';
import { providerCheckDigest } from '../lib/provider-scan-checks.js';
import { StorageInterfaceError } from '../lib/storage-interface.js';
import { validateSyncHealth } from '../lib/sync-health.js';
import { createStorageWriter } from './storage-writer.js';
import { eachRow, primary } from './library-database.js';
import { STALE_KEYS } from './indexeddb-library.js';

export const SCANS_KEY = 'galacticLibraryProviderScans', RECEIPTS_KEY = 'galacticLibraryScanReceipts';
/** The state of jobs, saved in the library database so that it changes together with the library. */
export const WORK_KEYS = Object.freeze([SCANS_KEY, FEED_UPLOAD_KEY, KINDLE_REFRESH_KEY, KINDLE_REFRESH_ARCHIVES_KEY, GOOGLE_JOB]);
/** Values that belong to the existing storage only. The writer must not find them here. */
const OLD_ONLY = new Set(['galacticLibraryObservations', 'galacticLibraryObservationHead', 'galacticLibraryProviderChecks', 'galacticLibraryRecoveryReplacement', 'galacticLibraryRecoveryPending', 'galacticLibraryRecoveryCommit', DOWNGRADE_STORAGE_KEY]);
/** Up to this number of changed titles a result is saved in one transaction. */
export const GROUP = 200;
/** An import that changes this many titles, and this part of the library, leaves the prepared blocks to be built again afterwards. */
const LARGE = 2000, LARGE_PART = 0.1, LARGE_GROUP = 500;
const FEW = 20; // so many unchanged titles are saved with their new date; more are noted in one row
const COUNTS = { game: 'itemCount', 'game-addon': 'addOnCount', book: 'bookCount', audiobook: 'audiobookCount', software: 'softwareCount', movie: 'movieCount', tv: 'tvCount' };
const SUPERSEDED = 'This scan was superseded by another scan, clear, restore, or profile change. Start a fresh scan.';
const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const list = value => (Array.isArray(value) ? value : []);
const words = values => [...new Set(values.filter(value => typeof value === 'string' && value))];
/** Work states are read inside the same transaction as the library, so both are of the same moment. */
const workRow = key => `app:${key}`;

// --- Reading the records an operation concerns --------------------------------------------------

/**
 * `accounts`: complete accounts with their history and everything decided about their titles.
 * `ids`, `refs`: single titles, with everything decided about them. `history`: accounts whose earlier
 * titles are needed. `kinds`: complete kinds of saved decisions. `whole`: the complete library.
 * `removal`: one account with everything a removal has to look at: every decision, note and companion list, and the
 * titles of other accounts that share an edition with this one.
 */
async function load(storage, area, scope) {
  if (scope.whole) {
    const { library, damaged, sequence } = await storage.readLibrary(); if (damaged.length) throw Error('Some saved records are damaged. Repair your library before this change.');
    return { base: library, sequence, work: await readWork(storage, area), whole: true };
  }
  const { removal = null, accounts = removal ? [removal] : [], ids = [], refs = [], history = [], kinds = [], feeds = Boolean(removal) } = scope, joined = [], Range = globalThis.IDBKeyRange, build = createAssembler(), work = {};
  const { records } = await storage.readMany({
    records: async (tx, answer, range, dated) => {
      const at = store => tx.objectStore(store), decided = new Map(), items = [];
      const add = (store, row) => { if (row === undefined) return; if (!readable(store, row)) throw Error('A saved record needed for this change is damaged. Its content was kept. Repair your library first.'); build.add(store, row); };
      const decide = row => { if (row !== undefined) decided.set(JSON.stringify([row.kind, row.ref]), row); };
      const [state, meta, providers, profiles] = await Promise.all([answer(at('meta').get('library')), answer(at('meta').getAll()), answer(at('providers').getAll()), answer(at('accounts').getAll())]);
      for (const row of meta) { if (row.key === 'members' || row.key.startsWith('part:')) build.add('meta', row); else if (row.key.startsWith('app:')) work[row.key.slice(4)] = row.value; }
      for (const row of providers) add('providers', row); for (const row of profiles) add('accounts', row);
      for (const id of accounts) await eachRow(at('items').index('account'), range(id), row => { items.push(row); }, undefined, row => [row.profileId, row.recordRef], Range);
      const known = new Set(items.map(item => item.recordRef));
      if (removal) {
        // A damaged title or note may no longer say to whom it belongs. It would stay behind, so the library is repaired first.
        for (const store of ['items', 'history']) { const index = at(store).index('account'), all = store === 'items' ? answer(at(store).count()) : answer(at(store).count(range('providerHistory'))), counts = await Promise.all(profiles.map(row => answer(index.count(store === 'items' ? range(row.profileId) : row.profileId)))); if (counts.reduce((sum, count) => sum + count, 0) !== await all) throw Error('Some saved records are damaged. Repair your library before this change.'); }
        const own = new Set(items.map(item => item.id)), others = new Set();
        await eachRow(at('editions'), null, row => { if (!list(row.providerItemIds).some(id => own.has(id))) return; if (!readable('editions', row)) throw Error('Some saved records are damaged. Repair your library before this change.'); joined.push(row); for (const id of row.providerItemIds) if (!own.has(id)) others.add(id); }, undefined, row => row.id, Range);
        for (const row of await Promise.all([...others].map(id => answer(at('items').index('id').get(id))))) if (row) items.push(row);
        await eachRow(at('userData'), null, decide, undefined, row => [row.kind, row.ref], Range);
        for (const kind of ['enrichmentHistory', 'kindleContentsObservations']) await eachRow(at('history'), range(kind), row => add('history', row), undefined, row => [row.kind, row.ref], Range);
      }
      for (const row of await Promise.all([...ids.map(id => answer(at('items').index('id').get(id))), ...refs.map(ref => answer(at('items').get(ref)))])) if (row && !known.has(row.recordRef)) { known.add(row.recordRef); items.push(row); }
      const shown = await dated(items); for (const item of shown) add('items', item);
      for (const id of new Set([...accounts, ...history])) for (const row of await answer(at('history').index('account').getAll(id))) add('history', row);
      for (const kind of kinds) for (const row of await answer(at('userData').getAll(range(kind)))) decide(row);
      if (feeds) for (const row of await answer(at('feeds').getAll())) build.add('feeds', row);
      if (shown.length && !removal) {
        const titleIds = new Set(shown.map(item => item.id)), few = shown.length <= 500, own = row => row.subjects.some(name => titleIds.has(name) || known.has(name));
        if (few) await Promise.all(shown.map(async item => {
          for (const row of await answer(at('userData').index('subject').getAll(item.id))) decide(row); for (const row of await answer(at('userData').index('subject').getAll(item.recordRef))) if (['enrichmentReviews', 'ownershipReviews'].includes(row.kind)) decide(row);
          for (const row of await answer(at('history').index('subject').getAll(item.recordRef))) if (row.kind !== 'providerHistory') add('history', row);
        }));
        else {
          for (const kind of ['contentReviews', 'manualMatchDecisions', 'editionSeparations', 'ownershipReviews', 'enrichmentReviews']) await eachRow(at('userData'), range(kind), row => { if (own(row)) decide(row); }, undefined, row => [row.kind, row.ref], Range);
          for (const kind of ['enrichmentHistory', 'kindleContentsObservations']) await eachRow(at('history'), range(kind), row => { if (own(row)) add('history', row); }, undefined, row => [row.kind, row.ref], Range);
        }
      }
      for (const row of decided.values()) add('userData', row);
      return state;
    },
  }, ['meta', 'providers', 'accounts', 'items', 'userData', 'history', 'feeds', ...(removal ? ['editions'] : [])]);
  const base = build.finish(); base.providers ??= {}; base.providerProfiles ??= {};
  // Editions with titles outside this selection are of no use here. The adapter regroups with the whole library in view.
  base.canonicalItems = rebuildCanonicalItems(base.providerItems, base.manualMatchDecisions, Object.fromEntries(joined.map(row => [row.id, row])), base.editionSeparations);
  return { base, sequence: records.sequence, work: await completeWork(area, work), whole: false, joined };
}
/** A state that was never saved here is the one the library had when it was moved. */
async function completeWork(area, found) {
  const missing = WORK_KEYS.filter(key => !Object.hasOwn(found, key)); if (!missing.length) return found;
  return { ...await area.get(Object.fromEntries(missing.map(key => [key, null]))), ...found };
}
export async function readWork(storage, area) {
  const { found } = await storage.readMany({ found: async (tx, answer) => Object.fromEntries((await Promise.all([...WORK_KEYS, RECEIPTS_KEY].map(async key => [key, await answer(tx.objectStore('meta').get(workRow(key)))]))).filter(([, row]) => row !== undefined).map(([key, row]) => [key, row.value])) }, ['meta']);
  return completeWork(area, found);
}

// --- The place the existing writer reads from and writes to ---------------------------------------

/** Nothing is saved while the writer works. What it saves is collected in its order and saved by `save`. */
function createPlace(area, loaded) {
  const writes = [], outside = {}, later = []; let database = loaded.base, changed = false; const work = structuredClone(loaded.work), changedWork = new Set();
  const copy = value => (value === undefined ? null : structuredClone(value));
  const place = {
    async get(keys) {
      const wanted = typeof keys === 'string' ? { [keys]: undefined } : Array.isArray(keys) ? Object.fromEntries(keys.map(key => [key, undefined])) : keys ?? {}, out = {}, rest = {};
      for (const [key, fallback] of Object.entries(wanted)) {
        if (key === DATABASE_STORAGE_KEY) out[key] = structuredClone(database); else if (OLD_ONLY.has(key)) out[key] = fallback;
        else if (WORK_KEYS.includes(key)) out[key] = work[key] === null || work[key] === undefined ? fallback : copy(work[key]);
        else if (Object.hasOwn(outside, key)) out[key] = outside[key] ?? fallback; else rest[key] = fallback;
      }
      return Object.keys(rest).length ? { ...out, ...await area.get(rest) } : out;
    },
    async set(updates) {
      const others = {};
      for (const [key, value] of Object.entries(updates)) {
        if (key === DATABASE_STORAGE_KEY) { database = value; changed = true; } else if (WORK_KEYS.includes(key)) { work[key] = copy(value); changedWork.add(key); }
        else if (!OLD_ONLY.has(key)) { others[key] = value; outside[key] = value; }
      }
      // Values outside the library are saved in their order around it: a retired connection before, a note about finished work after.
      if (Object.keys(others).length) writes.push({ others, after: changed && !Object.hasOwn(updates, DATABASE_STORAGE_KEY) });
    },
    async remove(keys) { await place.set(Object.fromEntries([keys].flat().map(key => [key, null]))); },
  };
  return { place, writes, later, work, results: () => ({ database, changed, work: new Map([...changedWork].map(key => [key, work[key]])) }) };
}

// --- What changed --------------------------------------------------------------------------------

const byRef = database => new Map(Object.values(database.providerItems).map(item => [item.recordRef, item]));
/** Records other than titles, their editions and earlier titles. */
function otherDifferences(base, next) {
  const rows = [], removals = [], put = (store, row, before) => { if (!equalStoredJson(row, before)) rows.push([store, row]); };
  for (const [id, row] of Object.entries(next.providerProfiles)) put('accounts', row, base.providerProfiles[id]); for (const id of Object.keys(base.providerProfiles)) if (!next.providerProfiles[id]) removals.push(['accounts', id]);
  for (const [provider, state] of Object.entries(next.providers)) if (!equalStoredJson(state, base.providers[provider])) rows.push(['providers', providerRow(provider, state)]); for (const provider of Object.keys(base.providers)) if (!next.providers[provider]) removals.push(['providers', provider]);
  const kinds = (names, store, make) => { for (const kind of names) { const before = base[kind] ?? {}, after = next[kind] ?? {}; for (const [ref, value] of Object.entries(after)) if (!equalStoredJson(value, before[ref])) rows.push([store, make(kind, ref, value)]); for (const ref of Object.keys(before)) if (!Object.hasOwn(after, ref)) removals.push([store, [kind, ref]]); } };
  kinds(USER_KINDS, 'userData', userRow); kinds(HISTORY_KINDS.filter(kind => kind !== 'providerHistory'), 'history', historyRow);
  for (const part of ['ownershipPolicy', 'unresolvedProfileState', 'legacyProfileNamespaces']) if (next[part] !== undefined && !equalStoredJson(next[part], base[part])) rows.push(['meta', { key: `part:${part}`, value: next[part] }]);
  const names = database => Object.keys(database).filter(name => name !== 'schemaVersion').sort(); if (!equalStoredJson(names(base), names(next))) rows.push(['meta', { key: 'members', value: [...new Set([...names(base), ...names(next)])].sort() }]);
  const feedRows = database => new Map([...splitFeeds(database)].map(row => [JSON.stringify([row.client, row.ref]), row])), before = feedRows(base), after = feedRows(next);
  for (const [key, row] of after) put('feeds', row, before.get(key)); for (const [key, row] of before) if (!after.has(key)) removals.push(['feeds', [row.client, row.ref]]);
  return { rows, removals };
}
function* splitFeeds(database) {
  for (const [client, { entries, ...feed }] of Object.entries(database.companionFeeds ?? {})) { yield { client, ref: '', ...(feed.profileId ? { account: feed.profileId } : {}), value: feed }; for (const [position, entry] of entries.entries()) yield { client, ref: entry.localRef, position, value: entry }; }
}
function titleDifferences(base, next) {
  const items = new Map(), history = new Map(), before = byRef(base), after = byRef(next);
  for (const [ref, item] of after) if (!equalStoredJson(item, before.get(ref))) items.set(ref, item); for (const ref of before.keys()) if (!after.has(ref)) items.set(ref, null);
  for (const [ref, value] of Object.entries(next.providerHistory)) if (!equalStoredJson(value, base.providerHistory[ref])) history.set(ref, value); for (const ref of Object.keys(base.providerHistory)) if (!Object.hasOwn(next.providerHistory, ref)) history.set(ref, null);
  return { items, history };
}
/** With the whole library in view the writer's own editions are complete, so every row can be saved as it is. */
function wholeDifferences(base, result) {
  // Editions are decided in the stored order of the titles, as at every other save, and not in the order a store listed them.
  const sorted = values => Object.fromEntries(Object.entries(values ?? {}).sort(([left], [right]) => (left < right ? -1 : 1)));
  const next = equalStoredJson(base.providerItems, result.providerItems) ? result : { ...result, canonicalItems: rebuildCanonicalItems(sorted(result.providerItems), sorted(result.manualMatchDecisions), base.canonicalItems, sorted(result.editionSeparations)) };
  const rows = [], removals = [], before = new Map(), name = (store, row) => `${store}\u0000${JSON.stringify(primary(store)(row))}`;
  for (const [store, row] of splitLibrary(base)) before.set(name(store, row), [store, row]);
  for (const [store, row] of splitLibrary(next)) { const key = name(store, row), old = before.get(key); before.delete(key); if (old && equalStoredJson(old[1], row)) continue; rows.push([store, row]); if (store === 'items' && !equalStoredJson(old && keyRow(old[1]), keyRow(row))) rows.push(['keys', keyRow(row)]); }
  for (const [store, row] of before.values()) if (store !== 'meta') { removals.push([store, primary(store)(row)]); if (store === 'items') removals.push(['keys', row.recordRef]); }
  return { rows, removals };
}

/**
 * The same title was changed by a scan and by something else since the scan was calculated. What only one
 * of them changed is taken from it. Book details and the reviewed state of a key belong to the library; the
 * rest of a title belongs to the store.
 */
export function mergeTitle(base, next, now, path = []) {
  if (equalStoredJson(now, base)) return next; if (equalStoredJson(next, base) || equalStoredJson(next, now)) return now;
  if (path.at(-1) === 'purchaseOrigins' && [base ?? [], next, now].every(Array.isArray)) {
    const of = rows => new Map((rows ?? []).map(row => [row.occurrenceRef, row])), old = of(base), current = of(now), result = next.map(row => (current.has(row.occurrenceRef) ? mergeTitle(old.get(row.occurrenceRef), row, current.get(row.occurrenceRef), [...path, 'origin']) : row)), listed = of(next);
    return [...result, ...now.filter(row => !listed.has(row.occurrenceRef) && !old.has(row.occurrenceRef))];
  }
  if (plain(next) && plain(now)) {
    const out = {}; for (const key of new Set([...Object.keys(next), ...Object.keys(now)])) { const value = mergeTitle(plain(base) ? base[key] : undefined, next[key], now[key], [...path, key]); if (value !== undefined) out[key] = value; } return out;
  }
  return path.includes('enrichment') || path.includes('keyReview') ? now : next;
}

// --- Operations -------------------------------------------------------------------------------------

const activeAccount = (accounts, providers, provider) => providers.find(row => row.provider === provider)?.state.activeProfileId;
const named = ids => ({ ids: words(ids) }), byReference = refs => ({ refs: words(refs) });

/** Removes one account from a retained library that is not the current one. */
export async function removeRetainedAccount(storage, profileId) {
  if (!await storage.getAccount(profileId)) return false;
  const { library, sequence } = await storage.readLibrary(), next = withoutAccount(library, profileId); await storage.finishLookupKeys();
  const difference = wholeDifferences(library, next), gone = Object.values(library.providerItems).filter(item => item.profileId === profileId); difference.removals.push(['meta', SEEN + profileId]);
  await storage.saveResult({ sequence, ...difference, forget: { profileId, refs: new Set(gone.flatMap(item => [item.recordRef, item.id])) }, complete: true }); return true;
}
export function withoutAccount(library, profileId) {
  const next = structuredClone(library); removeProfileData(next, profileDependencies(next, profileId)); return validateDatabase(next);
}

export function createLibraryOperations({ storage, area, importSessionArea = null, onPurchaseSyncInvalidated = () => {}, onWork = () => {}, forgetAccount = async () => {}, indexAgain = () => {}, pause = () => new Promise(done => setTimeout(done)) }) {
  const small = async work => (await storage.readMany({ value: work }, ['meta', 'accounts', 'providers', 'items', 'userData', 'history', 'work'])).value;
  const accountsOf = async provider => { const { accounts, providers } = await small(async (tx, answer) => ({ accounts: await answer(tx.objectStore('accounts').index('provider').getAll(provider)), providers: await answer(tx.objectStore('providers').getAll()) })); return { all: accounts.map(row => row.profileId), rows: accounts, active: activeAccount(accounts, providers, provider), state: providers.find(row => row.provider === provider)?.state }; };
  const kindleAccount = async () => { const { active } = await accountsOf('kindle'); return { accounts: active ? [active] : [] }; };
  const reviewRefs = async ids => small(async (tx, answer) => (await Promise.all(words(ids).map(id => answer(tx.objectStore('userData').get(['enrichmentReviews', id]))))).flatMap(row => row?.value?.recordRefs ?? []));
  const nothing = async () => ({}), whole = async () => ({ whole: true }), removal = async ([id]) => (await storage.getAccount(id) ? { removal: id } : {}), importScope = async ([provider]) => (provider === 'amazon-games' ? { whole: true } : { accounts: (await accountsOf(provider)).all });

  /** Which records each operation concerns, and what it answers: `library` answers with the changed library. */
  const RULES = {
    beginProviderScan: { scope: nothing }, failProviderScan: { scope: nothing }, resetProviderProfileBaseline: { scope: nothing, library: true }, cancelProviderScan: { scope: nothing, library: true },
    selectProviderProfile: { scope: async ([id]) => { const { all } = await accountsOf('kindle'), job = (await readWork(storage, area))[KINDLE_REFRESH_KEY]; return job && !job.profileId && all.includes(id) ? { accounts: all } : {}; }, library: true },
    renameProviderProfile: { scope: nothing, library: true }, ensurePurchaseAccount: { scope: nothing }, migrateConsoleAccountBindings: { scope: nothing },
    getProviderProfiles: { scope: whole }, previewProviderProfileRemoval: { scope: removal, idle: true }, removeProviderProfile: { scope: removal, library: true, idle: true },
    mergeProviderItems: { scope: importScope, library: true },
    replaceProviderItems: { scope: importScope, library: true },
    importUnscopedProviderItems: { scope: importScope, library: true },
    importPurchaseSnapshot: { scope: async ([, target]) => ({ accounts: target?.accountRef ? [target.accountRef] : [] }) },
    importPurchaseEvidence: { scope: async ([entries]) => ({ accounts: words(await Promise.all(words(list(entries).map(entry => entry?.provider)).map(async provider => (await accountsOf(provider)).active))), kinds: ['ownershipProposals'] }), library: true },
    refreshPurchaseEvidence: { scope: async () => ({ accounts: words((await small((tx, answer, range) => answer(tx.objectStore('userData').getAll(range('ownershipProposals'))))).map(row => row.value?.profileId)), kinds: ['ownershipProposals'] }), library: true },
    applyPurchaseEvidence: { scope: async ([, ref]) => ({ ...byReference([ref]), kinds: ['ownershipProposals'] }), library: true }, dismissPurchaseEvidence: { scope: async () => ({ kinds: ['ownershipProposals'] }), library: true },
    getGoogleBooksEnrichmentJob: { scope: nothing }, saveGoogleBooksEnrichmentJob: { scope: nothing }, clearGoogleBooksEnrichmentJob: { scope: nothing }, acquireEnrichmentRun: { scope: nothing }, finishEnrichmentRun: { scope: nothing }, startGoogleBooksEnrichmentJob: { scope: whole, idle: true },
    commitEnrichmentBatch: { scope: async ([, , cursor, outcomes]) => { const job = (await readWork(storage, area))[GOOGLE_JOB]; return byReference(list(job?.queue).slice(cursor, cursor + list(outcomes).length).flatMap(id => list(job.targets?.[id]))); }, library: 'database' },
    saveOpenLibraryEnrichment: { scope: async ([ids]) => named(list(ids).map(String)), library: true },
    saveGoogleBooksEnrichments: { scope: async ([entries]) => named(list(entries).flatMap(entry => list(entry?.itemIds).map(String))), library: true }, saveGoogleBooksGenreHints: { scope: async ([entries]) => named(list(entries).flatMap(entry => list(entry?.itemIds).map(String))), library: true },
    saveEnrichmentReview: { scope: async ([review]) => byReference(list(review?.recordRefs)), library: true }, applyReviewedEnrichments: { scope: async ([selections]) => byReference(await reviewRefs(list(selections).map(entry => entry?.reviewId))), library: true },
    dismissEnrichmentReview: { scope: async ([ref]) => byReference(await reviewRefs([ref])), library: true }, dismissEnrichmentReviews: { scope: async ([refs]) => byReference(await reviewRefs(list(refs))), library: true },
    undoEnrichmentSelection: { scope: async ([ref]) => byReference(await changedTitles([ref])), library: true }, undoEnrichmentSelections: { scope: async ([refs]) => byReference(await changedTitles(list(refs))), library: true },
    saveKindleComicContents: { scope: async ([entries]) => named(list(entries).map(entry => String(entry?.itemId ?? '').trim())), library: true }, reparseKindleContents: { scope: async ([entries]) => named(list(entries).map(entry => entry?.itemId)), library: true },
    commitKindleContentsRefresh: { scope: async ([entries]) => { const job = (await readWork(storage, area))[KINDLE_REFRESH_KEY]; return named([...list(entries).map(entry => entry?.itemId), ...list(job?.queue).slice(job?.cursor, (job?.cursor ?? 0) + list(entries).length).map(entry => entry.id)]); } },
    checkKindleContentsRefreshItem: { scope: async ([, , , position]) => named([list((await readWork(storage, area))[KINDLE_REFRESH_KEY]?.queue)[position]?.id]) },
    getKindleContentsRefresh: { scope: kindleAccount, idle: true }, beginKindleContentsRefresh: { scope: kindleAccount }, finishKindleContentsRefresh: { scope: nothing }, interruptKindleContentsRefresh: { scope: nothing },
    beginCompanionFeed: { scope: nothing }, appendCompanionFeed: { scope: nothing }, commitCompanionFeed: { scope: async () => ({ feeds: true }) }, removeCompanionFeed: { scope: async () => ({ feeds: true }), library: true },
  };
  const changedTitles = async refs => small(async (tx, answer) => (await Promise.all(words(refs).map(ref => answer(tx.objectStore('history').get(['enrichmentHistory', ref]))))).map(row => row?.value?.recordRef));

  /** Let the existing writer calculate one operation on the given records. */
  async function calculate(operation, args, scope, options = {}) {
    const loaded = await load(storage, area, scope), held = createPlace(area, loaded), session = importSessionArea && { get: keys => importSessionArea.get(keys), remove: async keys => { held.later.push(() => importSessionArea.remove(keys)); } };
    const writer = createStorageWriter(held.place, undefined, { importSessionArea: session, onPurchaseSyncInvalidated: events => { held.later.push(() => { /* nobody waits for a companion that does not answer */ void Promise.resolve().then(() => onPurchaseSyncInvalidated(events)).catch(() => {}); }); } });
    const result = await writer.execute(operation, args, null, options); await Promise.resolve(); return { ...held, loaded, result };
  }
  const before = async held => { for (const { others, after } of held.writes) if (!after) await area.set(others); };
  const afterwards = async held => { for (const { others, after } of held.writes) if (after) await area.set(others); for (const work of held.later) try { await work(); } catch { /* the library itself is saved */ } };
  const workOf = changed => { if (changed.work.size) queueMicrotask(() => { try { onWork([...changed.work.keys()]); } catch { /* only a hint to open pages */ } }); return changed.work; };

  /**
   * What removing an account deletes and changes. Its titles are deleted directly. Only for titles of other accounts that
   * shared an edition, a decision or a lookup key with them, the editions are decided again.
   */
  async function removalChanges(id, { loaded: { base, joined }, outcome: { database }, work }) {
    const own = Object.values(base.providerItems).filter(item => item.profileId === id), ids = new Set(own.map(item => item.id)), gone = new Set(own.map(item => item.recordRef)), past = Object.entries(base.providerHistory).filter(([, entry]) => entry.item.profileId === id);
    const difference = otherDifferences(base, database), regroup = new Set(await storage.sharingKeys(own)), related = [], known = own.map(item => ['items', item]);
    const both = ([store, row]) => store === 'userData' && ['manualMatchDecisions', 'editionSeparations'].includes(row.kind) && row.subjects.some(name => !ids.has(name)), saved = ([store, key]) => (store === 'userData' || store === 'history' ? [store, (store === 'history' ? historyRow : userRow)(...key, base[key[0]][key[1]])] : null);
    const rows = difference.rows.filter(entry => !(both(entry) && related.push({ kind: entry[1].kind, ref: entry[1].ref, row: entry[1] }))), removals = difference.removals.filter(entry => { const before = saved(entry); if (before) known.push(before); return !(before && both(before) && related.push({ kind: entry[1][0], ref: entry[1][1], row: null })); });
    for (const edition of joined) { const others = edition.providerItemIds.filter(name => !ids.has(name)); if (others.length) for (const name of others) { const item = base.providerItems[name]; if (item) regroup.add(item.recordRef); } else { removals.push(['editions', edition.id]); known.push(['editions', edition]); } }
    // Many lookup keys are deleted right after the account, in steps. They name no title that still exists.
    const later = own.length > GROUP ? own.map(item => item.recordRef).sort() : [], stale = []; for (let at = 0; at < later.length; at += 1000) stale.push(['put', { kind: STALE_KEYS, id: crypto.randomUUID(), batch: 0, part: 0, refs: later.slice(at, at + 1000) }]);
    for (const item of own) { removals.push(['items', item.recordRef]); if (!later.length) removals.push(['keys', item.recordRef]); } for (const [ref, entry] of past) { removals.push(['history', ['providerHistory', ref]]); known.push(['history', historyRow('providerHistory', ref, entry)]); }
    removals.push(['meta', SEEN + id]); const receipts = Object.fromEntries(Object.entries(work[RECEIPTS_KEY] ?? {}).filter(([, receipt]) => receipt.profileId !== id));
    return { change: { rows, removals, related, regroup: [...regroup], gone, known, forget: { profileId: id, refs: new Set([...gone, ...past.map(([ref]) => ref), ...ids]) }, work: [...await planRows(base.providerProfiles[id].provider, id), ...stale] }, receipts };
  }
  /** Saves a calculated result in one transaction. Runs inside the shared queue. */
  async function save(operation, args, held) {
    const { database, changed: libraryChanged, work } = held.outcome, { base, sequence } = held.loaded; if (!libraryChanged && !work.size) { await before(held); await afterwards(held); return { revision: await storage.getRevision(), changed: [] }; }
    await before(held); let saved;
    if (!libraryChanged) saved = await storage.saveResult({ sequence, meta: work });
    else if (operation === 'removeProviderProfile') { const { change, receipts } = held.removal ?? await removalChanges(args[0], held); work.set(RECEIPTS_KEY, receipts); await forgetAccount(args[0], 'before'); saved = await storage.saveResult({ sequence, ...change, meta: work }); }
    else if (held.loaded.whole) {
      const difference = wholeDifferences(base, database);
      saved = await storage.saveResult({ sequence, ...difference, meta: work, complete: true, resting: !difference.rows.some(([store]) => ['items', 'keys', 'editions'].includes(store)) && !difference.removals.some(([store]) => ['items', 'editions'].includes(store)) });
    } else {
      const { items, history } = titleDifferences(base, database), { rows, removals } = otherDifferences(base, database), accounts = new Map();
      // A title can only be prepared when its account is known, so a new account is part of the same change.
      for (const [store, row] of rows) if (store === 'accounts' && !base.providerProfiles[row.profileId]) accounts.set(row.profileId, row);
      if (operation === 'renameProviderProfile') for (const row of await small((tx, answer) => answer(tx.objectStore('history').index('account').getAll(args[0])))) { const label = database.providerProfiles[args[0]].nickname; if (row.kind === 'providerHistory' && row.value.profileLabel !== label) rows.push(['history', { ...row, value: { ...row.value, profileLabel: label } }]); }
      saved = await storage.saveResult({ sequence, items, history, accounts, rows, removals, meta: work });
    }
    workOf({ work }); await afterwards(held); return saved;
  }

  /** The existing storage shows a quick check only through its lease. Here every running scan is noted in its account, where all pages see it. */
  function showRunning(held, provider) {
    const { outcome } = held, scan = outcome.work.get(SCANS_KEY)?.[provider]; if (!scan?.readOnlyStart) return;
    delete scan.readOnlyStart; delete scan.fullStartDigest; const database = structuredClone(outcome.database), health = validateSyncHealth({ attemptRef: scan.attemptRef, status: 'running', mode: scan.mode, attemptedProfileLabel: scan.profileLabel, startedAt: scan.startedAt, finishedAt: null, retryable: false });
    database.providerProfiles[scan.profileId].state.syncHealth = health; if (database.providers[provider]?.activeProfileId === scan.profileId) database.providers[provider].syncHealth = health; Object.assign(outcome, { database, changed: true });
  }

  /** One operation inside the shared queue: read, calculate, save. Large reading work first tries it without holding others up. */
  async function perform(operation, args, options) {
    const rule = RULES[operation], calculated = async () => { const held = await calculate(operation, args, await rule.scope(args), options); held.outcome = held.results(); if (operation === 'beginProviderScan') showRunning(held, args[0]); return held; };
    // Reading for a removal is done before others have to wait. What still needs the lookup keys is read again inside the queue, which waits for them.
    const prepared = async () => { const held = await calculated(); if (operation === 'removeProviderProfile') held.removal = await removalChanges(args[0], held).catch(error => { if (error?.code !== 'storage-conflict') throw error; }); return held; };
    for (let tries = 0; ; tries++) try {
      const early = rule.idle && tries < 2 ? await prepared() : null;
      const { held, saved } = await storage.exclusively(async () => { const held = early ?? await calculated(); return { held, saved: await save(operation, args, held) }; });
      return { result: held.result, saved, held };
    } catch (error) { if (!(rule.idle && tries < 2 && error?.code === 'storage-conflict' && error.retryable)) throw error; }
  }

  // --- Provider scans -----------------------------------------------------------------------------------

  const PLAN = 'import', planKey = (provider, batch) => [PLAN, provider, batch, 0], planRange = (range, provider) => range(PLAN, provider);
  const readPlan = provider => small(async (tx, answer) => answer(tx.objectStore('work').get(planKey(provider, 0))));
  /** Deletes a plan and what is left of an earlier one. */
  const planRows = async (provider, profileId = null) => { const keys = await small((tx, answer, range) => answer(tx.objectStore('work').getAllKeys(planRange(range, provider)))); if (profileId) { const plan = await readPlan(provider); if (plan && plan.profileId !== profileId) return []; } return keys.map(key => ['delete', key]); };
  const requestDigest = (provider, values, snapshot, details, fingerprint) => { const { quickSyncAt, fullSyncAt, ...rest } = details; return providerCheckDigest(JSON.parse(JSON.stringify({ provider, values, snapshot: snapshot ?? null, details: rest, fingerprint: fingerprint ?? null }))); };

  /** The few titles a quick check returned are enough when nothing about it depends on the rest of the account. */
  async function scanScope([provider, values, details, snapshot]) {
    if (provider === 'amazon-games') return { whole: true };
    const scan = (await readWork(storage, area))[SCANS_KEY]?.[provider]; if (!scan?.profileId) return {};
    const account = await storage.getAccount(scan.profileId), { active } = await accountsOf(provider), complete = { accounts: words([scan.profileId]) }, state = account?.state;
    if (!account || !Array.isArray(values) || values.length > 500 || details?.syncMode !== 'incremental' || scan.mode !== 'incremental' || ['steam', 'audible', 'libro-fm'].includes(provider) || provider === 'kobo' && snapshot || active !== scan.profileId || state.addOnCount || Object.values(COUNTS).reduce((sum, name) => sum + (state[name] ?? 0), 0) !== state.recordCount || values.some(value => value?.mediaType === 'game-addon')) return complete;
    const held = await small((tx, answer, range) => answer(tx.objectStore('items').index('account').count(range(scan.profileId)))); if (held !== state.recordCount) return complete;
    const ids = values.flatMap(value => [value?.providerItemId, provider === 'humble' && typeof value?.providerItemId === 'string' && globalThis.GalacticPurchaseAdapters.humbleEntitlementAlias(value.providerItemId, value.metadata?.purchaseId)]).filter(id => typeof id === 'string' && id).map(id => providerItemKey(provider, id, account.keySpace));
    return { ids: words(ids), history: [scan.profileId], part: true };
  }
  /** The result of a scan as titles to save, and the last step that completes it. */
  function planScan(held, provider, scan, scope) {
    const { base } = held.loaded, { database } = held.outcome, profileId = scan.profileId, account = database.providerProfiles[profileId];
    if (scope.part) {
      // The writer counted the titles it could see. The account keeps its number of all others.
      const seen = profileCounts(Object.values(base.providerItems)), now = profileCounts(Object.values(database.providerItems)), former = base.providerProfiles[profileId].state;
      for (const state of [account.state, database.providers[provider]]) for (const name of ['recordCount', ...Object.values(COUNTS)]) state[name] = (former[name] ?? 0) + now[name] - seen[name];
    }
    const { items, history } = titleDifferences(base, database), earlier = byRef(base), changes = [], retired = [], same = []; let at = null;
    for (const [ref, item] of items) {
      if (!item) { if (history.get(ref)) retired.push([ref, history.get(ref)]); continue; }
      const old = earlier.get(ref); if (old && item.observedAt && equalStoredJson(seenAt(old, item.observedAt), item) && (at ??= item.observedAt) === item.observedAt) { same.push([old, item]); continue; }
      changes.push(old ? { ref, base: old, next: item } : { ref, next: item, ...(history.has(ref) && history.get(ref) === null ? { back: true } : {}) });
    }
    // Few unchanged titles are simply saved with their new date.
    if (same.length <= FEW && changes.length + same.length <= GROUP) { for (const [old, item] of same) changes.push({ ref: item.recordRef, base: old, next: item }); same.length = 0; }
    const observed = same.map(([, item]) => item.recordRef), { rows, removals } = otherDifferences(base, database), own = ([store, row]) => !(store === 'accounts' && row.profileId === profileId || store === 'providers' && row.provider === provider);
    return { changes, final: { account, state: database.providers[provider], retired, seen: observed.length ? { at, observed } : null, rows: rows.filter(own), removals: removals.filter(([store, key]) => !(store === 'userData' && ['contentReviews', 'manualMatchDecisions', 'editionSeparations'].includes(key[0]))) } };
  }
  /** The new "last found" note of an account: one date for most titles, others by name. */
  async function seenRow(profileId, { at, observed }) {
    const { row, items } = await small(async (tx, answer, range) => { const items = []; await eachRow(tx.objectStore('items').index('account'), range(profileId), item => { items.push([item.recordRef, item.observedAt]); }, undefined, item => [item.profileId, item.recordRef], globalThis.IDBKeyRange); return { row: await answer(tx.objectStore('meta').get(SEEN + profileId)), items }; });
    const found = new Set(observed), all = found.size * 2 >= items.length ? at : row?.all ?? null, other = {};
    for (const [ref, own] of items) {
      const former = row && (Object.hasOwn(row.other ?? {}, ref) ? row.other[ref] : row.all) || '', date = found.has(ref) ? at : former && !(own >= former) ? former : '';
      const shown = all && !(own >= all) ? all : ''; if (date !== shown) other[ref] = date;
    }
    return ['meta', { key: SEEN + profileId, all, other }];
  }

  /** Titles of one group on top of what is saved now, and what follows from them. */
  async function groupChange(changes, profileId) {
    const items = new Map(), history = new Map(), decisions = [], delta = {}, count = (item, by) => { delta[COUNTS[item.mediaType]] = (delta[COUNTS[item.mediaType]] ?? 0) + by; delta.recordCount = (delta.recordCount ?? 0) + by; };
    const now = await small(async (tx, answer, _range, dated, present) => { const store = tx.objectStore('items'), held = await present(store, changes.map(({ ref }) => ref)); return dated(await Promise.all(changes.map(({ ref }) => (held.has(ref) ? answer(store.get(ref)) : undefined)))); });
    changes.forEach(({ ref, base, next, back }, index) => { const current = now[index], item = current ? mergeTitle(base ?? current, next, current) : next; items.set(ref, item); if (back) history.set(ref, null); if (current) count(current, -1); count(item, 1); });
    const moved = changes.filter(({ ref }, index) => now[index] && now[index].mediaType !== items.get(ref).mediaType).map(({ ref }) => items.get(ref).id);
    // A decision about a title does not outlive a change of its kind (reconcileMediaChanges).
    if (moved.length) for (const row of await small(async (tx, answer) => (await Promise.all(moved.map(id => answer(tx.objectStore('userData').index('subject').getAll(id))))).flat())) if (['contentReviews', 'manualMatchDecisions', 'editionSeparations'].includes(row.kind)) decisions.push([row.kind, row.ref]);
    return { items, history, decisions, delta, profileId };
  }
  const currentScan = async token => { const work = await readWork(storage, area), scans = work[SCANS_KEY] ?? {}, entry = Object.entries(scans).find(([, scan]) => scan.scanToken === token); return entry ? { work, scans, provider: entry[0], scan: entry[1] } : null; };

  /** The step that completes a scan: remaining titles, retirement, the state of the account, the receipt, and the end of the lease. */
  async function finishScan(provider, header, changes, extra = {}) {
    const current = await currentScan(header.scanToken); if (!current || current.scan.profileId !== header.profileId || !await storage.getAccount(header.profileId)) return null;
    const { final } = header, change = await groupChange(changes, header.profileId), rows = [...final.rows], removals = [...final.removals];
    if (final.retired.length) {
      const saved = await small(async (tx, answer, _range, dated) => dated(await Promise.all(final.retired.map(([ref]) => answer(tx.objectStore('items').get(ref))))));
      final.retired.forEach(([ref, entry], index) => { if (saved[index]) { change.items.set(ref, null); change.history.set(ref, { ...entry, item: saved[index] }); } });
    }
    rows.push(['accounts', final.account], ['providers', providerRow(provider, final.state)]); if (final.seen) rows.push(await seenRow(header.profileId, final.seen));
    const scans = { ...current.scans }; delete scans[provider];
    const meta = new Map([...header.work, [SCANS_KEY, scans], [RECEIPTS_KEY, { ...current.work[RECEIPTS_KEY], [provider]: header.receipt }]]);
    const saved = await storage.saveResult({ items: change.items, history: change.history, decisions: change.decisions, rows, removals, meta, ...extra }); workOf({ work: meta }); return saved;
  }

  /** Carries out a saved plan, one group at a time. Other changes are saved between the groups. */
  const running = new Map();
  function carryOut(provider) {
    if (!running.has(provider)) running.set(provider, (async () => {
      const release = storage.holdBlocks(); try { for (;;) {
        const step = await storage.exclusively(async () => {
          const header = await readPlan(provider); if (!header) return { done: true, saved: null };
          const drop = async () => { await storage.saveResult({ work: await planRows(provider) }); return { done: true, saved: null }; };
          const current = await currentScan(header.scanToken); if (!current || current.provider !== provider || current.scan.profileId !== header.profileId) return drop();
          const group = await small(async (tx, answer, range) => (await answer(tx.objectStore('work').getAll(planRange(range, provider), 2))).find(row => row.batch > 0));
          if (!group) { const saved = await finishScan(provider, header, [], { work: await planRows(provider) }); return saved ? { done: true, saved } : drop(); }
          const change = await groupChange(group.changes, header.profileId), account = structuredClone(await storage.getAccount(header.profileId)); if (!account) return drop();
          const { state } = await accountsOf(provider), rows = [], add = target => { for (const [name, by] of Object.entries(change.delta)) target[name] = Math.max(0, (target[name] ?? 0) + by); };
          add(account.state); rows.push(['accounts', account]); if (state?.activeProfileId === header.profileId) { const next = { ...state }; add(next); rows.push(['providers', providerRow(provider, next)]); }
          await storage.saveResult({ items: change.items, history: change.history, decisions: change.decisions, rows, work: [['delete', planKey(provider, group.batch)]] }); return { done: false };
        });
        if (step.done) return step.saved; await pause();
      } } finally { release(); indexAgain(); }
    })().finally(() => { running.delete(provider); }));
    return running.get(provider);
  }
  async function writePlan(provider, header, changes) {
    // In the order of the prepared search blocks each group changes a few neighbouring blocks instead of all of them.
    changes = changes.toSorted((a, b) => (a.ref < b.ref ? -1 : 1));
    // Without blocks a group takes less time, so it can be larger while an edit in between still waits no longer.
    const large = changes.length >= LARGE && changes.length >= LARGE_PART * (await storage.blocksState()).total, size = large ? LARGE_GROUP : GROUP;
    const groups = []; for (let index = 0; index < changes.length; index += size) groups.push({ kind: PLAN, id: provider, batch: groups.length + 1, part: 0, changes: changes.slice(index, index + size) });
    await storage.exclusively(async () => { const old = await planRows(provider); if (old.length) await storage.saveResult({ work: old }); });
    // The first row is written last. Without it the others mean nothing and are deleted.
    for (let index = 0; index < groups.length; index += 5) await storage.exclusively(() => storage.saveResult({ work: groups.slice(index, index + 5).map(row => ['put', row]) }));
    await storage.exclusively(() => storage.saveResult({ work: [['put', { kind: PLAN, id: provider, batch: 0, part: 0, ...header }]] }));
    // Pages and matching prepare what has no block themselves, so this costs them time for a moment, never an answer.
    if (large) await storage.dropBlocks();
  }

  /** The received titles are saved and the import continues by itself, so "nothing was changed" would be wrong. */
  const unfinishedImport = error => { if (error?.code !== 'storage-quota') throw error; throw new StorageInterfaceError('storage-quota', 'There is not enough storage space to finish this import. What was received is kept. Free some space, then scan again.', { cause: error, retryable: true }); };
  async function commitScan(args, options) {
    const [provider, values, details, snapshot, scanToken, tabId = null, includeResult = false, fingerprint = null] = args;
    const answered = async (held, receipt) => { const loaded = held?.outcome.database ?? (await load(storage, area, { accounts: [receipt.profileId] })).base; if (!includeResult) return loaded; return held ? { ...held.result, database: loaded } : { database: loaded, scanResult: repeatedResult(loaded, provider, receipt.profileId, values) }; };
    const digest = plain(details) && Array.isArray(values) ? await requestDigest(provider, values, snapshot, details, fingerprint) : null;
    const known = async () => { const work = await readWork(storage, area), receipt = work[RECEIPTS_KEY]?.[provider]; return receipt?.scanToken === scanToken && receipt.tabId === tabId && receipt.mode === details?.syncMode ? receipt : null; };
    const same = receipt => { if (receipt.requestDigest !== digest) throw Error('This scan already completed with different results. Start a fresh scan.'); };
    const repeated = await known(); if (repeated && (await storage.getAccount(repeated.profileId))?.state.syncHealth?.attemptRef === repeated.attemptRef) { same(repeated); return { result: await answered(null, repeated), saved: null }; }
    const unfinished = await readPlan(provider);
    if (unfinished?.scanToken === scanToken) { same(unfinished.receipt); const saved = await carryOut(provider).catch(unfinishedImport), receipt = await known(); if (!receipt) throw Error(SUPERSEDED); return { result: await answered(null, receipt), saved }; }
    if (provider === 'amazon-games') return commitWholeScan(args, options, digest);

    const scope = await scanScope(args), held = await calculate('commitProviderScan', args, scope, options); held.outcome = held.results();
    const scan = held.loaded.work[SCANS_KEY][provider], { changes, final } = planScan(held, provider, scan, scope), work = new Map(held.outcome.work); work.delete(SCANS_KEY);
    const header = { scanToken, profileId: scan.profileId, final, work: [...work], receipt: { scanToken, tabId, mode: details.syncMode, profileId: scan.profileId, attemptRef: scan.attemptRef, requestDigest: digest, finishedAt: new Date().toISOString() } };
    await before(held); let saved;
    if (changes.length <= GROUP) saved = await storage.exclusively(() => finishScan(provider, header, changes)); else {
      const release = storage.holdBlocks(); try { await writePlan(provider, header, changes); saved = await carryOut(provider).catch(unfinishedImport); } finally { release(); indexAgain(); }
    }
    if (!saved) throw Error(SUPERSEDED); await afterwards(held); return { result: await answered(held), saved };
  }
  /** Amazon Games can combine titles that decisions of the whole library refer to, so it is saved as a whole. */
  async function commitWholeScan(args, options, digest) {
    const [provider, , details, , scanToken, tabId = null] = args;
    for (let tries = 0; ; tries++) try {
      const calculated = async () => { const held = await calculate('commitProviderScan', args, { whole: true }, options); held.outcome = held.results(); const scan = held.loaded.work[SCANS_KEY][provider]; held.outcome.work.set(RECEIPTS_KEY, { ...held.loaded.work[RECEIPTS_KEY], [provider]: { scanToken, tabId, mode: details.syncMode, profileId: scan.profileId, attemptRef: scan.attemptRef, requestDigest: digest, finishedAt: new Date().toISOString() } }); return held; };
      const early = tries < 2 ? await calculated() : null;
      return await storage.exclusively(async () => { const held = early ?? await calculated(), saved = await save('commitProviderScan', args, held); return { result: held.result, saved }; });
    } catch (error) { if (!(tries < 2 && error?.code === 'storage-conflict' && error.retryable)) throw error; }
  }
  /** The answer to a repeated request of a finished scan, as the existing writer gives it. */
  function repeatedResult(database, provider, profileId, values) {
    const ids = new Set(values.map(value => value.providerItemId)), ownership = { unconfirmed: 0, covered: 0, review: 0, subscriptions: 0 };
    if (provider === 'kobo') for (const item of Object.values(database.providerItems)) if (ids.has(item.providerItemId)) { if (item.ownership === 'subscription') ownership.subscriptions++; if (item.ownership === 'unknown') { ownership.unconfirmed++; if (database.ownershipReviews[item.recordRef]?.ownership === 'owned') ownership.covered++; else ownership.review++; } }
    return { changes: database.providerProfiles[profileId]?.state.syncHealth?.differences, ownership, checkedAt: new Date().toISOString() };
  }

  async function beginScan(args, options) {
    // What an interrupted scan had completely received is saved before a new one takes its place.
    const plan = await readPlan(args[0]); if (plan) await carryOut(args[0]);
    const done = await perform('beginProviderScan', args, options), { result } = done;
    return { ...done, result: { ...result, database: await providerLibrary(args[0], result.profileId) } };
  }
  /** The accounts, and the titles of one account, for the page of its store. Nothing is calculated from it. */
  async function providerLibrary(provider, profileId = null) {
    const id = profileId ?? (await accountsOf(provider)).active, build = createAssembler();
    await small(async (tx, answer, range, dated) => {
      for (const store of ['providers', 'accounts']) for (const row of await answer(tx.objectStore(store).getAll())) if (readable(store, row)) build.add(store, row);
      if (id) { const rows = []; await eachRow(tx.objectStore('items').index('account'), range(id), row => { if (readable('items', row)) rows.push(row); }, undefined, row => [row.profileId, row.recordRef], globalThis.IDBKeyRange); for (const row of await dated(rows)) build.add('items', row); }
      if (provider === 'kindle') for (const kind of ['contentReviews', 'kindleContentsObservations']) { const store = kind === 'contentReviews' ? 'userData' : 'history'; for (const row of await answer(tx.objectStore(store).getAll(range(kind)))) if (readable(store, row)) build.add(store, row); }
    });
    const library = build.finish(); for (const name of ['providers', 'providerProfiles', ...USER_KINDS, ...HISTORY_KINDS]) library[name] ??= {}; return library;
  }
  /** Humble and Fanatical accounts for purchase sharing, prepared again only after a change. */
  let shared = null;
  async function purchaseLibrary() {
    const revision = (await storage.getRevision()).digest; if (shared?.revision === revision) return shared.library;
    const accounts = [...(await accountsOf('humble')).all, ...(await accountsOf('fanatical')).all], loaded = await load(storage, area, { accounts, feeds: true });
    shared = { revision, library: loaded.base }; return shared.library;
  }

  /** Continues what an earlier background could not finish. */
  async function resume() {
    const providers = await small(async (tx, answer, range) => [...new Set((await answer(tx.objectStore('work').getAllKeys(range(PLAN)))).map(key => key[1]))]);
    for (const provider of providers) if (await readPlan(provider)) await carryOut(provider); else await storage.exclusively(async () => { if (!await readPlan(provider)) await storage.saveResult({ work: await planRows(provider) }); });
    return providers.length;
  }

  async function run(operation, args = [], options = {}) {
    args = structuredClone(args);
    if (operation === 'commitProviderScan') return commitScan(args, options); if (operation === 'beginProviderScan') return beginScan(args, options);
    // The page may give up waiting while its scan is already being saved. The scan is then not a failure.
    if (operation === 'failProviderScan') { const plan = await readPlan(args[0]); if (plan?.scanToken === args[1] && await currentScan(args[1])) return { result: false, saved: null }; }
    const done = await perform(operation, args, options); if (operation === 'removeProviderProfile') { shared = null; void storage.dropStaleKeys().catch(() => { /* continued at the next start */ }); await forgetAccount(args[0], 'after'); indexAgain(); } return done;
  }
  /** Inside the background the answer is a library with the records concerned. Its accounts and their numbers are complete.
   * `page`: the short answer for a page, which reads the changed records itself. */
  async function execute(operation, args, { page = false, ...options } = {}) {
    if (!Object.hasOwn(RULES, operation) && operation !== 'commitProviderScan') throw Error('Unsupported Galactic Library storage operation.');
    const { result, saved } = await run(operation, args, options), rule = RULES[operation]; if (!page || !rule?.library) return result;
    const answer = { format: 1, delta: {}, revision: saved?.revision ?? await storage.getRevision(), changed: !saved || saved.changed.length > 1000 ? null : saved.changed };
    return rule.library === 'database' ? { ...result, database: answer } : answer;
  }
  return Object.freeze({ execute, resume, providerLibrary, purchaseLibrary, readWork: () => readWork(storage, area), operations: Object.freeze([...Object.keys(RULES), 'commitProviderScan']) });
}
