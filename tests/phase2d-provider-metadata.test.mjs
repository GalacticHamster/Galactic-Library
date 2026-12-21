// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/providers/metadata.js';
import '../src/providers/steam-store.js';
import '../src/providers/gog.js';
import '../src/providers/epic.js';
import '../src/providers/kindle-ownership.js';
import '../src/providers/kindle.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { matchItems } from '../src/lib/matcher.js';
import { validateMetadata } from '../src/lib/metadata-validation.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { completeProviderSnapshot, completedScope } from '../src/lib/provider-snapshot.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';

function createMemoryStorage(initial = {}) {
  const data = structuredClone(initial);
  const area = {
    async get(keys) {
      if (keys === null || keys === undefined) return structuredClone(data);
      if (typeof keys === 'string') return { [keys]: structuredClone(data[keys]) };
      if (Array.isArray(keys)) return Object.fromEntries(keys.map(k => [k, structuredClone(data[k])]));
      const out = {};
      for (const [k, def] of Object.entries(keys)) out[k] = Object.hasOwn(data, k) ? structuredClone(data[k]) : structuredClone(def);
      return out;
    },
    async set(patch) { Object.assign(data, structuredClone(patch)); },
    async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k]; },
  };
  return { area, data };
}

test('Phase 2D: Steam extracts verified developers and publisher; the store release date is not treated as a work publication date', () => {
  const { libraryItemsFromStoreItems } = globalThis.GalacticSteamStore;
  const items = libraryItemsFromStoreItems({
    response: {
      store_items: [
        {
          appid: 620,
          type: 0,
          name: 'Portal 2',
          basic_info: {
            developers: [{ name: 'Valve' }, { name: 'Valve' }],
            publishers: [{ name: 'Valve' }],
          },
          release: { steam_release_date: 1303171200 }, // 2011-04-19
        },
        {
          appid: 999,
          type: 0,
          name: 'Prey',
          basic_info: { developers: [{ name: 'Arkane Studios' }] },
          release: { steam_release_date: 1493942400 }, // 2017-05-05
        },
        {
          appid: 1000,
          type: 0,
          name: 'Minimal Game',
          release: { steam_release_date: 0 }, // invalid/unreleased timestamp omitted
        },
      ],
    },
  }, new Set(['620', '999', '1000']));

  assert.equal(items.length, 3);
  assert.deepEqual(items[0].metadata.developers, ['Valve']);
  assert.equal(items[0].metadata.publisher, 'Valve');
  // GetItems `release.steam_release_date` is the Steam store release (a 1993 game
  // re-released on Steam carries its Steam date), and GL does not request it.
  assert.equal(items[0].metadata.publicationDate, undefined);
  assert.equal(items[1].metadata.publicationDate, undefined);
  assert.equal(items[2].metadata.developers, undefined);
  assert.equal(items[2].metadata.publicationDate, undefined);

  // Validated through metadata-validation and models.js. Offer-side developers reach
  // the matcher only by a direct call (MATCH_ITEMS v1 does not carry them):
  const steamProfile = newProviderProfile('steam', 'Main');
  const prey2017 = normalizeProviderItem({ provider: 'steam', profileId: steamProfile.profileId, ...items[1] }, '2026-12-20T00:00:00.000Z', { profileKeySpace: steamProfile.keySpace });
  const rawDb = createEmptyDatabase();
  rawDb.providerProfiles[steamProfile.profileId] = steamProfile;
  rawDb.providers.steam = { ...steamProfile.state, activeProfileId: steamProfile.profileId, profileLabel: steamProfile.nickname };
  rawDb.providerItems[prey2017.id] = prey2017;
  const db = validateDatabase(rawDb);
  const offer2006 = matchItems(db.providerItems, [{
    title: 'Prey',
    mediaType: 'game',
    developers: ['Human Head Studios'],
    publicationDate: '2006-07-11',
  }], db)[0];
  assert.equal(offer2006.owned, false, 'Different developer must degrade homonym to Possible');
  assert.equal(offer2006.possibleMatches.length, 1);
});

