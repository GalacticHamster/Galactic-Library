import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { steamTitleStatuses } from '../src/lib/provider-state.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';
import { effectiveOwnershipRecord } from '../src/lib/ownership.js';
import { parseSteamCommunityGamesHtml, fetchSteamCommunityFallback, isSteamCommunityAuxiliaryTitle } from '../src/lib/steam-community.js';
import { withWorker, snapshotFixture } from './storage.js';
import { providerContext } from './provider-snapshots.js';

const copy = value => JSON.parse(JSON.stringify(value));
const steamSender = { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'https://store.steampowered.com/account/', tab: { id: 81 } };
const gogSender = { id: 'abcdefghijklmnopabcdefghijklmnop', url: 'https://www.gog.com/account', tab: { id: 82 } };

function steamHarness(routes, { validate = async req => ({ ok: true, statuses: steamTitleStatuses(req.titles) }) } = {}) {
  const requests = [];
  const context = vm.createContext({
    chrome: { runtime: { sendMessage: async req => validate(req) } },
    setTimeout: cb => cb(),
    fetch: async (url, init) => {
      const target = String(url);
      requests.push({ url: target, init });
      const res = await routes(target, init, requests.length);
      if (res?.networkError) throw new Error('Network error');
      return {
        ok: res?.ok ?? true,
        status: res?.status ?? 200,
        headers: { get: () => null },
        json: async () => res?.body,
        text: async () => res?.text ?? ''
      };
    }
  });
  for (const file of ['provider-snapshot', 'steam-store']) {
    vm.runInContext(readFileSync(new URL(`../src/providers/${file}.js`, import.meta.url), 'utf8'), context);
  }
  return { S: context.GalacticSteamStore, requests };
}

function parseSteamInput(url) {
  const u = new URL(url);
  return JSON.parse(u.searchParams.get('input_json'));
}

function jsonResp(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => body };
}

test('Steam Milestone D: admits software, video, soundtracks, and parent-linked expansions while excluding unparented hardware and tools', () => withWorker(async w => {
  const ownedApps = [10, 20, 30, 40, 50, 60, 70, 80];
  const storeById = {
    10: { appid: 10, type: 0, name: 'Core Game', basic_info: { developers: [{ name: 'Dev Studio' }], publishers: [{ name: 'Pub Co' }] } },
    20: { appid: 20, type: 4, name: 'Core DLC', related_items: { parent_appid: 10 } },
    30: { appid: 30, type: 6, name: 'RPG Maker Synthetic', basic_info: { developers: [{ name: 'Tool Inc' }] } },
    40: { appid: 40, type: 7, name: 'Indie Documentary Film', basic_info: { developers: [{ name: 'Director Name' }] } },
    50: { appid: 50, type: 11, name: 'Core Game Original Soundtrack', related_items: { parent_appid: 10 } },
    60: { appid: 60, type: 14, name: 'Core Game Enhanced Edition', related_items: { parent_appid: 10 } },
    70: { appid: 70, type: 14, name: 'Steam Deck' }, // hardware, no parent_appid -> unsupported
    80: { appid: 80, type: 10, name: 'Dedicated Server Tool' } // tool -> unsupported
  };
  const h = steamHarness(url => {
    if (url.startsWith('/dynamicstore/userdata/')) return { body: { rgOwnedApps: ownedApps, rgOwnedPackages: [], rgMasterSubApps: [], rgAutoGrantApps: [] } };
    if (url.includes('IStoreBrowseService/GetItems')) {
      const input = parseSteamInput(url);
      return { body: { response: { store_items: input.ids.map(x => storeById[x.appid]).filter(Boolean) } } };
    }
    throw new Error('Unexpected URL: ' + url);
  }, { validate: req => w.dispatch(req, steamSender) });

  const result = await h.S.fetchOwnedSteamGames(() => {}, null, { diagnostics: true });
  assert.equal(result.items.length, 6);
  assert.equal(result.unsupportedAppCount, 2);
  assert.equal(result.unresolvedApps.length, 0);
  assert.equal(result.diagnostics.outcomes.games, 1);
  assert.equal(result.diagnostics.outcomes.dlc, 3); // DLC + soundtrack + parent-linked expansion
  assert.equal(result.diagnostics.outcomes.software, 1);
  assert.equal(result.diagnostics.outcomes.movies, 1);
  assert.equal(result.diagnostics.outcomes.unsupported, 2);
  assert.equal(result.items.find(i => i.providerItemId === '30').mediaType, 'software');
  assert.equal(result.items.find(i => i.providerItemId === '30').metadata.steamAppType, 'software');
  assert.equal(result.items.find(i => i.providerItemId === '40').mediaType, 'movie');
  assert.equal(result.items.find(i => i.providerItemId === '40').metadata.steamAppType, 'movie');
  assert.equal(result.items.find(i => i.providerItemId === '50').mediaType, 'game-addon');
  assert.equal(result.items.find(i => i.providerItemId === '50').metadata.steamAppType, 'music');
  assert.equal(result.items.find(i => i.providerItemId === '50').metadata.parentProviderItemId, '10');
  assert.equal(result.items.find(i => i.providerItemId === '60').mediaType, 'game-addon');
  assert.equal(result.items.find(i => i.providerItemId === '60').metadata.steamAppType, 'expansion');
  assert.equal(result.items.find(i => i.providerItemId === '60').metadata.parentProviderItemId, '10');

  const start = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'full' }, steamSender);
  assert(start.ok, start.error);
  const done = await w.dispatch({
    type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'full', scanToken: start.scanToken,
    items: copy(result.items), snapshot: copy(result.snapshot), syncState: { applications: copy(result.applications) },
    scanDiagnostics: { failedRequestCount: 0, incomplete: false }
  }, steamSender);
  assert(done.ok, done.error);
  assert.equal(done.gameCount, 1);
  assert.equal(done.addOnCount, 3);
  assert.equal(done.linkedAddOnCount, 3);
  assert.equal(done.softwareCount, 1);
  assert.equal(done.movieCount, 1);

  const db = await w.pageA.getDatabase();
  const backup = parseBackup(createBackup(db));
  assert.deepEqual(backup, db);
}));

