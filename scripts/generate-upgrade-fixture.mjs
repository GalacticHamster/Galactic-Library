#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Generate an accumulated-state upgrade fixture by running a *historical* Galactic
// Library implementation (a git worktree of a release tag) through ordinary runtime
// operations: full and repeated unchanged scans (completion receipts), a pending
// observation, an interrupted scan lease, several providers and profiles, legacy
// console bindings, user corrections, a persisted companion reminder feed and an
// interrupted (uncommitted) feed upload. Synthetic titles and identifiers only.
//
// Usage: node scripts/generate-upgrade-fixture.mjs <source-root> <output.json>
import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { join, resolve } from 'node:path';

const [root, output] = process.argv.slice(2);
if (!root || !output) throw Error('Usage: generate-upgrade-fixture.mjs <source-root> <output.json>');
const load = path => import(pathToFileURL(join(resolve(root), path)).href);
const { createStorageWriter } = await load('src/background/storage-writer.js');
const { completeProviderSnapshot, completedScope } = await load('src/lib/provider-snapshot.js');

const values = {};
const area = {
  get: async defaults => { const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults); const out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const k of keys) if (Object.hasOwn(values, k)) out[k] = structuredClone(values[k]); return out; },
  set: async patch => { Object.assign(values, structuredClone(patch)); },
  remove: async keys => { for (const k of [keys].flat()) delete values[k]; },
};
// A service worker restarts often; each step runs in a fresh worker instance like the real runtime.
let writer;
const restart = () => { writer = createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true }); return writer; };
restart();
const FP = { xbox: '1'.repeat(64), nintendo: '2'.repeat(64) };
const game = (provider, n, extra = {}) => ({ provider, providerItemId: String(n), title: `Synthetic upgrade game ${n}`, mediaType: 'game', ownership: 'owned', ...extra });
const xbox = n => ({ provider: 'xbox', providerItemId: '9N000000000' + n, title: `Synthetic console game ${n}`, mediaType: 'game', ownership: 'owned', metadata: { productId: '9N000000000' + n, source: 'xbox-web-library', accessBasis: 'personal-owned-web-catalog', accessTypes: [1] } });
const book = (n, extra = {}) => ({ provider: 'kindle', providerItemId: 'B00000000' + n, title: `Synthetic upgrade book ${n}`, mediaType: 'book', ownership: 'owned', metadata: { authors: ['Synthetic Author'], libraryCategory: 'books' }, ...extra });
const snapshot = (provider, items) => provider === 'kindle'
  ? completeProviderSnapshot('kindle', items, ['books', 'personal-documents'].map(id => { const n = items.filter(i => (i.metadata?.libraryCategory ?? 'books') === id).length; return { ...completedScope(id, n, n, 'reported-count'), duplicateCount: 0 }; }))
  : provider === 'xbox' ? completeProviderSnapshot('xbox', items, [completedScope('owned-web-library', items.length, items.length, 'reported-count')])
    : completeProviderSnapshot(provider, items, [completedScope('library', items.length, items.length, 'reported-count')]);
