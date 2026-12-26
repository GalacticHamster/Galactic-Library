// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Record layout of the IndexedDB library (docs/architecture/phase3a/storage-design.md).
 *
 * Pure functions only: how a format 14 library is divided into records, how the
 * records become the same library again, and which keys find related records.
 */
import { DATABASE_SCHEMA_VERSION } from './constants.js';
import { equalStoredJson } from './data-equality.js';
import { identityEvidence } from './identity.js';

/** 2: prepared blocks for browsing and matching. */
export const LIBRARY_DATABASE_VERSION = 2;
/** Raise when groupingKeys changes: stored lookup keys are then rebuilt before use. */
export const LOOKUP_KEYS_VERSION = 1;
export const STATE_KEY = 'library';

export const USER_KINDS = Object.freeze(['readingStates', 'readingOrders', 'reminderReviews', 'manualMatchDecisions', 'editionSeparations', 'contentReviews', 'titleAliases', 'ownershipReviews', 'enrichmentReviews', 'ownershipProposals']);
export const HISTORY_KINDS = Object.freeze(['providerHistory', 'enrichmentHistory', 'kindleContentsObservations']);
const SINGLE_MEMBERS = Object.freeze(['ownershipPolicy', 'unresolvedProfileState', 'legacyProfileNamespaces']);
const MEMBERS = new Set(['schemaVersion', 'providers', 'providerProfiles', 'providerItems', 'canonicalItems', 'companionFeeds', ...SINGLE_MEMBERS, ...USER_KINDS, ...HISTORY_KINDS]);

/** Physical stores. `keys` and `blocks` can be deleted and rebuilt; everything else is library content. */
export const STORE_LAYOUT = Object.freeze({
  meta: { keyPath: 'key' },
  providers: { keyPath: 'provider' },
  accounts: { keyPath: 'profileId', indexes: { provider: 'provider' } },
  items: {
    keyPath: 'recordRef',
    // Every index entry costs time in a restore. Others are answered through the account or the keys.
    indexes: { account: ['profileId', 'recordRef'] },
    unique: { id: 'id' },
  },
  keys: { keyPath: 'ref', multiEntry: { key: 'keys' } },
  editions: { keyPath: 'id', multiEntry: { member: 'providerItemIds' } },
  userData: { keyPath: ['kind', 'ref'], multiEntry: { subject: 'subjects' } },
  history: { keyPath: ['kind', 'ref'], indexes: { account: 'account' }, multiEntry: { subject: 'subjects' } },
  feeds: { keyPath: ['client', 'ref'], indexes: { ref: 'ref', account: 'account' } },
  blocks: { keyPath: ['part', 'start'] },
  work: { keyPath: ['kind', 'id', 'batch', 'part'] },
  quarantine: { keyPath: 'number', autoIncrement: true, indexes: { store: 'store' } },
});

/** Creates the stores that do not exist yet, so an earlier version of the database only gains what is missing. */
export function createStores(database) {
  for (const [name, { keyPath, autoIncrement = false, indexes = {}, unique = {}, multiEntry = {} }] of Object.entries(STORE_LAYOUT)) {
    if (database.objectStoreNames.contains(name)) continue;
    const store = database.createObjectStore(name, { keyPath, autoIncrement });
    for (const [index, path] of Object.entries(indexes)) store.createIndex(index, path);
    for (const [index, path] of Object.entries(unique)) store.createIndex(index, path, { unique: true });
    for (const [index, path] of Object.entries(multiEntry)) store.createIndex(index, path, { multiEntry: true });
  }
}

const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const words = values => [...new Set(values.filter(value => typeof value === 'string' && value))];

/** Titles, accounts and records a saved decision refers to. */
function userSubjects(kind, ref, value) {
  if (kind === 'manualMatchDecisions') return words(value?.itemIds ?? []);
  if (kind === 'editionSeparations') return words([value?.itemId, ...(value?.otherItemIds ?? [])]);
  if (kind === 'reminderReviews') return words([ref.split(':')[0]]);
  if (kind === 'ownershipProposals') return words([value?.profileId, ...(value?.recordRefs ?? [])]);
  if (kind === 'readingOrders' || kind === 'enrichmentReviews') return words(value?.recordRefs ?? []);
  return words([ref]);
}
export const userRow = (kind, ref, value) => ({ kind, ref, subjects: userSubjects(kind, ref, value), value });
export function historyRow(kind, ref, value) {
  const account = kind === 'providerHistory' ? value?.item?.profileId : undefined;
  return { kind, ref, ...(account ? { account } : {}), subjects: words([ref, kind === 'providerHistory' ? value?.duplicateOf : value?.recordRef]), value };
}
export const providerRow = (provider, state) => ({ provider, state });

