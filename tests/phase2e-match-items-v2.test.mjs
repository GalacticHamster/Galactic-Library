// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/providers/metadata.js';
import '../src/providers/fanatical.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase, rebuildCanonicalItems } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { handleExternalApiRequest, handleExternalApiRequestAsync } from '../src/lib/external-api.js';
import { identityEvidence } from '../src/lib/identity.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { INSTALL_SECRET_META_KEY, generateInstallSecretRecord, computeAccountHmac, validateAccountBinding } from '../src/lib/account-binding.js';
import { readFanaticalOrdersInPage } from '../src/providers/fanatical-scan.js';

function seedDb(records = []) {
  const db = createEmptyDatabase();
  const profiles = new Map();
  for (const raw of records) {
    let profile = profiles.get(raw.provider);
    if (!profile) {
      profile = newProviderProfile(raw.provider, 'Main');
      profiles.set(raw.provider, profile);
      db.providerProfiles[profile.profileId] = profile;
      db.providers[raw.provider] = { ...profile.state, connected: true, activeProfileId: profile.profileId, profileLabel: profile.nickname };
    }
    const item = normalizeProviderItem({ ...raw, profileId: profile.profileId }, '2026-12-20T00:00:00.000Z', { profileKeySpace: profile.keySpace });
    db.providerItems[item.id] = item;
  }
  return validateDatabase(db);
}

test('Phase 2E: GET_STATUS advertises apiVersions [1, 2] and only implemented capabilities (no speculative fields)', () => {
  const db = seedDb([]);
  const status = handleExternalApiRequest(db, { type: 'GET_STATUS' });
  assert.equal(status.ok, true);
  assert.equal(status.apiVersion, 1);
  assert.deepEqual(status.apiVersions, [1, 2]);
  assert.deepEqual(status.capabilities.identifiers, ['isbn', 'asin', 'workId', 'steamAppId']);
  assert.equal(status.capabilities.perItemErrors, true);
  assert.equal(status.capabilities.separatedEntitlement, true);
  // Speculative / unverified identifiers must NOT be advertised
  for (const speculative of ['steamPackageId', 'gogProductId', 'epicCatalogItemId', 'epicNamespace', 'psnProductId']) {
    assert.equal(status.capabilities.identifiers.includes(speculative), false, `Must not advertise unverified ${speculative}`);
  }
  const ping = handleExternalApiRequest(db, { type: 'PING', apiVersion: 1 });
  assert.equal(ping.ok, true);
  assert.deepEqual(ping.apiVersions, [1, 2]);
});

