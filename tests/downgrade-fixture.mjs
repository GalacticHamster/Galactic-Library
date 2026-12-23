// SPDX-License-Identifier: GPL-3.0-or-later
// Synthetic library for downgrade and legacy-backup checks: state accumulated by
// the released GL 1.2.0, upgraded by the current writer and then used, so it holds
// every kind of information format 13 cannot represent. Synthetic data only.
import { readFileSync } from 'node:fs';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { completeProviderSnapshot, completedScope } from '../src/lib/provider-snapshot.js';

export const AT = '2026-10-01T00:00:00.000Z', uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const API_KEY = 'AIzaSyntheticDowngradeCanary01234';
export const VERSION = '1.3.0';
/** Settings and connections that must survive a downgrade and its reversal untouched. */
export const SETTINGS = {
  galacticHamsterAppearance: { mode: 'light' }, galacticPurchaseSharing: { version: 1, humble: true, fanatical: false }, googleBooksApiKey: API_KEY,
  galacticLibraryAllowedExternalClientIds: ['abcdefghijklmnopabcdefghijklmnop'], galacticLibraryProviderDiagnostics: true, galacticLibraryReminderNotifications: { enabled: true, lastNotifiedDay: '2026-10-01' },
};
/** In-memory storage whose writes can be failed, lost or interrupted. */
export function memory(values = {}) {
  const state = { dead: false, hook: null, log: [] };
  const mutate = async (op, keys, apply) => {
    if (state.dead) throw Error('Worker stopped');
    const mode = state.hook?.(op, keys) ?? null; state.log.push({ op, keys });
    if (mode === 'reject') throw Error('Storage write failed');
    if (mode === 'crash-before') { state.dead = true; throw Error('Worker stopped'); }
    apply();
    if (mode === 'lost-ack') throw Error('Acknowledgement lost');
    if (mode === 'crash-after') { state.dead = true; throw Error('Worker stopped'); }
  };
  return { values, state, area: {
    get: async defaults => { if (state.dead) throw Error('Worker stopped'); const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults), out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const key of keys) if (Object.hasOwn(values, key)) out[key] = structuredClone(values[key]); return out; },
    set: patch => mutate('set', Object.keys(patch), () => Object.assign(values, structuredClone(patch))),
    remove: keys => mutate('remove', [keys].flat(), () => { for (const key of [keys].flat()) delete values[key]; }),
  } };
}
export const writerFor = (mem, options = {}) => createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true, appVersion: () => VERSION, ...options });

