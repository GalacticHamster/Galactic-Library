// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * The library list of a page that follows single changes.
 *
 * library-browse.js and library-acquisitions.js define what a row is, which rows belong together, what a
 * search finds and how rows are sorted. This module gives the same rows in the same order
 * (tests/library-rows.test.mjs), but it keeps its results: after a change only the titles concerned are
 * prepared, grouped and counted again, and only their rows are drawn again.
 *
 * Not part of the packaged extension until the new storage is activated.
 */
import { MUTATION_DELTA_FORMAT } from '../lib/mutation-delta.js';
import { preferredDisplayTitle } from '../lib/display-title.js';
import { identityEvidence } from '../lib/identity.js';
import { effectiveOwnershipRecord } from '../lib/ownership.js';
import { profileCounts } from '../lib/profile-management.js';
import { compareTitles } from '../lib/title-sort.js';
import { CONTENTS_REVIEW, LIST, MISSING_INFORMATION, REMINDER, accountWords, bucketKey, listEntries } from '../lib/library-blocks.js';
import { accountLabel } from './formatters.js';
import { acquisitionHistory, consolidateLibraryRows } from './library-acquisitions.js';
import { recordQualifies, recordSearchRank, searchKey } from './library-browse.js';
import { paginationState } from './pagination.js';
export { recordQualifies, recordSearchRank, searchKey } from './library-browse.js';

// --- The library in memory and its changes ------------------------------------------------

/** Where a library came from: the library before it and the records that differ. */
const origins = new WeakMap(), prepared = new WeakMap();
/** Entries that were saved with the library (library-blocks.js), by record reference. */
export const usePrepared = (database, entries) => { prepared.set(database, entries); return database; };
const PARTS = new Set(['providerProfiles', 'providers', 'providerItems', 'readingStates', 'readingOrders', 'contentReviews', 'titleAliases', 'ownershipReviews', 'reminderReviews', 'companionFeeds', 'canonicalItems', 'manualMatchDecisions', 'editionSeparations', 'enrichmentReviews', 'enrichmentHistory', 'kindleContentsObservations', 'ownershipProposals', 'providerHistory']);
const WHOLE = new Set(['ownershipPolicy', 'legacyProfileNamespaces', 'unresolvedProfileState']);
/** Copying a map of 100,000 titles for one change would take most of the time a change may take. */
const LARGE = 2000;
/**
 * Applies a compact answer to the library a page shows. The result is a new object, so that everything
 * that compares libraries notices the change. Large maps are changed in place and shared.
 */
export function applyLibraryChanges(database, response) {
  if (!response || typeof response !== 'object') return database; if (response.format !== MUTATION_DELTA_FORMAT || !response.delta || typeof response.delta !== 'object') return response;
  const next = { ...(database ?? {}) }, changes = new Map(); let known = true;
  for (const [part, patch] of Object.entries(response.delta)) {
    if (WHOLE.has(part)) { next[part] = patch; changes.set(part, null); continue; }
    if (!PARTS.has(part) || !patch || typeof patch !== 'object') { known = false; continue; }
    const before = new Map(), current = next[part] ?? {}, map = sizeOf(current) > LARGE ? current : { ...current };
    for (const [key, value] of Object.entries(patch)) { before.set(key, current[key]); if (value === null || value === undefined) delete map[key]; else map[key] = value; }
    next[part] = map; sizes.delete(map); changes.set(part, before);
  }
  if (known && database) origins.set(next, { from: new WeakRef(database), changes });
  const entries = prepared.get(database); if (entries) prepared.set(next, entries);
  return next;
}
const sizes = new WeakMap();
const sizeOf = map => { let size = sizes.get(map); if (size === undefined) { size = 0; for (const key in map) if (++size > LARGE) break; sizes.set(map, size); } return size; };

// --- One title ----------------------------------------------------------------------------

const NONE = Object.freeze([]), date = value => { const time = Date.parse(value); return Number.isFinite(time) ? time : null; };
/** The list the page shows at the moment, and how it follows a change. */
let shown = null, follow = null;

/** The same values as in createLibraryBrowseProjection. What a list rarely needs is calculated when it is asked for. */
class BrowseValue {
  constructor(record, entry, view) { this.record = record; this.entry = entry; this.view = view; }
  get identity() { return this.known ??= identityEvidence(this.record); }
  get unitType() { return this.entry[LIST.unitType]; }
  get series() { return this.entry[LIST.series]; }
  get genres() { return this.entry[LIST.genres]; }
  get titles() { return this.entry[LIST.titles]; }
  get aliases() { return this.entry[LIST.aliases]; }
  get identifiers() { return this.entry[LIST.identifiers]; }
  get search() { return this.words ??= `${this.entry[LIST.search]} ${this.view.wordsOf(this.record)}`; }
  get added() { return date(this.record.acquiredAt); }
  get updated() { return date(this.record.updatedAt); }
  get reading() { return ['book', 'audiobook'].includes(this.record.mediaType) ? this.view.database.readingStates?.[this.record.recordRef]?.status ?? 'not-saved' : null; }
  get missing() { return Boolean(this.entry[LIST.flags] & MISSING_INFORMATION); }
  get review() { return Boolean(this.entry[LIST.flags] & CONTENTS_REVIEW) || this.view.pending.has(this.record.recordRef); }
}

