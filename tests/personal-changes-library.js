// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic libraries and random personal changes for the comparison of the storage backends.
import { randomLibrary, inOrder } from './storage-contract.js';
import { coverageBook } from './inferred-coverage-fixture.js';
import { normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { identityConflicts } from '../src/lib/identity.js';
import { libraryReminders } from '../src/lib/reminders.js';
import { comicCoverage } from '../src/lib/comic-coverage.js';
import { contentsConfirmation, contentsConfirmationToken } from '../src/lib/contents-confirmation.js';
import { compatibleResolutionCollections, coverageResolutionRequest, resolutionCandidates, resolutionStamp } from '../src/lib/coverage-resolution.js';

const AT = '2026-12-20T00:00:00.000Z', uuid = () => crypto.randomUUID(), hex = n => n.toString(16).padStart(64, '0');
/** Contents that are certain, ambiguous, related to each other, or that take a run from another book. */
const CONTENTS = ['Collects Alpha (2001) #1-3', 'Collects Alpha (2001) #4-9', 'Collects Alpha #1-3', 'Collects Alpha #2-5', 'Collects Alpha (1998) #1-6', 'Collects Alpha #1-3 and Alpha Annual (2001) #2', 'Collects Lucifer #1-8; Hellblazer (1988) #1.', 'Collects Lucifer #9-12.', 'Collects Lucifer (2015-2017) #1-13.', 'Collects Beta (2010) #1-4', 'Collects Beta (2010) #5-9; bonus essays', 'Collects Amazing Spider-Man (1963) #351-360, Amazing Spider-Man Annual #25, Spectacular Spider-Man Annual #11, and Spider-Man: Fear Itself (1992)', 'Collects Spectacular Spider-Man (1976) Annual #10'];
export const CLIENT = 'abcdefghijklmnopabcdefghijklmnop';

export function personalLibrary(r, count) {
  const { library } = randomLibrary(r, count), add = (account, value) => { const item = normalizeProviderItem({ ...value, provider: account.provider, profileId: account.profileId }, AT, { profileKeySpace: account.keySpace }); library.providerItems[item.id] = item; return item; };
  const account = provider => Object.values(library.providerProfiles).find(entry => entry.provider === provider) ?? (entry => (library.providerProfiles[entry.profileId] = entry))(newProviderProfile(provider, 'Main'));
  const kindle = account('kindle'), fanatical = account('fanatical'), humble = account('humble');
  const page = 'https://www.amazon.com/dp/B000000777';
  CONTENTS.forEach((statement, index) => {
    const book = coverageBook(`contents-${index}`, statement, { title: `Collection ${index}` }), contents = book.metadata.enrichment.kindleProductComicContents;
    if ([1, 2, 3].includes(index)) Object.assign(contents, { sourceUrl: page }).productDetailsEvidence = { version: 1, asin: 'B000000777', sourceUrl: page, observations: [['publisher', 'Publisher', 'Example Comics'], ['series', 'Series', 'Part of: Alpha Collected Library']].map(([field, label, value]) => ({ field, label, raw: value, status: 'observed', value, selector: field === 'publisher' ? '#detailBullets_feature_div' : '#seriesBulletWidget_feature_div' })) };
    add(kindle, { providerItemId: `contents-${index}`, title: book.title, mediaType: 'book', ownership: r.pick(['owned', 'owned', 'owned', 'subscription']), metadata: book.metadata });
  });
  for (let index = 0; index < 8; index++) {
    const origins = index % 4 === 3 ? undefined : Array.from({ length: 1 + (index % 2) }, (_, n) => ({ occurrenceRef: hex(500 + index * 10 + n), orderRef: hex(100 + index * 10 + n), bundleId: `bundle-${n}`, bundleTitle: `Bundle ${n}`, purchasedAt: AT, observedAt: AT, ...(index % 4 === 2 ? {} : { keyStatus: n ? 'unknown' : 'unrevealed', keyCheckedAt: AT }) }));
    add(fanatical, { providerItemId: `fanatical${index}`, title: index < 5 ? r.pick(['Shadow Crystal', 'Iron Silent', 'Ember Fallen']) : `Key ${index}`, mediaType: 'game', ownership: 'owned', metadata: { ...(r.chance(0.5) ? { steamAppId: String(600 + index), steamAppIdVerified: true } : {}), ...(origins ? { purchaseOrigins: origins } : {}), ...(index === 4 ? { expiresAt: '2027-02-01T00:00:00.000Z' } : {}) } });
  }
  add(account('steam'), { providerItemId: 'rental', title: 'Borrowed game', mediaType: 'game', ownership: 'subscription', metadata: { expiresAt: '2027-01-10T00:00:00.000Z' } });
  library.companionFeeds = { [CLIENT]: { profileId: humble.profileId, profileLabel: 'Main', coverage: 'complete', revisionRef: uuid(), sentAt: AT, receivedAt: AT, entries: ['unrevealed', 'expired', 'unrevealed'].map((keyStatus, index) => ({ localRef: uuid(), itemRef: uuid(), title: `Companion key ${index}`, mediaType: 'game', keyStatus, expiresAt: index === 2 ? '2027-01-15T00:00:00.000Z' : null, checkedAt: AT, purchaseEvidence: 'confirmed', activationStatus: 'unknown' })) } };
  return inOrder(validateDatabase(inOrder(library)));
}

const JUNK = [null, '', 'missing', '00000000-0000-4000-8000-00000000dead', 7, {}, []];
/** One random operation with the arguments a page would send, sometimes outdated or wrong. `null` when nothing fits. */
export async function randomPersonalChange(r, library, preferences) {
  const items = Object.values(library.providerItems), books = items.filter(item => ['book', 'audiobook'].includes(item.mediaType)), item = r.pick(items), book = r.pick(books), keys = part => Object.keys(library[part]);
  const expected = revision => (r.chance(0.9) ? revision ?? null : uuid()), known = (part, share = 0.7) => (r.chance(share) && keys(part).length ? r.pick(keys(part)) : null);
  const words = ['Shadow', 'Crystal', 'Iron', 'Silent', 'Ember', 'Fallen'];
  const pair = () => {
    const left = r.pick(items), alike = items.filter(other => other !== left && other.mediaType === left.mediaType), near = alike.filter(other => other.normalizedTitle.split(' ')[0] === left.normalizedTitle.split(' ')[0]), right = r.pick(r.chance(0.04) ? items : r.chance(0.7) && near.length ? near : alike);
    return right ? [left, right] : null;
  };
  const group = () => r.pick(Object.values(library.canonicalItems).filter(edition => edition.providerItemIds.length > 1)), titleOf = member => ({ recordRef: member.recordRef, title: r.chance(0.92) ? member.title : 'An older title' });
  const coverage = () => comicCoverage(library, { runInferenceExclusions: Object.values(preferences.comicCoverageMerges ?? {}).flatMap(merge => merge.members) });
  const review = () => ({ entries: [{ series: r.pick(['Alpha', 'Beta', 'Lucifer']), run: r.pick(['2001', '1998', '', '2010']), unitType: 'issue', number: String(1 + Math.floor(r.next() * 9)), language: 'en', completeness: 'full' }], statement: 'Checked source', source: 'manual-review', ...(r.chance(0.1) ? { status: 'rejected', entries: [] } : {}) });
  const actions = {
    saveReadingState: () => { const status = r.pick(['reading', 'completed', 'unread', 'reading']), progress = r.chance(0.05) ? 400 : status === 'completed' ? 100 : status === 'unread' ? 0 : Math.floor(r.next() * 100); return [(r.chance(0.95) ? book : item).recordRef, { status, progress, access: r.pick(['unknown', 'accessible']), downloaded: r.chance(0.5) }, expected(library.readingStates[book.recordRef]?.revisionRef)]; },
    removeReadingState: () => { const key = known('readingStates', 0.95) ?? book.recordRef; return [key, expected(library.readingStates[key]?.revisionRef)]; },
    saveReadingOrder: () => { const key = known('readingOrders'), refs = [...new Set([r.pick(books).recordRef, r.pick(books).recordRef, ...(library.readingOrders[key]?.recordRefs.slice(0, 2) ?? []), ...(r.chance(0.05) ? [item.recordRef] : [])])]; return [key, r.pick(['Next', 'Later']), refs, expected(library.readingOrders[key]?.revisionRef)]; },
    removeReadingOrder: () => { const key = known('readingOrders', 1); return key && [key, expected(library.readingOrders[key].revisionRef)]; },
    saveReminderReview: () => { const reminder = r.pick(libraryReminders(library, Date.now(), true)); return reminder && [reminder.reminderRef, r.pick(['dismissed', 'snoozed', 'snoozed', 'restore', 'other']), r.chance(0.92) ? reminder.basis : 'outdated', r.pick(['2027-01-05T00:00:00.000Z', '2027-06-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z'])]; },
    saveOwnershipPolicy: () => [r.pick([{ allOwned: r.chance(0.5) }, { providers: { steam: r.chance(0.5) } }, { providers: { nothing: true } }])],
    saveOwnershipReview: () => [item.recordRef, { ownership: r.pick(['owned', 'rental', 'unknown', 'wrong']), note: 'Checked', evidenceDate: '2026-12-01', sourceUrl: '', expiresAt: r.chance(0.3) ? '2027-03-01T00:00:00.000Z' : null }, expected(library.ownershipReviews[item.recordRef]?.reviewRef)],
    removeOwnershipReview: () => { const key = known('ownershipReviews', 0.9) ?? item.recordRef; return [key, expected(library.ownershipReviews[key]?.reviewRef)]; },
    saveOwnershipCorrections: () => { const chosen = [...new Set(Array.from({ length: 1 + Math.floor(r.next() * 6) }, () => r.pick(items)))]; return [chosen.map(entry => ({ recordRef: entry.recordRef, provider: r.chance(0.98) ? entry.provider : 'other', profileId: entry.profileId, expectedReviewRef: r.chance(0.97) ? library.ownershipReviews[entry.recordRef]?.reviewRef ?? null : uuid() })), { ownership: r.pick(['owned', 'returned', null, 'unknown']), note: '' }]; },
    saveTitleAliases: () => [item.recordRef, r.pick([[], [r.pick(words)], [`${r.pick(words)} ${r.pick(words)}`, 'Another title'], 'no list']), r.pick(['', 'A note'])],
    savePreferredDisplayTitle: () => { const edition = r.chance(0.7) ? group() ?? library.canonicalItems[`edition:${item.recordRef}`] : r.pick(Object.values(library.canonicalItems)); return edition && [edition.id, titleOf(library.providerItems[r.pick(edition.providerItemIds)])]; },
    saveManualMatchDecision: () => { const chosen = pair(); return chosen && [{ itemIds: chosen.map(entry => entry.id) }, r.pick(['same-edition', 'same-edition', 'same-edition', 'different', 'same', 'same-work', 'other']), ...(r.chance(0.4) ? [titleOf(r.pick(chosen))] : [])]; },
    removeManualMatchDecision: () => { const key = known('manualMatchDecisions', 0.95) ?? 'missing'; return [key]; },
    separateEdition: () => { const edition = group(); return [edition && r.chance(0.95) ? r.pick(edition.providerItemIds) : item.id]; },
    undoEditionSeparation: () => { const key = known('editionSeparations', 0.95) ?? uuid(); return [key]; },
    saveContentReview: () => [(r.chance(0.9) ? r.pick(books) : item).id, review()],
    removeContentReview: () => [known('contentReviews', 0.95) ?? book.id],
    confirmContentsSuggestions: async () => { const chosen = [...new Set(Array.from({ length: 1 + Math.floor(r.next() * 4) }, () => r.pick(books.filter(entry => entry.provider === 'kindle'))))].filter(Boolean); return chosen.length && [await Promise.all(chosen.map(async entry => ({ itemId: entry.id, recordRef: entry.recordRef, token: r.chance(0.92) ? await contentsConfirmationToken(entry, contentsConfirmation(entry, { contentReviews: {} }).value ?? null) : hex(1), confirmed: r.chance(0.97) })))]; },
    saveCoverageReferenceDecision: () => {
      const row = r.pick(coverage().dispositions.filter(entry => entry.references.length || library.contentReviews[entry.id]?.referenceDecisions?.length)); if (!row) return null; const decided = library.contentReviews[row.id]?.referenceDecisions ?? [], key = r.pick([...row.references.map(entry => entry.key), ...decided.map(entry => entry.key)]);
      return [{ recordRef: row.recordRef, key, reason: decided.some(entry => entry.key === key) ? 'restore' : r.pick(['incorrect-extraction', 'not-included', 'not-included', 'restore', 'other']), expected: r.chance(0.93) ? resolutionStamp(library.providerItems[row.id], library) : 'outdated' }];
    },
    saveCoverageResolutions: () => {
      const { dispositions } = coverage(), row = r.pick(dispositions.filter(entry => entry.observations.length)); if (!row) return null; const all = row.observations.filter(entry => entry.origin === 'contents' && entry.parsed), first = r.pick(all); if (!first) return null;
      const ids = all.filter(entry => entry.resolved.series === first.resolved.series && entry.resolved.unitType === first.resolved.unitType && (r.chance(0.8) || entry === first)).map(entry => entry.id), target = r.pick(resolutionCandidates(row, dispositions, library, ids)); if (!target) return null;
      const targets = [coverageResolutionRequest(row, ids, target, library), ...(r.chance(0.5) ? compatibleResolutionCollections(row, ids, target, dispositions, library).map(entry => coverageResolutionRequest(entry.collection, entry.ids, entry.target, library)) : [])];
      return [{ confirmed: r.chance(0.97), mergeStamp: r.chance(0.95) ? JSON.stringify(preferences.comicCoverageMerges ?? {}) : 'outdated', targets }];
    },
    saveComicCoverageMerge: () => { const { groups } = coverage(), left = r.pick(groups), right = r.pick(groups.filter(entry => entry !== left && (entry.series === left?.series || r.chance(0.2)))); return left && right && [left.id, right.id, r.pick([left.series, 'Combined']), r.chance(0.6)]; },
    removeComicCoverageMerge: () => [r.pick([...Object.keys(preferences.comicCoverageMerges ?? {}), ...(r.chance(0.2) ? ['missing'] : [])]) ?? 'missing'],
  };
  const often = ['saveManualMatchDecision', 'saveManualMatchDecision', 'saveManualMatchDecision', 'removeManualMatchDecision', 'separateEdition', 'separateEdition', 'undoEditionSeparation', 'savePreferredDisplayTitle', 'saveReminderReview'], rare = new Set(['saveCoverageResolutions', 'saveComicCoverageMerge', 'removeComicCoverageMerge', 'saveCoverageReferenceDecision', 'confirmContentsSuggestions']);
  const operation = r.pick([...Object.keys(actions).filter(name => !rare.has(name) || r.chance(0.35)), ...often]), args = await actions[operation](); if (!args) return null;
  if (r.chance(0.03)) args[Math.floor(r.next() * args.length)] = structuredClone(r.pick(JUNK));
  // Messages between a page and the background carry JSON.
  return { operation, args: JSON.parse(JSON.stringify(args)) };
}

const values = Object.values, reading = (progress = 40) => ({ status: 'reading', progress, access: 'unknown', downloaded: false });
/** One representative call of every operation that stores library records, in an order in which each succeeds. */
export async function representativeChanges(library) {
  const items = values(library.providerItems), books = items.filter(item => item.mediaType === 'book'), steam = items.find(item => item.providerItemId === 'rental'), fanatical = items.find(item => item.provider === 'fanatical' && item.metadata.purchaseOrigins?.some(origin => origin.keyCheckedAt)), games = items.filter(item => item.mediaType === 'game');
  const singles = values(library.canonicalItems).filter(edition => edition.providerItemIds.length === 1 && edition.mediaType === 'game').map(edition => library.providerItems[edition.providerItemIds[0]]), group = values(library.canonicalItems).find(edition => edition.providerItemIds.length > 2) ?? values(library.canonicalItems).find(edition => edition.providerItemIds.length > 1);
  const reminders = libraryReminders(library, Date.now(), true), reminder = ref => reminders.find(entry => entry.itemRef === ref), feed = library.companionFeeds[CLIENT].entries[0].localRef, confirmable = books.find(book => book.title === 'Collection 0'), alpha = books.find(book => book.title === 'Collection 2');
  const projection = comicCoverage(library, {}), row = projection.dispositions.find(entry => entry.recordRef === alpha.recordRef), ids = row.observations.filter(entry => entry.origin === 'contents').map(entry => entry.id), target = resolutionCandidates(row, projection.dispositions, library, ids)[0], named = projection.dispositions.find(entry => entry.references.some(reference => !reference.ignored));
  return {
    saveReadingState: [books[0].recordRef, reading()], saveReadingOrder: [null, 'Next', books.slice(0, 3).map(book => book.recordRef)], saveOwnershipPolicy: [{ allOwned: !library.ownershipPolicy.allOwned }],
    saveOwnershipReview: [games[0].recordRef, { ownership: 'owned', note: 'Checked', evidenceDate: '2026-12-01', sourceUrl: '', expiresAt: null }, null], saveOwnershipCorrections: [games.slice(1, 6).map(({ recordRef, provider, profileId }) => ({ recordRef, provider, profileId, expectedReviewRef: null })), { ownership: 'returned' }],
    saveTitleAliases: [games[0].recordRef, ['Another title'], ''], 'saveReminderReview:title': [reminder(steam.recordRef).reminderRef, 'dismissed', reminder(steam.recordRef).basis], 'saveReminderReview:key': [reminder(fanatical.recordRef).reminderRef, 'dismissed', reminder(fanatical.recordRef).basis], 'saveReminderReview:companion': [reminder(feed).reminderRef, 'dismissed', reminder(feed).basis],
    saveContentReview: [books[1].id, { entries: [], statement: 'Checked', source: 'manual-review', status: 'rejected' }], confirmContentsSuggestions: [[{ itemId: confirmable.id, recordRef: confirmable.recordRef, token: await contentsConfirmationToken(confirmable), confirmed: true }]],
    saveCoverageReferenceDecision: named && [{ recordRef: named.recordRef, key: named.references.find(reference => !reference.ignored).key, reason: 'not-included', expected: resolutionStamp(library.providerItems[named.id], library) }], saveCoverageResolutions: target && [{ confirmed: true, mergeStamp: '{}', targets: [coverageResolutionRequest(row, ids, target, library)] }],
    savePreferredDisplayTitle: [group.id, { recordRef: library.providerItems[group.providerItemIds[1]].recordRef, title: library.providerItems[group.providerItemIds[1]].title }],
    'saveManualMatchDecision:apart': [{ itemIds: [singles[0].id, singles[1].id] }, 'different'], 'saveManualMatchDecision:join': [{ itemIds: [singles[2].id, singles.slice(3).find(item => item.normalizedTitle !== singles[2].normalizedTitle && !identityConflicts(singles[2], item).length).id] }, 'same-edition'], separateEdition: [group.providerItemIds[0]],
  };
}