const steps = [];
async function step(name, work) { restart(); try { await work(); steps.push({ name, ok: true }); } catch (error) { steps.push({ name, ok: false, error: String(error.message).slice(0, 160) }); } }
async function scan(provider, label, mode, items, { switchProfile = false, tab = 1, fp = FP[provider] ?? null } = {}) {
  await writer.getQueryDatabase(); // warm the committed snapshot, as an open Library page does
  const s = await writer.beginProviderScan(provider, label, mode, switchProfile, tab, null, false, fp);
  const effective = s.forceFull ? 'full' : mode;
  // The service worker adds the completion date for the mode, as for a real import.
  const now = new Date().toISOString();
  return writer.commitProviderScan(provider, items, { syncMode: effective, ...(effective === 'full' ? { fullSyncAt: now } : { quickSyncAt: now }) }, effective === 'full' || provider === 'xbox' ? snapshot(provider, items) : undefined, s.scanToken, tab, false, fp);
}
const steam = [game('steam', 620), game('steam', 730), game('steam', 440)], gog = [game('gog', 1), game('gog', 2)], kindle = [book(1), book(2)];
await step('steam full', () => scan('steam', 'Personal', 'full', steam));
await step('gog full', () => scan('gog', 'Personal', 'full', gog));
await step('kindle full', () => scan('kindle', 'Personal', 'full', kindle));
await step('kindle second profile', () => scan('kindle', 'Family', 'full', [book(3)], { switchProfile: true }));
await step('kindle back to first profile', () => scan('kindle', 'Personal', 'incremental', kindle, { switchProfile: true }));
await step('xbox full (legacy console binding)', () => scan('xbox', 'Console', 'full', [xbox(1), xbox(2)]));
const db = () => writer.getDatabase(), ref = async (provider, id) => Object.values((await db()).providerItems).find(i => i.provider === provider && i.providerItemId === id);
await step('title alias', async () => writer.saveTitleAliases((await ref('steam', '620')).recordRef, ['Synthetic alias title']));
await step('ownership review', async () => writer.saveOwnershipReview((await ref('gog', '1')).recordRef, { ownership: 'owned', note: 'Synthetic receipt checked', evidenceDate: '2026-01-01', sourceUrl: '', expiresAt: null }, null));
await step('manual match decision', async () => writer.saveManualMatchDecision({ itemIds: [(await ref('steam', '730')).id, (await ref('gog', '2')).id] }, 'different'));
await step('reading state', async () => writer.saveReadingState((await ref('kindle', 'B000000001')).recordRef, { status: 'reading', progress: 40, downloaded: true, access: 'accessible' }, null));
// Companion reminder feeds (HB): one committed feed, then a later upload that the
// companion began and partly sent but never committed (interrupted transfer).
const COMPANION = 'abcdefghijklmnopabcdefghijklmnop', HUMBLE = [game('humble', 'synthetic-humble-1'), game('humble', 'synthetic-humble-2')];
const entry = n => ({ itemRef: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`, title: `Synthetic reminder ${n}`, mediaType: 'game', keyStatus: 'unrevealed', expiresAt: null, checkedAt: '2026-06-01T00:00:00.000Z', purchaseEvidence: 'confirmed', activationStatus: 'unknown' });
await step('humble full', () => scan('humble', 'Personal', 'full', HUMBLE));
await step('companion feed committed', async () => {
  const { uploadToken } = await writer.beginCompanionFeed(COMPANION, { profileLabel: 'Personal', count: 2, coverage: 'complete', sentAt: '2026-06-01T00:00:00.000Z' });
  await writer.appendCompanionFeed(COMPANION, uploadToken, 0, [entry(1), entry(2)]);
  await writer.commitCompanionFeed(COMPANION, uploadToken);
});
await step('companion feed upload interrupted', async () => {
  const { uploadToken } = await writer.beginCompanionFeed(COMPANION, { profileLabel: 'Personal', count: 3, coverage: 'complete', sentAt: '2026-06-02T00:00:00.000Z' });
  await writer.appendCompanionFeed(COMPANION, uploadToken, 0, [entry(1), entry(3)]);
});
await step('repeated unchanged steam scans (receipts)', async () => { for (let n = 0; n < 3; n++) await scan('steam', 'Personal', 'incremental', steam, { tab: 2 + n }); });
await step('repeated unchanged xbox scans (receipts)', async () => { for (let n = 0; n < 2; n++) await scan('xbox', 'Console', 'incremental', [xbox(1), xbox(2)], { tab: 6 + n }); });
await step('unchanged gog full scan (pending observation)', () => scan('gog', 'Personal', 'full', gog, { tab: 9 }));
await step('interrupted kindle scan lease', () => writer.beginProviderScan('kindle', 'Personal', 'incremental', true, 10, null, false, null));
const observations = values.galacticLibraryObservations;
const summary = {
  steps, schema: values.galacticLibraryDatabase?.schemaVersion, items: Object.keys(values.galacticLibraryDatabase?.providerItems ?? {}).length,
  observations: observations ? { format: observations.format ?? observations.status, kind: observations.kind, packet: Boolean(observations.packet ?? observations.entries), completions: observations.completions?.length ?? 0 } : null,
  leases: Object.keys(values.galacticLibraryProviderScans ?? {}),
  companionFeeds: Object.values(values.galacticLibraryDatabase?.companionFeeds ?? {}).map(feed => feed.entries.length),
  feedUploads: Object.values(values.galacticLibraryCompanionFeedUploads ?? {}).map(upload => ({ count: upload.count, received: upload.entries.length })),
};
await writeFile(output, JSON.stringify({ generator: 'scripts/generate-upgrade-fixture.mjs', source: process.argv[4] ?? 'historical release', summary, stored: values }, null, 1));
console.log(JSON.stringify(summary, null, 1));