// --- The list -----------------------------------------------------------------------------

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }), titleSortKey = globalThis.LibraryTitleSort.key;
const byTitle = (a, b) => collator.compare(a.sortKey ??= titleSortKey(a.canonical.title), b.sortKey ??= titleSortKey(b.canonical.title)) || String(a.canonical.title ?? '').localeCompare(String(b.canonical.title ?? '')) || a.canonical.id.localeCompare(b.canonical.id);
const SALE = new Set(['humble', 'fanatical']), FREE = /(?:_|-)free$/iu, distinct = values => [...new Set(values.filter(Boolean))];

export function createLibraryBrowseProjection() {
  let view = null; const project = database => { if (view?.database === database) return view.projection; const chain = changesSince(view?.database, database); if (view && chain) for (const { next, changes } of chain) view.follow(next, changes); else view = new LibraryView(database); shown = new WeakRef(view); follow = project; return view.projection; }; return project;
}
function changesSince(from, to) {
  const chain = []; for (let at = to; at !== from; ) { const origin = origins.get(at), before = origin?.from.deref(); if (!from || !before || chain.length > 50) return null; chain.unshift({ next: at, changes: origin.changes }); at = before; } return chain;
}

/** One line of the list with what is remembered about it: its place, its sort key and how often it was acquired. */
class Row { constructor({ canonical, title, records, canonicalIds, historyRecords }) { this.canonical = canonical; this.title = title; this.records = records; this.canonicalIds = canonicalIds; this.historyRecords = historyRecords; this.place = 0; this.sortKey = undefined; this.counted = null; this.count = 0; } }

