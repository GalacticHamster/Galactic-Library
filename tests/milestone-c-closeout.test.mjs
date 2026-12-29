import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/providers/storybundle.js';
import '../src/providers/neon-ichiban.js';
import '../src/providers/izneo.js';
import { withWorker } from './storage.js';
import {
  IZNEO_LIBRARY_BY_LOCALE,
  PROVIDER_NAV_TTL_MS,
  STORYBUNDLE_LOGIN_URL,
  createProviderNavigationHandler,
  izneoPostLoginDestination,
  izneoTargetForUrl,
  resolveStoryBundleDestination
} from '../src/background/provider-navigation.js';
import { openProviderPage } from '../src/ui/provider-launch.js';

function createNavigationBrowser({ grantedOrigins = ['https://storybundle.com/*', 'https://www.izneo.com/*'], scriptResult = [] } = {}) {
  const granted = new Set(grantedOrigins);
  const sessionValues = {};
  const created = [];
  const updates = [];
  const executeCalls = [];
  const updatedListeners = [];
  const removedListeners = [];
  let nextTabId = 40;

  const browser = {
    runtime: {
      id: 'gl-ext',
      getURL: (path) => `chrome-extension://gl-ext/${path}`
    },
    permissions: {
      contains: async ({ origins = [] }) => origins.every(o => granted.has(o))
    },
    scripting: {
      executeScript: async (options) => {
        executeCalls.push(options);
        const result = typeof scriptResult === 'function' ? await scriptResult(options) : scriptResult;
        return [{ result }];
      }
    },
    tabs: {
      create: async (options) => {
        const tab = { id: nextTabId++, url: options.url };
        created.push(tab);
        return tab;
      },
      update: async (tabId, options) => {
        updates.push({ tabId, ...options });
        return { id: tabId, url: options.url };
      },
      onUpdated: { addListener: (fn) => updatedListeners.push(fn) },
      onRemoved: { addListener: (fn) => removedListeners.push(fn) }
    },
    storage: {
      session: {
        get: async (key) => ({ [key]: sessionValues[key] }),
        set: async (patch) => { Object.assign(sessionValues, patch); },
        remove: async (key) => { delete sessionValues[key]; }
      }
    }
  };

  async function fireUpdated(tabId, changeInfo, tab = {}) {
    for (const fn of updatedListeners) fn(tabId, changeInfo, tab);
    for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));
  }
  async function fireRemoved(tabId) {
    for (const fn of removedListeners) fn(tabId);
    for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve));
  }

  return { browser, granted, sessionValues, created, updates, executeCalls, fireUpdated, fireRemoved };
}

test('openProviderPage routes StoryBundle and Izneo through bounded navigation while Neon Ichiban opens directly', async () => {
  const messages = [];
  const tabs = [];
  const browser = {
    runtime: {
      sendMessage: async (req) => { messages.push(req); return { ok: true }; }
    },
    tabs: {
      create: async (opts) => { tabs.push(opts); return { id: 1 }; }
    }
  };

  await openProviderPage('https://storybundle.com/login', browser);
  await openProviderPage('https://www.izneo.com/fr/bibliotheque', browser);
  await openProviderPage('https://www.izneo.com/en/library', browser);
  await openProviderPage('https://neonichiban.com/mycollection', browser);

  assert.deepEqual(messages, [
    { type: 'OPEN_PROVIDER_NAVIGATION', provider: 'storybundle', url: 'https://storybundle.com/login' },
    { type: 'OPEN_PROVIDER_NAVIGATION', provider: 'izneo', url: 'https://www.izneo.com/fr/bibliotheque' },
    { type: 'OPEN_PROVIDER_NAVIGATION', provider: 'izneo', url: 'https://www.izneo.com/en/library' }
  ]);
  assert.deepEqual(tabs, [{ url: 'https://neonichiban.com/mycollection' }]);
});