test('Steam Milestone D: recovers package-only base games, enriches unambiguous license dates, preserves earlier dates, and skips unchanged packages on Quick Update', () => withWorker(async w => {
  const pkgData = {
    469: { id: 469, item_type: 1, name: 'The Orange Box', included_appids: [220, 340, 380, 420, 999001] },
    500: { id: 500, item_type: 1, name: 'Ambiguous Bundle', included_appids: [220] },
    501: { id: 501, item_type: 1, name: 'Ambiguous Bundle', included_appids: [340] },
    502: { id: 502, item_type: 1, success: 15, visible: false } // retired package
  };
  const appData = {
    220: { appid: 220, type: 0, name: 'Half-Life 2' },
    340: { appid: 340, type: 0, name: 'Half-Life 2: Lost Coast' },
    380: { appid: 380, type: 0, name: 'Half-Life 2: Episode One' },
    420: { appid: 420, type: 0, name: 'Half-Life 2: Episode Two' },
    999001: { item_type: 0, id: 999001, appid: 0, success: 15, visible: false } // retired package-only app should NOT pollute issues
  };
  const licensesHtml = `
    <table class="account_table">
      <tr><td class="license_date_col">Dec 21, 2025</td><td><div class="free_license_remove_link"><a href="#">Remove</a></div>The Orange Box</td><td class="license_acquisition_col">Retail</td></tr>
      <tr><td class="license_date_col">Nov 15, 2025</td><td>Ambiguous Bundle</td><td class="license_acquisition_col">Steam Store</td></tr>
    </table>
  `;
  const h = steamHarness(url => {
    if (url.startsWith('/dynamicstore/userdata/')) return { body: { rgOwnedApps: [220], rgOwnedPackages: [0, 469, 500, 501, 502], rgMasterSubApps: [], rgAutoGrantApps: [] } };
    if (url.startsWith('/account/licenses/')) return { text: licensesHtml };
    if (url.includes('IStoreBrowseService/GetItems')) {
      const input = parseSteamInput(url);
      if (input.ids[0]?.packageid) return { body: { response: { store_items: input.ids.map(x => pkgData[x.packageid]).filter(Boolean) } } };
      return { body: { response: { store_items: input.ids.map(x => appData[x.appid]).filter(Boolean) } } };
    }
    throw new Error('Unexpected URL: ' + url);
  }, { validate: req => w.dispatch(req, steamSender) });

  const full = copy(await h.S.fetchOwnedSteamGames(() => {}, null, { diagnostics: true, includeLicenses: true }));
  assert.equal(full.items.length, 4);
  assert.equal(full.packageDiscoveredAppCount, 3);
  assert.equal(full.applications.issues.length, 0, 'Retired package-only app must not pollute issues');
  assert.deepEqual(full.applications.packageIds, ['469', '500', '501', '502']);
  assert.deepEqual(full.applications.packageAppIds, ['340', '380', '420']);
  for (const id of ['340', '380', '420']) {
    const item = full.items.find(i => i.providerItemId === id);
    assert(item, 'Missing package-discovered game ' + id);
    assert.equal(item.metadata.ownershipBasis, 'owned-package-index');
    assert.deepEqual(item.metadata.steamPackageIds, id === '340' ? ['469', '501'] : ['469']);
    assert.equal(item.acquiredAt, '2025-12-21T00:00:00.000Z');
    assert.equal(item.metadata.licenseAcquisitionMethod, 'retail');
  }
  const hl2 = full.items.find(i => i.providerItemId === '220');
  assert.equal(hl2.acquiredAt, '2025-12-21T00:00:00.000Z');

  // Commit Full Rescan
  const s1 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'full' }, steamSender);
  assert((await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'full', scanToken: s1.scanToken, items: copy(full.items), snapshot: copy(full.snapshot), syncState: { applications: copy(full.applications) } }, steamSender)).ok);

  // Unchanged Quick Update: 0 package requests, 0 title requests, 0 license requests, 0 catalog writes!
  const s2 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, steamSender);
  assert(s2.ok);
  assert.deepEqual(s2.syncState.knownPackageIds, ['469', '500', '501', '502']);
  assert.deepEqual(s2.syncState.knownPackageAppIds, ['340', '380', '420']);
  const reqCountBefore = h.requests.length;
  const writesBefore = w.memory.commits.length;
  const quick = copy(await h.S.fetchOwnedSteamGames(() => {}, s2.syncState.knownProviderItemIds, {
    diagnostics: true,
    knownPackageIds: s2.syncState.knownPackageIds,
    knownPackageAppIds: s2.syncState.knownPackageAppIds,
    includeLicenses: true
  }));
  assert.equal(h.requests.length - reqCountBefore, 1, 'Unchanged Quick Update must only call /dynamicstore/userdata/');
  assert.equal(quick.packageRequests, 0);
  assert.equal(quick.licenseRequests, 0);
  assert.equal(quick.items.length, 0);
  assert.deepEqual(quick.applications.packageAppIds, ['340', '380', '420']);
  const qCommit = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'incremental', scanToken: s2.scanToken, items: copy(quick.items), syncState: { applications: copy(quick.applications) } }, steamSender);
  assert(qCommit.ok, qCommit.error);
  assert.equal(w.memory.commits.length, writesBefore, 'Unchanged Steam Quick Update must use zero-write status receipt');
}, { storageEvents: true, concurrentQueries: true }));