class LibraryView {
  constructor(database) {
    this.database = database; this.values = new Map(); this.accounts = new Map(); this.buckets = new Map(); this.past = new Map(); this.pastKey = new Map(); this.epoch = {}; this.order = null;
    this.pending = pendingReviews(database);
    const entries = prepared.get(database), items = Object.values(database.providerItems), missing = items.filter(item => !entries?.has(item.recordRef));
    const made = new Map(this.prepare(missing).map(entry => [entry[0], entry]));
    for (const item of items) this.setValue(item, entries?.get(item.recordRef) ?? made.get(item.recordRef));
    this.linkAddOns();
    for (const [ref, entry] of Object.entries(database.providerHistory ?? {})) this.setPast(ref, entry);
    for (const edition of Object.values(database.canonicalItems)) { const key = this.keyOf(edition), bucket = this.buckets.get(key); if (bucket) bucket.editions.push(edition.id); else this.buckets.set(key, { editions: [edition.id], rows: NONE }); }
    this.group(this.buckets.keys()); this.countClaims(); this.publish(true);
  }
  prepare(items) { const { titleAliases, contentReviews } = this.database; return items.length ? listEntries(items.map(item => ({ item, aliases: titleAliases?.[item.recordRef], review: contentReviews?.[item.id] }))) : []; }
  /** Who belongs where. Only changes and questions about single records need it, so it is made after the first display. */
  get index() {
    if (this.found) return this.found; const refs = new Map(), editionOf = new Map(), bucketOf = new Map(); for (const [id, { record }] of this.values) refs.set(record.recordRef, id);
    for (const [key, { editions }] of this.buckets) for (const id of editions) bucketOf.set(id, key); for (const edition of Object.values(this.database.canonicalItems)) for (const id of edition.providerItemIds) editionOf.set(id, edition.id); return this.found = { refs, editionOf, bucketOf };
  }
  wordsOf(record) { const key = `${record.provider}\0${record.profileId}`; let words = this.accounts.get(key); if (words === undefined) { words = accountWords(record, this.database); this.accounts.set(key, words); } return words; }
  setValue(item, entry) { this.values.set(item.id, new BrowseValue(item, entry, this)); if (this.found) this.found.refs.set(item.recordRef, item.id); if (this.reminders) { if (entry[LIST.flags] & REMINDER) this.reminders.add(item.id); else this.reminders.delete(item.id); } }
  removeValue(id) { const value = this.values.get(id); if (!value) return; this.values.delete(id); this.reminders?.delete(id); const { refs } = this.index; if (refs.get(value.record.recordRef) === id) refs.delete(value.record.recordRef); }
  linkAddOns() {
    this.addOns = []; this.addOnsByParent = new Map(); this.linkedAddOnIds = new Set(); for (const value of this.values.values()) if (value.record.mediaType === 'game-addon') this.addOns.push(value);
    const native = new Map(); if (this.addOns.length) for (const { record } of this.values.values()) if (record.mediaType === 'game') native.set(nativeKey(record, record.providerItemId), record.id);
    for (const value of this.addOns) { const { record } = value, parent = native.get(nativeKey(record, record.metadata?.parentProviderItemId)); if (parent === undefined) continue; const list = this.addOnsByParent.get(parent); if (list) list.push(value); else this.addOnsByParent.set(parent, [value]); this.linkedAddOnIds.add(record.id); }
  }
  setPast(ref, entry) {
    const former = this.pastKey.get(ref); if (former) { this.past.get(former)?.delete(ref); this.pastKey.delete(ref); }
    if (entry?.item && entry.reason !== 'duplicate-observation') { const key = bucketKey(entry.item.mediaType, entry.item.title), list = this.past.get(key) ?? new Map(); list.set(ref, entry); this.past.set(key, list); this.pastKey.set(ref, key); }
    return [former, this.pastKey.get(ref)].filter(Boolean);
  }
  keyOf(edition) { const first = this.values.get(edition.providerItemIds[0]); return first && first.record.title === edition.title && first.record.mediaType === edition.mediaType ? first.entry[LIST.bucket] : bucketKey(edition.mediaType, edition.title); }
  setEdition(id, edition) {
    const { bucketOf, editionOf } = this.index, former = bucketOf.get(id); let key; if (former !== undefined) { const bucket = this.buckets.get(former); bucket.editions = bucket.editions.filter(entry => entry !== id); bucketOf.delete(id); }
    if (edition) { key = this.keyOf(edition); const bucket = this.buckets.get(key) ?? { editions: [], rows: NONE }; bucket.editions.push(id); this.buckets.set(key, bucket); bucketOf.set(id, key); for (const item of edition.providerItemIds) editionOf.set(item, id); }
    return [former, key].filter(value => value !== undefined);
  }
  /** Puts editions with the same title together, by the rules of the packaged list. */
  group(keys) {
    const { canonicalItems, manualMatchDecisions, editionSeparations } = this.database, together = [], single = [];
    for (const key of keys) {
      const bucket = this.buckets.get(key); if (!bucket) continue; if (!bucket.editions.length) { this.buckets.delete(key); this.release(bucket.rows); continue; }
      if (bucket.editions.length === 1 && !this.past.has(key)) {
        const canonical = canonicalItems[bucket.editions[0]], ids = canonical?.providerItemIds;
        if (ids?.length === 1 && !canonical.displayTitlePreferences) { const value = this.values.get(ids[0]); if (value) { this.release(bucket.rows); const row = new Row({ canonical, title: value.record.title === canonical.title ? value.titles[0] : searchKey(canonical.title), records: [value], canonicalIds: [canonical.id], historyRecords: NONE }); bucket.rows = [row]; this.arrived?.push(row); continue; } }
      }
      const rows = bucket.editions.map(id => canonicalItems[id]).filter(Boolean).map(canonical => { const records = canonical.providerItemIds.map(id => this.values.get(id)).filter(Boolean); return { canonical, title: records[0]?.record.title === canonical.title ? records[0].titles[0] : searchKey(canonical.title), records }; });
      if (rows.length === 1 && !this.past.has(key)) single.push([bucket, [{ ...rows[0], canonicalIds: [rows[0].canonical.id], historyRecords: NONE }]]); else together.push([key, bucket, rows]);
    }
    if (together.length) {
      const providerHistory = {}; for (const [key] of together) for (const [ref, entry] of this.past.get(key) ?? []) providerHistory[ref] = entry;
      const made = new Map(together.map(([key]) => [key, []])), homes = new Map(together.flatMap(([key, , rows]) => rows.map(row => [row.canonical.id, key])));
      for (const row of consolidateLibraryRows(together.flatMap(([, , rows]) => rows), { manualMatchDecisions, editionSeparations, providerHistory })) made.get(homes.get(row.canonicalIds[0])).push(row);
      for (const [key, bucket] of together) single.push([bucket, made.get(key)]);
    }
    for (const [bucket, rows] of single) { this.release(bucket.rows); bucket.rows = rows.map(row => { const title = preferredDisplayTitle(row.canonicalIds.map(id => canonicalItems[id])); return new Row(title ? { ...row, title: searchKey(title), canonical: { ...row.canonical, title } } : row); }); this.arrived?.push(...bucket.rows); }
  }
  release(rows) { if (this.gone) for (const row of rows) this.gone.add(row); }
  /**
   * Several free claims within 30 days count as one acquisition. Only orders with such products matter,
   * so the calculation receives those records instead of the library.
   */
  countClaims() {
    const orders = new Set(), items = {}, history = {}, order = record => (record?.provider === 'humble' && record.profileId && record.metadata?.purchaseId ? `${record.profileId}\n${record.metadata.purchaseId}` : null);
    const all = [...this.values.values()]; for (const { record } of all) if (record.provider === 'humble' && FREE.test(record.providerItemId)) { const key = order(record); if (key) orders.add(key); }
    for (const [ref, entry] of Object.entries(this.database.providerHistory ?? {})) { if (entry.reason === 'duplicate-observation') history[ref] = entry; const key = order(entry.item); if (key && FREE.test(entry.item.providerItemId)) orders.add(key); }
    if (orders.size) { for (const { record } of all) if (record.provider === 'humble' && orders.has(order(record))) items[record.id] = record; for (const [ref, entry] of Object.entries(this.database.providerHistory ?? {})) if (orders.has(order(entry.item))) history[ref] = entry; }
    this.claims = { providerItems: items, providerHistory: history }; this.counts = {};
  }
  /** All rows in no particular order. After a change, the sorted list is enough. */
  get rows() { if (!this.list) { this.list = []; for (const bucket of this.buckets.values()) for (const row of bucket.rows) this.list.push(row); } return this.list; }
  publish(options = false) {
    const { database } = this; Object.assign(this.claims, { ownershipReviews: database.ownershipReviews, ownershipPolicy: database.ownershipPolicy, providerProfiles: database.providerProfiles });
    this.list = null;
    if (options) { this.facets = null; this.facetToken = {}; this.ranks = null; }
    const view = this; this.projection = {
      database, view, get rows() { return view.rows; }, records: this.values, addOns: this.addOns, addOnsByParent: this.addOnsByParent, linkedAddOnIds: this.linkedAddOnIds, facets: this.facetToken,
      get accountOptions() { return view.options().accounts; }, get seriesOptions() { return view.options().series; }, get genreOptions() { return view.options().genres; },
    };
  }
  options() {
    if (this.facets) return this.facets; const accounts = new Map(), series = new Set(), genres = new Set();
    for (const { record, entry } of this.values.values()) { if (record.profileId && !accounts.has(record.profileId)) accounts.set(record.profileId, accountLabel(record, this.database)); for (const value of entry[LIST.series]) if (value) series.add(value); for (const value of entry[LIST.genres]) if (value) genres.add(value); }
    return this.facets = { accounts: [...accounts].map(([value, label]) => ({ value, label })).sort((a, b) => compareTitles(a.label, b.label)), series: [...series].sort(compareTitles), genres: [...genres].sort(compareTitles) };
  }