test('StoryBundle navigation resolves generic /users/<id> link for already-signed-in and post-login sessions without storing user IDs', async () => {
  assert.equal(resolveStoryBundleDestination([
    { href: 'https://storybundle.com/users/99999/edit', text: 'Manage My Account' },
    { href: 'https://evil.example/users/99999', text: 'Manage Book Bundles' },
    { href: 'https://storybundle.com/users/99999?token=leak', text: 'Manage Book Bundles' },
    { href: 'https://storybundle.com/users/99999', text: 'Manage Book Bundles' }
  ]), 'https://storybundle.com/users/99999');

  let now = 10_000;
  const mock = createNavigationBrowser({
    scriptResult: [
      { href: 'https://storybundle.com/users/54321/edit', text: 'Manage My Account' },
      { href: 'https://storybundle.com/users/54321', text: 'Manage Book Bundles' }
    ]
  });
  const handle = createProviderNavigationHandler(mock.browser, () => now);
  const ownSender = { id: 'gl-ext', url: 'chrome-extension://gl-ext/options.html' };
  const siteSender = { id: 'gl-ext', url: 'https://storybundle.com/login' };
  const ask = (req, sender) => new Promise(resolve => handle(req, sender, resolve));

  // Website senders cannot register navigation intents.
  assert.equal((await ask({ type: 'OPEN_PROVIDER_NAVIGATION', provider: 'storybundle' }, siteSender)).ok, false);

  // Already-signed-in flow: /login redirects to /fantasy -> one-shot redirect to /users/54321.
  const open1 = await ask({ type: 'OPEN_PROVIDER_NAVIGATION', provider: 'storybundle', url: STORYBUNDLE_LOGIN_URL }, ownSender);
  assert.equal(open1.ok, true);
  const tab1 = open1.tabId;
  assert.equal(mock.updates[0].url, STORYBUNDLE_LOGIN_URL);

  await mock.fireUpdated(tab1, { status: 'complete' }, { id: tab1, url: 'https://storybundle.com/fantasy' });
  assert.equal(mock.executeCalls.length, 1);
  assert.equal(mock.updates[1].url, 'https://storybundle.com/users/54321');
  assert.equal(Object.keys(mock.sessionValues).length, 0, 'Intent must be consumed and never persist user ID');

  // Ordinary browsing on another StoryBundle tab must not be touched.
  await mock.fireUpdated(999, { status: 'complete' }, { id: 999, url: 'https://storybundle.com/fantasy' });
  assert.equal(mock.executeCalls.length, 1);

  // Signed-out -> login -> lands on /fantasy -> redirects once; subsequent load does not loop.
  const open2 = await ask({ type: 'OPEN_PROVIDER_NAVIGATION', provider: 'storybundle', url: STORYBUNDLE_LOGIN_URL }, ownSender);
  const tab2 = open2.tabId;
  await mock.fireUpdated(tab2, { status: 'complete' }, { id: tab2, url: 'https://storybundle.com/login' });
  assert.equal(mock.executeCalls.length, 1, 'Must wait on /login without scripting');
  await mock.fireUpdated(tab2, { status: 'complete' }, { id: tab2, url: 'https://storybundle.com/sci-fi' });
  assert.equal(mock.executeCalls.length, 2);
  assert.equal(mock.updates.at(-1).url, 'https://storybundle.com/users/54321');
  await mock.fireUpdated(tab2, { status: 'complete' }, { id: tab2, url: 'https://storybundle.com/sci-fi' });
  assert.equal(mock.executeCalls.length, 2, 'Consumed one-shot intent must never fire twice');

  // Revoked optional permission blocks navigation continuation cleanly.
  mock.granted.delete('https://storybundle.com/*');
  const open3 = await ask({ type: 'OPEN_PROVIDER_NAVIGATION', provider: 'storybundle', url: STORYBUNDLE_LOGIN_URL }, ownSender);
  await mock.fireUpdated(open3.tabId, { status: 'complete' }, { id: open3.tabId, url: 'https://storybundle.com/fantasy' });
  assert.equal(mock.executeCalls.length, 2, 'Revoked permission must prevent executeScript');
  assert.equal(Object.keys(mock.sessionValues).length, 0);
});

test('Izneo post-login navigation handles already-authenticated, Nuxt SPA login, localized paths, TTL expiry, and zero loops', async () => {
  assert.equal(izneoTargetForUrl('https://www.izneo.com/fr/bibliotheque?page=1'), 'https://www.izneo.com/fr/bibliotheque');
  assert.equal(izneoTargetForUrl('https://www.izneo.com/de/library'), 'https://www.izneo.com/de/library');
  assert.equal(izneoTargetForUrl('https://www.izneo.com/fr/login'), null);
  assert.equal(izneoPostLoginDestination('https://www.izneo.com/fr'), 'https://www.izneo.com/fr/bibliotheque');
  assert.equal(izneoPostLoginDestination('https://www.izneo.com/en'), 'https://www.izneo.com/en/library');
  assert.equal(izneoPostLoginDestination('https://www.izneo.com/de/abo'), `https://www.izneo.com${IZNEO_LIBRARY_BY_LOCALE.de}`);

  let now = 50_000;
  const mock = createNavigationBrowser();
  const handle = createProviderNavigationHandler(mock.browser, () => now);
  const ownSender = { id: 'gl-ext', url: 'chrome-extension://gl-ext/options.html' };
  const ask = (req) => new Promise(resolve => handle(req, ownSender, resolve));

  // Case 1: Already signed in -> /fr/bibliotheque finishes loading -> intent cleared, zero redirects.
  const openAuth = await ask({ type: 'OPEN_PROVIDER_NAVIGATION', provider: 'izneo', url: 'https://www.izneo.com/fr/bibliotheque' });
  const updatesBefore = mock.updates.length;
  await mock.fireUpdated(openAuth.tabId, { status: 'complete' }, { id: openAuth.tabId, url: 'https://www.izneo.com/fr/bibliotheque' });
  assert.equal(mock.updates.length, updatesBefore);
  assert.equal(Object.keys(mock.sessionValues).length, 0);

  // Case 2: Signed out -> initial loading on /fr/bibliotheque -> 302 to /fr/login -> SPA router.push('/fr') -> one-shot redirect to /fr/bibliotheque.
  const openLogin = await ask({ type: 'OPEN_PROVIDER_NAVIGATION', provider: 'izneo', url: 'https://www.izneo.com/fr/bibliotheque' });
  await mock.fireUpdated(openLogin.tabId, { status: 'loading', url: 'https://www.izneo.com/fr/bibliotheque' }, { id: openLogin.tabId, url: 'https://www.izneo.com/fr/bibliotheque' });
  assert.equal(Object.keys(mock.sessionValues).length, 1, 'Initial loading must not prematurely clear intent before 302 to /login');
  await mock.fireUpdated(openLogin.tabId, { status: 'complete', url: 'https://www.izneo.com/fr/login' }, { id: openLogin.tabId, url: 'https://www.izneo.com/fr/login' });
  assert.equal(mock.sessionValues[`glProviderNav:${openLogin.tabId}`]?.sawLogin, true);
  // Nuxt SPA navigation fires changeInfo.url without status:'complete'.
  await mock.fireUpdated(openLogin.tabId, { url: 'https://www.izneo.com/fr' }, { id: openLogin.tabId, url: 'https://www.izneo.com/fr' });
  assert.equal(mock.updates.at(-1).url, 'https://www.izneo.com/fr/bibliotheque');
  assert.equal(Object.keys(mock.sessionValues).length, 0);

  // Zero-loop guarantee: returning to /fr/login -> /fr does not redirect again.
  const afterOneShot = mock.updates.length;
  await mock.fireUpdated(openLogin.tabId, { url: 'https://www.izneo.com/fr/login' }, { id: openLogin.tabId, url: 'https://www.izneo.com/fr/login' });
  await mock.fireUpdated(openLogin.tabId, { url: 'https://www.izneo.com/fr' }, { id: openLogin.tabId, url: 'https://www.izneo.com/fr' });
  assert.equal(mock.updates.length, afterOneShot);

  // Case 3: TTL expiry clears intent without redirecting.
  const openExpired = await ask({ type: 'OPEN_PROVIDER_NAVIGATION', provider: 'izneo', url: 'https://www.izneo.com/fr/bibliotheque' });
  await mock.fireUpdated(openExpired.tabId, { status: 'complete', url: 'https://www.izneo.com/fr/login' }, { id: openExpired.tabId, url: 'https://www.izneo.com/fr/login' });
  now += PROVIDER_NAV_TTL_MS + 1;
  const beforeExpired = mock.updates.length;
  await mock.fireUpdated(openExpired.tabId, { url: 'https://www.izneo.com/fr' }, { id: openExpired.tabId, url: 'https://www.izneo.com/fr' });
  assert.equal(mock.updates.length, beforeExpired);
  assert.equal(Object.keys(mock.sessionValues).length, 0);

  // Case 4: Tab close clears intent.
  const openClose = await ask({ type: 'OPEN_PROVIDER_NAVIGATION', provider: 'izneo', url: 'https://www.izneo.com/en/library' });
  await mock.fireRemoved(openClose.tabId);
  assert.equal(Object.keys(mock.sessionValues).length, 0);
});

