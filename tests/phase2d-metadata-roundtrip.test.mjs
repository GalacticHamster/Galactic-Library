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
import { withWorker, snapshotFixture } from './storage.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';
import { matchItems } from '../src/lib/matcher.js';
import { handleExternalApiRequest } from '../src/lib/external-api.js';

// Provider parser output, shaped like the payloads each parser reads.
const steamItems = () => globalThis.GalacticSteamStore.libraryItemsFromStoreItems({ response: { store_items: [
  { appid: 1681430, type: 0, name: 'Synthetic Robot Game', basic_info: { developers: [{ name: 'Synthetic Developer', creator_clan_account_id: 1 }], publishers: [{ name: 'Synthetic Publisher' }] } },
  { appid: 1681431, type: 0, name: 'Synthetic Bare Game' }
] } }, new Set(['1681430', '1681431']));
const gogItems = () => globalThis.GalacticGog.gogItemsFromProducts({ products: [
  { id: 1207658691, title: 'Synthetic GOG Game', isGame: true, worksOn: { Windows: true }, releaseDate: 1431993600, url: '/game/synthetic_gog_game' }
] });
const epicItems = () => globalThis.GalacticEpic.epicItemsFromLibraryPage({ data: { Library: { libraryItems: { records: [
  { catalogItemId: 'cat-1', namespace: 'synthetic-namespace', sandboxType: 'PUBLICGAME', product: { supportedTypes: ['GAME'] }, catalogItem: { id: 'cat-1', title: 'Synthetic Epic Game', releaseInfo: [{ platform: 'Windows' }] } }
] } } } }).items;
const kindleItems = () => [globalThis.GalacticKindle.kindleItemFromOwnershipItem({ asin: 'B000000001', title: 'Synthetic Kindle Book', originType: 'Purchase', acquiredTime: Date.parse('2024-06-15T12:00:00.000Z') })];

const find = (db, provider, title) => Object.values(db.providerItems).find(item => item.provider === provider && item.title === title);

test('Phase 2D metadata survives normalization, validation, persistence and backup/restore', () => withWorker(async w => {
  for (const [provider, items] of [['steam', steamItems()], ['gog', gogItems()], ['epic', epicItems()], ['kindle', kindleItems()]]) {
    await w.pageA.replaceProviderItems(provider, items, { profileLabel: 'Synthetic' }, snapshotFixture(provider, items));
  }
  const check = db => {
    const steam = find(db, 'steam', 'Synthetic Robot Game');
    assert.deepEqual(steam.metadata.developers, ['Synthetic Developer']);
    assert.equal(steam.metadata.publisher, 'Synthetic Publisher');
    assert.equal(steam.metadata.publicationDate, undefined);
    const bare = find(db, 'steam', 'Synthetic Bare Game');
    assert.equal(bare.metadata.developers, undefined, 'Missing Steam developers stay absent');
    const gog = find(db, 'gog', 'Synthetic GOG Game');
    assert.equal(gog.metadata.detailUrl, 'https://www.gog.com/game/synthetic_gog_game');
    assert.equal(gog.metadata.publicationDate, undefined, 'Unverified GOG releaseDate is not saved as a publication date');
    assert.equal(find(db, 'epic', 'Synthetic Epic Game').metadata.epicNamespace, 'synthetic-namespace');
    assert.equal(find(db, 'kindle', 'Synthetic Kindle Book').acquiredAt, '2024-06-15T12:00:00.000Z');
  };
  const saved = await w.pageA.getDatabase();
  check(saved);
  const backup = JSON.parse(JSON.stringify(createBackup(saved)));
  await w.pageA.clearDatabase?.();
  await w.pageA.restoreDatabase(parseBackup(backup));
  check(await w.pageA.getDatabase());
}));

test('Phase 2D metadata is neutral on the production MATCH_ITEMS v1 path and missing metadata never blocks Owned', () => withWorker(async w => {
  const items = steamItems();
  await w.pageA.replaceProviderItems('steam', items, { profileLabel: 'Synthetic' }, snapshotFixture('steam', items));
  const db = await w.pageA.getDatabase();
  // v1 storefront request: title only, plus fields outside the v1 contract.
  const v1 = handleExternalApiRequest(db, { type: 'MATCH_ITEMS', apiVersion: 1, items: [
    { requestId: 'a', title: 'Synthetic Robot Game', mediaType: 'game', developers: ['Another Developer'] },
    { requestId: 'b', title: 'Synthetic Bare Game', mediaType: 'game' }
  ] });
  assert.equal(v1.ok, true);
  assert.deepEqual(v1.results.map(r => r.owned), [true, true], 'v1 cannot carry developers, so saved developers do not change badges');
  // Direct matcher call (the Phase 2E path): a conflicting developer degrades to Possible;
  // a request without developers, or a record without them, stays Owned.
  const [conflict, neutralOffer, neutralRecord] = matchItems(db.providerItems, [
    { title: 'Synthetic Robot Game', mediaType: 'game', developers: ['Another Developer'] },
    { title: 'Synthetic Robot Game', mediaType: 'game' },
    { title: 'Synthetic Bare Game', mediaType: 'game', developers: ['Another Developer'] }
  ], db);
  assert.equal(conflict.owned, false);
  assert.equal(conflict.possibleMatches.length, 1);
  assert.equal(neutralOffer.owned, true);
  assert.equal(neutralRecord.owned, true);
}));