/** Equal keys mean two titles can belong to the same edition or influence each other's ownership. */
export function groupingKeys(item) {
  const evidence = identityEvidence(item), keys = [`title:${item.mediaType}:${item.normalizedTitle}`];
  for (const isbn of evidence.isbn) keys.push(`isbn:${item.mediaType}:${isbn}`);
  if (evidence.asin) keys.push(`asin:${item.mediaType}:${evidence.asin}`);
  if (item.provider === 'humble' && item.metadata?.purchaseId) keys.push(`purchase:${item.profileId}:${item.metadata.purchaseId}:${item.normalizedTitle}`);
  return keys;
}
/** Identifiers exactly as stored, for queryByIdentifier. */
export function identifierKeys(item) {
  const m = item.metadata ?? {}, keys = [m.isbn, ...(Array.isArray(m.isbns) ? m.isbns : [])].filter(Boolean).map(value => `id:isbn:${value}`);
  for (const name of ['asin', 'steamAppId', 'workId']) if (m[name]) keys.push(`id:${name}:${m[name]}`);
  return keys;
}
/**
 * The edition of a title that shares it with no other. It repeats the title and says nothing
 * new, so it is not stored. Most editions are of this kind.
 */
export const plainEdition = item => ({ id: `edition:${item.recordRef}`, mediaType: item.mediaType, title: item.title, normalizedTitle: item.normalizedTitle, baseTitle: item.baseTitle, edition: item.edition, providerItemIds: [item.id], providerCount: 1 });
export function isPlainEdition(edition, items) {
  const item = edition.providerItemIds.length === 1 ? items[edition.providerItemIds[0]] : null;
  return Boolean(item) && equalStoredJson(edition, plainEdition(item));
}
/**
 * When a scan last found titles of an account unchanged (`meta`, `seen:<account>`): `all` for every title,
 * `other` for titles with a time of their own. It replaces rewriting titles only because of their date.
 */
export const SEEN = 'seen:';
/** A title as a scan that finds it unchanged saves it. Kobo keeps the date of the last change. */
export function seenAt(item, at) {
  const origins = item.provider === 'fanatical' ? item.metadata?.purchaseOrigins : null;
  return { ...item, observedAt: at, ...(item.provider === 'kobo' ? {} : { updatedAt: at }), ...(origins ? { metadata: { ...item.metadata, purchaseOrigins: origins.map(origin => ({ ...origin, observedAt: at })) } } : {}) };
}
/** The title with the date of the latest scan that found it. A title that was saved later has its own date. */
export function withSeen(item, seen) {
  const at = item && (seen?.other?.[item.recordRef] ?? seen?.all); return at && !(item.observedAt >= at) ? seenAt(item, at) : item;
}
export const keyRow = item => ({ ref: item.recordRef, keys: [...new Set([...groupingKeys(item), ...identifierKeys(item)])] });

/** Numbers behind the size limits, kept so that no edit has to count the library. */
export const emptyTotals = () => ({ items: 0, editions: 0, ...Object.fromEntries([...USER_KINDS, ...HISTORY_KINDS].map(kind => [kind, 0])), orderedRecords: 0, separatedPairs: 0 });
export function countRow(totals, store, row, direction) {
  if (!row) return;
  if (store === 'items' || store === 'editions') totals[store] += direction;
  if (store !== 'userData' && store !== 'history') return;
  totals[row.kind] += direction;
  if (row.kind === 'readingOrders') totals.orderedRecords += direction * (row.value?.recordRefs?.length ?? 0);
  if (row.kind === 'editionSeparations') totals.separatedPairs += direction * (row.value?.otherItemIds?.length ?? 0);
}
/**
 * The limits and messages of the complete check. Three of them follow the limits that saving has used since
 * version 1.2.0: 10,000 reading orders of up to 500 titles and 500,000 reminder reviews. The complete check of
 * versions up to 1.3.0 has the lower numbers in OLDER_LIMITS, so those versions cannot open a library that they
 * saved themselves above those numbers. Version 1.3.1 can.
 */