test('Steam Milestone D: existing pre-Milestone-D library upgrades on first Quick Update, preserves earlier dates & manual corrections, and retries failed packages', () => withWorker(async w => {
  // Seed pre-Milestone-D Steam state: game 10 saved with earlier acquiredAt + software 30 previously recorded as unsupported issue + no packageIds yet
  const seed = [{ providerItemId: '10', title: 'Core Game', mediaType: 'game', ownership: 'owned', acquiredAt: '2020-01-05T00:00:00.000Z', metadata: { source: 'steam-store-browse-items', ownershipBasis: 'owned-app-index' } }];
  const legacyApps = { version: 1, source: 'dynamicstore-owned-apps', complete: true, appIds: ['10', '30'], issues: [{ appId: '30', kind: 'unsupported', reportedType: 6, title: 'Legacy Software' }] };
  await w.pageA.replaceProviderItems('steam', seed, { profileLabel: 'Main', fullSyncAt: '2026-01-01T00:00:00.000Z', syncState: { applications: legacyApps } }, { version: 1, provider: 'steam', complete: true, itemCount: 1, scopes: [{ id: 'library', readCount: 2, expectedCount: 2, end: 'index-complete', pagesRead: 1, complete: true, limitReached: false }] });
  let db = await w.pageA.getDatabase();
  const coreRecord = Object.values(db.providerItems).find(i => i.providerItemId === '10');
  await w.pageA.saveOwnershipReview(coreRecord.recordRef, { ownership: 'unknown', note: 'Manual review kept', evidenceDate: '2026-01-02' });

  // First Quick Update after upgrade: package 900 fails transiently (503 twice); software 30 resolves cleanly
  let pkgFails = true;
  const h = steamHarness(url => {
    if (url.startsWith('/dynamicstore/userdata/')) return { body: { rgOwnedApps: [10, 30], rgOwnedPackages: [900], rgMasterSubApps: [], rgAutoGrantApps: [] } };
    if (url.startsWith('/account/licenses/')) return { ok: false, status: 500 }; // non-fatal license outage
    if (url.includes('IStoreBrowseService/GetItems')) {
      const input = parseSteamInput(url);
      if (input.ids[0]?.packageid) {
        if (pkgFails) return { ok: false, status: 503 };
        return { body: { response: { store_items: [{ id: 900, item_type: 1, name: 'Classic Pack', included_appids: [10, 99] }] } } };
      }
      const map = { 30: { appid: 30, type: 6, name: 'Legacy Software' }, 99: { appid: 99, type: 0, name: 'Package-Only Classic' } };
      return { body: { response: { store_items: input.ids.map(x => map[x.appid]).filter(Boolean) } } };
    }
    throw new Error('Unexpected URL: ' + url);
  }, { validate: req => w.dispatch(req, steamSender) });

  const s1 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, steamSender);
  assert.deepEqual(s1.syncState.knownPackageIds, []);
  const r1 = await h.S.fetchOwnedSteamGames(() => {}, s1.syncState.knownProviderItemIds, { knownPackageIds: s1.syncState.knownPackageIds, knownPackageAppIds: s1.syncState.knownPackageAppIds, includeLicenses: true });
  assert.equal(r1.items.length, 1);
  assert.equal(r1.items[0].providerItemId, '30');
  assert.equal(r1.items[0].mediaType, 'software');
  assert(r1.failedRequestCount > 0, 'Failed package lookup must be counted');
  assert.equal(r1.applications.packageIds, undefined, 'Failed package must not be checkpointed');
  assert((await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'incremental', scanToken: s1.scanToken, items: copy(r1.items), syncState: { applications: copy(r1.applications) }, scanDiagnostics: { failedRequestCount: r1.failedRequestCount, incomplete: true } }, steamSender)).ok);

  // Second Quick Update: package 900 now succeeds and recovers app 99; core game 10 keeps its earlier acquiredAt and manual correction!
  pkgFails = false;
  const s2 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, steamSender);
  const r2 = copy(await h.S.fetchOwnedSteamGames(() => {}, s2.syncState.knownProviderItemIds, { knownPackageIds: s2.syncState.knownPackageIds, knownPackageAppIds: s2.syncState.knownPackageAppIds, includeLicenses: true }));
  assert.equal(r2.items.length, 1);
  assert.equal(r2.items[0].providerItemId, '99');
  assert.deepEqual(r2.applications.packageIds, ['900']);
  assert.deepEqual(r2.applications.packageAppIds, ['99']);
  assert((await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'incremental', scanToken: s2.scanToken, items: copy(r2.items), syncState: { applications: copy(r2.applications) }, scanDiagnostics: { failedRequestCount: 0, incomplete: false } }, steamSender)).ok);

  db = await w.pageA.getDatabase();
  assert.equal(Object.values(db.providerItems).filter(i => i.provider === 'steam').length, 3);
  assert.equal(db.providerItems[coreRecord.id].recordRef, coreRecord.recordRef);
  assert.equal(db.providerItems[coreRecord.id].acquiredAt, '2020-01-05T00:00:00.000Z');
  assert.equal(effectiveOwnershipRecord(db.providerItems[coreRecord.id], db).ownership, 'unknown');
}));

