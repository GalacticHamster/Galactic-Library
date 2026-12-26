// SPDX-License-Identifier: GPL-3.0-or-later
// Scans, imports, accounts, purchases, metadata and Kindle contents through the released storage writer and
// through the new storage: the same answers, errors, libraries and unfinished jobs. Synthetic data only.
import '../shared/purchase-snapshot.js';
import '../shared/purchase-transfer.js';
import '../shared/purchase-sync.js';
import { assert, inOrder, random } from './storage-contract.js';
import { inspect } from './indexeddb-adapter-page.js';
import { CLIENT, addGroups, drawing, json, newBackend, outcome, released, tick } from './personal-changes-page.js';
import { personalLibrary, randomPersonalChange } from './personal-changes-library.js';
import { fingerprint, fixtureSecretState, providerSyncLibrary, providerSyncSnapshot, providerSyncValue } from './provider-sync-fixture.js';
import { createIndexedDbStoreAdapter } from '../src/background/indexeddb-library.js';
import { RECEIPTS_KEY, SCANS_KEY, WORK_KEYS, createLibraryOperations, readWork } from '../src/background/library-operations.js';
import { PERSONAL_CHANGES } from '../src/background/personal-changes.js';
import { purchaseAccounts } from '../src/background/purchase-handoff.js';
import { normalizeProviderItem, rebuildCanonicalItems, validateDatabase } from '../src/lib/models.js';
import { validateSyncHealth } from '../src/lib/sync-health.js';
import { equalStoredJson } from '../src/lib/data-equality.js';
import { defaultUiPreferences } from '../src/lib/ui-preferences.js';

const values = Object.values, entries = Object.entries, CONSOLE = ['nintendo', 'playstation', 'xbox'], GOOGLE_JOB = WORK_KEYS.at(-1), REFRESH = WORK_KEYS[2];
export const JOBS = ['steam', 'gog', 'humble', 'kobo', 'kindle', 'audible', 'fanatical', 'amazon-games', 'epic', 'xbox', 'nintendo', 'playstation'];
/** The new storage with all operations, as the background uses it. */
export async function newLibrary(library, { adapter: options = {}, ...more } = {}) {
  const next = await newBackend(library, options); await next.area.set(fixtureSecretState); const forgotten = [];
  const make = storage => createLibraryOperations({ storage, area: next.area, forgetAccount: async (...args) => { forgotten.push(args); }, ...more });
  const operations = make(next.storage), run = (operation, args, options = {}) => (PERSONAL_CHANGES.includes(operation) ? next.changes.execute(operation, args) : operations.execute(operation, args, options));
  return { ...next, operations, run, forgotten, work: () => readWork(next.adapter, next.area), restarted: (extra = {}) => { const adapter = createIndexedDbStoreAdapter({ generation: next.generation, settingsArea: next.area, ...extra }); return { adapter, operations: make(adapter) }; } };
}
export async function releasedLibrary(library) {
  const old = released(library); await old.area.set(fixtureSecretState); return { ...old, work: () => old.area.get(Object.fromEntries(WORK_KEYS.map(key => [key, null]))) };
}
/** The released storage shows some running scans only through their lease. The new one notes them in the account. */
export function withRunning(library, scans) {
  const next = structuredClone(library);
  for (const [provider, scan] of entries(scans ?? {})) if (scan.readOnlyStart) {
    const health = validateSyncHealth({ attemptRef: scan.attemptRef, status: 'running', mode: scan.mode, attemptedProfileLabel: scan.profileLabel, startedAt: scan.startedAt, finishedAt: null, retryable: false }), account = next.providerProfiles[scan.profileId];
    if (account) { account.state.syncHealth = health; if (next.providers[provider]?.activeProfileId === scan.profileId) next.providers[provider].syncHealth = structuredClone(health); }
  }
  return next;
}
const lease = ({ readOnlyStart, fullStartDigest, ...scan }) => scan;
export const jobsOf = ({ [RECEIPTS_KEY]: receipts, ...work }) => json({ ...work, [SCANS_KEY]: Object.fromEntries(entries(work[SCANS_KEY] ?? {}).map(([provider, scan]) => [provider, lease(scan)])) });
/** What the page of a store would send about a saved title. */
export const listed = item => { const { enrichment, keyReview, ...metadata } = item.metadata ?? {}; return { providerItemId: item.providerItemId, title: item.title, mediaType: item.mediaType, ownership: item.ownership, ...(item.acquiredAt ? { acquiredAt: item.acquiredAt } : {}), metadata: structuredClone(metadata) }; };
const ENTRY = n => ({ itemRef: `12345678-1234-4234-8234-${String(n).padStart(12, '0')}`, title: `Synthetic key ${n}`, mediaType: 'game', keyStatus: ['unrevealed', 'expired', 'revealed'][n % 3], expiresAt: '2027-02-01', checkedAt: '2026-12-01', purchaseEvidence: 'confirmed', activationStatus: 'unknown' });