test('Izneo Quick update skips known album detail fetches, handles out-of-order additions, and verifies entitlements for new albums', async () => {
  const Izneo = globalThis.GalacticIzneo;
  const prevLocation = globalThis.location;
  const prevFetch = globalThis.fetch;
  const prevSync = globalThis.GalacticSync;

  const detailCalls = [];
  const pageCalls = [];
  let libraryPages = [
    {
      totalAlbums: 3,
      albums: [
        { id: '300', title: 'New Comic 3', ean: '9781849183314', serieName: 'Series A', volume: '3', url: '/fr/bd/new-300' },
        { id: '200', title: 'Old Comic 2', ean: '9781849180207', serieName: 'Series A', volume: '2', url: '/fr/bd/old-200' },
        { id: '100', title: 'Old Comic 1', ean: '', serieName: 'Series A', volume: '1', url: '/fr/bd/old-100' }
      ]
    }
  ];

  globalThis.location = { origin: 'https://www.izneo.com', pathname: '/fr/bibliotheque' };
  globalThis.GalacticSync = { checkSiteAccess: async () => {} };
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.endsWith('/api/web/user')) {
      return new Response(JSON.stringify({ id: '777' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.endsWith('/api/web/library-v2')) {
      const body = JSON.parse(init.body);
      const pageIdx = Math.floor(body.offset / body.limit);
      pageCalls.push(pageIdx);
      return new Response(JSON.stringify(libraryPages[pageIdx] ?? { totalAlbums: 0, albums: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const albumMatch = /\/api\/web\/album\/(\d+)$/u.exec(u);
    if (albumMatch) {
      detailCalls.push(albumMatch[1]);
      return new Response(JSON.stringify({
        id: albumMatch[1],
        title: `Album ${albumMatch[1]}`,
        userOwnsAlbum: albumMatch[1] !== '400',
        inUserLibrary: true,
        inUserSubscription: albumMatch[1] === '400'
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw Error(`Unexpected fetch: ${u}`);
  };

  try {
    // Repeat Quick update with all 3 IDs known -> 0 detail fetches!
    const noNew = await Izneo.acquire(null, { mode: 'incremental', knownProviderItemIds: ['100', '200', '300'] });
    assert.equal(noNew.items.length, 0);
    assert.equal(noNew.checked, 0);
    assert.equal(noNew.skipped, 3);
    assert.equal(noNew.incomplete, false);
    assert.deepEqual(detailCalls, []);

    // Quick update with 1 new album ('300') -> fetches detail ONLY for '300'!
    const oneNew = await Izneo.acquire(null, { mode: 'incremental', knownProviderItemIds: ['100', '200'] });
    assert.equal(oneNew.items.length, 1);
    assert.equal(oneNew.items[0].providerItemId, '300');
    assert.equal(oneNew.items[0].ownership, 'owned');
    assert.equal(oneNew.skipped, 2);
    assert.equal(oneNew.incomplete, false);
    assert.deepEqual(detailCalls, ['300']);

    // Out-of-order addition on page 2 when totalAlbums > knownSet.size: must NOT stop early after page 1!
    detailCalls.length = 0;
    pageCalls.length = 0;
    const page1Albums = Array.from({ length: 30 }, (_, i) => ({ id: String(1000 + i), title: `Known ${i}` }));
    libraryPages = [
      { totalAlbums: 31, albums: page1Albums },
      { totalAlbums: 31, albums: [{ id: '400', title: 'Subscription Addition' }] }
    ];
    const outOfOrder = await Izneo.acquire(null, {
      mode: 'incremental',
      knownProviderItemIds: page1Albums.map(a => a.id)
    });
    assert.deepEqual(pageCalls, [0, 1], 'Must continue to page 2 when totalAlbums exceeds known count');
    assert.deepEqual(detailCalls, ['400']);
    assert.equal(outOfOrder.items.length, 1);
    assert.equal(outOfOrder.items[0].ownership, 'subscription');
    assert.equal(outOfOrder.incomplete, false);
  } finally {
    globalThis.location = prevLocation;
    globalThis.fetch = prevFetch;
    globalThis.GalacticSync = prevSync;
  }
});

test('StoryBundle, Neon Ichiban, and Izneo Quick update worker lifecycle: first-run forceFull, repeat 0-new incremental, account isolation, and no capability-URL leaks', () => withWorker(async ({ dispatch }) => {
  globalThis.chrome.permissions = { contains: async () => true };

  // 1. StoryBundle: first Quick scan forces Full, saves bundle origin, next Quick returns non-private knownBundleKeys & accepts 0 new items!
  const sbSender = { id: chrome.runtime.id, url: 'https://storybundle.com/users/42', tab: { id: 70 } };
  const sbStart1 = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'storybundle', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'Personal' }, sbSender);
  assert.equal(sbStart1.ok, true, sbStart1.error);
  assert.equal(sbStart1.forceFull, true);
  assert.equal(sbStart1.hasFullBaseline, false);

  const sbCommit1 = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'storybundle',
    mode: 'full',
    scanToken: sbStart1.scanToken,
    items: [{
      provider: 'storybundle',
      providerItemId: '1001',
      title: 'Synthetic StoryBundle Book',
      mediaType: 'book',
      ownership: 'owned',
      acquiredAt: '2026-05-01T00:00:00.000Z',
      metadata: {
        source: 'storybundle-library',
        storyBundleOrigins: [{ title: 'Spring Sci-Fi Bundle', acquiredAt: '2026-05-01T00:00:00.000Z' }]
      }
    }],
    scanDiagnostics: { incomplete: false }
  }, sbSender);
  assert.equal(sbCommit1.ok, true, sbCommit1.error);
  assert.equal(sbCommit1.bookCount, 1);

  const sbStart2 = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'storybundle', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'Personal' }, sbSender);
  assert.equal(sbStart2.ok, true, sbStart2.error);
  assert.equal(sbStart2.forceFull, false);
  assert.equal(sbStart2.hasFullBaseline, true);
  assert.deepEqual(sbStart2.syncState.knownBundleKeys, ['Spring Sci-Fi Bundle\u00002026-05-01T00:00:00.000Z']);
  assert.doesNotMatch(JSON.stringify(sbStart2.syncState), /downloads\//i);

  const sbCommit2 = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'storybundle',
    mode: 'incremental',
    scanToken: sbStart2.scanToken,
    items: [],
    scanDiagnostics: { incomplete: false }
  }, sbSender);
  assert.equal(sbCommit2.ok, true, sbCommit2.error);
  assert.equal(sbCommit2.bookCount, 1, '0-new-item Quick update must preserve existing books');

  // Account isolation: a second StoryBundle account gets forceFull=true and NO knownBundleKeys from Personal!
  const sbOther = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'storybundle', mode: 'incremental', beginScan: true, confirmed: true, switchProfile: true, profileLabel: 'Secondary' }, sbSender);
  assert.equal(sbOther.ok, true, sbOther.error);
  assert.equal(sbOther.forceFull, true);
  assert.deepEqual(sbOther.syncState, {});

  // 2. Neon Ichiban: Full baseline -> Quick update with 0 new items succeeds & preserves holdings.
  const niSender = { id: chrome.runtime.id, url: 'https://neonichiban.com/mycollection', tab: { id: 71 } };
  const niStart1 = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'neon-ichiban', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'Personal' }, niSender);
  assert.equal(niStart1.forceFull, true);
  const niCommit1 = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'neon-ichiban',
    mode: 'full',
    scanToken: niStart1.scanToken,
    items: [{
      provider: 'neon-ichiban',
      providerItemId: '11111111-aaaa-4444-9999-111111111111',
      title: 'Synthetic Comic #1',
      mediaType: 'book',
      ownership: 'owned',
      metadata: { source: 'neon-ichiban-collection' }
    }],
    scanDiagnostics: { incomplete: false }
  }, niSender);
  assert.equal(niCommit1.ok, true, niCommit1.error);
  const niStart2 = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'neon-ichiban', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'Personal' }, niSender);
  assert.equal(niStart2.forceFull, false);
  assert.deepEqual(niStart2.syncState.knownProviderItemIds, ['11111111-aaaa-4444-9999-111111111111']);
  const niCommit2 = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'neon-ichiban',
    mode: 'incremental',
    scanToken: niStart2.scanToken,
    items: [],
    scanDiagnostics: { incomplete: false }
  }, niSender);
  assert.equal(niCommit2.ok, true, niCommit2.error);
  assert.equal(niCommit2.bookCount, 1);

  // 3. Izneo: incomplete Full scan does NOT establish fullSyncAt, so next Quick stays forceFull=true; complete Full scan establishes baseline and allows 0-new Quick update!
  const izSender = { id: chrome.runtime.id, url: 'https://www.izneo.com/fr/bibliotheque', tab: { id: 72 } };
  const izIncStart = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'izneo', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'Personal' }, izSender);
  assert.equal(izIncStart.forceFull, true);
  const izIncCommit = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'izneo',
    mode: 'full',
    scanToken: izIncStart.scanToken,
    items: [{
      provider: 'izneo',
      providerItemId: '22884',
      title: 'Valerian Vol 17',
      mediaType: 'book',
      ownership: 'owned',
      metadata: { source: 'izneo-library', ownershipBasis: 'izneo-owned-album' }
    }],
    scanDiagnostics: { incomplete: true }
  }, izSender);
  assert.equal(izIncCommit.ok, true, izIncCommit.error);

  const izAfterIncomplete = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'izneo', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'Personal' }, izSender);
  assert.equal(izAfterIncomplete.forceFull, true, 'Incomplete full scan must not advance fullSyncAt');

  const izFullCommit = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'izneo',
    mode: 'full',
    scanToken: izAfterIncomplete.scanToken,
    items: [{
      provider: 'izneo',
      providerItemId: '22884',
      title: 'Valerian Vol 17',
      mediaType: 'book',
      ownership: 'owned',
      metadata: { source: 'izneo-library', ownershipBasis: 'izneo-owned-album' }
    }],
    scanDiagnostics: { incomplete: false }
  }, izSender);
  assert.equal(izFullCommit.ok, true, izFullCommit.error);

  const izQuickStart = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'izneo', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'Personal' }, izSender);
  assert.equal(izQuickStart.forceFull, false);
  assert.deepEqual(izQuickStart.syncState.knownProviderItemIds, ['22884']);

  const izQuickCommit = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'izneo',
    mode: 'incremental',
    scanToken: izQuickStart.scanToken,
    items: [],
    scanDiagnostics: { incomplete: false }
  }, izSender);
  assert.equal(izQuickCommit.ok, true, izQuickCommit.error);
  assert.equal(izQuickCommit.bookCount, 1);
}));