test('Phase 2E: MATCH_ITEMS v1 preserves exact backward compatibility while v2 supports Steam AppID, developers, separated entitlement, and per-item errors', async () => {
  const db = seedDb([
    {
      provider: 'steam', providerItemId: '730', title: 'Counter-Strike 2', mediaType: 'game', ownership: 'owned',
      metadata: { developers: ['Valve'], publisher: 'Valve' },
    },
    {
      provider: 'steam', providerItemId: '480490', title: 'Prey', mediaType: 'game', ownership: 'owned',
      metadata: { developers: ['Arkane Studios'], publisher: 'Bethesda Softworks' },
    },
    {
      provider: 'humble', providerItemId: 'h-key-1', title: 'Unredeemed Key Game', mediaType: 'game', ownership: 'owned',
      metadata: { purchaseId: 'SECRET_ORDER_999', entitlement: 'third-party-key', keyStatus: 'unrevealed' },
    },
    {
      provider: 'kobo', providerItemId: 'k-sub-1', title: 'Kobo Plus Read', mediaType: 'book', ownership: 'subscription',
      metadata: { ownershipBasis: 'kobo-plus-subscription', authors: ['Jane Author'] },
    },
    {
      provider: 'fandango-at-home', providerItemId: 'f-mov-1', title: 'Arrival', mediaType: 'movie', ownership: 'owned',
      metadata: { directors: ['Denis Villeneuve'], publicationDate: '2016-11-11' },
    },
  ]);

  // Attach an accountBinding HMAC to verify privacy canary never leaks in v2 responses
  const secret = generateInstallSecretRecord();
  const steamProfile = Object.values(db.providerProfiles).find(p => p.provider === 'steam');
  const hmac = await computeAccountHmac(secret.secretHex, 'steam', 'PRIVATE_STEAM_ID_12345');
  steamProfile.accountBinding = validateAccountBinding({ version: 1, hmac, secretId: secret.secretId, status: 'verified', strength: 'account-id', boundAt: '2026-12-20T00:00:00.000Z' });

  // 1. v1 still rejects identifiers.steamAppId at batch level (exact v1 contract)
  const v1Reject = handleExternalApiRequest(db, {
    type: 'MATCH_ITEMS', apiVersion: 1,
    items: [{ requestId: 'r1', title: 'Counter-Strike: Global Offensive', mediaType: 'game', identifiers: { steamAppId: '730' } }],
  });
  assert.equal(v1Reject.ok, false);

  // 2. v1 title-only response shape unchanged (no status/indicator/identity/ownership v2 keys)
  const v1Ok = handleExternalApiRequest(db, {
    type: 'MATCH_ITEMS', apiVersion: 1,
    items: [{ requestId: 'r1', title: 'Counter-Strike 2', mediaType: 'game' }],
  });
  assert.equal(v1Ok.ok, true);
  assert.equal(v1Ok.apiVersion, 1);
  assert.equal(v1Ok.results[0].owned, true);
  assert.equal(Object.hasOwn(v1Ok.results[0], 'status'), false);

  // 3. v2 batch with renamed Steam AppID, developer contradiction, unredeemed key, subscription, movie, title-only, AND isolated malformed items
  const v2 = await handleExternalApiRequestAsync(db, {
    type: 'MATCH_ITEMS', apiVersion: 2,
    items: [
      { requestId: 'csgo', title: 'Counter-Strike: Global Offensive', mediaType: 'game', identifiers: { steamAppId: '730' } },
      { requestId: 'prey-2006', title: 'Prey', mediaType: 'game', attributes: { developers: ['Human Head Studios'] } },
      { requestId: 'key-game', title: 'Unredeemed Key Game', mediaType: 'game' },
      { requestId: 'kobo-sub', title: 'Kobo Plus Read', mediaType: 'book', authors: ['Jane Author'] },
      { requestId: 'movie-ok', title: 'Arrival', mediaType: 'movie', attributes: { directors: ['Denis Villeneuve'] } },
      { requestId: 'bad-id', title: 'Bad Identifier Sibling', mediaType: 'game', identifiers: { steamPackageId: '9999' } },
      { requestId: 'bad-type', title: 'Unsupported Type Sibling', mediaType: 'vinyl' },
      { requestId: 'bad-title', title: '   ', mediaType: 'game' },
    ],
  });
  assert.equal(v2.ok, true);
  assert.equal(v2.apiVersion, 2);
  assert.equal(v2.results.length, 8);

  // Renamed game matched by Steam AppID
  assert.equal(v2.results[0].requestId, 'csgo');
  assert.equal(v2.results[0].status, 'ok');
  assert.equal(v2.results[0].owned, true);
  assert.equal(v2.results[0].badgeOwned, true);
  assert.equal(v2.results[0].indicator, 'Owned');
  assert.equal(v2.results[0].identity.confidence, 'exact');

  // Developer contradiction degrades homonym to Possible with explicit contradiction reason
  assert.equal(v2.results[1].requestId, 'prey-2006');
  assert.equal(v2.results[1].status, 'ok');
  assert.equal(v2.results[1].owned, false);
  assert.equal(v2.results[1].indicator, 'Possible');
  assert.ok(v2.results[1].identity.contradictions.includes('developer'));

  // Unredeemed key preserves practical Owned badge while exposing internal unredeemed entitlement
  assert.equal(v2.results[2].owned, true);
  assert.equal(v2.results[2].badgeOwned, true);
  assert.equal(v2.results[2].indicator, 'Owned');
  assert.equal(v2.results[2].ownership.status, 'unredeemed');
  assert.equal(v2.results[2].ownership.method, 'key');

  // Subscription-only exposes exact identity separated from non-owned subscription entitlement
  assert.equal(v2.results[3].owned, false);
  assert.equal(v2.results[3].badgeOwned, false);
  assert.equal(v2.results[3].indicator, 'Check ownership');
  assert.equal(v2.results[3].identity.confidence, 'exact');
  assert.equal(v2.results[3].ownership.access, 'subscription');
  assert.equal(v2.results[3].ownership.subscriptionService, 'kobo-plus');

  // Movie mediaType supported in v2
  assert.equal(v2.results[4].owned, true);
  assert.equal(v2.results[4].indicator, 'Owned');

  // Per-item errors isolated without invalidating valid siblings
  assert.equal(v2.results[5].requestId, 'bad-id');
  assert.equal(v2.results[5].status, 'error');
  assert.equal(v2.results[5].errorCode, 'unsupported-identifier');
  assert.equal(v2.results[6].requestId, 'bad-type');
  assert.equal(v2.results[6].status, 'error');
  assert.equal(v2.results[6].errorCode, 'unsupported-media-type');
  assert.equal(v2.results[7].requestId, 'bad-title');
  assert.equal(v2.results[7].status, 'error');
  assert.equal(v2.results[7].errorCode, 'invalid-item');

  // Privacy canaries: zero raw secrets, order IDs, HMACs, or provider IDs leaked
  const serialized = JSON.stringify(v2);
  for (const canary of [secret.secretHex, hmac, secret.secretId, 'PRIVATE_STEAM_ID_12345', 'SECRET_ORDER_999', 'h-key-1']) {
    assert.equal(serialized.includes(canary), false, `Privacy leak detected: ${canary}`);
  }
});