  /** Follows one change. Everything not named below keeps its value, its row and its count. */
  follow(database, changes) {
    const items = new Set(), keys = new Set(), { editionOf, refs } = this.index, id = ref => refs.get(ref); this.database = database; this.gone = new Set(); this.arrived = []; let options = false, addOns = false, claims = false;
    if (changes.has('ownershipPolicy') || changes.has('providers')) { this.epoch = {}; this.counts = {}; }
    if (changes.has('providerProfiles')) { this.epoch = {}; this.counts = {}; this.accounts.clear(); options = true; for (const value of this.values.values()) value.words = undefined; }
    const again = [], former = new Map([...changes.get('providerItems')?.keys() ?? []].map(key => [key, this.values.get(key)]));
    for (const key of changes.get('providerItems')?.keys() ?? []) {
      const old = this.values.get(key)?.record, now = database.providerItems[key]; if (old) this.removeValue(key); if (now) again.push(now); if (!now || old?.profileId !== now.profileId) options = true;
      for (const record of [old, now]) { if (!record) continue; if (['game', 'game-addon'].includes(record.mediaType)) addOns = true; if (record.provider === 'humble') claims = true; } items.add(key);
    }
    for (const key of changes.get('contentReviews')?.keys() ?? []) if (this.values.has(key)) { items.add(key); again.push(database.providerItems[key]); }
    for (const ref of changes.get('titleAliases')?.keys() ?? []) if (id(ref) !== undefined) { items.add(id(ref)); again.push(database.providerItems[id(ref)]); }
    const entries = prepared.get(database);
    for (const entry of this.prepare([...new Set(again)])) {
      const item = database.providerItems[refs.get(entry[0])] ?? again.find(record => record.recordRef === entry[0]), old = (this.values.get(item.id) ?? former.get(item.id))?.entry; if (!old || !equalList(old[LIST.series], entry[LIST.series]) || !equalList(old[LIST.genres], entry[LIST.genres]) || !equalList(old[LIST.authors], entry[LIST.authors])) options = true;
      this.setValue(item, entry); entries?.set(entry[0], entry);
    }
    for (const part of ['readingStates', 'ownershipReviews', 'kindleContentsObservations', 'enrichmentHistory']) for (const ref of changes.get(part)?.keys() ?? []) if (id(ref) !== undefined) items.add(id(ref));
    if (changes.has('enrichmentReviews')) { this.pending = pendingReviews(database); for (const [key, old] of changes.get('enrichmentReviews')) for (const ref of [...old?.recordRefs ?? [], ...database.enrichmentReviews?.[key]?.recordRefs ?? []]) if (id(ref) !== undefined) items.add(id(ref)); }
    if (changes.has('providerHistory')) { claims = true; for (const ref of changes.get('providerHistory').keys()) for (const key of this.setPast(ref, database.providerHistory[ref])) keys.add(key); }
    if (addOns) { const linked = this.addOnsByParent; this.linkAddOns(); for (const map of [linked, this.addOnsByParent]) for (const [parent, list] of map) if (!equalList(linked.get(parent)?.map(value => value.record), this.addOnsByParent.get(parent)?.map(value => value.record))) items.add(parent); }
    for (const [key, old] of changes.get('canonicalItems') ?? []) { for (const item of old?.providerItemIds ?? []) if (editionOf.get(item) === key) editionOf.delete(item); }
    for (const [key] of changes.get('canonicalItems') ?? []) for (const bucket of this.setEdition(key, database.canonicalItems[key])) keys.add(bucket);
    for (const part of ['manualMatchDecisions', 'editionSeparations']) for (const [key, old] of changes.get(part) ?? []) for (const value of [old, database[part]?.[key]]) if (value) for (const item of value.itemIds ?? [value.itemId, ...value.otherItemIds]) items.add(item);
    // A title can change without its edition: its row is made again, possibly under another key.
    for (const item of items) { const edition = editionOf.get(item); if (edition !== undefined && database.canonicalItems[edition]) for (const key of this.setEdition(edition, database.canonicalItems[edition])) keys.add(key); }
    this.group(keys); if (claims) this.countClaims(); this.publish(options); this.mergeOrder();
  }