test('Neon Ichiban Quick update scans all pages truthfully and filters already-known UUIDs without skipping pages', async () => {
  const Neon = globalThis.GalacticNeonIchiban;
  const prevLocation = globalThis.location;
  const prevFetch = globalThis.fetch;
  const prevSync = globalThis.GalacticSync;

  const bookA = { uuid: '11111111-aaaa-4444-9999-111111111111', full_title: 'Alpha #1', owned_editions_count: 1 };
  const bookB = { uuid: '22222222-bbbb-4444-9999-222222222222', full_title: 'Beta #2', owned_editions_count: 1 };
  const fetchedPages = [];

  globalThis.location = { origin: 'https://neonichiban.com', pathname: '/mycollection' };
  globalThis.GalacticSync = { checkSiteAccess: async () => {} };
  globalThis.fetch = async (url) => {
    const u = new URL(String(url));
    fetchedPages.push(Number(u.searchParams.get('page')));
    return new Response(JSON.stringify({ books: [bookA, bookB], pages_count: 1, total_count: 2 }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    });
  };

  try {
    const quickOneNew = await Neon.acquire(null, { mode: 'incremental', knownProviderItemIds: [bookA.uuid] });
    assert.equal(quickOneNew.items.length, 1);
    assert.equal(quickOneNew.items[0].providerItemId, bookB.uuid);
    assert.equal(quickOneNew.skipped, 1);
    assert.equal(quickOneNew.incomplete, false);
    assert.deepEqual(fetchedPages, [1, 1], 'Must read page 1 plus final stability check');

    const quickZeroNew = await Neon.acquire(null, { mode: 'incremental', knownProviderItemIds: [bookA.uuid, bookB.uuid] });
    assert.equal(quickZeroNew.items.length, 0);
    assert.equal(quickZeroNew.skipped, 2);
    assert.equal(quickZeroNew.incomplete, false);
  } finally {
    globalThis.location = prevLocation;
    globalThis.fetch = prevFetch;
    globalThis.GalacticSync = prevSync;
  }
});

