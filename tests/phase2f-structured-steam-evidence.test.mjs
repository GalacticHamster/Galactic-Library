// SPDX-License-Identifier: GPL-3.0-or-later
// Independent review finding 6 (GL side): companions receive structured, validated
// Steam identity evidence instead of inferring it from human-readable reasons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { handleExternalApiRequest } from '../src/lib/external-api.js';

const AT = '2026-10-01T00:00:00.000Z';
function library() {
  const steam = newProviderProfile('steam', 'Main'), db = createEmptyDatabase();
  steam.state = { connected: true, lastSync: AT, fullSyncAt: AT, syncMode: 'full', recordCount: 2 };
  db.providerProfiles[steam.profileId] = steam; db.providers.steam = { ...steam.state, activeProfileId: steam.profileId };
  for (const [id, title] of [['1001', 'Synthetic Saga 2'], ['1002', 'Synthetic Quest']]) { const item = normalizeProviderItem({ provider: 'steam', profileId: steam.profileId, providerItemId: id, title, mediaType: 'game', ownership: 'owned' }, AT, { profileKeySpace: steam.keySpace }); db.providerItems[item.id] = item; }
  return validateDatabase(db);
}
const ask = (item, apiVersion = 2) => handleExternalApiRequest(library(), { type: 'MATCH_ITEMS', apiVersion, items: [{ mediaType: 'game', ...item }] }).results?.[0] ?? null;
const all = result => result ? [...result.matches, ...result.possibleMatches, ...result.partialMatches] : [];

test('review F6: identityBasis is set only for a validated Steam AppID equal to the request', () => {
  const same = ask({ title: 'Synthetic Saga 2', identifiers: { steamAppId: '1001' } });
  assert.equal(same.matches[0].evidence.identityBasis, 'steam-app-id');
  // A contradicting AppID never carries it, even though its reason mentions Steam AppID.
  const conflict = ask({ title: 'Synthetic Quest', identifiers: { steamAppId: '9999' } });
  assert(all(conflict).length && all(conflict).every(m => m.evidence.identityBasis === undefined));
  assert(all(conflict).some(m => /Steam AppID/u.test(m.reason)), 'the wording alone would have been misleading');
  // No identifier, or v1 (which carries no Steam AppIDs): never set.
  for (const result of [ask({ title: 'Synthetic Saga 2' }), ask({ title: 'Synthetic Saga 2', identifiers: { steamAppId: '1001' } }, 1)]) assert(all(result).every(m => m.evidence.identityBasis === undefined));
});
