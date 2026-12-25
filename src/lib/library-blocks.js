// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Prepared data for browsing and matching, kept in blocks of neighbouring titles.
 *
 * The list part holds what searching, sorting and filtering need: search text, creators, series. The
 * match part holds the lookup numbers of title-lookup.js. Neither contains a record. Everything here can
 * be deleted and calculated again, and no block ever says who owns what: a title without prepared data is
 * prepared from its record when it is needed. A missing block therefore costs time, never an answer.
 *
 * Not part of the packaged extension until the new storage is activated.
 */
import './matching-policy.js';
import { createLibraryBrowseProjection, searchKey } from '../ui/library-browse.js';
import { accountLabel } from '../ui/formatters.js';
import { libraryReminders } from './reminders.js';
import { lookupEntry } from './title-lookup.js';

/** Raise when a rule below changes. Another version of the extension or of the matching rules counts as well. */
const RULES = 2;
export const BLOCK_PARTS = Object.freeze(['list', 'match']), BLOCK_SIZE = 256, LARGEST_BLOCK = 512;
export const blocksVersion = appVersion => `${RULES}/${globalThis.LibraryMatchingPolicy.POLICY_VERSION}/${appVersion ?? ''}`;

/** Stands for the name of the account while titles are prepared. */
const ANY_NAME = 'accountnameplaceholder';

/** Position of each value in a list entry. */
export const LIST = Object.freeze({ ref: 0, unitType: 1, series: 2, genres: 3, titles: 4, aliases: 5, search: 6, identifiers: 7, flags: 8, bucket: 9, authors: 10, run: 11, unit: 12 });
export const MISSING_INFORMATION = 1, CONTENTS_REVIEW = 2, REMINDER = 4;
/** Whether the record alone can lead to a reminder. A saved ownership review can as well. */
const canRemind = item => libraryReminders({ providerItems: { [item.id]: item }, providers: {} }, 0, true).length > 0;
/**
 * The page's own rules, applied to these titles alone. Names of accounts are left out because they can
 * change without the titles; the page adds them (accountWords).
 */
export function listEntries(rows) {
  const providerItems = {}, titleAliases = {}, contentReviews = {}, providerProfiles = {};
  for (const { item, aliases, review } of rows) { providerItems[item.id] = item; providerProfiles[item.profileId] = { nickname: ANY_NAME }; if (aliases) titleAliases[item.recordRef] = aliases; if (review) contentReviews[item.id] = review; }
  const { records } = createLibraryBrowseProjection()({ providerItems, titleAliases, contentReviews, canonicalItems: {}, enrichmentReviews: {}, providerProfiles });
  return rows.map(({ item }) => {
    const value = records.get(item.id), words = [...new Set(value.search.split(' '))].filter(word => word && word !== ANY_NAME);
    return [item.recordRef, value.unitType, value.series, value.genres, value.titles, value.aliases, words.join(' '), value.identifiers, (value.missing ? MISSING_INFORMATION : 0) | (value.review ? CONTENTS_REVIEW : 0) | (canRemind(item) ? REMINDER : 0), bucketKey(item.mediaType, item.title), value.identity.authors, value.identity.run ?? '', value.identity.unit ?? ''];
  });
}
export const accountWords = (record, database) => searchKey(accountLabel(record, database));
/** Editions with the same key are compared before the list shows them as one row (library-acquisitions.js). */
export const bucketKey = (mediaType, title) => `${mediaType}:${globalThis.LibraryMatchingPolicy.presentationTitle(title, mediaType)}`;

/** `info`: the store, and whether the record alone can lead to a reminder. A saved ownership review can as well; the reader looks those up. */
export const matchEntry = ({ item, aliases, review }) => ({ ref: item.recordRef, ...lookupEntry(item, { aliases: aliases?.titles ?? [], review }), info: (canRemind(item) ? '!' : '') + item.provider });

// --- Blocks -------------------------------------------------------------------------------

/** A block as it is stored. `start` is the first reference that belongs to it; the next block ends it. */
export function packBlock(part, start, entries) {
  if (part === 'list') return { part, start, refs: entries.map(entry => entry[0]), data: JSON.stringify(entries.map(entry => entry.slice(1))) };
  const ends = new Uint32Array(entries.length), keys = new Uint32Array(entries.reduce((sum, entry) => sum + entry.keys.length, 0)); let at = 0;
  entries.forEach((entry, index) => { keys.set(entry.keys, at); at += entry.keys.length; ends[index] = at; });
  return { part, start, refs: entries.map(entry => entry.ref), data: JSON.stringify([entries.map(entry => entry.media), entries.map(entry => entry.base), entries.map(entry => entry.own), entries.map(entry => entry.info)]), mask: Uint32Array.from(entries, entry => entry.mask), length: Uint16Array.from(entries, entry => Math.min(entry.length, 65535)), ends, keys };
}
/** The entries of a block, or `null` when the block is damaged. */
export function openBlock(row) {
  try {
    const count = row.refs.length, data = JSON.parse(row.data); if (typeof row.start !== 'string' || !row.refs.every(ref => typeof ref === 'string' && ref >= row.start)) return null;
    if (row.part === 'list') return data.length === count && data.every(entry => Array.isArray(entry) && entry.length === 12 && typeof entry[5] === 'string') ? data.map((entry, index) => [row.refs[index], ...entry]) : null;
    const [media, base, own, info] = data; if ([media, base, own, info, row.mask, row.length, row.ends].some(column => column.length !== count) || (count ? row.ends[count - 1] : 0) !== row.keys.length || !(row.keys instanceof Uint32Array)) return null;
    return { refs: row.refs, media, base, own, info, mask: row.mask, length: row.length, ends: row.ends, keys: row.keys };
  } catch { return null; }
}
const entriesOf = opened => (Array.isArray(opened) ? opened : opened.refs.map((ref, index) => ({ ref, media: opened.media[index], base: opened.base[index], own: opened.own[index], info: opened.info[index], mask: opened.mask[index], length: opened.length[index], keys: opened.keys.subarray(index ? opened.ends[index - 1] : 0, opened.ends[index]) })));
const refOf = entry => (Array.isArray(entry) ? entry[0] : entry.ref);
/** `changes` maps references to a new entry, or to `null` for a removed title. Returns the blocks that replace this one. */
export function changeBlock(row, changes) {
  const opened = openBlock(row); if (!opened) return null;
  const entries = entriesOf(opened).filter(entry => !changes.has(refOf(entry))); for (const entry of changes.values()) if (entry) entries.push(entry);
  entries.sort((a, b) => (refOf(a) < refOf(b) ? -1 : 1));
  if (entries.length <= LARGEST_BLOCK) return [packBlock(row.part, row.start, entries)];
  const blocks = []; for (let at = 0; at < entries.length; at += BLOCK_SIZE) blocks.push(packBlock(row.part, at ? refOf(entries[at]) : row.start, entries.slice(at, at + BLOCK_SIZE))); return blocks;
}
/** One block from freshly prepared titles that are not stored in blocks, such as earlier records. */
export const looseBlock = rows => openBlock(packBlock('match', '', rows.map(matchEntry)));