test('StoryBundle Quick update skips unambiguous already-imported bundles and rechecks ambiguous duplicate keys', async () => {
  const SB = globalThis.GalacticStoryBundle;
  const prevLocation = globalThis.location;
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevSync = globalThis.GalacticSync;
  const prevDOMParser = globalThis.DOMParser;

  const makeRow = (title, dateText, href) => ({
    querySelector: (sel) => sel === 'td label' ? { textContent: title } : sel === 'td em' ? { textContent: dateText } : null,
    querySelectorAll: (sel) => sel === 'a[href]' ? [{ getAttribute: () => href }] : []
  });
  const indexDoc = {
    querySelectorAll: (sel) => {
      if (sel === 'a[href]') return [{ textContent: 'Log Out', getAttribute: () => '/logout' }];
      if (sel === 'table tbody tr') {
        return [
          makeRow('Already Saved Bundle', 'Purchased on January 10, 2026', '/downloads/tokenaaaaaaaa'),
          makeRow('New Spring Bundle', 'Purchased on March 15, 2026', '/downloads/tokenbbbbbbbb'),
          makeRow('Duplicate Named Bundle', 'Purchased on February 1, 2026', '/downloads/tokencccccccc'),
          makeRow('Duplicate Named Bundle', 'Purchased on February 1, 2026', '/downloads/tokendddddddd')
        ];
      }
      return [];
    }
  };
  const makeBundleDoc = (bundleTitle, bookId, bookTitle) => ({
    querySelectorAll: (sel) => sel === '.section_container' ? [{
      querySelector: (s) => s === 'h4' ? { textContent: bundleTitle } : null,
      querySelectorAll: (s) => s === 'li' ? [(() => {
        const li = { classList: { contains: () => true } };
        li.querySelector = () => null;
        li.querySelectorAll = () => [{
          closest: () => li,
          getAttribute: () => `/books/${bookId}/download/tokenxxxxxxxx`,
          querySelector: () => ({ textContent: bookTitle })
        }];
        return li;
      })()] : []
    }] : []
  });

  const fetchedPaths = [];
  const docsByPath = {
    '/users/42': indexDoc,
    '/downloads/tokenbbbbbbbb': makeBundleDoc('New Spring Bundle', '501', 'Spring Book'),
    '/downloads/tokencccccccc': makeBundleDoc('Duplicate Named Bundle', '502', 'Dup Book 1'),
    '/downloads/tokendddddddd': makeBundleDoc('Duplicate Named Bundle', '503', 'Dup Book 2')
  };

  globalThis.location = { href: 'https://storybundle.com/users/42', pathname: '/users/42' };
  globalThis.document = indexDoc;
  globalThis.GalacticSync = { checkSiteAccess: async () => {} };
  globalThis.DOMParser = class {
    parseFromString(html) { return docsByPath[html]; }
  };
  globalThis.fetch = async (url) => {
    const pathname = new URL(String(url)).pathname;
    fetchedPaths.push(pathname);
    return new Response(pathname, { status: 200, headers: { 'content-type': 'text/html' } });
  };

  try {
    const result = await SB.acquire(null, {
      mode: 'incremental',
      knownBundleKeys: [
        SB.bundleKey('Already Saved Bundle', '2026-01-10T00:00:00.000Z'),
        SB.bundleKey('Duplicate Named Bundle', '2026-02-01T00:00:00.000Z')
      ]
    });
    assert.equal(result.skipped, 1, 'Only the unambiguous saved bundle should be skipped');
    assert.equal(result.checked, 3, 'New bundle plus both ambiguous duplicate bundles must be checked');
    assert.equal(result.incomplete, false);
    assert.ok(!fetchedPaths.includes('/downloads/tokenaaaaaaaa'), 'Skipped bundle page must not be fetched');
    assert.ok(fetchedPaths.includes('/downloads/tokenbbbbbbbb'));
    assert.ok(fetchedPaths.includes('/downloads/tokencccccccc'));
    assert.ok(fetchedPaths.includes('/downloads/tokendddddddd'));
    assert.equal(fetchedPaths.at(-1), '/users/42', 'Must verify account index stability at end of Quick update');
    assert.deepEqual(result.items.map(i => i.providerItemId).sort(), ['501', '502', '503']);
    assert.ok(result.completedPurchaseKeys.includes(SB.bundleKey('Already Saved Bundle', '2026-01-10T00:00:00.000Z')));
    assert.ok(result.completedPurchaseKeys.includes(SB.bundleKey('New Spring Bundle', '2026-03-15T00:00:00.000Z')));
    assert.equal(result.requests.indexRequests, 1);
    assert.equal(result.requests.purchaseRequests, 3);
  } finally {
    globalThis.location = prevLocation;
    globalThis.document = prevDocument;
    globalThis.fetch = prevFetch;
    globalThis.GalacticSync = prevSync;
    globalThis.DOMParser = prevDOMParser;
  }
});

