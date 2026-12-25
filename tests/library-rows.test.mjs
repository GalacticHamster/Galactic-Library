// SPDX-License-Identifier: GPL-3.0-or-later
// The list that follows single changes gives the same rows in the same order as the packaged list.
import assert from 'node:assert/strict';
import test from 'node:test';
import { equalStoredJson } from '../src/lib/data-equality.js';
import { validateDatabase } from '../src/lib/models.js';
import { listEntries } from '../src/lib/library-blocks.js';
import * as original from '../src/ui/library-browse.js';
import * as counts from '../src/ui/review-status.js';
import { combinedProviderStates } from '../src/lib/profile-management.js';
import { libraryReminders } from '../src/lib/reminders.js';
import * as rows from '../src/ui/library-rows.js';
import { random } from './storage-contract.js';
import { matchingLibrary } from './matching-library.js';
import { alteredTitle, seedTitles } from './matching-titles.js';

const AT = '2026-12-21T10:00:00.000Z', clone = structuredClone;
const PARTS = ['providerProfiles', 'providerItems', 'canonicalItems', 'readingStates', 'contentReviews', 'titleAliases', 'ownershipReviews', 'manualMatchDecisions', 'editionSeparations', 'enrichmentReviews', 'providerHistory'];
const uuid = () => crypto.randomUUID();
/** More of what only the list shows: purchases, claims, series, add-ons and preferred titles. */
function enrich(r, library) {
  const next = clone(library), items = Object.values(next.providerItems);
  for (const item of items) {
    item.acquiredAt = r.chance(0.2) ? null : new Date(Date.UTC(2020 + Math.floor(r.next() * 5), Math.floor(r.next() * 12), 1 + Math.floor(r.next() * 27))).toISOString(); item.updatedAt = new Date(Date.UTC(2025, 0, 1 + Math.floor(r.next() * 300))).toISOString();
    if (item.provider === 'humble') Object.assign(item.metadata, { purchaseId: `order-${Math.floor(r.next() * 8)}`, sourceBundle: r.pick(['Free Friday', 'Free Friday', 'Winter Bundle']) }, r.chance(0.6) ? { entitlement: 'direct-download' } : {});
    if (item.mediaType === 'book' && r.chance(0.5)) Object.assign(item.metadata, { series: [r.pick(seedTitles)], volume: String(1 + Math.floor(r.next() * 12)) }); if (r.chance(0.3)) item.metadata.genres = [r.pick(['Fantasy', 'Science', 'fantasy'])];
    if (item.provider === 'steam' && item.mediaType === 'game-addon') { const parent = r.pick(items.filter(other => other.provider === 'steam' && other.mediaType === 'game' && other.profileId === item.profileId)); if (parent) item.metadata.parentProviderItemId = parent.providerItemId; }
  }
  return valid(next);
}
const valid = value => { const result = validateDatabase(value); return result; };
function changed(r, before) {
  const next = clone(before), items = Object.values(next.providerItems), item = r.pick(items), alike = r.pick(items.filter(other => other !== item && other.mediaType === item.mediaType)) ?? item;
  r.pick([
    () => { const title = alteredTitle(r, item.title); Object.assign(item, { title }); },
    () => { item.metadata.series = [r.pick(seedTitles)]; }, () => { item.ownership = r.pick(['owned', 'returned', 'subscription']); },
    () => { delete next.providerItems[item.id]; delete next.contentReviews[item.id]; },
    () => { delete next.providerItems[item.id]; next.providerHistory[item.recordRef] = { item, profileLabel: 'Main', missingSince: AT, reason: 'missing-from-complete-scan' }; },
    () => { const [ref, entry] = r.pick(Object.entries(next.providerHistory)) ?? []; if (ref) { delete next.providerHistory[ref]; if (!next.providerItems[entry.item.id]) next.providerItems[entry.item.id] = entry.item; } },
    () => { const ids = [item.id, alike.id].sort(); if (alike !== item) next.manualMatchDecisions[ids.join('\u0000')] = { itemIds: ids, decision: r.pick(['same-edition', 'different', 'same-work']), reviewedAt: AT }; },
    () => { const key = r.pick(Object.keys(next.manualMatchDecisions)); if (key) delete next.manualMatchDecisions[key]; },
    () => { const edition = r.pick(Object.values(next.canonicalItems).filter(entry => entry.providerItemIds.length > 1)); if (edition) next.editionSeparations[uuid()] = { itemId: edition.providerItemIds[0], otherItemIds: edition.providerItemIds.slice(1), updatedAt: AT }; },
    () => { next.titleAliases[item.recordRef] = { titles: [r.pick(seedTitles)], note: '', updatedAt: AT }; }, () => { delete next.titleAliases[r.pick(Object.keys(next.titleAliases)) ?? '']; },
    () => { next.readingStates[item.recordRef] = { status: r.pick(['reading', 'completed']), progress: 40, revisionRef: uuid(), updatedAt: AT }; },
    () => { next.contentReviews[item.id] = { entries: [], status: 'rejected', statement: '', sourceUrl: '', source: 'manual-review', verifiedAt: AT }; }, () => { delete next.contentReviews[r.pick(Object.keys(next.contentReviews)) ?? '']; },
    () => { next.ownershipReviews[item.recordRef] = { reviewRef: uuid(), ownership: r.pick(['owned', 'returned']), source: 'user-correction', note: '', evidenceDate: null, confirmedAt: AT, sourceUrl: '', expiresAt: null }; },
    () => { next.providerProfiles[item.profileId].nickname = r.pick(['Main', 'Other', 'Harbor']); }, () => { next.ownershipPolicy = { allOwned: r.chance(0.5), providers: {} }; },
    () => { const edition = r.pick(Object.values(next.canonicalItems)); edition.displayTitlePreferences = { [next.providerItems[edition.providerItemIds[0]].recordRef]: { title: r.pick(seedTitles), updatedAt: AT } }; },
  ])();
  for (const kind of ['readingStates']) for (const ref of Object.keys(next[kind])) if (!['book', 'audiobook'].includes(Object.values(next.providerItems).find(entry => entry.recordRef === ref)?.mediaType)) delete next[kind][ref];
  try { return valid(next); } catch { return before; }
}
/** What a page receives: the parts that differ. */
function difference(before, after) {
  const delta = {}; for (const part of PARTS) for (const key of new Set([...Object.keys(before[part] ?? {}), ...Object.keys(after[part] ?? {})])) if (!equalStoredJson(before[part]?.[key], after[part]?.[key])) (delta[part] ??= {})[key] = after[part]?.[key] ?? null;
  if (!equalStoredJson(before.ownershipPolicy, after.ownershipPolicy)) delta.ownershipPolicy = after.ownershipPolicy; return { format: 1, delta: clone(delta) };
}
const FILTERS = library => ({ provider: ['humble', 'steam'], account: Object.keys(library.providerProfiles).slice(0, 2), ownership: ['owned', 'returned', 'unknown'], reading: ['reading', 'not-saved'], series: seedTitles.slice(0, 3), genre: ['Fantasy'], information: ['missing', 'review'], dlc: ['with', 'without'], acquisitions: ['1', '2', 'multiple', '3'], mediaType: ['game', 'book'] });
function options(r, library) {
  const all = FILTERS(library), filters = {}; for (const key of Object.keys(all)) if (r.chance(0.15)) filters[key] = r.pick(all[key]);
  const title = r.pick(Object.values(library.providerItems)).title;
  return { query: r.chance(0.5) ? '' : r.pick([title, title.split(' ')[0], title.slice(0, 5), 'harbor st', '9780306406157', 'humble', 'main', 'ada writer', 'nothing at all', 'the']), filters, sort: r.pick(original.LIBRARY_SORTS), workspace: r.pick(['library', 'library', 'books']), page: Math.floor(r.next() * 4), size: r.pick([25, 50]), countAcquisitions: r.chance(0.7), paginateRecords: r.chance(0.1), ...(r.chance(0.2) ? { anchor: r.pick(Object.values(library.providerItems)).recordRef } : {}) };
}
const picture = result => ({ total: result.total, page: result.page, pages: result.pages, counts: result.acquisitionThresholdCounts, multiple: result.multipleOwnedCount, catalog: result.catalogTotal,
  about: result.summary ? [result.summary.records, [...result.summary.types], result.summary.addOns([])] : [result.matches.flatMap(row => row.qualifying).length, [...result.matches.reduce((types, { canonical }) => types.set(canonical.mediaType, (types.get(canonical.mediaType) ?? 0) + 1), new Map())], new Set(result.matches.flatMap(row => row.addons).map(value => value.record.id)).size],
  rows: result.rows.map(row => [row.canonical.id, row.canonical.title, row.canonicalIds, row.rank, row.records.map(value => value.record.id), row.qualifying.map(value => [value.record.id, value.unitType, value.series, value.genres, value.reading, value.missing, value.review, value.added, value.updated]), row.addons.map(value => value.record.id), row.historyRecords.map(record => record.recordRef)]),
  matches: result.matches.map(row => row.canonical.id) });