test('Phase 2D: GOG keeps a safe gog.com detailUrl, rejects unsafe URLs, and does not map the unverified releaseDate', () => {
  const { gogItemsFromProducts } = globalThis.GalacticGog;
  const items = gogItemsFromProducts({
    products: [
      { id: 1207658691, title: 'The Witcher 3', isGame: true, worksOn: { Windows: true }, releaseDate: 1431993600, url: '/game/the_witcher_3_wild_hunt' },
      { id: 1207658692, title: 'Date Object Game', isGame: true, worksOn: { Windows: true }, releaseDate: { date: '2020-12-10 00:00:00.000000' }, url: 'https://evil.example/phish' },
      { id: 1207658693, title: 'Bare Game', isGame: true, worksOn: { Windows: true } },
    ],
  });
  assert.equal(items[0].metadata.publicationDate, undefined);
  assert.equal(items[0].metadata.detailUrl, 'https://www.gog.com/game/the_witcher_3_wild_hunt');
  assert.equal(items[1].metadata.publicationDate, undefined);
  assert.equal(items[1].metadata.detailUrl, undefined, 'Non-GOG host must be dropped');
  assert.equal(items[2].metadata.publicationDate, undefined);
  assert.equal(items[2].metadata.detailUrl, undefined);

  const normalized = normalizeProviderItem({ provider: 'gog', ...items[0] });
  assert.equal(normalized.metadata.publicationDate, undefined);
  assert.equal(normalized.metadata.detailUrl, 'https://www.gog.com/game/the_witcher_3_wild_hunt');
});

test('Phase 2D: Epic retains epicNamespace from existing GraphQL query and validates cleanly', () => {
  const { epicItemsFromLibraryPage } = globalThis.GalacticEpic;
  const result = epicItemsFromLibraryPage({
    data: {
      Library: {
        libraryItems: {
          records: [
            { catalogItemId: 'cat-1', namespace: 'fn-namespace-01', sandboxType: 'PUBLICGAME', product: { supportedTypes: ['GAME'] }, catalogItem: { id: 'cat-1', title: 'Control', releaseInfo: [{ platform: 'Windows' }] } },
          ],
        },
      },
    },
  });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].metadata.epicNamespace, 'fn-namespace-01');
  const validated = validateMetadata('epic', result.items[0].metadata);
  assert.equal(validated.epicNamespace, 'fn-namespace-01');
});

test('Phase 2D: Kindle extracts acquiredTime (epoch ms) without breaking existing acquiredDate fields', () => {
  const { kindleItemFromOwnershipItem } = globalThis.GalacticKindle;
  const epochMs = Date.parse('2024-06-15T12:00:00.000Z');
  const item = kindleItemFromOwnershipItem({ asin: 'B000000001', title: 'Dune', originType: 'Purchase', acquiredTime: epochMs });
  assert.equal(item.acquiredAt, '2024-06-15T12:00:00.000Z');
});