test('StoryBundle parses single-book Newsletter Bonus pages while keeping untitled multi-book bonus pages honestly unresolved', () => {
  const SB = globalThis.GalacticStoryBundle;
  const makeBonusDoc = (title, h5Text, books) => ({
    querySelectorAll: (sel) => sel === '.section_container' ? [{
      querySelector: (s) => s === 'h4' ? { textContent: title } : s === 'h5' ? { textContent: h5Text } : null,
      querySelectorAll: (s) => s === 'li' ? books.map(b => {
        const li = { classList: { contains: () => false } };
        li.querySelector = (q) => q === '.title input.download_button'
          ? { value: 'DOWNLOAD' }
          : q === 'img[src]'
            ? { getAttribute: () => `https://storybundle.com/system/book_covers/${b.id}/featured/${b.cover}` }
            : null;
        li.querySelectorAll = (q) => q === 'a[href]' ? [{
          closest: () => li,
          getAttribute: () => `/books/${b.id}/download/tokenaaaaaaaa`,
          querySelector: () => ({ textContent: '' })
        }] : [];
        return li;
      }) : []
    }] : []
  });

  // Single-book Newsletter Bonus: resolves cleanly with exact h5 title and /featured/ cover
  const singleDoc = makeBonusDoc(
    'The Galactic Fantasy Bundle Newsletter Bonus',
    "Thanks again for subscribing to our newsletter! Here's a free copy of Home World - Vol. 0 for you to enjoy.",
    [{ id: '4037', cover: 'Home_World_Cover_Final.jpg' }]
  );
  const single = SB.readBundle(singleDoc, { title: 'The Galactic Fantasy Bundle Newsletter Bonus', acquiredAt: '2024-02-29T00:00:00.000Z' });
  assert.equal(single.unresolved, 0);
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].providerItemId, '4037');
  assert.equal(single.items[0].title, 'Home World - Vol. 0');
  assert.equal(single.items[0].metadata.imageUrl, 'https://storybundle.com/system/book_covers/4037/featured/Home_World_Cover_Final.jpg');

  // Two-book Newsletter Bonus with no text titles in DOM: queues native book IDs for same-origin /books/<id> corroboration rather than inventing titles from filenames
  const multiDoc = makeBonusDoc(
    'The Leading Ladies Fantasy Bundle 2 Newsletter Bonus',
    "Thanks again for subscribing to our newsletter! Here's a free copy of The Stolen Apocalypse for you to enjoy.",
    [{ id: '4693', cover: 'Book_One_Cover.jpg' }, { id: '4692', cover: 'Book_Two_Cover.jpg' }]
  );
  const multiParsed = SB.readBundle(multiDoc, { title: 'The Leading Ladies Fantasy Bundle 2 Newsletter Bonus', acquiredAt: '2025-11-13T00:00:00.000Z' });
  assert.equal(multiParsed.items.length, 0);
  assert.deepEqual(multiParsed.pendingBookIds.map(e => e.id), ['4693', '4692']);

  // readBookDetail corroborates public /books/<id> pages and rejects uncorroborated pages
  const makePublicBookDoc = (id, title, author, includeCover = true) => ({
    title: `${title} - StoryBundle`,
    querySelector: (sel) => {
      if (sel === '.book_section_wrapper h2') {
        return {
          childNodes: [{ nodeType: 3, textContent: `\n ${title}\n ` }],
          textContent: `${title} by ${author}`,
          querySelector: (q) => q === 'em span' || q === 'em a' ? { textContent: author } : null
        };
      }
      if (sel === 'meta[property="og:title"]') return { getAttribute: () => `${title} - StoryBundle` };
      return null;
    },
    querySelectorAll: (sel) => sel === 'img[src]' && includeCover
      ? [{ getAttribute: () => `https://storybundle.com/system/book_covers/${id}/profile/Cover_Final.jpg?1762826718` }]
      : []
  });
  const detail = SB.readBookDetail(makePublicBookDoc('4693', 'The Sisters Avramapul', 'Victoria Goddard'), '4693');
  assert.deepEqual(detail, {
    title: 'The Sisters Avramapul',
    authors: ['Victoria Goddard'],
    cover: 'https://storybundle.com/system/book_covers/4693/profile/Cover_Final.jpg',
    detailUrl: 'https://storybundle.com/books/4693'
  });
  // Soft-404 / mismatched book page without cover corroboration and mismatched og:title must be rejected
  assert.equal(SB.readBookDetail({
    title: 'StoryBundle - Pay What You Want',
    querySelector: (sel) => sel === '.book_section_wrapper h2' ? { childNodes: [{ nodeType: 3, textContent: 'Wrong Title' }], textContent: 'Wrong Title', querySelector: () => null } : null,
    querySelectorAll: () => []
  }, '4693'), null);
});