function same(list, reference, r, label) {
  const a = original.createLibraryBrowseProjection()(reference), b = list;
  assert.deepEqual([b.accountOptions, b.seriesOptions, b.genreOptions], [a.accountOptions, a.seriesOptions, a.genreOptions], label); assert.deepEqual([...b.linkedAddOnIds].sort(), [...a.linkedAddOnIds].sort(), label);
  assert.deepEqual([...b.addOnsByParent].map(([id, list]) => [id, list.map(value => value.record.id).sort()]).sort(), [...a.addOnsByParent].map(([id, list]) => [id, list.map(value => value.record.id).sort()]).sort(), label);
  for (let n = 0; n < 6; n++) { const asked = options(r, reference), [x, y] = [original.libraryBrowseResults(a, asked), rows.libraryBrowseResults(b, asked)].map(picture); if (!equalStoredJson(x, y)) assert.deepEqual(y, x, `${label}: ${JSON.stringify(asked)}`);
    const other = { ...asked, page: asked.page + 1, size: 25, anchor: r.chance(0.3) ? r.pick(Object.values(reference.providerItems)).recordRef : '' }, [v, w] = [original.libraryBrowseResults(a, other), rows.libraryBrowseResults(b, other)].map(picture); if (!equalStoredJson(v, w)) assert.deepEqual(w, v, `${label}, next page: ${JSON.stringify(other)}`); }
}