export const LIMITS = Object.freeze({
  items: [500000, 'The database contains too many provider records.'],
  providerHistory: [500000, 'Provider history exceeds its limit.'],
  enrichmentHistory: [100000, 'Too much enrichment history.'],
  kindleContentsObservations: [50000, 'Too many contents observation records.'],
  manualMatchDecisions: [100000, 'Too many saved relationships.'],
  contentReviews: [500000, 'Too many contents reviews.'],
  editionSeparations: [100000, 'Too many edition separations.'],
  separatedPairs: [100000, 'Invalid edition separation members.'],
  readingStates: [100000, 'Too many reading states.'],
  readingOrders: [10000, 'Too many reading orders.'],
  orderedRecords: [5000000, 'Reading orders contain too many entries.'],
  reminderReviews: [500000, 'Too many reminder reviews.'],
  titleAliases: [50000, 'Too many title aliases.'],
  ownershipReviews: [100000, 'Too many ownership confirmations.'],
  enrichmentReviews: [50000, 'Too many enrichment reviews.'],
  ownershipProposals: [20000, 'Too many purchase evidence proposals.'],
});

/** What versions up to 1.3.0 can open. */
export const OLDER_LIMITS = Object.freeze({ readingOrders: [1000, 'reading orders'], orderedRecords: [100000, 'entries in reading orders'], reminderReviews: [100000, 'reviewed reminders'] });
/**
 * Never hand an older version a library it could not open. Nothing is left out silently instead.
 * 1.3.1 opens every library this version can save, so it is the way back above the limits of 1.3.0.
 */
export function refuseTooLargeForOlder(database, version = '1.3.0') {
  if (version === '1.3.1') return;
  const held = { readingOrders: Object.keys(database.readingOrders ?? {}).length, orderedRecords: Object.values(database.readingOrders ?? {}).reduce((sum, order) => sum + (order.recordRefs?.length ?? 0), 0), reminderReviews: Object.keys(database.reminderReviews ?? {}).length };
  for (const [part, [most, name]] of Object.entries(OLDER_LIMITS)) if (held[part] > most) throw Object.assign(new Error(`Versions up to 1.3.0 can open a library with at most ${most.toLocaleString('en')} ${name}. Yours has ${held[part].toLocaleString('en')}. Nothing was changed. Version 1.3.1 can open it. An ordinary backup holds everything.`), { code: 'too-large-for-older' });
}

const inKeyOrder = entries => entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
/**
 * Divide a validated format 14 library into [store, record] pairs, in the order of their keys.
 * The order is always the same, so an interrupted copy can continue and be compared while reading.
 */
export function* splitLibrary(database) {
  if (!plain(database) || database.schemaVersion !== DATABASE_SCHEMA_VERSION) throw Error('Only a validated library in the current format can be divided into records.');
  const unknown = Object.keys(database).find(name => !MEMBERS.has(name));
  if (unknown) throw Error(`The library contains a part this version does not know: ${unknown}.`);
  const items = database.providerItems ?? {};
  // Contents observations are optional; an empty collection and a missing one stay distinguishable.
  yield ['meta', { key: 'members', value: Object.keys(database).filter(name => name !== 'schemaVersion').sort() }];
  for (const name of [...SINGLE_MEMBERS].sort()) if (database[name] !== undefined) yield ['meta', { key: `part:${name}`, value: database[name] }];
  for (const [provider, state] of inKeyOrder(Object.entries(database.providers ?? {}))) yield ['providers', providerRow(provider, state)];
  for (const [, account] of inKeyOrder(Object.values(database.providerProfiles ?? {}).map(row => [row.profileId, row]))) yield ['accounts', account];
  for (const [, item] of inKeyOrder(Object.values(items).map(row => [row.recordRef, row]))) yield ['items', item];
  const grouped = new Set();
  for (const [, edition] of inKeyOrder(Object.values(database.canonicalItems ?? {}).map(row => [row.id, row]))) {
    for (const id of edition.providerItemIds) grouped.add(id);
    if (!isPlainEdition(edition, items)) yield ['editions', edition];
  }
  if (Object.values(items).some(item => item.mediaType !== 'game-addon' && !grouped.has(item.id))) throw Error('A title without an edition cannot be divided into records.');
  for (const kind of [...USER_KINDS].sort()) for (const [ref, value] of inKeyOrder(Object.entries(database[kind] ?? {}))) yield ['userData', userRow(kind, ref, value)];
  for (const kind of [...HISTORY_KINDS].sort()) for (const [ref, value] of inKeyOrder(Object.entries(database[kind] ?? {}))) yield ['history', historyRow(kind, ref, value)];
  for (const [client, { entries, ...feed }] of inKeyOrder(Object.entries(database.companionFeeds ?? {}))) {
    yield ['feeds', { client, ref: '', ...(feed.profileId ? { account: feed.profileId } : {}), value: feed }];
    for (const [, [position, entry]] of inKeyOrder([...entries.entries()].map(pair => [pair[1].localRef, pair]))) yield ['feeds', { client, ref: entry.localRef, position, value: entry }];
  }
}