test('StoryBundle multi-book bonus acquires individually verified books via /books/<id> while keeping partially unresolved purchases retryable', async () => {
  const SB = globalThis.GalacticStoryBundle;
  const prevLocation = globalThis.location;
  const prevDocument = globalThis.document;
  const prevFetch = globalThis.fetch;
  const prevSync = globalThis.GalacticSync;
  const prevDOMParser = globalThis.DOMParser;

  const indexDoc = {
    querySelectorAll: (sel) => {
      if (sel === 'a[href]') return [{ textContent: 'Log Out', getAttribute: () => '/logout' }];
      if (sel === 'table tbody tr') return [{
        querySelector: (s) => s === 'td label' ? { textContent: 'Two-Book Newsletter Bonus' } : s === 'td em' ? { textContent: 'Purchased on November 13, 2025' } : null,
        querySelectorAll: (s) => s === 'a[href]' ? [{ getAttribute: () => '/downloads/tokenbonus1234' }] : []
      }];
      return [];
    }
  };
  const bonusDoc = {
    querySelectorAll: (sel) => sel === '.section_container' ? [{
      querySelector: (s) => s === 'h4' ? { textContent: 'Two-Book Newsletter Bonus' } : s === 'h5' ? { textContent: "Thanks again for subscribing to our newsletter! Here's a free copy of Book Two for you to enjoy." } : null,
      querySelectorAll: (s) => s === 'li' ? ['4693', '4692'].map(id => {
        const li = { classList: { contains: () => false } };
        li.querySelector = (q) => q === '.title input.download_button' ? { value: 'DOWNLOAD' } : null;
        li.querySelectorAll = () => [{ closest: () => li, getAttribute: () => `/books/${id}/download/tokensecret99`, querySelector: () => ({ textContent: '' }) }];
        return li;
      }) : []
    }] : []
  };
  const book4693Doc = {
    title: 'The Sisters Avramapul - StoryBundle',
    querySelector: (sel) => {
      if (sel === '.book_section_wrapper h2') {
        return {
          childNodes: [{ nodeType: 3, textContent: 'The Sisters Avramapul' }],
          textContent: 'The Sisters Avramapul by Victoria Goddard',
          querySelector: () => ({ textContent: 'Victoria Goddard' })
        };
      }
      if (sel === 'meta[property="og:title"]') return { getAttribute: () => 'The Sisters Avramapul - StoryBundle' };
      return null;
    },
    querySelectorAll: (sel) => sel === 'img[src]' ? [{ getAttribute: () => 'https://storybundle.com/system/book_covers/4693/profile/Cover.jpg' }] : []
  };

  const fetchCalls = [];
  globalThis.location = { href: 'https://storybundle.com/users/42', pathname: '/users/42' };
  globalThis.document = indexDoc;
  globalThis.GalacticSync = { checkSiteAccess: async () => {} };
  globalThis.DOMParser = class {
    parseFromString(html) { return { '/users/42': indexDoc, '/downloads/tokenbonus1234': bonusDoc, '/books/4693': book4693Doc }[html]; }
  };
  globalThis.fetch = async (url, init) => {
    const pathname = new URL(String(url)).pathname;
    fetchCalls.push({ pathname, credentials: init?.credentials });
    if (pathname === '/books/4692') return new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } });
    return new Response(pathname, { status: 200, headers: { 'content-type': 'text/html' } });
  };

  try {
    const result = await SB.acquire(null, { mode: 'full' });
    // Book 4693 MUST be imported even though sibling 4692 returned 404!
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].providerItemId, '4693');
    assert.equal(result.items[0].title, 'The Sisters Avramapul');
    assert.deepEqual(result.items[0].metadata.authors, ['Victoria Goddard']);
    assert.equal(result.items[0].metadata.detailUrl, 'https://storybundle.com/books/4693');
    // Purchase MUST stay unresolved so Quick Update retries book 4692!
    assert.equal(result.unresolved, 1);
    assert.equal(result.incomplete, true);
    assert.deepEqual(result.completedPurchaseKeys, []);
    assert.deepEqual(result.unresolvedPurchaseKeys, ['Two-Book Newsletter Bonus\u00002025-11-13T00:00:00.000Z']);
    // Public /books/<id> lookups MUST omit credentials; end-of-scan /users/42 check MUST run at end.
    assert.equal(fetchCalls.find(c => c.pathname === '/books/4693')?.credentials, 'omit');
    assert.equal(fetchCalls.at(-1).pathname, '/users/42');
    assert.equal(result.requests.indexDomReads, 1);
    assert.equal(result.requests.indexStabilityRequests, 1);
    assert.equal(result.requests.bookDetailRequests, 2);
  } finally {
    globalThis.location = prevLocation;
    globalThis.document = prevDocument;
    globalThis.fetch = prevFetch;
    globalThis.GalacticSync = prevSync;
    globalThis.DOMParser = prevDOMParser;
  }
});