test('rows, order, counts and options equal the packaged list after every change', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const r = random(seed); let library = enrich(r, matchingLibrary(r, seed === 6 ? 40 : 220)), shown = clone(library), made = 0; const projection = rows.createLibraryBrowseProjection();
    // Half of the libraries come with saved entries, as after a completed preparation.
    if (seed % 2) rows.usePrepared(shown, new Map(listEntries(Object.values(shown.providerItems).slice(seed).map(item => ({ item, aliases: shown.titleAliases[item.recordRef], review: shown.contentReviews[item.id] }))).map(entry => [entry[0], entry])));
    same(projection(shown), library, r, `seed ${seed}, start`);
    for (let step = 0; step < 60; step++) {
      const next = changed(r, library); if (next === library) continue; const delta = difference(library, next), former = projection(shown).rows; library = next; shown = rows.applyLibraryChanges(shown, delta);
      const list = projection(shown); same(list, library, r, `seed ${seed}, step ${step}, ${Object.keys(delta.delta)}`); made += list.rows.filter(row => !former.includes(row)).length;
      assert.deepEqual(libraryReminders(rows.reminderRecords(shown), 1.8e12, true), libraryReminders(library, 1.8e12, true)); assert.deepEqual(rows.combinedProviderStates(shown), combinedProviderStates(library)); assert.deepEqual(rows.bookReviewCounts(shown), counts.bookReviewCounts(library)); assert.deepEqual(rows.receiptReviewCounts(shown), counts.receiptReviewCounts(library));
    }
    assert.ok(made < 60 * 12, `only rows near a change are made again: ${made}`);
  }
});
test('the first page of an unsorted large list equals the sorted list, also while it is being sorted', async () => {
  const r = random(3), library = enrich(r, matchingLibrary(r, 300)), items = Object.values(library.providerItems), large = clone(library);
  for (let n = 0; Object.keys(large.canonicalItems).length < 5400; n++) { const item = { ...clone(items[n % items.length]), id: `extra:${n}`, recordRef: uuid(), title: `${alteredTitle(r, items[n % items.length].title)} ${n % 700}` }; large.providerItems[item.id] = item; large.canonicalItems[`edition:${item.recordRef}`] = { id: `edition:${item.recordRef}`, title: item.title, mediaType: item.mediaType, providerItemIds: [item.id] }; }
  const reference = original.createLibraryBrowseProjection()(clone(large)), list = rows.createLibraryBrowseProjection()(large);
  for (const asked of [{ page: 0 }, { page: 3, size: 50 }, { page: 0, query: 'harbor' }, { page: 1, filters: { mediaType: 'book' }, countAcquisitions: true }]) { const expected = picture(original.libraryBrowseResults(reference, asked)), actual = picture(rows.libraryBrowseResults(list, asked)); assert.equal(list.view.order, null); delete expected.matches; delete actual.matches; assert.deepEqual(actual, expected, JSON.stringify(asked)); }
  let pauses = 0; await list.view.sortInSteps(async () => { pauses++; }); assert.ok(pauses > 3); assert.ok(list.view.order); assert.deepEqual(picture(rows.libraryBrowseResults(list, { page: 7 })), picture(original.libraryBrowseResults(reference, { page: 7 })));
});
