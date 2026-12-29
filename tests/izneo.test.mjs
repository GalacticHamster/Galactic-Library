import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/providers/izneo.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';
import { refuseUnsupportedLegacyProviders } from '../src/lib/legacy-backup.js';
import { matchItems } from '../src/lib/matcher.js';

function createMemoryArea() {
  const store = new Map();
  return {
    get: async (keys) => {
      if (keys === null || keys === undefined) return Object.fromEntries([...store.entries()].map(([k, v]) => [k, structuredClone(v)]));
      if (typeof keys === 'string') return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
      if (Array.isArray(keys)) return Object.fromEntries(keys.filter((k) => store.has(k)).map((k) => [k, structuredClone(store.get(k))]));
      return Object.fromEntries(Object.entries(keys).map(([k, def]) => [k, store.has(k) ? structuredClone(store.get(k)) : def]));
    },
    set: async (obj) => { for (const [k, v] of Object.entries(obj)) store.set(k, structuredClone(v)); },
    remove: async (keys) => { for (const k of Array.isArray(keys) ? keys : [keys]) store.delete(k); }
  };
}

test('Izneo entitlement classification separates owned, subscription, temporary read, and catalog badges', () => {
  const Izneo = globalThis.GalacticIzneo;

  // Owned album even when catalog banner=4 / inSubscription=true
  assert.deepEqual(
    Izneo.classifyEntitlement({ userOwnsAlbum: true, inUserLibrary: true, inUserSubscription: false, inSubscription: true, banner: 4 }),
    { ownership: 'owned', basis: 'izneo-owned-album' }
  );

  // Active subscription-only access
  assert.deepEqual(
    Izneo.classifyEntitlement({ userOwnsAlbum: false, inUserLibrary: true, inUserSubscription: true, inSubscription: true }),
    { ownership: 'subscription', basis: 'izneo-subscription-access' }
  );

  // Temporary registration/read-only access is never promoted to owned
  assert.deepEqual(
    Izneo.classifyEntitlement({ userOwnsAlbum: false, inUserLibrary: true, inUserSubscription: false, onlyRead: true, isFree: true }),
    { ownership: 'unknown', basis: 'izneo-temporary-read' }
  );

  // Claimed free library album (not read-only, not subscription)
  assert.deepEqual(
    Izneo.classifyEntitlement({ userOwnsAlbum: false, inUserLibrary: true, inUserSubscription: false, onlyRead: false, isFree: true }),
    { ownership: 'owned', basis: 'izneo-free-library-claim' }
  );

  // Unowned catalog album
  assert.deepEqual(
    Izneo.classifyEntitlement({ userOwnsAlbum: false, inUserLibrary: false, inUserSubscription: false, inSubscription: true }),
    { ownership: 'unknown', basis: 'izneo-unconfirmed' }
  );
});

test('Izneo parses library-v2 pages, builds validated records, and rejects /abo/ detail URLs', () => {
  const Izneo = globalThis.GalacticIzneo;
  assert.equal(Izneo.localePrefix('/fr/bibliotheque'), 'fr');
  assert.equal(Izneo.localePrefix('/en/library'), 'en');
  assert.equal(Izneo.localePrefix('/fr/bd/science-fiction/valerian-5089'), null);

  const page = Izneo.parseLibraryPage({
    totalAlbums: 2,
    albums: [
      {
        id: '22884',
        title: 'Valerian et Laureline - Volume 17 - Orphan of the Stars',
        ean: '9781849183314',
        serieName: 'Valerian and Laureline',
        volume: '17',
        chapter: null,
        url: '/fr/bd/science-fiction/valerian-and-laureline-5089/valerian-et-laureline-volume-17-orphan-of-the-stars-22884',
        urlAbo: '/fr/abo/bd/science-fiction/valerian-and-laureline-5089/valerian-et-laureline-volume-17-orphan-of-the-stars-22884'
      },
      { id: 'bad-id', title: 'Ignored' }
    ]
  });
  assert.equal(page.rows.length, 1);
  assert.equal(page.unresolved, 1);

  const record = Izneo.buildRecord(page.rows[0], {
    id: '22884',
    title: 'Valerian et Laureline - Volume 17 - Orphan of the Stars',
    ean: '9781849183314',
    serieName: 'Valerian and Laureline',
    volume: '17',
    language: 'en',
    publicationDate: '2017-07-13',
    userOwnsAlbum: true,
    inUserLibrary: true,
    inUserSubscription: false,
    authors: [{ name: 'Pierre Christin' }, { name: 'Jean-Claude Mezières' }],
    publishers: [{ name: 'Cinebook' }],
    url: '/fr/abo/bd/should-not-override'
  });

  assert.equal(record.provider, 'izneo');
  assert.equal(record.providerItemId, '22884');
  assert.equal(record.ownership, 'owned');
  assert.equal(record.metadata.isbn, '9781849183314');
  assert.deepEqual(record.metadata.authors, ['Pierre Christin', 'Jean-Claude Mezières']);
  assert.equal(record.metadata.publisher, 'Cinebook');
  assert.equal(record.metadata.language, 'en');
  assert.equal(record.metadata.volume, '17');
  assert.equal(record.metadata.unitType, 'volume');
  assert.equal(record.metadata.detailUrl, 'https://www.izneo.com/fr/bd/science-fiction/valerian-and-laureline-5089/valerian-et-laureline-volume-17-orphan-of-the-stars-22884');
});