export async function currentLibrary() {
  const { stored } = JSON.parse(readFileSync(new URL('./fixtures/upgrade/gl-1.2.0-accumulated.json', import.meta.url), 'utf8'));
  const mem = memory({ ...structuredClone(stored), ...structuredClone(SETTINGS) });
  let writer = writerFor(mem); await writer.getDatabase(); await writer.execute('migrateConsoleAccountBindings');
  const db = await writer.getDatabase(), entitlement = db.providerItems[Object.keys(db.providerItems)[0]].entitlement;
  const profile = (provider, label) => { const p = Object.values(db.providerProfiles).find(v => v.provider === provider) ?? newProviderProfile(provider, label); db.providerProfiles[p.profileId] = p; if (!db.providers[provider]) { p.state = { connected: true, lastSync: AT, fullSyncAt: AT, syncMode: 'full', recordCount: 1 }; db.providers[provider] = { ...p.state, activeProfileId: p.profileId }; } return p; };
  const add = (provider, providerItemId, title, mediaType, ownership, metadata = {}, extra = {}) => { const p = profile(provider, 'Main'), item = normalizeProviderItem({ provider, profileId: p.profileId, providerItemId, title, mediaType, ownership, metadata, ...extra }, AT, { profileKeySpace: p.keySpace }); db.providerItems[item.id] = item; return item; };
  add('kobo', 'kobo-1', 'Synthetic Kobo shelf book', 'book', 'owned', { source: 'kobo-my-books-library', ownershipBasis: 'library-presence-only' });
  add('kobo', 'kobo-2', 'Synthetic Kobo purchase', 'book', 'owned', { source: 'kobo-my-books-library', ownershipBasis: 'purchase-attribute' });
  add('audible', 'B000000010', 'Synthetic Audible title', 'audiobook', 'unknown', { source: 'audible-library-page' });
  add('epic', 'epic-1', 'Synthetic Epic game', 'game', 'owned', { epicNamespace: 'synthetic-namespace' });
  add('fanatical', 'fan-1', 'Synthetic Fanatical game', 'game', 'owned', { steamAppId: '620', steamAppIdVerified: true });
  add('manning', 'man-1', 'Synthetic Manning book', 'book', 'owned');
  const key = (id, status, extra = {}) => add('humble', id, `Synthetic key ${id}`, 'game', status === 'expired' ? 'expired' : 'owned', { entitlement: 'third-party-key', purchaseId: `order-${id}`, keyType: 'Steam', keyStatus: status, keyCheckedAt: AT, ...extra });
  key('unavailable', 'unavailable'); key('expired', 'expired'); key('revealed', 'revealed'); key('unrevealed', 'unrevealed');
  add('humble', 'direct', 'Synthetic key unavailable', 'game', 'owned', { entitlement: 'direct-download', purchaseId: 'order-unavailable' });
  add('gog', 'gog-multi', 'Synthetic GOG game with two access records', 'game', 'owned', {}, { entitlements: [structuredClone(entitlement), structuredClone(entitlement)] });
  await writer.restoreDatabase(validateDatabase(db));
  Object.assign(mem.values, structuredClone(SETTINGS)); // restore turns notifications off by design
  // Ordinary use after the upgrade: a title missing from one full scan, and an unchanged console scan kept as a pending observation.
  const now = () => new Date().toISOString();
  const scan = async (provider, label, items, tab, fingerprint = null, scope = 'library') => {
    writer = writerFor(mem); await writer.getDatabase(); await writer.getQueryDatabase();
    const { scanToken } = await writer.beginProviderScan(provider, label, 'full', false, tab, null, false, fingerprint);
    await writer.commitProviderScan(provider, items, { syncMode: 'full', fullSyncAt: now() }, completeProviderSnapshot(provider, items, [completedScope(scope, items.length, items.length, 'reported-count')]), scanToken, tab, false, fingerprint);
  };
  await scan('steam', 'Personal', [620, 730].map(n => ({ provider: 'steam', providerItemId: String(n), title: `Synthetic upgrade game ${n}`, mediaType: 'game', ownership: 'owned' })), 31);
  await scan('xbox', 'Console', [1, 2].map(n => ({ provider: 'xbox', providerItemId: `9N000000000${n}`, title: `Synthetic console game ${n}`, mediaType: 'game', ownership: 'owned', metadata: { productId: `9N000000000${n}`, source: 'xbox-web-library', accessBasis: 'personal-owned-web-catalog', accessTypes: [1] } })), 33, '1'.repeat(64), 'owned-web-library');
  mem.values.galacticPurchaseSync = { humble: { id: uuid(1), localId: Object.values((await writer.getDatabase()).providerProfiles).find(p => p.provider === 'humble').profileId, remoteId: uuid(3), peerId: 'abcdefghijklmnopabcdefghijklmnop', confirmed: true, remoteConfirmed: true, pending: false, status: 'synced', epoch: 3 } };
  await writer.saveUiPreferences({ pageSize: 100 });
  mem.state.log.length = 0;
  return mem;
}
/** What a person entered or relies on: identical in every format. */
export function preserved(database) {
  const items = record => [record.id, record.recordRef, record.title, record.provider, record.profileId, record.providerItemId, record.acquiredAt];
  return structuredClone({
    items: Object.values(database.providerItems).map(items).sort(), history: Object.values(database.providerHistory).map(h => [...items(h.item), h.reason]).sort(),
    profiles: Object.values(database.providerProfiles).map(p => [p.profileId, p.provider, p.nickname, p.keySpace]).sort(), canonical: Object.keys(database.canonicalItems).sort(),
    ...Object.fromEntries(['titleAliases', 'readingStates', 'readingOrders', 'reminderReviews', 'ownershipReviews', 'manualMatchDecisions', 'editionSeparations', 'contentReviews', 'companionFeeds', 'ownershipPolicy', 'enrichmentHistory', 'enrichmentReviews', 'ownershipProposals'].map(k => [k, database[k]])),
  });
}
export async function stage(writer, text) {
  const { restoreToken } = await writer.beginBackupRestore({ totalBytes: new TextEncoder().encode(text).length });
  for (let index = 0, step = 1024 * 1024; index * step < text.length; index++) await writer.appendBackupRestoreChunk(restoreToken, index, text.slice(index * step, (index + 1) * step));
  return restoreToken;
}