test('GOG Milestone D: cross-checks /user/data/games, recovers owned DLCs and unlisted games without duplicating packs, and uses zero API calls on unchanged Quick Update', () => withWorker(async w => {
  const requests = [];
  const filteredVisible = { products: [{ id: 100, title: 'Outer Worlds', slug: 'outer_worlds', url: '/game/outer_worlds', worksOn: { Windows: true } }], totalPages: 1, totalProducts: 1, hasHiddenProducts: true };
  const filteredHidden = { products: [{ id: 101, title: 'Hidden Classic', slug: 'hidden_classic', url: '/game/hidden_classic', worksOn: { Windows: true, Linux: true } }], totalPages: 1, totalProducts: 1, hasHiddenProducts: false };
  // Owned index has: 100 (visible), 101 (hidden), 200 (DLC), 201 (unlisted game), 300 (public Prime pack), 301 (secret pack omitted from api.gog.com/products)
  let ownedIds = [100, 101, 200, 201, 300, 301];
  const publicProducts = {
    200: { id: 200, title: 'Outer Worlds: Peril on Gorgon', slug: 'peril_on_gorgon', game_type: 'dlc', content_system_compatibility: { windows: true }, links: { product_card: 'https://www.gog.com/game/peril_on_gorgon' } },
    201: { id: 201, title: 'Unlisted Bonus Game', slug: 'unlisted_bonus', game_type: 'game', content_system_compatibility: { windows: true, osx: true }, links: { product_card: 'https://www.gog.com/game/unlisted_bonus' } },
    300: { id: 300, title: 'Outer Worlds - Amazon Prime', slug: 'outer_worlds_prime', game_type: 'pack' },
    202: { id: 202, title: 'Outer Worlds: Murder on Eridanos', slug: 'murder_on_eridanos', game_type: 'dlc', content_system_compatibility: { windows: true }, links: { product_card: 'https://www.gog.com/game/murder_on_eridanos' } }
  };
  const v2ById = {
    200: { _embedded: { product: { title: 'The Outer Worlds: Peril on Gorgon' }, developers: [{ name: 'Obsidian Entertainment' }], publisher: { name: 'Private Division' } }, _links: { requiresGames: [{ href: 'https://api.gog.com/v2/games/100?locale=en-US' }], store: { href: 'https://www.gog.com/en/game/peril_on_gorgon' } } },
    202: { _embedded: { product: { title: 'The Outer Worlds: Murder on Eridanos' }, developers: [{ name: 'Obsidian Entertainment' }], publisher: { name: 'Private Division' } }, _links: { requiresGames: [{ href: 'https://api.gog.com/v2/games/100?locale=en-US' }] } }
  };

  const ctx = providerContext('gog', async (url, init) => {
    const target = String(url);
    requests.push({ url: target, credentials: init?.credentials });
    if (target.startsWith('/account/getFilteredProducts')) {
      const u = new URL(target, 'https://www.gog.com');
      return jsonResp(u.searchParams.get('hiddenFlag') === '1' ? filteredHidden : filteredVisible);
    }
    if (target === '/user/data/games') return jsonResp({ owned: ownedIds });
    if (target.startsWith('https://api.gog.com/products?ids=')) {
      assert.equal(init?.credentials, 'omit', 'Public GOG catalog requests must omit credentials');
      const ids = new URL(target).searchParams.get('ids').split(',');
      return jsonResp(ids.map(id => publicProducts[id]).filter(Boolean));
    }
    if (target.startsWith('https://api.gog.com/v2/games/')) {
      assert.equal(init?.credentials, 'omit', 'Public GOG v2 requests must omit credentials');
      const id = target.split('/').pop();
      return v2ById[id] ? jsonResp(v2ById[id]) : jsonResp({}, 404);
    }
    throw new Error('Unexpected GOG URL: ' + target);
  });

  // Full Rescan
  const full = copy(await ctx.GalacticGog.fetchGogGames(() => {}, null, false, { includeOwnedIndex: true }));
  assert.equal(full.incomplete, false);
  assert.equal(full.items.length, 4, 'Must import 2 filtered games + 1 DLC + 1 unlisted game, excluding 2 packs');
  const dlc = full.items.find(i => i.providerItemId === '200');
  assert.equal(dlc.mediaType, 'game-addon');
  assert.equal(dlc.title, 'The Outer Worlds: Peril on Gorgon');
  assert.equal(dlc.metadata.parentProviderItemId, '100');
  assert.deepEqual(dlc.metadata.developers, ['Obsidian Entertainment']);
  assert.equal(dlc.metadata.publisher, 'Private Division');
  assert.equal(dlc.metadata.gogDiscoverySource, 'owned-index');
  const hidden = full.items.find(i => i.providerItemId === '101');
  assert.equal(hidden.metadata.isHidden, true);
  assert.equal(hidden.metadata.slug, 'hidden_classic');
  assert.deepEqual(full.syncState.knownPackIds, ['300']);
  assert.deepEqual(full.syncState.unlistedOwnedIds, ['301']);
  assert.equal(full.snapshot.complete, true);
  assert(full.snapshot.scopes.some(s => s.id === 'owned-index' && s.readCount === 6 && s.expectedCount === 6));

  const s1 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'gog', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'full' }, gogSender);
  const c1 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'gog', mode: 'full', scanToken: s1.scanToken, items: full.items, snapshot: full.snapshot, syncState: full.syncState, scanDiagnostics: { incomplete: false } }, gogSender);
  assert(c1.ok, c1.error);
  assert.equal(c1.gameCount, 3);
  assert.equal(c1.addOnCount, 1);
  assert.equal(c1.linkedAddOnCount, 1);

  // Backup/restore round-trip preserves DLCs, hidden flags, knownPackIds, and unlistedOwnedIds
  let db = await w.pageA.getDatabase();
  const restored = parseBackup(createBackup(db));
  assert.deepEqual(restored, db);
  assert.deepEqual(restored.providers.gog.syncState.knownPackIds, ['300']);
  assert.deepEqual(restored.providers.gog.syncState.unlistedOwnedIds, ['301']);

  // Unchanged Quick Update: only 3 requests (visible page 1 + hidden page 1 + /user/data/games), ZERO api.gog.com requests, ZERO catalog writes!
  const reqBefore = requests.length;
  const s2 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'gog', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, gogSender);
  const writesBefore = w.memory.commits.length;
  assert.deepEqual(s2.syncState.knownPackIds, ['300']);
  assert.deepEqual(s2.syncState.unlistedOwnedIds, ['301']);
  const quickUnchanged = copy(await ctx.GalacticGog.fetchGogGames(() => {}, s2.syncState.knownProviderItemIds, s2.syncState.listingIncomplete, {
    includeOwnedIndex: true,
    knownPackIds: s2.syncState.knownPackIds,
    unlistedOwnedIds: s2.syncState.unlistedOwnedIds,
    unresolvedOwnedIds: s2.syncState.unresolvedOwnedIds
  }));
  const quickReqs = requests.slice(reqBefore);
  assert.equal(quickReqs.filter(r => r.url.includes('api.gog.com')).length, 0, 'Unchanged Quick Update must make 0 api.gog.com requests');
  assert.equal(quickUnchanged.items.length, 0);
  const c2 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'gog', mode: 'incremental', scanToken: s2.scanToken, items: quickUnchanged.items, syncState: quickUnchanged.syncState, scanDiagnostics: { incomplete: false } }, gogSender);
  assert(c2.ok, c2.error);
  assert.equal(w.memory.commits.length, writesBefore, 'Unchanged GOG Quick Update must use zero-write status receipt');

  // Newly acquired DLC 202 detected automatically on Quick Update with minimal lookup (no duplicates)
  ownedIds = [100, 101, 200, 201, 202, 300, 301];
  const reqBeforeNew = requests.length;
  const s3 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'gog', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, gogSender);
  const quickNew = copy(await ctx.GalacticGog.fetchGogGames(() => {}, s3.syncState.knownProviderItemIds, s3.syncState.listingIncomplete, {
    includeOwnedIndex: true,
    knownPackIds: s3.syncState.knownPackIds,
    unlistedOwnedIds: s3.syncState.unlistedOwnedIds,
    unresolvedOwnedIds: s3.syncState.unresolvedOwnedIds
  }));
  const newApiReqs = requests.slice(reqBeforeNew).filter(r => r.url.includes('api.gog.com'));
  assert.equal(newApiReqs.length, 2, 'Only 1 products batch + 1 v2 call for the single new DLC');
  assert.equal(quickNew.items.length, 1);
  assert.equal(quickNew.items[0].providerItemId, '202');
  const c3 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'gog', mode: 'incremental', scanToken: s3.scanToken, items: quickNew.items, syncState: quickNew.syncState, scanDiagnostics: { incomplete: false } }, gogSender);
  assert(c3.ok, c3.error);
  assert.equal(c3.gameCount, 3);
  assert.equal(c3.addOnCount, 2);
  assert.equal(c3.linkedAddOnCount, 2);

  // Full Rescan re-evaluates previously unlisted IDs: if 301 later exposes public game metadata, Full Rescan imports it and removes it from unlistedOwnedIds.
  publicProducts[301] = { id: 301, title: 'Restored Classic Game', slug: 'restored_classic', game_type: 'game', content_system_compatibility: { windows: true } };
  const s4 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'gog', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'full' }, gogSender);
  const fullRevisit = copy(await ctx.GalacticGog.fetchGogGames(() => {}, null, false, { includeOwnedIndex: true }));
  assert(fullRevisit.items.some(i => i.providerItemId === '301' && i.mediaType === 'game'));
  assert.equal(fullRevisit.syncState.unlistedOwnedIds, undefined);
  assert.deepEqual(fullRevisit.syncState.knownPackIds, ['300']);
  const c4 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'gog', mode: 'full', scanToken: s4.scanToken, items: fullRevisit.items, snapshot: fullRevisit.snapshot, syncState: fullRevisit.syncState, scanDiagnostics: { incomplete: false } }, gogSender);
  assert(c4.ok, c4.error);
  assert.equal(c4.gameCount, 4);
  assert.equal((await w.pageA.getDatabase()).providers.gog.syncState.unlistedOwnedIds, undefined);
}, { storageEvents: true, concurrentQueries: true }));

