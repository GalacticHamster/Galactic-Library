import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/providers/metadata.js';
import '../src/providers/provider-snapshot.js';
import '../src/providers/audible.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';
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

test('Audible preserves legacy US identity while scoping international marketplaces cleanly', () => {
  const Audible = globalThis.GalacticAudible;

  const usItem = Audible.audibleItemFromLibraryEntry({
    url: 'https://www.audible.com/pd/Dune-Audiobook/B002V0QR5C',
    title: 'Dune',
    ownership: 'unknown',
    authors: ['Frank Herbert']
  });
  assert.equal(usItem.providerItemId, 'B002V0QR5C');
  assert.equal(usItem.metadata.asin, 'B002V0QR5C');
  assert.equal(usItem.metadata.marketplace, undefined);
  assert.equal(usItem.metadata.detailUrl, 'https://www.audible.com/pd/Dune-Audiobook/B002V0QR5C');
  assert.equal(Audible.validLibraryItem(usItem), true);

  const frItem = Audible.audibleItemFromLibraryEntry({
    url: 'https://www.audible.fr/pd/Dune-Livre-Audio/B002V0QR5C',
    title: 'Dune',
    ownership: 'unknown',
    authors: ['Frank Herbert']
  });
  assert.equal(frItem.providerItemId, 'fr:B002V0QR5C');
  assert.equal(frItem.metadata.asin, 'B002V0QR5C');
  assert.equal(frItem.metadata.marketplace, 'fr');
  assert.equal(frItem.metadata.language, 'fr');
  assert.equal(frItem.metadata.detailUrl, 'https://www.audible.fr/pd/Dune-Livre-Audio/B002V0QR5C');
  assert.equal(Audible.validLibraryItem(frItem), true);

  // French Plus Catalog removal & unavailable labels
  assert.equal(Audible.ownershipFromLibraryAction('Supprimer du catalogue Plus'), 'subscription');
  assert.equal(Audible.ownershipFromLibraryAction('Supprimer du catalogue Plus', 'Indisponible'), 'expired');
  assert.equal(Audible.ownershipFromLibraryAction('Retirer du catalogue Plus'), 'subscription');
  // Unrecognized or missing label never fabricates non-ownership
  assert.equal(Audible.ownershipFromLibraryAction(''), 'unknown');
  assert.equal(Audible.ownershipFromLibraryAction('Ajouter aux favoris'), 'unknown');
});