/** Reassemble the library. Records arrive per store in any order. */
export function createAssembler() {
  const database = { schemaVersion: DATABASE_SCHEMA_VERSION }, feeds = new Map(), items = [], seen = new Map();
  let members = [];
  return {
    add(store, row) {
      if (store === 'meta') { if (row.key === 'members') members = row.value; else if (row.key.startsWith('part:')) database[row.key.slice(5)] = row.value; else if (row.key.startsWith(SEEN)) seen.set(row.key.slice(SEEN.length), row); }
      else if (store === 'providers') (database.providers ??= {})[row.provider] = row.state;
      else if (store === 'accounts') (database.providerProfiles ??= {})[row.profileId] = row;
      else if (store === 'items') items.push(row);
      else if (store === 'editions') (database.canonicalItems ??= {})[row.id] = row;
      else if (store === 'userData' || store === 'history') (database[row.kind] ??= {})[row.ref] = row.value;
      else if (store === 'feeds') { const feed = feeds.get(row.client) ?? { entries: [] }; if (row.ref === '') feed.head = row.value; else feed.entries.push(row); feeds.set(row.client, feed); }
    },
    /** `partial`: some records could not be read. Editions then name only the titles that are there; the stored edition stays as it is. */
    finish({ partial = false } = {}) {
      items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); if (seen.size) items.forEach((item, index) => { items[index] = withSeen(item, seen.get(item.profileId)); });
      database.providerItems = Object.fromEntries(items.map(item => [item.id, item]));
      if (partial) for (const [id, edition] of Object.entries(database.canonicalItems ?? {})) { const there = edition.providerItemIds.filter(item => database.providerItems[item]); if (!there.length) delete database.canonicalItems[id]; else if (there.length < edition.providerItemIds.length) database.canonicalItems[id] = { ...edition, providerItemIds: there }; }
      const grouped = new Set(Object.values(database.canonicalItems ?? {}).flatMap(edition => edition.providerItemIds));
      for (const item of items) if (item.mediaType !== 'game-addon' && !grouped.has(item.id)) { const edition = plainEdition(item); (database.canonicalItems ??= {})[edition.id] ??= edition; }
      for (const [client, { head, entries }] of feeds) if (head) (database.companionFeeds ??= {})[client] = { ...head, entries: entries.sort((a, b) => a.position - b.position).map(row => row.value) };
      for (const name of members) database[name] ??= {};
      return database;
    },
  };
}
export const LIBRARY_STORES = Object.freeze(['meta', 'providers', 'accounts', 'items', 'editions', 'userData', 'history', 'feeds']);

/** Quick check of a record that was read: enough to use it safely, not a complete validation. */
export function readable(store, row) {
  if (!plain(row)) return false;
  if (store === 'items') return ['id', 'provider', 'profileId', 'providerItemId', 'title', 'normalizedTitle', 'mediaType', 'ownership'].every(name => typeof row[name] === 'string' && row[name]) && plain(row.metadata ?? {});
  if (store === 'accounts') return typeof row.provider === 'string' && typeof row.keySpace === 'string';
  if (store === 'editions') return Array.isArray(row.providerItemIds) && row.providerItemIds.every(id => typeof id === 'string');
  if (store === 'providers') return plain(row.state);
  if (store === 'feeds') return plain(row.value);
  if (store === 'history') return plain(row.value) && (row.kind !== 'providerHistory' || plain(row.value.item));
  return store === 'userData' ? plain(row.value) : true;
}