test('Phase 2D: Legacy console continuity allows subsequent single-account scans without historical fingerprint and unbound profile recovery, while keeping strict mid-scan protection', async () => {
  const fpA = 'a'.repeat(64);
  const fpB = 'b'.repeat(64);
  const makeNintendoItem = id => ({
    provider: 'nintendo', providerItemId: id, title: 'Zelda ' + id, mediaType: 'game', ownership: 'owned',
    metadata: { cardId: id, applicationId: '0100000000000001', accessBasis: 'account-owned-virtual-game-card', productKind: 'game', isHidden: false, isLending: false, isPartialLending: false, hasApplication: true, hasAddOnContents: false, hasReleasedApplication: true, hasReleasedAddOnContents: false, hasReleasedUpgrade: false },
  });
  const snap = items => completeProviderSnapshot('nintendo', items, [completedScope('non-hidden-virtual-cards', items.length, items.length, 'reported-count')]);

  // 1. Initial verified Nintendo scan sets sourceAccountFingerprint
  const mem = createMemoryStorage();
  const writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  const item1 = makeNintendoItem('card-1');
  const item2 = makeNintendoItem('card-2');
  const scan1 = await writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpA);
  let db = await writer.commitProviderScan('nintendo', [item1], { syncMode: 'full' }, snap([item1]), scan1.scanToken, 1, false, fpA);
  const profileId = db.providers.nintendo.activeProfileId;
  const bindingA = db.providerProfiles[profileId].accountBinding;
  assert.equal(db.providerProfiles[profileId].sourceAccountFingerprint, undefined, 'Raw fingerprint is never stored (Phase 2F keyed binding)');
  assert.equal(bindingA.status, 'verified'); assert.equal(bindingA.strength, 'legacy-console');

  // 2. Subsequent single-account scan WITHOUT fingerprint succeeds under Presumption of Account Continuity and preserves existing binding
  const scanCont = await writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, null);
  db = await writer.commitProviderScan('nintendo', [item1, item2], { syncMode: 'full' }, snap([item1, item2]), scanCont.scanToken, 1, false, null);
  assert.equal(Object.keys(db.providerItems).length, 2);
  assert.deepEqual(db.providerProfiles[profileId].accountBinding, bindingA, 'Existing binding must be preserved when omitted on continuity scan');

  // 3. Strict mid-scan account-change safeguard STILL aborts if account changes between begin and commit
  const scanMid = await writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpA);
  await assert.rejects(
    writer.commitProviderScan('nintendo', [item1], { syncMode: 'full' }, snap([item1]), scanMid.scanToken, 1, false, fpB),
    /account changed/iu
  );

  // 4. Affirmative different account at begin returns user-resolvable mismatch; confirmAccountReplace allows intentional reassociation
  await assert.rejects(
    writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpB),
    err => err.code === 'account-mismatch' && err.userResolvable === true && err.resolutionOptions.includes('confirm-replace')
  );
  const scanReplace = await writer.beginProviderScan('nintendo', 'Main', 'full', false, 1, null, false, fpB, true);
  db = await writer.commitProviderScan('nintendo', [item1], { syncMode: 'full' }, snap([item1]), scanReplace.scanToken, 1, false, fpB);
  assert.notEqual(db.providerProfiles[profileId].accountBinding.hmac, bindingA.hmac, 'Intentional confirmAccountReplace must reassociate the binding');

  // 5. Legacy/restored single-account profile with items but NO sourceAccountFingerprint can now sync and bind cleanly (previously blocked!)
  const restoredMem = createMemoryStorage();
  const baseDb = createEmptyDatabase();
  const unboundProfile = newProviderProfile('nintendo', 'Restored');
  const existingItem = normalizeProviderItem({ ...item1, profileId: unboundProfile.profileId }, '2026-12-20T00:00:00.000Z', { profileKeySpace: unboundProfile.keySpace });
  baseDb.providerProfiles[unboundProfile.profileId] = unboundProfile;
  baseDb.providers.nintendo = { ...unboundProfile.state, activeProfileId: unboundProfile.profileId, profileLabel: unboundProfile.nickname };
  baseDb.providerItems[existingItem.id] = existingItem;
  restoredMem.data[DATABASE_STORAGE_KEY] = validateDatabase(baseDb);
  const restoredWriter = createStorageWriter(restoredMem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  const scanRestored = await restoredWriter.beginProviderScan('nintendo', 'Restored', 'full', false, 1, null, false, fpA);
  const dbRestored = await restoredWriter.commitProviderScan('nintendo', [item1, item2], { syncMode: 'full' }, snap([item1, item2]), scanRestored.scanToken, 1, false, fpA);
  assert.equal(dbRestored.providerProfiles[unboundProfile.profileId].accountBinding.status, 'verified');
  assert.equal(dbRestored.providerProfiles[unboundProfile.profileId].sourceAccountFingerprint, undefined);
  assert.equal(Object.keys(dbRestored.providerItems).length, 2);
});