test('Audible marketplace isolation: scanning audible.fr never retires or overwrites audible.com holdings', async () => {
  const area = createMemoryArea();
  const writer = createStorageWriter(area, Promise.resolve());
  const Audible = globalThis.GalacticAudible;
  const Snap = globalThis.GalacticProviderSnapshot;

  // 1. Seed US Audible library with 2 titles (Full rescan)
  const usItems = [
    Audible.audibleItemFromLibraryEntry({ url: 'https://www.audible.com/pd/Book-One/B000000001', title: 'Project Hail Mary', ownership: 'unknown', authors: ['Andy Weir'] }),
    Audible.audibleItemFromLibraryEntry({ url: 'https://www.audible.com/pd/Book-Two/B000000002', title: 'The Martian', ownership: 'unknown', authors: ['Andy Weir'] })
  ];
  const usHistory = {
    format: 1, scope: 'full', marketplace: 'us', failures: [], ordersComplete: true, refundsComplete: true,
    purchases: [{ asin: 'B000000001', date: '2025-01-10', method: 'credit' }],
    refunds: [], uncertainRefundAsins: [], refundPurchaseYearsChecked: [2025], years: [2025], pagesRead: 1, reason: ''
  };
  await writer.replaceProviderItems('audible', usItems, {
    source: 'audible-library-page', syncMode: 'full', marketplace: 'us', audibleHistory: usHistory
  }, Snap.completeProviderSnapshot('audible', usItems, [Snap.completedScope('library', 2, 2, 'pagination-end', 1)]));

  // 2. Run TWO Full rescans on audible.fr (missing both US items, with a shared ASIN B000000001 refunded ONLY on FR!)
  const frItems = [
    Audible.audibleItemFromLibraryEntry({ url: 'https://www.audible.fr/pd/Livre-Un/B000000001', title: 'Projet Dernière Chance', ownership: 'unknown', authors: ['Andy Weir'] }),
    Audible.audibleItemFromLibraryEntry({ url: 'https://www.audible.fr/pd/Livre-Deux/B000000099', title: 'La Horde du Contrevent', ownership: 'unknown', authors: ['Alain Damasio'] })
  ];
  const frHistory = {
    format: 1, scope: 'full', marketplace: 'fr', failures: [], ordersComplete: true, refundsComplete: true,
    purchases: [{ asin: 'B000000099', date: '2026-03-14', method: 'cash' }],
    refunds: [{ asin: 'B000000001', date: '2026-03-18' }],
    uncertainRefundAsins: [], refundPurchaseYearsChecked: [2026], years: [2026], pagesRead: 1, reason: ''
  };
  const frSnap = Snap.completeProviderSnapshot('audible', frItems, [Snap.completedScope('library', 2, 2, 'pagination-end', 1)]);
  await writer.replaceProviderItems('audible', frItems, { source: 'audible-library-page', syncMode: 'full', marketplace: 'fr', audibleHistory: frHistory }, frSnap);
  const afterSecondFr = await writer.replaceProviderItems('audible', frItems, { source: 'audible-library-page', syncMode: 'full', marketplace: 'fr', audibleHistory: frHistory }, frSnap);

  const allAudible = Object.values(afterSecondFr.providerItems).filter((i) => i.provider === 'audible');
  assert.equal(allAudible.length, 4, 'Both US and FR holdings must coexist without retirement');
  assert.equal(afterSecondFr.providers.audible.audiobookCount, 4);

  const usOne = allAudible.find((i) => i.providerItemId === 'B000000001');
  const usTwo = allAudible.find((i) => i.providerItemId === 'B000000002');
  const frOne = allAudible.find((i) => i.providerItemId === 'fr:B000000001');
  const frTwo = allAudible.find((i) => i.providerItemId === 'fr:B000000099');

  assert.equal(usOne.ownership, 'owned', 'FR refund on same ASIN must NOT touch US ownership');
  assert.equal(usTwo.title, 'The Martian');
  assert.equal(frOne.ownership, 'returned', 'FR refund applies to FR record only');
  assert.equal(frTwo.ownership, 'owned', 'FR purchase history marks FR record owned');
  assert.equal(frTwo.metadata.detailUrl, 'https://www.audible.fr/pd/Livre-Deux/B000000099');
  assert.equal(Object.keys(afterSecondFr.providerHistory).length, 0, 'US items must never move to Earlier imports');

  let afterOmission;
  const subset = frItems.slice(1);
  const subsetSnapshot = Snap.completeProviderSnapshot('audible', subset, [Snap.completedScope('library', 1, 1, 'pagination-end', 1)]);
  for (let attempt = 0; attempt < 2; attempt++) {
    afterOmission = await writer.replaceProviderItems('audible', subset, { source: 'audible-library-page', syncMode: 'full', marketplace: 'fr' }, subsetSnapshot);
  }
  assert.equal(Object.keys(afterOmission.providerItems).length, 4, 'unverified international coverage cannot retire a holding even within the same marketplace');
  assert.deepEqual(afterOmission.providerHistory, {});

  // 3. Backup/restore roundtrip preserves multi-marketplace Audible holdings
  const backup = createBackup(afterSecondFr);
  const restored = parseBackup(backup);
  const restoredAudible = Object.values(restored.providerItems).filter((i) => i.provider === 'audible');
  assert.equal(restoredAudible.length, 4);
  assert.equal(restoredAudible.find((i) => i.providerItemId === 'fr:B000000099')?.metadata.marketplace, 'fr');

  // 4. Translated titles are not falsely collapsed as identical
  const match = matchItems(restored.providerItems, [{ title: 'Project Hail Mary', mediaType: 'audiobook', authors: ['Andy Weir'] }]);
  assert.equal(match[0].matches.some((m) => m.title === 'Project Hail Mary'), true);
});