test('GOG Milestone D: partial api.gog.com failure preserves games, checkpoints unresolvedOwnedIds, retries cleanly, and isolates profiles & manual corrections', () => withWorker(async w => {
  // Seed pre-Milestone-D GOG library with a manual correction
  const seed = [{ providerItemId: '100', title: 'Base Game', mediaType: 'game', ownership: 'owned', metadata: { source: 'gog-account-library' } }];
  await w.pageA.replaceProviderItems('gog', seed, { profileLabel: 'Main', fullSyncAt: '2026-01-01T00:00:00.000Z' }, snapshotFixture('gog', seed));
  let db = await w.pageA.getDatabase();
  const baseRec = Object.values(db.providerItems).find(i => i.providerItemId === '100');
  await w.pageA.saveOwnershipReview(baseRec.recordRef, { ownership: 'returned', note: 'Keep GOG correction', evidenceDate: '2026-01-02' });

  let failV2 = true;
  const ctx = providerContext('gog', async url => {
    const target = String(url);
    if (target.startsWith('/account/getFilteredProducts')) return jsonResp({ products: [{ id: 100, title: 'Base Game' }], totalPages: 1, totalProducts: 1, hasHiddenProducts: false });
    if (target === '/user/data/games') return jsonResp({ owned: [100, 200] });
    if (target.startsWith('https://api.gog.com/products?ids=')) return jsonResp([{ id: 200, title: 'Expansion Pack', slug: 'expansion_pack', game_type: 'dlc', content_system_compatibility: { windows: true } }]);
    if (target.startsWith('https://api.gog.com/v2/games/200')) {
      if (failV2) return jsonResp({}, 503);
      return jsonResp({ _embedded: { product: { title: 'Base Game: Expansion Pack' }, developers: [{ name: 'Dev' }], publisher: { name: 'Pub' } }, _links: { requiresGames: [{ href: 'https://api.gog.com/v2/games/100' }] } });
    }
    throw new Error('Unexpected URL: ' + target);
  });

  // First Quick Update after upgrade: v2 fails transiently -> DLC 200 is still saved with products-API title, AND marked in unresolvedOwnedIds + listingIncomplete
  const s1 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'gog', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, gogSender);
  const r1 = copy(await ctx.GalacticGog.fetchGogGames(() => {}, s1.syncState.knownProviderItemIds, s1.syncState.listingIncomplete, {
    includeOwnedIndex: true, knownPackIds: s1.syncState.knownPackIds, unresolvedOwnedIds: s1.syncState.unresolvedOwnedIds
  }));
  assert.equal(r1.incomplete, true);
  assert.deepEqual(r1.syncState.unresolvedOwnedIds, ['200']);
  assert(r1.items.some(i => i.providerItemId === '200' && i.mediaType === 'game-addon'));
  const c1 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'gog', mode: 'incremental', scanToken: s1.scanToken, items: r1.items, snapshot: r1.snapshot, syncState: r1.syncState, scanDiagnostics: { incomplete: true } }, gogSender);
  assert(c1.ok, c1.error);
  db = await w.pageA.getDatabase();
  assert.deepEqual(db.providers.gog.syncState.unresolvedOwnedIds, ['200']);
  assert.equal(db.providers.gog.syncState.listingIncomplete, true);

  // Second Quick Update: v2 succeeds -> retries 200, attaches parentProviderItemId + developers + publisher, clears unresolvedOwnedIds!
  failV2 = false;
  const s2 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'gog', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, gogSender);
  assert.deepEqual(s2.syncState.unresolvedOwnedIds, ['200']);
  const r2 = copy(await ctx.GalacticGog.fetchGogGames(() => {}, s2.syncState.knownProviderItemIds, s2.syncState.listingIncomplete, {
    includeOwnedIndex: true, knownPackIds: s2.syncState.knownPackIds, unresolvedOwnedIds: s2.syncState.unresolvedOwnedIds
  }));
  assert.equal(r2.incomplete, false);
  assert.equal(r2.syncState.unresolvedOwnedIds, undefined);
  const c2 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'gog', mode: 'incremental', scanToken: s2.scanToken, items: r2.items, syncState: r2.syncState, scanDiagnostics: { incomplete: false } }, gogSender);
  assert(c2.ok, c2.error);
  assert.equal(c2.linkedAddOnCount, 1);

  db = await w.pageA.getDatabase();
  assert.equal(db.providers.gog.syncState?.unresolvedOwnedIds, undefined);
  assert.equal(db.providers.gog.syncState?.listingIncomplete, undefined);
  const dlcRec = Object.values(db.providerItems).find(i => i.providerItemId === '200');
  assert.equal(dlcRec.metadata.parentProviderItemId, '100');
  assert.deepEqual(dlcRec.metadata.developers, ['Dev']);
  assert.equal(effectiveOwnershipRecord(db.providerItems[baseRec.id], db).ownership, 'returned', 'Manual correction preserved');

  // Auth failure on /user/data/games remains fatal
  const authCtx = providerContext('gog', async url => {
    if (String(url).startsWith('/account/getFilteredProducts')) return jsonResp({ products: [{ id: 100, title: 'Base Game' }], totalPages: 1, totalProducts: 1, hasHiddenProducts: false });
    return jsonResp({}, 401);
  });
  await assert.rejects(authCtx.GalacticGog.fetchGogGames(() => {}, null, false, { includeOwnedIndex: true }), /Sign in/);
}));