/** One random step of a scan, an import or a job, as pages and companions send it. */
async function randomJob(r, library, work, focus = null) {
  const accounts = provider => values(library.providerProfiles).filter(entry => entry.provider === provider), scans = work[SCANS_KEY] ?? {}, open = Object.keys(scans), items = values(library.providerItems), books = items.filter(item => item.mediaType === 'book'), book = r.pick(books), item = r.pick(items);
  const own = profileId => items.filter(entry => entry.profileId === profileId), at = new Date().toISOString(), googleValue = (id, authors = ['Writer']) => ({ source: 'google-books', volumeId: id, title: `Volume ${id}`, authors, categories: ['Comics'], sourceUrl: `https://books.google.com/books?id=${id}`, approved: true, matchBasis: 'user-selected-edition' });
  const target = provider => { const all = accounts(provider), active = library.providers[provider]?.activeProfileId, account = r.pick(all); return { all, active, account }; };
  const begin = () => {
    const provider = r.pick(JOBS), { all, active, account } = target(provider), other = r.chance(0.12), chosen = other ? null : r.chance(0.85) ? library.providerProfiles[active] ?? account : account;
    return ['beginProviderScan', [provider, other ? r.pick(['Second', 'Third', '']) : chosen?.nickname ?? 'Main', r.pick(['full', 'incremental', 'incremental']), other || Boolean(chosen && chosen.profileId !== active) && r.chance(0.8), 1, chosen && r.chance(0.6) ? chosen.profileId : null, false, CONSOLE.includes(provider) && r.chance(0.9) ? r.chance(0.9) ? fingerprint : 'c'.repeat(64) : null, r.chance(0.2)]];
  };
  const results = (provider, profileId, mode) => {
    const saved = own(profileId).map(listed), whole = mode === 'full'; let found = saved.filter(() => r.chance(whole ? r.pick([1, 1, 0.95, 0.4]) : 0.2));
    if (r.chance(0.5)) found = found.map(value => (r.chance(0.25) ? { ...value, ...(CONSOLE.includes(provider) ? {} : { title: `${value.title} ${r.pick(['II', 'Deluxe', 'Edition'])}` }), metadata: { ...value.metadata, publisher: r.pick(['One', 'Two']) } } : value));
    const count = r.chance(0.6) ? Math.floor(r.next() * 5) : 0, sample = providerSyncValue(provider);
    for (let i = 0; i < count; i++) found.push(provider === 'amazon-games' ? sample : provider === 'xbox' ? { ...sample, providerItemId: `9N${String(Math.floor(r.next() * 60)).padStart(10, '0')}`, metadata: { ...sample.metadata, productId: '' } } : { ...sample, providerItemId: provider === 'humble' ? `order-${i}:product:new${Math.floor(r.next() * 40)}` : `new${Math.floor(r.next() * 40)}`, title: `${r.pick(['Shadow', 'Iron', 'Ember'])} ${r.pick(['Crystal', 'Silent', 'Fallen'])}`, metadata: { ...sample.metadata, ...(provider === 'humble' ? { purchaseId: `order-${i}` } : {}) } });
    for (const value of found) if (provider === 'xbox') value.metadata.productId = value.providerItemId;
    return [...new Map(found.map(value => [value.providerItemId, value])).values()];
  };
  const details = (provider, mode) => ({ syncMode: mode, ...(mode === 'full' ? { fullSyncAt: at } : { quickSyncAt: at }), ...(provider === 'humble' ? { syncState: { knownPurchaseIds: ['order-1'] } } : provider === 'fanatical' ? { syncState: { knownOrderFingerprints: [] } } : {}), ...(r.chance(0.06) ? { scanDiagnostics: { failedRequestCount: 1, incomplete: true } } : {}) });
  const commit = () => {
    const provider = r.pick(open), scan = scans[provider], mode = r.chance(0.97) ? scan.mode : 'full', found = results(provider, scan.profileId, mode); let snapshot; try { if (mode === 'full' && r.chance(0.95) || CONSOLE.includes(provider)) snapshot = providerSyncSnapshot(provider, found); } catch { snapshot = undefined; }
    return ['commitProviderScan', [provider, found, details(provider, mode), snapshot, r.chance(0.97) ? scan.scanToken : crypto.randomUUID(), r.chance(0.98) ? scan.tabId : 2, r.chance(0.5), CONSOLE.includes(provider) ? r.chance(0.95) ? fingerprint : 'c'.repeat(64) : null]];
  };
  const job = work[GOOGLE_JOB], refresh = work[REFRESH], observed = entry => ({ itemId: entry.id, recordRef: entry.recordRef, queuePosition: 0, sourceUrl: library.providerItems[entry.id]?.metadata.detailUrl ?? `https://www.amazon.com/dp/${library.providerItems[entry.id]?.providerItemId}`, ...r.pick([{ statement: `Collects Alpha (2001) #${1 + Math.floor(r.next() * 4)}-6`, availability: 'statement-found' }, { statement: '', availability: 'no-statement' }]), extractorVersion: 5 });
  const contents = entry => { const value = observed(entry); return { ...value, ...(value.availability === 'statement-found' ? { descriptionBlocks: [{ selector: '#description', text: value.statement }] } : {}) }; };
  const actions = {
    begin, commit, fail: () => { const provider = r.pick(open); return ['failProviderScan', [provider, r.chance(0.95) ? scans[provider].scanToken : 'other', scans[provider].tabId, { code: r.pick(['network', 'signed-out', 'odd']) }]]; }, cancel: () => { const provider = r.pick(open); return ['cancelProviderScan', [provider, r.chance(0.95) ? scans[provider].attemptRef : 'other']]; },
    merge: () => { const provider = r.pick(['steam', 'gog', 'humble', 'fanatical', 'kobo', 'audible']); return [r.pick(['mergeProviderItems', 'mergeProviderItems', 'importUnscopedProviderItems']), [provider, results(provider, library.providers[provider]?.activeProfileId, 'incremental'), { syncMode: 'incremental', quickSyncAt: at }]]; },
    replace: () => { const provider = r.pick(['steam', 'gog', 'kobo', 'audible', 'epic']), found = results(provider, library.providers[provider]?.activeProfileId, 'full'); return ['replaceProviderItems', [provider, found, { syncMode: 'full', fullSyncAt: at }, providerSyncSnapshot(provider, found)]]; },
    select: () => { const account = r.pick(values(library.providerProfiles)); return ['selectProviderProfile', [account.profileId, library.providers[account.provider]?.activeProfileId, r.chance(0.95)]]; }, rename: () => ['renameProviderProfile', [r.pick(Object.keys(library.providerProfiles)), r.pick(['Main', 'Second', 'Another', ''])]], reset: () => ['resetProviderProfileBaseline', [r.pick(Object.keys(library.providerProfiles)), r.chance(0.9)]],
    preview: () => ['previewProviderProfileRemoval', [r.pick(Object.keys(library.providerProfiles))]], remove: async run => { const [id] = [r.pick(Object.keys(library.providerProfiles))], { value } = await run('previewProviderProfileRemoval', [id]); return ['removeProviderProfile', [id, r.chance(0.9) ? value?.dependencyStamp : 'other', r.chance(0.95)]]; }, profiles: () => ['getProviderProfiles', []],
    ensure: () => ['ensurePurchaseAccount', [r.pick(['humble', 'fanatical'])]],
    purchase: async () => { const provider = r.pick(['humble', 'fanatical']), account = r.pick(await purchaseAccounts(library, provider)), n = Math.floor(r.next() * 9), number = () => Math.floor(r.next() * 12), records = [...new Map(Array.from({ length: 1 + n % 4 }, () => { const id = number(); return [id, { providerItemId: provider === 'fanatical' ? `product_${id}` : `purchase_${id}:product:native_${id}`, title: `Synthetic purchase ${id}${r.chance(0.2) ? ' new' : ''}`, mediaType: id % 2 ? 'book' : 'game', metadata: provider === 'fanatical' ? { bundleId: 'bundle_123', bundleTitle: 'Synthetic bundle', authors: ['Synthetic Author'], steamAppId: String(1000 + id) } : { purchaseId: `purchase_${id}`, sourceBundle: 'Synthetic bundle', authors: ['Synthetic Author'] }, purchasedAt: '2026-10-01T00:00:00.000Z', origins: provider === 'fanatical' ? [{ orderRef: 'a'.repeat(64), bundleId: 'bundle_123', bundleTitle: 'Synthetic bundle', purchasedAt: '2026-10-01T00:00:00.000Z', quantity: 1, occurrenceRefs: [] }] : [] }]; })).values()];
      return ['importPurchaseSnapshot', [globalThis.GalacticPurchaseSnapshot.validate({ protocolVersion: 1, provider, snapshotId: `snapshot-${n}`, accountRef: 'source-profile', accountLabel: 'Personal', capturedAt: '2026-12-09T12:00:00Z', scope: 'historical', completeness: 'partial', limitations: [], records }), account ? r.chance(0.95) ? account : { ...account, dependencyStamp: 'other', accountStamp: 'other' } : { newLabel: 'Personal', expectedActiveId: null }]]; },
    evidence: () => ['importPurchaseEvidence', [Array.from({ length: 1 + Math.floor(r.next() * 3) }, () => { const of = r.pick(r.chance(0.7) ? books : items); return { provider: of.provider, title: r.chance(0.8) ? of.title : 'Unknown title', mediaType: of.mediaType, acquiredAt: '2026-11-02', sourceLabel: 'Receipt' }; })]], refresh: () => ['refreshPurchaseEvidence', []],
    apply: () => { const [ref, proposal] = r.pick(entries(library.ownershipProposals)); return ['applyPurchaseEvidence', [ref, r.pick(proposal.recordRefs) ?? item.recordRef, r.chance(0.95), r.chance(0.8) ? library.ownershipReviews[proposal.recordRefs[0]]?.reviewRef ?? null : null]]; }, dismissEvidence: () => ['dismissPurchaseEvidence', [r.pick(Object.keys(library.ownershipProposals))]],
    startGoogle: () => ['startGoogleBooksEnrichmentJob', []], clearGoogle: () => ['clearGoogleBooksEnrichmentJob', []], acquire: () => ['acquireEnrichmentRun', [job.jobId, r.chance(0.3) ? job.runId ?? null : null]], finishGoogle: () => ['finishEnrichmentRun', [job.jobId, job.runId, r.pick(['', 'Limit'])]],
    batch: () => { const ids = job.queue.slice(job.cursor, job.cursor + 1 + Math.floor(r.next() * 3)), refs = new Map(items.map(entry => [entry.recordRef, entry])); return ['commitEnrichmentBatch', [job.jobId, job.runId, r.chance(0.95) ? job.cursor : 0, ids.map(id => { const records = (job.targets[id] ?? []).map(ref => refs.get(ref)); return { canonicalId: id, status: r.pick(['no-match', 'matched', 'review']), recordObservations: records.map(entry => entry && { ref: entry.recordRef, observedAt: entry.observedAt, title: entry.title }), ...(r.chance(0.7) ? { enrichment: googleValue(`v${Math.floor(r.next() * 9)}`) } : {}), candidates: [googleValue('one')] }; })]]; },
    openLibrary: () => ['saveOpenLibraryEnrichment', [[book.id], { source: 'open-library', workKey: `/works/OL${1 + Math.floor(r.next() * 3)}W`, authors: ['Writer'], publishers: ['Publisher'], isbn: ['9780140328721'], approved: true, matchBasis: 'user-selected-work' }, r.chance(0.9) ? [book.recordRef] : ['other']]],
    google: () => { const chosen = [...new Set([book, r.pick(books)])]; return ['saveGoogleBooksEnrichments', [chosen.map(entry => ({ itemIds: [entry.id], recordRefs: [r.chance(0.95) ? entry.recordRef : 'other'], enrichment: googleValue(`v${Math.floor(r.next() * 9)}`, r.chance(0.9) ? entry.metadata.authors : ['Writer']) }))]]; }, hints: () => ['saveGoogleBooksGenreHints', [[{ itemIds: [book.id], hint: { source: 'google-books', confidence: 'author-and-title-stem', candidateVolumeId: 'series', candidateTitle: 'Saga', categories: [r.pick(['Manga', 'Comics'])] } }]]],
    review: () => ['saveEnrichmentReview', [{ recordRefs: [book.recordRef], source: r.pick(['googleBooks', 'openLibrary']), status: 'candidates', title: book.title, candidates: [googleValue('one', book.metadata.authors), googleValue('two', book.metadata.authors)] }]], applyReview: () => ['applyReviewedEnrichments', [[{ reviewId: r.pick(Object.keys(library.enrichmentReviews)), candidateIndex: r.pick([0, 1, 5]), confirmed: r.chance(0.95) }]]], dismissReview: () => r.pick([['dismissEnrichmentReview', [r.pick(Object.keys(library.enrichmentReviews))]], ['dismissEnrichmentReviews', [Object.keys(library.enrichmentReviews).slice(0, 3)]]]),
    undo: () => { const refs = Object.keys(library.enrichmentHistory); return r.pick([['undoEnrichmentSelection', [r.pick(refs)]], ['undoEnrichmentSelections', [refs.slice(-2)]]]); },
    contents: () => { const entry = r.pick(books.filter(value => value.metadata.detailUrl && value.provider === 'kindle')); return ['saveKindleComicContents', [[contents(entry)]]]; }, reparse: () => { const entry = r.pick(books.filter(value => value.metadata.enrichment?.kindleProductComicContents)); return entry && ['reparseKindleContents', [[{ itemId: entry.id, recordRef: entry.recordRef }]]]; },
    kindle: () => ['beginKindleContentsRefresh', [r.pick(['start', 'resume', 'resume']), 1, false, 1]], kindleState: () => ['getKindleContentsRefresh', []], kindleStop: () => ['interruptKindleContentsRefresh', [r.pick([1, null, 2])]],
    kindleCheck: () => ['checkKindleContentsRefreshItem', [refresh.runRef, refresh.leaseRef, refresh.tabId, refresh.cursor]], kindleSave: () => ['commitKindleContentsRefresh', [refresh.queue.slice(refresh.cursor, refresh.cursor + 1 + Math.floor(r.next() * 4)).map((entry, index) => ({ ...contents(entry), queuePosition: refresh.cursor + index })), refresh.runRef, r.chance(0.95) ? refresh.leaseRef : 'other', refresh.tabId]], kindleFinish: () => ['finishKindleContentsRefresh', [refresh.runRef, refresh.leaseRef, refresh.tabId, r.pick(['paused', 'completed', 'aborted', 'interrupted'])]],
    feed: () => ['beginCompanionFeed', [CLIENT, { profileLabel: r.chance(0.9) ? library.providers.humble?.profileLabel ?? 'Main' : 'Wrong', count: r.pick([2, 2, 0]), coverage: r.pick(['complete', 'partial']), sentAt: at }]], removeFeed: () => ['removeCompanionFeed', [r.pick([...Object.keys(library.companionFeeds), CLIENT])]],
  };
  const upload = work[WORK_KEYS[1]]?.[CLIENT]; if (upload) Object.assign(actions, { feedRows: () => ['appendCompanionFeed', [CLIENT, upload.uploadToken, upload.entries.length, [ENTRY(Math.floor(r.next() * 5) * 2 + upload.entries.length)]]], feedEnd: () => ['commitCompanionFeed', [CLIENT, upload.uploadToken]] });
  const names = ['begin', 'begin', 'begin', ...(open.length ? Array(8).fill('commit').concat('fail', 'cancel') : []), 'merge', 'replace', 'select', 'rename', 'reset', 'preview', ...(r.chance(0.3) ? ['remove'] : []), 'profiles', 'ensure', 'purchase', 'purchase', 'evidence', 'refresh', ...(Object.keys(library.ownershipProposals).length ? ['apply', 'apply', 'dismissEvidence'] : []), 'startGoogle', ...(job ? job.runId && job.leaseUntil > Date.now() ? ['finishGoogle', ...Array(6).fill('batch')] : ['clearGoogle', ...Array(6).fill('acquire'), 'batch'] : []), 'openLibrary', 'google', 'google', 'hints', 'review', ...(Object.keys(library.enrichmentReviews).length ? ['applyReview', 'applyReview', 'dismissReview'] : []), ...(Object.keys(library.enrichmentHistory).length ? ['undo', 'undo'] : []), 'contents', 'reparse', 'kindle', 'kindleState', 'kindleStop', ...(refresh?.queue ? ['kindleCheck', 'kindleSave', 'kindleSave', 'kindleSave', 'kindleFinish'] : []), 'feed', 'removeFeed', ...(upload ? ['feedRows', 'feedRows', 'feedRows', 'feedEnd', 'feedEnd'] : [])];
  return actions[focus ?? r.pick(names)];
}
const complete = library => json(inOrder({ canonicalItems: rebuildCanonicalItems(library.providerItems, library.manualMatchDecisions, library.canonicalItems, library.editionSeparations) })).canonicalItems;
/** The same rows of a list, whatever their order in storage. */
const bare = value => { if (!value || typeof value !== 'object') return value; if (value.providerItems || value.format) return 'library'; const { database, revision, changed, format, delta, ...rest } = value; return rest; };