  /** Titles whose record alone can lead to a reminder. */
  get reminding() { if (!this.reminders) { this.reminders = new Set(); for (const [id, { entry }] of this.values) if (entry[LIST.flags] & REMINDER) this.reminders.add(id); } return this.reminders; }

  // --- Order ---
  /** After the first display: the complete order and the index for changes, in short steps. */
  sortSoon() { if (this.sorting || typeof document === 'undefined') return; this.sorting = true; const pause = () => new Promise(done => setTimeout(done, 0)); void pause().then(async () => { await new Promise(done => setTimeout(done, 100)); await this.sortInSteps(pause); void this.index; this.sorting = false; }); }
  setOrder(order) { this.order = order; order.forEach((row, index) => { row.place = index; }); return order; }
  sorted() { return this.order ?? this.setOrder([...this.rows].sort(byTitle)); }
  mergeOrder() {
    const { gone, arrived } = this; this.gone = this.arrived = null; if (!this.order || !gone.size && !arrived.length) return; if (arrived.length > 1000) { this.order = null; return; }
    const kept = this.order; for (const { place } of [...gone].sort((a, b) => b.place - a.place)) kept.splice(place, 1); const fresh = arrived.filter(row => !gone.has(row)).sort(byTitle);
    for (const row of fresh) { let low = 0, high = kept.length; while (low < high) { const middle = (low + high) >> 1; if (byTitle(kept[middle], row) < 0) low = middle + 1; else high = middle; } kept.splice(low, 0, row); } this.setOrder(kept);
  }
  /** Sorts all titles in short steps, so that the page stays responsive after its first results. */
  async sortInSteps(pause, step = 1500) {
    const { rows } = this, current = () => this.rows === rows && !this.order; if (this.order) return; let lists = [];
    for (let at = 0; at < rows.length; at += step) { lists.push(rows.slice(at, at + step).sort(byTitle)); await pause(); if (!current()) return; }
    while (lists.length > 1) {
      const next = []; for (let at = 0; at < lists.length; at += 2) { const a = lists[at], b = lists[at + 1]; if (!b) { next.push(a); continue; } const merged = []; let i = 0, j = 0; while (i < a.length && j < b.length) { merged.push(byTitle(a[i], b[j]) <= 0 ? a[i++] : b[j++]); if (merged.length % 8192 === 0) { await pause(); if (!current()) return; } } next.push(merged.concat(a.slice(i), b.slice(j))); }
      lists = next; await pause(); if (!current()) return;
    }
    this.setOrder(lists[0] ?? []);
  }
  /** Numbers instead of texts for sorting by creator and series. Equal texts have equal numbers. */
  textRanks() {
    if (this.ranks) return this.ranks; const texts = new Set(); for (const value of this.values.values()) { for (const name of value.entry[LIST.authors]) texts.add(name); for (const name of value.entry[LIST.series]) texts.add(name); texts.add(value.entry[LIST.run]); texts.add(value.entry[LIST.unit]); texts.add(value.unitType); }
    const list = [...texts].sort(compareTitles), ranks = new Map(); let rank = 0; list.forEach((text, index) => { if (index && compareTitles(list[index - 1], text) !== 0) rank++; ranks.set(text, rank); }); return this.ranks = ranks;
  }
  /** How often a title was acquired, by the rules of the purchase history. */
  ownedCount(row) {
    if (row.counted === this.counts) return row.count; let count; const { database } = this, { records, historyRecords } = row;
    // One saved record is one acquisition. Only Fanatical records name several orders at once.
    if (records.length === 1 && !historyRecords.length && !(records[0].record.provider === 'fanatical' && records[0].record.metadata?.purchaseOrigins?.length)) count = ['owned', 'claimed'].includes(effectiveOwnershipRecord(records[0].record, database).ownership) ? 1 : 0;
    else count = acquisitionHistory([...records.map(value => value.record), ...historyRecords], this.claims).ownedGroups;
    if (!timed(records, database)) { row.count = count; row.counted = this.counts; } return count;
  }
}
/** Access that ends by itself is looked at again every time. */
const timed = (records, database) => records.some(({ record }) => record.metadata?.expiresAt || database.ownershipReviews?.[record.recordRef]?.expiresAt);
const nativeKey = (record, id) => `${record.provider}\0${record.profileId ?? ''}\0${id}`;
const equalList = (a = NONE, b = NONE) => a.length === b.length && a.every((value, index) => value === b[index]);
const pendingReviews = database => new Set(Object.values(database.enrichmentReviews ?? {}).flatMap(review => review.recordRefs));

class BrowseMatch {
  constructor(source, qualifying, addons, rank) { this.source = source; this.qualifying = qualifying; this.addons = addons; this.rank = rank; }
  get canonical() { return this.source.canonical; }
  get canonicalIds() { return this.source.canonicalIds; }
  get records() { return this.source.records; }
  get historyRecords() { return this.source.historyRecords; }
  get title() { return this.source.title; }
}
const row = match => ({ ...match.source, qualifying: match.qualifying, addons: match.addons, rank: match.rank, source: match.source });