test('Steam & GOG Milestone D: profile isolation, permanent vs temporary Steam access, and backup/restore preserve distinct account state', () => withWorker(async w => {
  // Steam: Main profile owns app 10 (permanent), 20 (subscription), 30 (auto-grant), package 469 -> app 40 (owned-package-index)
  const steamMain = steamHarness(url => {
    if (url.startsWith('/dynamicstore/userdata/')) return { body: { rgOwnedApps: [10, 20, 30], rgOwnedPackages: [469], rgMasterSubApps: [20], rgAutoGrantApps: [30] } };
    const input = parseSteamInput(url);
    if (input.ids[0]?.packageid) return { body: { response: { store_items: [{ id: 469, item_type: 1, name: 'Main Pack', included_appids: [40] }] } } };
    const map = { 10: { appid: 10, type: 0, name: 'Perm Game' }, 20: { appid: 20, type: 0, name: 'Sub Game' }, 30: { appid: 30, type: 0, name: 'Auto Game' }, 40: { appid: 40, type: 0, name: 'Pkg Game' } };
    return { body: { response: { store_items: input.ids.map(x => map[x.appid]).filter(Boolean) } } };
  }, { validate: req => w.dispatch(req, steamSender) });
  const rMain = copy(await steamMain.S.fetchOwnedSteamGames(() => {}, null));
  const sMain = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'full' }, steamSender);
  assert((await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'full', scanToken: sMain.scanToken, items: rMain.items, snapshot: rMain.snapshot, syncState: { applications: rMain.applications } }, steamSender)).ok);

  // Steam Alt profile owns different app 99 and package 888 -> isolated cleanly
  const steamAlt = steamHarness(url => {
    if (url.startsWith('/dynamicstore/userdata/')) return { body: { rgOwnedApps: [99], rgOwnedPackages: [888], rgMasterSubApps: [], rgAutoGrantApps: [] } };
    const input = parseSteamInput(url);
    if (input.ids[0]?.packageid) return { body: { response: { store_items: [{ id: 888, item_type: 1, name: 'Alt Pack', included_appids: [99] }] } } };
    return { body: { response: { store_items: [{ appid: 99, type: 6, name: 'Alt Software' }] } } };
  }, { validate: req => w.dispatch(req, steamSender) });
  const rAlt = copy(await steamAlt.S.fetchOwnedSteamGames(() => {}, null));
  const sAlt = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Alt', switchProfile: true, mode: 'full' }, steamSender);
  assert((await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'full', scanToken: sAlt.scanToken, items: rAlt.items, snapshot: rAlt.snapshot, syncState: { applications: rAlt.applications } }, steamSender)).ok);

  // GOG: Main and Alt profiles have distinct DLCs and knownPackIds
  const makeGog = (baseId, dlcId, packId) => providerContext('gog', async url => {
    const t = String(url);
    if (t.startsWith('/account/getFilteredProducts')) return jsonResp({ products: [{ id: baseId, title: 'Game ' + baseId }], totalPages: 1, totalProducts: 1, hasHiddenProducts: false });
    if (t === '/user/data/games') return jsonResp({ owned: [baseId, dlcId, packId] });
    if (t.startsWith('https://api.gog.com/products?ids=')) return jsonResp([{ id: dlcId, title: 'DLC ' + dlcId, game_type: 'dlc' }, { id: packId, title: 'Pack ' + packId, game_type: 'pack' }]);
    if (t.startsWith('https://api.gog.com/v2/games/')) return jsonResp({ _embedded: { product: { title: 'DLC ' + dlcId } }, _links: { requiresGames: [{ href: 'https://api.gog.com/v2/games/' + baseId }] } });
    throw new Error('Unexpected URL: ' + t);
  });
  for (const [label, sw, baseId, dlcId, packId] of [['Main', false, 100, 200, 300], ['Alt', true, 400, 500, 600]]) {
    const res = copy(await makeGog(baseId, dlcId, packId).GalacticGog.fetchGogGames(() => {}, null, false, { includeOwnedIndex: true }));
    const s = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'gog', beginScan: true, confirmed: true, profileLabel: label, switchProfile: sw, mode: 'full' }, gogSender);
    assert((await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'gog', mode: 'full', scanToken: s.scanToken, items: res.items, snapshot: res.snapshot, syncState: res.syncState }, gogSender)).ok);
  }

  const db = await w.pageA.getDatabase();
  const steamItems = Object.values(db.providerItems).filter(i => i.provider === 'steam');
  assert.equal(steamItems.length, 5);
  assert.equal(steamItems.find(i => i.providerItemId === '10').ownership, 'owned');
  assert.equal(steamItems.find(i => i.providerItemId === '20').ownership, 'subscription');
  assert.equal(steamItems.find(i => i.providerItemId === '30').ownership, 'unknown');
  assert.equal(steamItems.find(i => i.providerItemId === '40').metadata.ownershipBasis, 'owned-package-index');
  const gogProfiles = Object.values(db.providerProfiles).filter(p => p.provider === 'gog');
  assert.equal(gogProfiles.length, 2);
  assert.deepEqual(gogProfiles.find(p => p.nickname === 'Main').state.syncState.knownPackIds, ['300']);
  assert.deepEqual(gogProfiles.find(p => p.nickname === 'Alt').state.syncState.knownPackIds, ['600']);
  assert.deepEqual(parseBackup(createBackup(db)), db);
}));

function buildSteamCommunityHtml({ steamId = '76561198000000001', loggedIn = true, ownProfile = true, loaderSteamId = steamId, games = [] } = {}) {
  const payload = {
    UserConfig: { logged_in: loggedIn, steamid: steamId },
    loaderData: [{ bOwnProfile: ownProfile, steamid: loaderSteamId }],
    renderContext: {
      queryData: JSON.stringify({
        queries: [{ state: { data: games } }]
      })
    }
  };
  return `<!doctype html><html><head></head><body><script id="valve-ssr-data" type="application/json">${JSON.stringify(payload)}</script></body></html>`;
}

test('Steam Community SSR parser enforces SteamID64 continuity, recovers delisted games, and excludes auxiliary/shared entries', async () => {
  const steamId = '76561198000000001';
  const delisted = [
    { appid: 4540, name: 'Titan Quest' },
    { appid: 44320, name: 'DiRT 3' },
    { appid: 91310, name: 'Dead Island' },
    { appid: 321040, name: 'DiRT 3 Complete Edition' },
    { appid: 368420, name: 'Mirage: Arcane Warfare' },
    { appid: 410700, name: 'System Shock: Classic' },
    { appid: 567090, name: '8-Bit Bayonetta' },
    { appid: 834450, name: 'Rex Rumpus' }
  ];
  const auxiliary = [
    { appid: 367540, name: 'Starbound - Unstable' },
    { appid: 596350, name: 'Paladins - Public Test' },
    { appid: 858460, name: 'SMITE - Public Test' }
  ];
  const shared = [{ appid: 999001, name: 'Borrowed Game', family_shared: true }];
  const unrequested = [{ appid: 999002, name: 'Unrequested Game' }];
  const html = buildSteamCommunityHtml({ steamId, games: [...delisted, ...auxiliary, ...shared, ...unrequested] });
  const mockFetch = payloadHtml => async () => ({ ok: true, status: 200, url: 'https://steamcommunity.com/my/games/?tab=all', text: async () => payloadHtml });

  const parsed = parseSteamCommunityGamesHtml(html);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.loggedIn, true);
  assert.equal(parsed.ownProfile, true);
  assert.equal(parsed.steamId, steamId);
  assert.equal(parsed.games.some(g => g.appId === '999001'), false, 'family_shared entries must be excluded');

  const requestedIds = [...delisted, ...auxiliary, ...shared, { appid: 999003 }].map(g => String(g.appid));
  const ok = await fetchSteamCommunityFallback({ expectedSteamId: steamId, appIds: requestedIds, fetchImpl: mockFetch(html) });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.matched.length, 8);
  assert.deepEqual(ok.matched.map(m => m.appId), delisted.map(g => String(g.appid)).sort((a, b) => Number(a) - Number(b)));
  assert.deepEqual(ok.auxiliary.map(a => a.appId), ['367540', '596350', '858460']);
  assert.equal(ok.matched.some(m => m.appId === '999001' || m.appId === '999002'), false);

  // Auxiliary title classification
  assert.equal(isSteamCommunityAuxiliaryTitle('Starbound - Unstable'), true);
  assert.equal(isSteamCommunityAuxiliaryTitle('Paladins - Public Test'), true);
  assert.equal(isSteamCommunityAuxiliaryTitle('SMITE - Public Test'), true);
  assert.equal(isSteamCommunityAuxiliaryTitle('PUBG: Test Server'), true);
  assert.equal(isSteamCommunityAuxiliaryTitle('System Shock: Classic'), false);
  assert.equal(isSteamCommunityAuxiliaryTitle('8-Bit Bayonetta'), false);

  // Signed-out Community fails closed
  const signedOut = await fetchSteamCommunityFallback({ expectedSteamId: steamId, appIds: requestedIds, fetchImpl: mockFetch(buildSteamCommunityHtml({ steamId, loggedIn: false, games: delisted })) });
  assert.equal(signedOut.status, 'signed-out');
  assert.deepEqual(signedOut.matched, []);

  // Account mismatch (different UserConfig.steamid or non-own profile) fails closed
  const wrongAccount = await fetchSteamCommunityFallback({ expectedSteamId: steamId, appIds: requestedIds, fetchImpl: mockFetch(buildSteamCommunityHtml({ steamId: '76561198000000999', games: delisted })) });
  assert.equal(wrongAccount.status, 'account-mismatch');
  assert.deepEqual(wrongAccount.matched, []);

  const notOwn = await fetchSteamCommunityFallback({ expectedSteamId: steamId, appIds: requestedIds, fetchImpl: mockFetch(buildSteamCommunityHtml({ steamId, ownProfile: false, games: delisted })) });
  assert.equal(notOwn.status, 'account-mismatch');
  assert.deepEqual(notOwn.matched, []);
});