test('Izneo additive storage, backup/restore, legacy downgrade refusal, and matching integration', async () => {
  const area = createMemoryArea();
  const writer = createStorageWriter(area, Promise.resolve());
  const Izneo = globalThis.GalacticIzneo;

  const firstBatch = [
    Izneo.buildRecord(
      { id: '22884', title: 'Orphan of the Stars', ean: '9781849183314', serieName: 'Valerian and Laureline', volume: '17', chapter: '', url: 'https://www.izneo.com/fr/bd/valerian-22884' },
      { id: '22884', userOwnsAlbum: true, inUserLibrary: true, inUserSubscription: false, language: 'en', authors: [{ name: 'Pierre Christin' }], publishers: [{ name: 'Cinebook' }] }
    ),
    Izneo.buildRecord(
      { id: '2764', title: 'The Catastrophe', ean: '9781849180207', serieName: 'Aldebaran', volume: '1', chapter: '', url: 'https://www.izneo.com/fr/bd/aldebaran-2764' },
      { id: '2764', userOwnsAlbum: false, inUserLibrary: true, inUserSubscription: true, language: 'en', authors: [{ name: 'Leo' }], publishers: [{ name: 'Cinebook' }] }
    )
  ];

  const afterFirst = await writer.replaceProviderItems('izneo', firstBatch, { source: 'izneo-library', syncMode: 'full' });
  assert.equal(afterFirst.providers.izneo.bookCount, 2);

  // Additive save: a subsequent scan with only 1 album must NEVER retire the earlier album
  const afterSecond = await writer.replaceProviderItems('izneo', [firstBatch[0]], { source: 'izneo-library', syncMode: 'full' });
  assert.equal(afterSecond.providers.izneo.bookCount, 2);
  assert.equal(Object.keys(afterSecond.providerHistory).length, 0);

  // Backup/restore preserves Izneo items & ownership distinctions
  const restored = parseBackup(createBackup(afterSecond));
  const izneoItems = Object.values(restored.providerItems).filter((i) => i.provider === 'izneo');
  assert.equal(izneoItems.length, 2);
  assert.equal(izneoItems.find((i) => i.providerItemId === '22884')?.ownership, 'owned');
  assert.equal(izneoItems.find((i) => i.providerItemId === '2764')?.ownership, 'subscription');

  // Legacy downgrade is refused when library contains Izneo records
  assert.throws(() => refuseUnsupportedLegacyProviders(restored), /Izneo|newer/i);

  // Matching finds owned Izneo album cleanly
  const matched = matchItems(restored.providerItems, [{ title: 'Orphan of the Stars', mediaType: 'book', authors: ['Pierre Christin'] }]);
  assert.equal(matched[0].matches[0]?.provider, 'izneo');
  assert.equal(matched[0].matches[0]?.ownership, 'owned');
});