/** What the page says about all results, not only those of the visible page. */
class Summary {
  constructor(matches, records, types, lists) { this.matches = matches; this.records = records; this.lists = lists; this.counted = lists ? null : types; }
  /** Media types with their numbers, in the order in which the sorted list first shows them. */
  get types() {
    if (this.counted) return this.counted; const types = new Map(); for (const { canonical: { mediaType } } of this.matches) types.set(mediaType, (types.get(mediaType) ?? 0) + 1); if (!this.lists || types.size < 2) return this.counted = types;
    // The list is not sorted yet: only the first title of each type is needed.
    const first = new Map(); this.lists.forEach((list, rank) => { const least = new Map(); for (const match of list) { const type = match.canonical.mediaType; if (first.has(type)) continue; const known = least.get(type); if (!known || byTitle(match.source, known) < 0) least.set(type, match.source); } for (const [type, source] of least) first.set(type, [rank, source]); });
    return this.counted = new Map([...types].sort(([a], [b]) => first.get(a)[0] - first.get(b)[0] || byTitle(first.get(a)[1], first.get(b)[1])));
  }
  addOns(more) { const ids = new Set(more.map(value => value.record.id)); for (const { addons } of this.matches) for (const value of addons) ids.add(value.record.id); return ids.size; }
}
/** The last result stays, so that another page of it is shown without searching again. */
export function libraryBrowseResults(projection, options = {}) {
  const { view } = projection, { page, size, anchor, recordFilter, paginateRecords, ...asked } = options; if (recordFilter || paginateRecords) return findResults(projection, options);
  const key = JSON.stringify(asked); if (view.last?.projection !== projection || view.last.key !== key || view.last.order !== view.order || page === undefined) { const result = findResults(projection, options); view.last = page === undefined ? null : { projection, key, order: view.order, result }; return result; }
  const { result } = view.last, { matches, total } = result; if (!view.order) return findResults(projection, options);
  const { size: rows } = paginationState(total, page, size ?? 50), found = anchor ? matches.findIndex(match => holds(match, anchor)) : -1, state = paginationState(total, found >= 0 ? Math.floor(found / rows) : page, rows);
  return { ...result, rows: matches.slice(state.page * state.size, (state.page + 1) * state.size).map(row), page: state.page, pages: state.pages };
}
const holds = (match, anchor) => match.canonical.id === anchor || match.canonicalIds?.includes(anchor) || match.qualifying.some(value => value.record.recordRef === anchor);
/** The library without its titles, for parts of the page that only ask whether there are any, or nothing about them. */
export const withoutTitles = database => { for (const id in database.providerItems) return { ...database, providerItems: { [id]: database.providerItems[id] } }; return database; };
/** The titles that imported receipts name. */
export function receiptRecords(database) { const records = recordsByRef(database, Object.values(database.ownershipProposals ?? {}).flatMap(proposal => proposal.recordRefs)); return { ...database, providerItems: Object.fromEntries(records.map(record => [record.id, record]).sort(([a], [b]) => (a < b ? -1 : 1))) }; }
/** Reminders come from few titles. The rest of the library is left out before they are calculated. */
export function reminderRecords(database) {
  const view = viewFor(database); if (!view) return database; const { reminding } = view, ids = new Set(reminding); for (const ref of Object.keys(database.ownershipReviews ?? {})) { const id = view.index.refs.get(ref); if (id !== undefined) ids.add(id); }
  return { ...database, providerItems: Object.fromEntries([...ids].sort().map(id => [id, database.providerItems[id]])) };
}