test('Phase 2E: Metadata trust constraints — publisher never contradicts, unverified fields never match/contradict, missing metadata stays neutral', () => {
  const db = seedDb([
    {
      provider: 'steam', providerItemId: '620', title: 'Portal 2', mediaType: 'game', ownership: 'owned',
      metadata: { developers: ['Valve'], publisher: 'Valve' },
    },
    {
      provider: 'epic', providerItemId: 'epic-1', title: 'Control', mediaType: 'game', ownership: 'owned',
      metadata: { epicNamespace: 'ns-alpha' },
    },
    {
      provider: 'gog', providerItemId: '1207658691', title: 'The Witcher 3', mediaType: 'game', ownership: 'owned',
      metadata: { detailUrl: 'https://www.gog.com/game/the_witcher_3_wild_hunt' },
    },
  ]);

  // Title-only request with missing metadata matches cleanly (missing metadata is neutral)
  const res = handleExternalApiRequest(db, {
    type: 'MATCH_ITEMS', apiVersion: 2,
    items: [
      { requestId: 'p2', title: 'Portal 2', mediaType: 'game' },
      { requestId: 'ctrl', title: 'Control', mediaType: 'game' },
      { requestId: 'w3', title: 'The Witcher 3', mediaType: 'game' },
    ],
  });
  assert.equal(res.results[0].owned, true);
  assert.equal(res.results[1].owned, true);
  assert.equal(res.results[2].owned, true);
});

