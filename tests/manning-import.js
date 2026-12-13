import assert from 'node:assert/strict';
import '../src/providers/manning.js';
import { memory } from './final-gl-features.js';
import { matchItems } from '../src/lib/matcher.js';
import { companionMatch } from '../src/lib/companion-response.js';
import { withWorker } from './storage.js';

const grokking = 'Grokking AI Applications';
const aiProduct = 'The Art of AI Product Development';
const row = (title, slugs, labels) => ({
  querySelector: () => ({
    querySelector: () => ({ textContent: title }),
    querySelectorAll: () => labels.map(textContent => ({
      textContent,
      getAttribute() { throw Error('Download URLs must not be read'); }
    }))
  }),
  querySelectorAll: () => slugs.map(slug => ({ getAttribute: () => '/books/' + slug }))
});

export const manningImportTests = [
  ['Manning saves ebooks with a stable book identity and a full download', async () => {
    const rows = [
      row(grokking, ['grokking-ai-applications'], ['download PDF']),
      row(grokking, ['grokking-ai-applications'], ['download EPUB']),
      row(aiProduct, ['the-art-of-ai-product-development'], ['download PDF']),
      row('Subscription-only', ['subscription'], ['liveBook']),
      row('Sample only', ['sample'], ['download sample PDF']),
      row('Audio only', ['audio'], ['download MP3']),
      row('Ambiguous link', ['one', 'two'], ['download PDF']),
      row('', ['empty-title'], ['download PDF']),
      row('Malformed book link', ['bogus/path'], ['download PDF']),
      { querySelector: () => null }
    ];
    const items = globalThis.GalacticManning.readEbooks({ querySelectorAll: () => rows });
    assert.deepEqual(items.map(item => [item.title, item.metadata.formats]), [[grokking, ['epub', 'pdf']], [aiProduct, ['pdf']]]);
    const { writer } = memory();
    async function sync(values) {
      const scan = await writer.beginProviderScan('manning', '', 'full', false, 1);
      return writer.commitProviderScan('manning', values, {
        source: 'manning-dashboard', syncMode: 'full', fullSyncAt: '2026-11-30'
      }, undefined, scan.scanToken, 1);
    }
    await sync(items);
    const first = Object.values((await writer.getDatabase()).providerItems).find(item => item.title === grokking);
    const corrected = await writer.saveOwnershipCorrections([{
      recordRef: first.recordRef, provider: first.provider, profileId: first.profileId, expectedReviewRef: null
    }], { ownership: 'owned' });
    const database = await sync(items.slice(0, 1));
    assert.equal(Object.values(database.providerItems).length, 2);
    assert.equal(database.providers.manning.fullSyncAt ?? null, null);
    assert.deepEqual(database.providerHistory, {});
    assert.notDeepEqual(corrected.ownershipReviews, {});
    assert.deepEqual(database.ownershipReviews, corrected.ownershipReviews);
    const [match, variant] = matchItems(database.providerItems, [
      { title: grokking, mediaType: 'book', excludeProviders: ['humble'] },
      { title: aiProduct + ': Delivering business value', mediaType: 'book', excludeProviders: ['humble'] }
    ], database);
    assert.equal(match.owned, true);
    const result = companionMatch(match.matches[0]);
    assert.equal(result.provider, 'manning');
    assert.equal(result.evidence.source, 'manning-dashboard');
    assert.equal(variant.owned, false);
    assert.equal(variant.possibleMatches[0].provider, 'manning');
  }],
  ['Manning requires a confirmed dashboard scan to save downloadable ebooks', () => withWorker(async ({ dispatch, dispatchExternal, pageA }) => {
    const provider = 'manning';
    const sender = { id: chrome.runtime.id, url: 'https://www.manning.com/dashboard/index?continue', tab: { id: 1 } };
    const items = globalThis.GalacticManning.readEbooks({ querySelectorAll: () => [row(grokking, ['grokking-ai-applications'], ['download PDF'])] });
    const legacy = await dispatch({ type: 'IMPORT_PROVIDER_ITEMS', provider, mode: 'full', items }, sender);
    assert.equal(legacy.ok, false);
    const begin = { type: 'GET_PROVIDER_SYNC_STATE', provider, mode: 'full', beginScan: true, confirmed: true };
    assert.equal((await dispatch(begin, { ...sender, url: 'https://www.manning.com/books/grokking-ai-applications' })).ok, false);
    const scan = await dispatch(begin, sender);
    assert.equal(scan.ok, true, scan.error);
    const request = { type: 'COMMIT_PROVIDER_SCAN', provider, mode: 'full', scanToken: scan.scanToken, items };
    assert.equal((await dispatch({ ...request, items: [] }, sender)).ok, false);
    assert.equal((await dispatch(request, { ...sender, tab: { id: 2 } })).ok, false);
    const imported = await dispatch(request, sender);
    assert.equal(imported.ok, true, imported.error);
    assert.equal(imported.bookCount, 1);
    const hb = 'b'.repeat(32);
    await pageA.addAllowedExternalClientId(hb);
    const reply = await dispatchExternal({ type:'MATCH_ITEMS', apiVersion:1,
      items:[{ requestId:'manning-ebook', title:grokking, mediaType:'book', excludeProviders:['humble'] }]
    }, {id:hb});
    assert.equal(reply.ok, true, reply.error);
    assert.equal(reply.results[0].owned, true);
    assert.equal(reply.results[0].matches[0].provider, 'manning');
  })]
];
