import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/providers/metadata.js';
import '../src/providers/provider-snapshot.js';
import '../src/providers/libro-fm.js';
import { isValidIsbn13, normalizeIsbn13, parseCsvRows, parseLibroFmCsv, reconcileLibroFmRecords } from '../src/lib/libro-fm-csv.js';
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

test('ISBN-13 validator verifies prefix and check digit and rejects arbitrary numeric slugs', () => {
  // Valid ISBN-13s
  assert.equal(isValidIsbn13('9780593152386'), true);
  assert.equal(isValidIsbn13('978-0-593-15238-6'), true);
  assert.equal(normalizeIsbn13('978-0-593-15238-6'), '9780593152386');
  // Invalid check digit
  assert.equal(isValidIsbn13('9780593152387'), false);
  // Non-ISBN 13-digit numeric product ID
  assert.equal(isValidIsbn13('1234567890123'), false);
  assert.equal(globalThis.GalacticLibroFm.parseLibroFmUrl('https://libro.fm/audiobooks/9780593152386-project-hail-mary').audiobookIsbn13, '9780593152386');
  assert.equal(globalThis.GalacticLibroFm.parseLibroFmUrl('https://libro.fm/audiobooks/1234567890123-not-an-isbn').audiobookIsbn13, '');
});

test('Libro.fm CSV parser handles RFC 4180 quotes, BOM, repeated imports, and non-destructive additive merge', async () => {
  const csv = [
    '\uFEFFAudiobook name,Author(s),Narrator(s),Publication date,Purchase date',
    '"Project Hail Mary, Special Edition",Andy Weir,Ray Porter,2021-05-04,2025-02-10',
    '"Good Omens","Neil Gaiman; Terry Pratchett","Martin Jarvis",2019-05-01,2024-11-22'
  ].join('\r\n');

  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 3);

  const parsed = parseLibroFmCsv(csv);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].title, 'Project Hail Mary, Special Edition');
  assert.deepEqual(parsed.items[1].metadata.authors, ['Neil Gaiman', 'Terry Pratchett']);
  assert.equal(parsed.items[0].acquiredAt, '2025-02-10T00:00:00.000Z');
  assert.equal(parsed.items[0].ownership, 'owned');

  // Additive repeatable import via storageWriter
  const area = createMemoryArea();
  const writer = createStorageWriter(area, Promise.resolve());
  const first = await writer.mergeProviderItems('libro-fm', parsed.items, { source: 'libro-fm-library', syncMode: 'incremental' });
  assert.equal(first.providers['libro-fm'].audiobookCount, 2);

  // Re-importing only 1 row from a partial CSV must be idempotent and NEVER retire the missing row
  const partialCsv = 'Audiobook name,Author(s),Narrator(s),Publication date,Purchase date\n"Good Omens","Neil Gaiman; Terry Pratchett","Martin Jarvis",2019-05-01,2024-11-22\n';
  const second = await writer.mergeProviderItems('libro-fm', parseLibroFmCsv(partialCsv).items, { source: 'libro-fm-library', syncMode: 'incremental' });
  assert.equal(second.providers['libro-fm'].audiobookCount, 2, 'Additive CSV import must not retire missing rows or duplicate existing ones');
});