test('StoryBundle per-purchase checkpoint: clean pre-06f532c bootstrap, partial-scan recovery, and never skipping partially imported purchases', () => withWorker(async ({ dispatch }) => {
  globalThis.chrome.permissions = { contains: async () => true };
  const sender = { id: chrome.runtime.id, url: 'https://storybundle.com/users/42', tab: { id: 88 } };
  const book = (id, title, bundleTitle, acquiredAt) => ({
    provider: 'storybundle',
    providerItemId: String(id),
    title,
    mediaType: 'book',
    ownership: 'owned',
    acquiredAt,
    metadata: { source: 'storybundle-library', storyBundleOrigins: [{ title: bundleTitle, acquiredAt }] }
  });

  // Scenario A: Clean library imported BEFORE checkpoint existed (fullSyncAt set, NO syncState.completedPurchaseKeys)
  const preStart = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'storybundle', mode: 'full', beginScan: true, confirmed: true, profileLabel: 'CleanLegacy' }, sender);
  assert.equal(preStart.ok, true);
  const preCommit = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'storybundle',
    mode: 'full',
    scanToken: preStart.scanToken,
    items: [book(101, 'Legacy Book 1', 'Legacy Bundle A', '2025-01-10T00:00:00.000Z')],
    scanDiagnostics: { incomplete: false }
  }, sender);
  assert.equal(preCommit.ok, true);

  // Immediately run Quick Update without another Full Rescan: must bootstrap completedPurchaseKeys from storyBundleOrigins!
  const quickLegacy = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'storybundle', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'CleanLegacy' }, sender);
  assert.equal(quickLegacy.ok, true);
  assert.equal(quickLegacy.forceFull, false);
  assert.equal(quickLegacy.hasFullBaseline, true);
  assert.deepEqual(quickLegacy.syncState.completedPurchaseKeys, ['Legacy Bundle A\u00002025-01-10T00:00:00.000Z']);

  // Commit 0-new Quick Update carrying skipped completedPurchaseKeys forward -> persisted in syncState for future runs!
  const quickLegacyCommit = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'storybundle',
    mode: 'incremental',
    scanToken: quickLegacy.scanToken,
    items: [],
    syncState: { completedPurchaseKeys: ['Legacy Bundle A\u00002025-01-10T00:00:00.000Z'], unresolvedPurchaseKeys: [] },
    scanDiagnostics: { incomplete: false }
  }, sender);
  assert.equal(quickLegacyCommit.ok, true);

  // Scenario B: Partial/unresolved purchase with 1 saved book MUST NEVER be added to completedPurchaseKeys,
  // while completed purchases in the same incomplete scan ARE skipped on the next Quick Update!
  const partialStart = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'storybundle', mode: 'full', beginScan: true, confirmed: true, switchProfile: true, profileLabel: 'PartialAccount' }, sender);
  assert.equal(partialStart.ok, true);
  const partialCommit = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'storybundle',
    mode: 'full',
    scanToken: partialStart.scanToken,
    items: [
      book(201, 'Complete Bundle Book', 'Complete Bundle', '2025-05-01T00:00:00.000Z'),
      book(202, 'Partial Bundle Book 1', 'Partial Bundle', '2025-06-01T00:00:00.000Z')
    ],
    syncState: {
      completedPurchaseKeys: ['Complete Bundle\u00002025-05-01T00:00:00.000Z'],
      unresolvedPurchaseKeys: ['Partial Bundle\u00002025-06-01T00:00:00.000Z']
    },
    scanDiagnostics: { incomplete: true }
  }, sender);
  assert.equal(partialCommit.ok, true);

  const retryQuick = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'storybundle', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'PartialAccount' }, sender);
  assert.equal(retryQuick.ok, true);
  assert.equal(retryQuick.forceFull, false, 'Acquisition checkpoint must allow incremental retry of unresolved purchases without re-fetching completed ones');
  assert.equal(retryQuick.hasFullBaseline, false, 'Incomplete scan must not falsely claim fullSyncAt');
  assert.equal(retryQuick.hasAcquisitionBaseline, true);
  assert.deepEqual(retryQuick.syncState.completedPurchaseKeys, ['Complete Bundle\u00002025-05-01T00:00:00.000Z']);
  assert.deepEqual(retryQuick.syncState.unresolvedPurchaseKeys, ['Partial Bundle\u00002025-06-01T00:00:00.000Z']);

  // Verify capability URLs are rejected/stripped from syncState
  const leakCommit = await dispatch({
    type: 'COMMIT_PROVIDER_SCAN',
    provider: 'storybundle',
    mode: 'incremental',
    scanToken: retryQuick.scanToken,
    items: [],
    syncState: {
      completedPurchaseKeys: ['Complete Bundle\u00002025-05-01T00:00:00.000Z', 'https://storybundle.com/downloads/secret123456\u00002025-05-01T00:00:00.000Z'],
      unresolvedPurchaseKeys: ['Partial Bundle\u00002025-06-01T00:00:00.000Z']
    },
    scanDiagnostics: { incomplete: true }
  }, sender);
  assert.equal(leakCommit.ok, true);
  const afterLeak = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'storybundle', mode: 'incremental', beginScan: true, confirmed: true, profileLabel: 'PartialAccount' }, sender);
  assert.doesNotMatch(JSON.stringify(afterLeak.syncState), /downloads\/|https?:\/\//i);
}));