function findResults(projection, { query = '', filters = {}, sort = 'title-asc', workspace = 'library', page, size = 50, anchor = '', recordFilter = null, paginateRecords = false, countAcquisitions = false } = {}) {
  const { view, database } = projection, key = searchKey(query), tokens = key ? key.split(' ') : NONE, digits = /^\d[\d ]{8,}$/u.test(key), counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }, threshold = Number(({ all: undefined, multiple: '2' })[filters.acquisitions] ?? filters.acquisitions) || 0;
  const active = name => Boolean(filters[name]) && filters[name] !== 'all', limited = ['provider', 'ownership', 'account', 'reading', 'series', 'information', 'genre'].some(active) || Boolean(recordFilter), limitedAddOns = ['provider', 'account', 'ownership'].some(active);
  const addOnFilters = { provider: filters.provider, account: filters.account, ownership: filters.ownership };
  const rankOf = (value, title) => { for (const token of tokens) if (!value.search.includes(token) && !title?.includes(token) && !digits) return null; return recordSearchRank(value, key, title); };
  const alphabetical = sort !== 'title-desc' && !['added', 'updated', 'creator', 'series'].includes(sort), first = page !== undefined && !anchor && !paginateRecords && alphabetical && !view.order && view.rows.length > 5000;
  const source = first ? view.rows : sort === 'title-desc' ? [...view.sorted()].reverse() : view.sorted(), byRank = [[], [], [], [], []], tally = [0, 0, 0, 0, 0, 0], types = new Map(); let type = null, inType = 0, amount = 0;
  for (const entry of source) {
    const { mediaType } = entry.canonical; if (workspace === 'books' && mediaType !== 'book' && mediaType !== 'audiobook') continue; if (active('mediaType') && mediaType !== filters.mediaType) continue;
    const qualifying = limited ? entry.records.filter(value => recordQualifies(value, filters, database) && (!recordFilter || recordFilter(value.record))) : entry.records; if (!qualifying.length) continue;
    let addons = NONE; if (mediaType === 'game' && view.addOnsByParent.size) { addons = qualifying.flatMap(value => view.addOnsByParent.get(value.record.id) ?? NONE); if (limitedAddOns) addons = addons.filter(value => recordQualifies(value, addOnFilters, database)); }
    if (active('dlc') && (mediaType !== 'game' || (filters.dlc === 'with') !== Boolean(addons.length))) continue;
    let rank = 0; if (key) { rank = null; for (const value of qualifying) { const found = rankOf(value, entry.title); if (found !== null && (rank === null || found < rank)) rank = found; } for (const value of addons) { const found = rankOf(value, ''); if (found !== null && (rank === null || found < rank)) rank = found; } if (rank === null) continue; }
    if (countAcquisitions || threshold) { const count = entry.counted === view.counts ? entry.count : view.ownedCount(entry); tally[count > 5 ? 5 : count]++; if (threshold && count < threshold) continue; }
    byRank[rank].push(new BrowseMatch(entry, qualifying, addons, rank)); amount += qualifying.length; if (mediaType !== type) { if (type) types.set(type, types.get(type) + inType); type = mediaType; inType = 0; if (!types.has(type)) types.set(type, 0); } inType++;
  }
  if (type) types.set(type, types.get(type) + inType); for (let n = 5, sum = 0; n > 0; n--) counts[n] = sum += tally[n];
  if (!alphabetical && sort !== 'title-desc') for (const list of byRank) sortMatches(list, sort, view);
  let matches = byRank.some((list, rank) => rank && list.length) ? byRank.flat() : byRank[0], total = matches.length, rows;
  if (first) {
    // Only the titles of this page are put in order; the rest follows in short steps (sortInSteps).
    const state = paginationState(total, page, size), wanted = (state.page + 1) * state.size; let left = wanted; page = state.page; ({ size } = state); const top = [];
    for (const list of byRank) { if (left <= 0) break; top.push(...smallest(list, left)); left -= list.length; }
    view.sortSoon(); return { matches, summary: new Summary(matches, amount, types, byRank), rows: top.slice(page * size, (page + 1) * size).map(row), total, acquisitionThresholdCounts: counts, multipleOwnedCount: counts[2], catalogTotal: total, page, pages: state.pages };
  }
  const entries = paginateRecords ? matches.flatMap(match => match.qualifying.map(value => new BrowseMatch(match.source, [value], match.addons, match.rank))) : matches; page ??= 0; ({ size } = paginationState(entries.length, page, size));
  const anchored = anchor ? entries.findIndex(match => holds(match, anchor)) : -1; if (anchored >= 0) page = Math.floor(anchored / size);
  const state = paginationState(entries.length, page, size); page = state.page; total = entries.length; rows = entries.slice(page * size, (page + 1) * size).map(row);
  return { matches, summary: new Summary(matches, amount, alphabetical && !key ? types : null), rows, total, acquisitionThresholdCounts: counts, multipleOwnedCount: counts[2], catalogTotal: matches.length, page, pages: state.pages };
}
/** The first `count` titles of a list in their order, without sorting the list. */
function smallest(list, count) {
  let top = []; for (const match of list) { if (top.length >= count * 2 + 200) top = top.sort((a, b) => byTitle(a.source, b.source)).slice(0, count); if (top.full && byTitle(match.source, top.full) > 0) continue; top.push(match); if (top.length === count * 2 + 200) { top = top.sort((a, b) => byTitle(a.source, b.source)).slice(0, count); top.full = top.at(-1).source; } }
  return top.sort((a, b) => byTitle(a.source, b.source)).slice(0, count);
}
function sortMatches(list, sort, view) {
  const place = (a, b) => a.source.place - b.source.place;
  if (sort === 'added' || sort === 'updated') { for (const match of list) { let latest = null; for (const value of match.qualifying) { const time = value[sort]; if (time !== null && (latest === null || time > latest)) latest = time; } match.time = latest; } list.sort((a, b) => (a.time === null || b.time === null ? (a.time === b.time ? place(a, b) : a.time === null ? 1 : -1) : b.time - a.time || place(a, b))); return; }
  const ranks = view.textRanks();
  if (sort === 'creator') { for (const match of list) { let least = Infinity; for (const value of match.qualifying) for (const name of value.entry[LIST.authors]) if (name) least = Math.min(least, ranks.get(name)); match.least = least; } list.sort((a, b) => (a.least === b.least ? place(a, b) : a.least - b.least)); return; }
  const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
  for (const match of list) { let best = null; for (const value of match.qualifying) for (const series of value.entry[LIST.series]) { const unit = ['book', 'audiobook'].includes(value.record.mediaType) ? value.entry[LIST.unit] : '', found = [ranks.get(series), ranks.get(value.entry[LIST.run]), ranks.get(value.unitType), ranks.get(unit), Boolean(unit)]; if (!best || (compare(found, best) || found[3] - best[3]) < 0) best = found; } match.best = best; }
  list.sort((a, b) => (!a.best || !b.best ? (a.best ? -1 : b.best ? 1 : place(a, b)) : compare(a.best, b.best) || (a.best[4] && b.best[4] ? a.best[3] - b.best[3] : a.best[4] ? -1 : b.best[4] ? 1 : 0) || place(a, b)));
}