test('Libro.fm session scan enriches earlier CSV-imported records without duplication and preserves purchase date', async () => {
  const area = createMemoryArea();
  const writer = createStorageWriter(area, Promise.resolve());

  const csv = 'Audiobook name,Author(s),Narrator(s),Publication date,Purchase date\n"Project Hail Mary",Andy Weir,Ray Porter,2021-05-04,2025-02-10\n';
  const csvItems = parseLibroFmCsv(csv).items;
  const afterCsv = await writer.mergeProviderItems('libro-fm', csvItems, { source: 'libro-fm-library', syncMode: 'incremental' });
  const initialRecord = Object.values(afterCsv.providerItems).find((i) => i.provider === 'libro-fm');
  assert.match(initialRecord.providerItemId, /^csv:/u);
  const other = { providerItemId: 'second', title: 'Another edition', ownership: 'owned', mediaType: 'audiobook' };
  const additional = await writer.mergeProviderItems('audible', [other], { profileLabel: '' });
  const otherId = Object.values(additional.providerItems).find(item => item.provider === 'audible').id;
  await writer.saveReadingState(initialRecord.recordRef, {status:'reading',progress:37,access:'unknown',downloaded:false});
  await writer.saveManualMatchDecision({itemIds:[initialRecord.id,otherId]}, 'different');

  // Subsequent session scan brings verified ISBN-13, detailUrl, and cover image
  const sessionItems = [{
    provider: 'libro-fm',
    providerItemId: '9780593152386',
    title: 'Project Hail Mary',
    mediaType: 'audiobook',
    ownership: 'owned',
    acquiredAt: null,
    metadata: {
      source: 'libro-fm-library',
      csvImportKey: initialRecord.metadata.csvImportKey,
      audiobookIsbn13: '9780593152386',
      isbn: '9780593152386',
      detailUrl: 'https://libro.fm/audiobooks/9780593152386-project-hail-mary',
      imageUrl: 'https://covers.libro.fm/9780593152386.jpg',
      authors: ['Andy Weir'],
      narrators: ['Ray Porter'],
      format: 'audiobook'
    }
  }];

  const reconciledPreview = reconcileLibroFmRecords([initialRecord], sessionItems);
  assert.equal(reconciledPreview[0].providerItemId, initialRecord.providerItemId);
  assert.equal(reconciledPreview[0].acquiredAt, '2025-02-10T00:00:00.000Z');

  const afterSession = await writer.replaceProviderItems('libro-fm', sessionItems, { source: 'libro-fm-library', syncMode: 'full' });
  const libroItems = Object.values(afterSession.providerItems).filter((i) => i.provider === 'libro-fm');
  assert.equal(libroItems.length, 1, 'Session enrichment must upgrade CSV record without creating a duplicate');
  assert.equal(libroItems[0].id, initialRecord.id);
  assert.equal(libroItems[0].recordRef, initialRecord.recordRef);
  assert.equal(afterSession.readingStates[initialRecord.recordRef].progress, 37);
  assert.equal(Object.values(afterSession.manualMatchDecisions)[0].decision, 'different');
  assert.equal(libroItems[0].acquiredAt, '2025-02-10T00:00:00.000Z');
  assert.equal(libroItems[0].metadata.detailUrl, 'https://libro.fm/audiobooks/9780593152386-project-hail-mary');
  assert.equal(libroItems[0].metadata.audiobookIsbn13, '9780593152386');

  // Backup/restore & matching integration
  const restored = parseBackup(createBackup(afterSession));
  const match = matchItems(restored.providerItems, [{ title: 'Project Hail Mary', mediaType: 'audiobook', authors: ['Andy Weir'] }]);
  assert.equal(match[0].matches[0]?.provider, 'libro-fm');
  assert.equal(match[0].matches[0]?.ownership, 'owned');
});

test('same-title CSV editions and ambiguous session identities remain separate', async () => {
  const input = 'Audiobook name,Author(s),Narrator(s),Publication date,Purchase date\nOne book,Writer,First Narrator,2020-02-01,2025-02-03\nOne book,Writer,Second Narrator,2020-02-01,2025-08-03';
  const imported = parseLibroFmCsv(input);
  assert.equal(imported.items.length, 2);
  const writer = createStorageWriter(createMemoryArea(), Promise.resolve());
  const before = await writer.mergeProviderItems('libro-fm', imported.items, {});
  const session = { ...imported.items[0], providerItemId:'9780593152386', metadata:{ authors:['Writer'], publicationDate:'2020-02-01', audiobookIsbn13:'9780593152386' } };
  for (let attempt = 0; attempt < 2; attempt++) {
    const saved = await writer.replaceProviderItems('libro-fm', [session], { syncMode:'full' });
    assert.equal(Object.keys(saved.providerItems).length, 3);
    assert.deepEqual(Object.values(saved.providerItems).filter(item => item.id in before.providerItems), Object.values(before.providerItems));
    assert.deepEqual(saved.providerHistory, {});
  }
});

test('Libro.fm privacy-safe structural diagnostic report omits titles, ISBNs, URLs, and credentials', () => {
  const link = {
    getAttribute: (name) => name === 'href' ? '/audiobooks/9780593152386-project-hail-mary' : null,
    textContent: 'Project Hail Mary',
    closest: (sel) => sel.includes('header') ? null : null,
    parentElement: null
  };
  const doc = {
    querySelector: (sel) => sel.includes('export.csv') ? {} : null,
    querySelectorAll: (sel) => sel.includes('/audiobooks/') ? [link] : []
  };
  const report = globalThis.GalacticLibroFm.inspectLibraryPage(doc, 'https://libro.fm/user/library');
  assert.equal(report.provider, 'libro-fm');
  assert.equal(report.readOnly, true);
  assert.equal(report.audiobookLinks, 1);
  assert.equal(report.linksWithValidIsbn13, 1);
  assert.equal(report.hasCsvExportLink, true);
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes('Project Hail Mary'), false);
  assert.equal(serialized.includes('9780593152386'), false);
});