test('Steam Milestone D optional Community fallback: permission denied/granted/revoked, mismatch, Quick Update caching, and backup/restore', () => withWorker(async w => {
  const storeSteamId = '76561198000000001';
  let communityGranted = false;
  let communityFetchCount = 0;
  let revokeDuringFetch = false;
  let communityHtml = buildSteamCommunityHtml({
    steamId: storeSteamId,
    games: [
      { appid: 4540, name: 'Titan Quest' },
      { appid: 44320, name: 'DiRT 3' },
      { appid: 91310, name: 'Dead Island' },
      { appid: 321040, name: 'DiRT 3 Complete Edition' },
      { appid: 368420, name: 'Mirage: Arcane Warfare' },
      { appid: 410700, name: 'System Shock: Classic' },
      { appid: 567090, name: '8-Bit Bayonetta' },
      { appid: 834450, name: 'Rex Rumpus' },
      { appid: 367540, name: 'Starbound - Unstable' },
      { appid: 596350, name: 'Paladins - Public Test' },
      { appid: 858460, name: 'SMITE - Public Test' }
    ]
  });

  globalThis.chrome.permissions = {
    contains: async ({ origins = [] }) => origins.every(o => o === 'https://steamcommunity.com/*' && communityGranted)
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === 'https://steamcommunity.com/my/games/?tab=all') {
      assert.equal(init?.credentials, 'include');
      communityFetchCount++;
      if (revokeDuringFetch) communityGranted = false;
      return { ok: true, status: 200, url: 'https://steamcommunity.com/my/games/?tab=all', text: async () => communityHtml };
    }
    return origFetch(url, init);
  };

  try {
    // Reject non-Steam sender on FETCH_STEAM_COMMUNITY_FALLBACK
    const badSender = await w.dispatch({ type: 'FETCH_STEAM_COMMUNITY_FALLBACK', expectedSteamId: storeSteamId, appIds: ['4540'] }, gogSender);
    assert.equal(badSender.ok, false);

    // Seed pre-Milestone-D Steam library with manual correction on existing game 100
    const seed = [{ providerItemId: '100', title: 'Existing Game', mediaType: 'game', ownership: 'owned', metadata: { source: 'steam-store-browse-items' } }];
    await w.pageA.replaceProviderItems('steam', seed, { profileLabel: 'Main', fullSyncAt: '2026-01-01T00:00:00.000Z' }, snapshotFixture('steam', seed));
    let db = await w.pageA.getDatabase();
    const existingRec = Object.values(db.providerItems).find(i => i.providerItemId === '100');
    await w.pageA.saveOwnershipReview(existingRec.recordRef, { ownership: 'returned', note: 'Keep Steam correction', evidenceDate: '2026-01-02' });

    const ownedApps = [100, 4540, 44320, 91310, 321040, 368420, 410700, 567090, 834450, 367540, 596350, 858460, 777001];
    const makeSteam = ({ resolvedTestClient = false } = {}) => steamHarness(url => {
      if (url.startsWith('/dynamicstore/userdata/')) return { body: { rgOwnedApps: ownedApps, rgOwnedPackages: [], rgMasterSubApps: [], rgAutoGrantApps: [] } };
      const input = parseSteamInput(url);
      return {
        body: {
          response: {
            store_items: input.ids.map(({ appid }) => appid === 100
              ? { appid: 100, type: 0, name: 'Existing Game' }
              : appid === 367540 && resolvedTestClient
                ? { appid, type: 0, name: 'New authoritative catalog title' }
                : { item_type: 0, id: appid, success: 15 })
          }
        }
      };
    }, { validate: req => w.dispatch(req, steamSender) });

    // 1. Permission NOT granted: Quick Update succeeds cleanly, 0 Community fetches, communityCheckedAppIds stays unset
    const s1 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, steamSender);
    const r1 = copy(await makeSteam().S.fetchOwnedSteamGames(() => {}, s1.syncState.knownProviderItemIds, {
      includeCommunityFallback: true,
      knownCommunityCheckedAppIds: s1.syncState.knownCommunityCheckedAppIds,
      storeSteamId
    }));
    assert.equal(r1.communityFallbackStatus, 'permission-not-granted');
    assert.equal(r1.communityFallbackRequests, 0);
    assert.equal(communityFetchCount, 0);
    assert.equal(r1.unresolvedApps.length, 12);
    assert.equal(r1.applications.communityCheckedAppIds, undefined);
    const c1 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'incremental', scanToken: s1.scanToken, items: r1.items, syncState: { applications: r1.applications } }, steamSender);
    assert(c1.ok, c1.error);
    assert.equal(c1.gameCount, 1);

    // 2. Permission granted, but Community signed into DIFFERENT account -> fail closed, 0 games added, no checkpoint poisoning
    communityGranted = true;
    const savedGoodHtml = communityHtml;
    communityHtml = buildSteamCommunityHtml({ steamId: '76561198000000999', games: [{ appid: 4540, name: 'Titan Quest' }] });
    const sMismatch = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, steamSender);
    const rMismatch = copy(await makeSteam().S.fetchOwnedSteamGames(() => {}, sMismatch.syncState.knownProviderItemIds, {
      includeCommunityFallback: true,
      knownCommunityCheckedAppIds: sMismatch.syncState.knownCommunityCheckedAppIds,
      storeSteamId
    }));
    assert.equal(rMismatch.communityFallbackStatus, 'account-mismatch');
    assert.equal(rMismatch.communityRecoveredCount, 0);
    assert.equal(rMismatch.applications.communityCheckedAppIds, undefined);
    await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'incremental', scanToken: sMismatch.scanToken, items: rMismatch.items, syncState: { applications: rMismatch.applications } }, steamSender);

    // 3. Permission granted & matching SteamID64 -> Quick Update recovers all 8 delisted games, marks 3 test clients unsupported, checkpoints remaining 4 IDs
    communityHtml = savedGoodHtml;
    const fetchesBefore = communityFetchCount;
    const s2 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, steamSender);
    const r2 = copy(await makeSteam().S.fetchOwnedSteamGames(() => {}, s2.syncState.knownProviderItemIds, {
      includeCommunityFallback: true,
      knownCommunityCheckedAppIds: s2.syncState.knownCommunityCheckedAppIds,
      storeSteamId
    }));
    assert.equal(r2.communityFallbackStatus, 'ok');
    assert.equal(r2.communityFallbackRequests, 1);
    assert.equal(communityFetchCount - fetchesBefore, 1);
    assert.equal(r2.communityRecoveredCount, 8);
    assert.equal(r2.communityAuxiliaryCount, 3);
    assert.equal(r2.unresolvedApps.length, 1);
    assert.equal(r2.unresolvedApps[0].appId, '777001');
    assert.deepEqual(r2.applications.communityCheckedAppIds, ['367540', '596350', '777001', '858460']);
    assert(r2.items.every(i => i.metadata.steamMetadataSource === 'steam-community-games'));
    const c2 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'incremental', scanToken: s2.scanToken, items: r2.items, syncState: { applications: r2.applications } }, steamSender);
    assert(c2.ok, c2.error);
    assert.equal(c2.gameCount, 9, 'Existing 1 game + 8 recovered delisted games = 9 (no duplicates)');

    // Manual correction & backup/restore round-trip preserved
    db = await w.pageA.getDatabase();
    assert.equal(effectiveOwnershipRecord(db.providerItems[existingRec.id], db).ownership, 'returned');
    assert.deepEqual(db.providers.steam.syncState.applications.communityCheckedAppIds, ['367540', '596350', '777001', '858460']);
    assert.deepEqual(parseBackup(createBackup(db)), db);

    // 4. Repeated unchanged Quick Update: ZERO Steam Community fetches!
    const fetchesBeforeRepeat = communityFetchCount;
    const s3 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, steamSender);
    assert.deepEqual(s3.syncState.knownCommunityCheckedAppIds, ['367540', '596350', '777001', '858460']);
    const r3 = copy(await makeSteam().S.fetchOwnedSteamGames(() => {}, s3.syncState.knownProviderItemIds, {
      includeCommunityFallback: true,
      knownCommunityCheckedAppIds: s3.syncState.knownCommunityCheckedAppIds,
      knownCommunityAuxiliary: s3.syncState.knownCommunityAuxiliary,
      storeSteamId
    }));
    assert.equal(r3.communityFallbackStatus, 'cached');
    assert.equal(r3.communityFallbackRequests, 0);
    assert.equal(communityFetchCount, fetchesBeforeRepeat, 'Unchanged Quick Update must issue 0 Steam Community requests');
    assert.equal(r3.unsupportedAppCount, 3, 'Cached Community classifications stay separate from unidentified applications');
    assert.deepEqual(r3.unresolvedApps.map(issue => issue.appId), ['777001']);
    const c3 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'incremental', scanToken: s3.scanToken, items: r3.items, syncState: { applications: r3.applications } }, steamSender);
    assert(c3.ok, c3.error);
    const quickState = (await w.pageA.getDatabase()).providers.steam.syncState.applications;
    assert.equal(quickState.issues.filter(issue => issue.kind === 'unsupported').length, 3);

    // 5. Revoke permission: Full Rescan succeeds cleanly and retains all previously imported Steam games
    communityGranted = false;
    const s4 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'full' }, steamSender);
    const r4 = copy(await makeSteam().S.fetchOwnedSteamGames(() => {}, null, {
      includeCommunityFallback: true,
      knownCommunityCheckedAppIds: s4.syncState.knownCommunityCheckedAppIds,
      knownCommunityAuxiliary: s4.syncState.knownCommunityAuxiliary,
      storeSteamId
    }));
    assert.equal(r4.communityFallbackStatus, 'permission-not-granted');
    assert.equal(r4.unsupportedAppCount, 3);
    assert.equal(communityFetchCount, fetchesBeforeRepeat);
    const c4 = await w.dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'steam', mode: 'full', scanToken: s4.scanToken, items: r4.items, snapshot: r4.snapshot, syncState: { applications: r4.applications } }, steamSender);
    assert(c4.ok, c4.error);
    assert.equal(effectiveOwnershipRecord((await w.pageA.getDatabase()).providerItems[existingRec.id], await w.pageA.getDatabase()).ownership, 'returned');
    const s5 = await w.dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'steam', beginScan: true, confirmed: true, profileLabel: 'Main', mode: 'incremental' }, steamSender);
    const r5 = copy(await makeSteam({ resolvedTestClient: true }).S.fetchOwnedSteamGames(() => {}, s5.syncState.knownProviderItemIds, {
      includeCommunityFallback: true,
      knownCommunityCheckedAppIds: s5.syncState.knownCommunityCheckedAppIds,
      knownCommunityAuxiliary: s5.syncState.knownCommunityAuxiliary,
      storeSteamId
    }));
    assert.equal(r5.unsupportedAppCount, 2);
    assert.equal(r5.items.find(item => item.providerItemId === '367540')?.title, 'New authoritative catalog title');
    assert(!r5.applications.communityCheckedAppIds.includes('367540'));

    communityGranted = true;
    revokeDuringFetch = true;
    const revoked = await w.dispatch({ type: 'FETCH_STEAM_COMMUNITY_FALLBACK', expectedSteamId: storeSteamId, appIds: ['4540'] }, steamSender);
    assert.equal(communityFetchCount, fetchesBeforeRepeat + 1);
    assert.equal(revoked.status, 'permission-not-granted');
    assert.deepEqual(revoked.matched, []);
    assert.deepEqual(revoked.auxiliary, []);
  } finally {
    globalThis.fetch = origFetch;
  }
}, { storageEvents: true, concurrentQueries: true }));