export function mixedLibrary(r, titles) {
  const library = personalLibrary(r, titles), kindle = values(library.providerProfiles).find(entry => entry.provider === 'kindle');
  for (let n = 0; n < 12; n++) { const id = `B${String(n).padStart(9, '0')}`, item = normalizeProviderItem({ provider: 'kindle', profileId: kindle.profileId, providerItemId: id, title: `Collection ${n}`, mediaType: 'book', ownership: 'owned', metadata: { detailUrl: `https://www.amazon.com/dp/${id}`, authors: ['Synthetic Writer'], originType: 'Purchase' } }, '2026-12-20T00:00:00.000Z', { profileKeySpace: kindle.keySpace }); library.providerItems[item.id] = item; }
  for (const provider of ['xbox', 'nintendo', 'epic']) { const other = json(providerSyncLibrary(provider)); Object.assign(library.providerProfiles, other.providerProfiles); Object.assign(library.providers, other.providers); Object.assign(library.providerItems, other.providerItems); }
  for (const account of values(library.providerProfiles)) if (!library.providers[account.provider]?.activeProfileId) library.providers[account.provider] = { ...account.state, activeProfileId: account.profileId, profileLabel: account.nickname };
  return json(inOrder(validateDatabase(inOrder(library))));
}

addGroups({
  /** Random jobs and personal changes: the same answers, errors, libraries and unfinished jobs, one revision each. */
  async jobs({ seed, steps, titles = 60, focus = null }) {
    const r = random(seed), first = mixedLibrary(r, titles), old = await releasedLibrary(first), next = await newLibrary(first), seen = {}; let library = first, reordered = 0;
    for (let step = 1; step <= steps; step++) {
      tick(r.chance(0.03) ? 200000 : 1000); const work = json(await old.work()), both = async (operation, args) => { const expected = await drawing(step, () => outcome(() => old.run(operation, structuredClone(args)))); const actual = await drawing(step, () => outcome(() => next.run(operation, structuredClone(args), { page: step % 2 === 0 }))); return { expected, actual }; };
      const chosen = focus && step % 2 === 0 ? focus : null; let planned; if (!chosen && r.chance(focus ? 0.6 : 0.25)) { const change = await randomPersonalChange(r, library, defaultUiPreferences()); planned = change && !change.operation.endsWith('ComicCoverageMerge') && [change.operation, change.args]; } else { const make = await randomJob(r, library, work, chosen); try { planned = await drawing(0, () => make((operation, args) => outcome(() => old.run(operation, args)))); } catch (error) { if (!(error instanceof TypeError)) throw error; planned = null; } } if (!planned) continue;
      const [operation, args] = planned, about = `seed ${seed}, step ${step}: ${operation} ${JSON.stringify(args).slice(0, 300)}`, { expected, actual } = await both(operation, args), entry = seen[operation] ??= { saved: 0, refused: 0, errors: {} }; if (expected.error === undefined) entry.saved++; else { entry.refused++; entry.errors[expected.error] = (entry.errors[expected.error] ?? 0) + 1; }
      if (expected.native) assert.ok(actual.error, about); else { assert.equal(actual.error, expected.error, about); if (expected.code) assert.equal(actual.code, expected.code, about); }
      let scans = await old.work();
      // From here both have the same start of the scan: the released storage also writes it like this when anything else about the account changes.
      if (values(scans[SCANS_KEY] ?? {}).some(scan => scan.readOnlyStart)) { await old.area.set({ galacticLibraryDatabase: withRunning(old.library(), scans[SCANS_KEY]), [SCANS_KEY]: Object.fromEntries(entries(scans[SCANS_KEY]).map(([provider, scan]) => [provider, lease(scan)])) }); scans = await old.work(); }
      const after = json(old.library()), now = await next.library();
      { if (!equalStoredJson(now.canonicalItems, after.canonicalItems) && !PERSONAL_CHANGES.includes(operation)) {
        // When two titles of one store fit the same edition, the released scan decides by their order of arrival, and decides again at the next save from the
        // stored order. The new storage always uses the stored order, so it must equal that second decision. A new edition has a random reference, so it is compared by its titles.
        const named = editions => json(inOrder(Object.fromEntries(entries(editions).map(([id, edition]) => (library.canonicalItems[id] ? [id, edition] : [edition.providerItemIds.join(), { ...edition, id: 'new' }])))));
        const again = json(inOrder({ canonicalItems: rebuildCanonicalItems(after.providerItems, after.manualMatchDecisions, library.canonicalItems, after.editionSeparations) })).canonicalItems; assert.deepEqual(named(now.canonicalItems), named(again), `${about}: editions in stored order`); after.canonicalItems = now.canonicalItems; reordered++; await old.area.set({ galacticLibraryDatabase: { ...old.library(), canonicalItems: now.canonicalItems } });
      } const { canonicalItems, ...rest } = now, { canonicalItems: editions, ...others } = after; assert.deepEqual(rest, others, `${about}: library`); assert.deepEqual(canonicalItems, editions, `${about}: editions`); } assert.deepEqual(jobsOf(await next.work()), jobsOf(scans), `${about}: unfinished jobs`);
      if (expected.error === undefined && !PERSONAL_CHANGES.includes(operation)) { const found = operation === 'removeCompanionFeed' && step % 2 ? { count: 0 } : bare(expected.value); assert.deepEqual(bare(actual.value), found, `${about}: answer`); if (step % 2 && actual.value?.providerItems) { const { providers, providerProfiles, providerItems } = json(inOrder(actual.value)); assert.deepEqual({ providers, providerProfiles }, { providers: now.providers, providerProfiles: now.providerProfiles }, `${about}: answered accounts`); for (const [id, item] of entries(providerItems)) assert.deepEqual(item, now.providerItems[id], `${about}: answered title`); }; }
      if (step % 10 === 0) assert.deepEqual(complete(now), now.canonicalItems, `${about}: complete calculation`);
      if (step % 50 === 0) { await next.adapter.finishLookupKeys(); await inspect(next); assert.deepEqual(json(inOrder(validateDatabase(structuredClone(now)))), now, 'the library passes the complete validator unchanged'); }
      library = old.library();
    }
    return { steps, titles: values(library.providerItems).length, operations: Object.keys(seen).length, reordered, seen };
  },
});
