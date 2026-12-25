// SPDX-License-Identifier: GPL-3.0-or-later
// Libraries accumulated by released versions, in the current format, plus one used by the current writer.
import { readFileSync } from 'node:fs';
import { currentLibrary, uuid, writerFor } from './downgrade-fixture.mjs';
import { validateDatabase } from '../src/lib/models.js';

const AT = '2026-10-01T00:00:00.000Z';
export async function accumulatedLibraries() {
  const read = version => JSON.parse(readFileSync(new URL(`./fixtures/upgrade/gl-${version}-accumulated.json`, import.meta.url), 'utf8')).stored.galacticLibraryDatabase;
  const current = await writerFor(await currentLibrary()).getDatabase(), humble = Object.values(current.providerProfiles).find(profile => profile.provider === 'humble');
  // Reminders from a companion, in an order that is not the order of their references.
  const entry = n => ({ itemRef: uuid(9000 + n), title: `Synthetic reminder ${n}`, mediaType: 'game', keyStatus: 'unrevealed', expiresAt: null, checkedAt: AT, purchaseEvidence: 'confirmed', activationStatus: 'unknown', localRef: uuid(9500 - n) });
  current.companionFeeds = { ['a'.repeat(32)]: { profileId: humble.profileId, profileLabel: humble.nickname, coverage: 'complete', revisionRef: uuid(9900), sentAt: AT, receivedAt: AT, entries: [1, 2, 3].map(entry) } };
  // One entry of every remaining kind, so that no record kind is only assumed to survive.
  const [first, second] = Object.values(current.providerItems), retired = { ...first, recordRef: uuid(9800), providerItemId: 'retired-1', id: first.id.replace(first.providerItemId, 'retired-1'), title: 'Synthetic retired title', normalizedTitle: 'synthetic retired title' };
  current.providerHistory[retired.recordRef] = { item: retired, profileLabel: '', missingSince: AT, reason: 'missing-from-complete-scan' };
  current.enrichmentHistory[uuid(9801)] = { recordRef: first.recordRef, kind: 'openLibrary', selectionRef: uuid(9802), previous: null, changedAt: AT };
  current.enrichmentReviews[uuid(9803)] = { recordRefs: [first.recordRef], source: 'openLibrary', status: 'no-results', reason: '', title: first.title, checkedAt: AT, candidates: [] };
  current.kindleContentsObservations = { [uuid(9804)]: { providerItemId: 'kindle:B000000001', baseline: null } };
  current.readingOrders[uuid(9805)] = { title: 'Synthetic order', revisionRef: uuid(9806), recordRefs: [second.recordRef, first.recordRef], updatedAt: AT };
  current.reminderReviews[`${first.recordRef}:activation`] = { action: 'dismissed', basis: '', until: null, updatedAt: AT };
  current.editionSeparations[uuid(9807)] = { itemId: first.id, otherItemIds: ['steam:no-longer-present'], updatedAt: AT };
  current.contentReviews[first.id] = { status: 'rejected', entries: [], sourceUrl: '', updatedAt: AT };
  current.ownershipProposals[uuid(9808)] = { profileId: first.profileId, evidence: { provider: first.provider, mediaType: first.mediaType, title: first.title, acquiredAt: '2026-01-01' }, recordRefs: [first.recordRef], profileLabel: '', importedAt: AT };
  const plain = value => JSON.parse(JSON.stringify(validateDatabase(value)));
  return { '1.0.7': plain(read('1.0.7')), '1.1.0': plain(read('1.1.0')), '1.2.0': plain(read('1.2.0')), current: plain(current) };
}