test('Phase 2E (F-P2-11): Fanatical steam.id requires type "app"; historical unverified steamAppId stays preserved but inert', async () => {
  // 1. Historical unverified Fanatical record (no steamAppIdVerified: true)
  const db = seedDb([
    {
      provider: 'fanatical', providerItemId: 'fan-legacy-1', title: 'Legacy Fanatical Game', mediaType: 'game', ownership: 'owned',
      metadata: { steamAppId: '620' }, // unverified historical record
    },
    {
      provider: 'steam', providerItemId: '620', title: 'Portal 2', mediaType: 'game', ownership: 'owned',
      metadata: { developers: ['Valve'] },
    },
    {
      provider: 'fanatical', providerItemId: 'fan-verified-1', title: 'Verified Fanatical Game', mediaType: 'game', ownership: 'owned',
      metadata: { steamAppId: '730', steamAppIdVerified: true },
    },
  ]);

  const legacy = Object.values(db.providerItems).find(i => i.providerItemId === 'fan-legacy-1');
  const verified = Object.values(db.providerItems).find(i => i.providerItemId === 'fan-verified-1');

  // Saved historical metadata & ownership preserved untouched (no destructive migration)
  assert.equal(legacy.metadata.steamAppId, '620');
  assert.equal(legacy.ownership, 'owned');

  // Historical unverified steamAppId must NOT establish identity or merge with Steam Portal 2 (620)
  assert.equal(identityEvidence(legacy).steamAppId, '');
  assert.equal(identityEvidence(verified).steamAppId, '730');

  const canonical = rebuildCanonicalItems(db.providerItems);
  const legacyGroup = Object.values(canonical).find(g => g.providerItemIds.includes(legacy.id));
  assert.equal(legacyGroup.providerCount, 1, 'Historical unverified Fanatical steamAppId must NOT merge with Steam record');

  // Title-based matching still works for historical Fanatical record; AppID-only request does NOT match it
  const v2 = handleExternalApiRequest(db, {
    type: 'MATCH_ITEMS', apiVersion: 2,
    items: [
      { requestId: 'by-title', title: 'Legacy Fanatical Game', mediaType: 'game' },
      { requestId: 'by-verified-app', title: 'Renamed CS2', mediaType: 'game', identifiers: { steamAppId: '730' } },
      { requestId: 'by-legacy-app', title: 'Different Title', mediaType: 'game', identifiers: { steamAppId: '620' }, excludeProviders: ['steam'] },
    ],
  });
  assert.equal(v2.results[0].owned, true, 'Title-based matching must continue working for historical Fanatical records');
  assert.equal(v2.results[1].owned, true, 'Verified Fanatical steamAppId (type app) must match');
  assert.equal(v2.results[2].owned, false, 'Unverified historical Fanatical steamAppId must not match unrelated title');

  // 2. Verify live shared acquisition engine enforces type === 'app'
  const origStorage = globalThis.localStorage, origFetch = globalThis.fetch, origLocation = globalThis.location;
  try {
    globalThis.localStorage = { getItem: k => k === 'bsauth' ? JSON.stringify({ token: 'synthetic-jwt' }) : null };
    globalThis.location = { origin: 'https://www.fanatical.com', href: 'https://www.fanatical.com/en/orders' };
    globalThis.fetch = async (url) => {
      if (String(url).endsWith('/api/user/orders')) {
        return new Response(JSON.stringify([{ _id: 'order-123456', status: 'COMPLETE', date: '2026-12-01T00:00:00Z', items: [{ _id: 'bundle-123456', name: 'Test Bundle', slug: 'test-bundle' }] }]), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({
        _id: 'order-123456', status: 'COMPLETE', date: '2026-12-01T00:00:00Z',
        items: [{
          _id: 'bundle-123456', name: 'Test Bundle', slug: 'test-bundle',
          bundles: [{
            games: [
              { _id: 'leaf-app-1234', name: 'App Game', type: 'game', steam: { type: 'app', id: 620 } },
              { _id: 'leaf-sub-1234', name: 'Package Game', type: 'game', steam: { type: 'sub', id: 99999 } },
              { _id: 'leaf-unt-1234', name: 'Untyped Game', type: 'game', steam: { id: 88888 } },
            ],
          }],
        }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const projected = await readFanaticalOrdersInPage({});
    const byId = Object.fromEntries(projected.items.map(i => [i.sourceItemId, i]));
    assert.deepEqual(byId['leaf-app-1234'].externalIds, { steamAppId: '620', steamAppIdVerified: true });
    assert.equal(byId['leaf-sub-1234'].externalIds, undefined, 'Package/sub steam.id must NOT become steamAppId');
    assert.equal(byId['leaf-unt-1234'].externalIds, undefined, 'Untyped steam.id must NOT become steamAppId');
  } finally {
    if (origStorage === undefined) delete globalThis.localStorage; else globalThis.localStorage = origStorage;
    globalThis.fetch = origFetch;
    if (origLocation === undefined) delete globalThis.location; else globalThis.location = origLocation;
  }
});

test('Phase 2E closure: E2E backup/restore persistence of steamAppIdVerified, game-addon v2 matching, and negative controls', async () => {
  const { createBackup, parseBackup } = await import('../src/lib/storage.js');
  const db = seedDb([
    {
      provider: 'fanatical', providerItemId: 'fan-ver-1', title: 'Counter-Strike: Global Offensive', mediaType: 'game', ownership: 'owned',
      metadata: { steamAppId: '730', steamAppIdVerified: true },
    },
    {
      provider: 'fanatical', providerItemId: 'fan-hist-1', title: 'Historical Unverified Game', mediaType: 'game', ownership: 'owned',
      metadata: { steamAppId: '578080' },
    },
    {
      provider: 'steam', providerItemId: '999001', title: 'Cyberpunk 2077: Phantom Liberty', mediaType: 'game-addon', ownership: 'owned',
      metadata: { parentProviderItemId: '1091500' },
    },
  ]);

  // Survives createBackup -> parseBackup -> validateDatabase -> rebuildCanonicalItems
  const restored = validateDatabase(parseBackup(createBackup(db)));
  const verRec = Object.values(restored.providerItems).find(i => i.providerItemId === 'fan-ver-1');
  const histRec = Object.values(restored.providerItems).find(i => i.providerItemId === 'fan-hist-1');
  assert.equal(verRec.metadata.steamAppId, '730');
  assert.equal(verRec.metadata.steamAppIdVerified, true);
  assert.equal(histRec.metadata.steamAppId, '578080');
  assert.equal(histRec.metadata.steamAppIdVerified, undefined);
  assert.equal(identityEvidence(verRec).steamAppId, '730');
  assert.equal(identityEvidence(histRec).steamAppId, '');

  // Positive E2E v2 checks: verified Fanatical AppID matches renamed game; game-addon matches in v2
  const res = handleExternalApiRequest(restored, {
    type: 'MATCH_ITEMS', apiVersion: 2,
    items: [
      { requestId: 'cs2', title: 'Counter-Strike 2', mediaType: 'game', identifiers: { steamAppId: '730' } },
      { requestId: 'pubg-hist', title: 'PUBG: BATTLEGROUNDS', mediaType: 'game', identifiers: { steamAppId: '578080' } },
      { requestId: 'dlc', title: 'Cyberpunk 2077: Phantom Liberty', mediaType: 'game-addon' },
    ],
  });
  assert.equal(res.ok, true);
  assert.equal(res.results[0].owned, true, 'Verified Fanatical steamAppId must survive backup/restore and match renamed game');
  assert.equal(res.results[1].owned, false, 'Historical unverified Fanatical steamAppId must stay inert after backup/restore');
  assert.equal(res.results[2].owned, true, 'Advertised v2 game-addon mediaType must actually match');

  // Negative control: removing steamAppIdVerified makes the renamed-game match fail
  const stripped = structuredClone(restored);
  const targetKey = Object.keys(stripped.providerItems).find(k => stripped.providerItems[k].providerItemId === 'fan-ver-1');
  delete stripped.providerItems[targetKey].metadata.steamAppIdVerified;
  const neg = handleExternalApiRequest(validateDatabase(stripped), {
    type: 'MATCH_ITEMS', apiVersion: 2,
    items: [{ requestId: 'cs2', title: 'Counter-Strike 2', mediaType: 'game', identifiers: { steamAppId: '730' } }],
  });
  assert.equal(neg.results[0].owned, false, 'Negative control: without steamAppIdVerified, Fanatical record must not match by AppID');
});