// --- Numbers and lookups for the rest of the page ---------------------------------------------

/** Records by reference, for the parts of the page that search for single records. */
export function recordsByRef(database, refs) { const found = new Set(refs), view = viewFor(database); return view ? [...found].map(ref => database.providerItems[view.index.refs.get(ref)]).filter(record => record && found.has(record.recordRef)) : Object.values(database?.providerItems ?? {}).filter(record => found.has(record.recordRef)); }
export const editionsOf = (database, records) => { const view = viewFor(database); return view ? distinct(records.map(record => database.canonicalItems[view.index.editionOf.get(record.id)])) : Object.values(database?.canonicalItems ?? {}).filter(item => item.providerItemIds.some(id => records.some(record => record.id === id))); };
const viewFor = database => { const view = shown?.deref(); if (!view || view.database === database) return view ?? null; return changesSince(view.database, database) ? follow(database).view : null; };
/** Results that depend on titles alone are kept until a title changes. */
const kept = new WeakMap();
function keep(name, database, parts, make) {
  const known = kept.get(database.providerItems)?.[name], same = known && parts.every((part, index) => known.parts[index] === part); if (same && !touched(known.database, database)) { known.database = database; return known.value; }
  const value = make(); kept.set(database.providerItems, { ...kept.get(database.providerItems), [name]: { database, parts, value } }); return value;
}
function touched(from, to) { if (from === to) return false; const chain = changesSince(from, to); return !chain || chain.some(({ changes }) => changes.has('providerItems')); }
export function combinedProviderStates(database) {
  const counts = keep('counts', database, [], () => { const groups = new Map(); for (const item of Object.values(database.providerItems)) { const list = groups.get(item.provider); if (list) list.push(item); else groups.set(item.provider, [item]); } return new Map([...groups].map(([provider, items]) => [provider, profileCounts(items)])); });
  const profiles = Object.values(database.providerProfiles ?? {}), providers = new Set([...Object.keys(database.providers ?? {}), ...profiles.map(profile => profile.provider)]);
  return Object.fromEntries([...providers].map(provider => [provider, { ...database.providers?.[provider], connected: Boolean(database.providers?.[provider]?.connected || profiles.some(profile => profile.provider === provider && profile.state.connected)), ...(counts.get(provider) ?? profileCounts([])) }]));
}
export function bookReviewCounts(database) {
  const counts = { attention: 0, lookups: 0 }, reviews = Object.values(database.enrichmentReviews ?? {});
  if (reviews.length) { const records = new Map(recordsByRef(database, reviews.flatMap(review => review.recordRefs ?? [])).map(record => [record.recordRef, record])); for (const review of reviews) { if (!review.recordRefs?.length || !review.recordRefs.every(ref => records.get(ref)?.mediaType === 'book')) continue; if (['failed', 'no-results'].includes(review.status)) counts.lookups++; else counts.attention++; } }
  counts.lookups += keep('lookups', database, [], () => { let count = 0; for (const record of Object.values(database.providerItems)) if (record.mediaType === 'book' && record.metadata?.enrichment?.kindleProductComicContents?.availability === 'temporary-failure') count++; return count; }); return counts;
}
export function receiptReviewCounts(database) {
  const counts = { attention: 0, waiting: 0 }; for (const proposal of Object.values(database.ownershipProposals ?? {})) counts[recordsByRef(database, proposal.recordRefs).some(record => record.profileId === proposal.profileId) ? 'attention' : 'waiting']++; return counts;
}

// --- Rows on the page -------------------------------------------------------------------------

const nodes = new WeakMap();
/**
 * Shows the rows of a page. A row that looks the same as before keeps its element. A row with open details
 * is always drawn again, because details can show other titles of the library.
 */
export function placeRows(list, rows, { layout, filters, expanded, selected, information }, create) {
  const view = shown?.deref();
  const wanted = rows.map(entry => {
    const known = nodes.get(entry.source), state = JSON.stringify([layout, expanded.has(entry.canonical.id), Object.entries(filters).some(([key, value]) => key !== 'mediaType' && value !== 'all'), information, entry.qualifying.map(value => value.record.id), entry.addons.map(value => value.record.id), entry.records.filter(value => selected.has(value.record.recordRef)).map(value => value.record.id)]);
    if (known && known.epoch === view?.epoch && known.state === state && known.node.parentNode === list && !timed(entry.records, view.database) && !known.node.querySelector('details[open]')) return known.node;
    const node = create(entry); nodes.set(entry.source, { node, state, epoch: view?.epoch }); return node;
  });
  const keep = new Set(wanted); for (const node of [...list.children]) if (!keep.has(node)) node.remove();
  wanted.forEach((node, index) => { if (list.children[index] !== node) list.insertBefore(node, list.children[index] ?? null); });
}
