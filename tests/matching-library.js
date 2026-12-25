// SPDX-License-Identifier: GPL-3.0-or-later
// A library that is difficult to match, and the requests of a store page for it. Synthetic data only.
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { titleKey } from '../src/lib/normalization.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { alteredTitle, seedTitles } from './matching-titles.js';

const AT = '2026-12-20T10:00:00.000Z', PROVIDER_MEDIA = { steam: ['game', 'game', 'game-addon'], gog: ['game'], epic: ['game'], humble: ['game', 'book', 'software'], fanatical: ['game', 'book', 'software'], kobo: ['book'], kindle: ['book'], audible: ['audiobook'], 'amazon-video': ['movie', 'tv'], 'fandango-at-home': ['movie'] };
const ISBNS = ['9780306406157', '9780140328721', '9780261103573', '9780547928227'], AUTHORS = ['Ada Writer', 'Ben Author', 'Ada Writer; Ben Author'], uuid = r => `${Math.floor(r.next() * 2 ** 32).toString(16).padStart(8, '0')}-0000-4000-8000-${Math.floor(r.next() * 2 ** 48).toString(16).padStart(12, '0')}`;
const contents = (r, series) => Array.from({ length: 1 + Math.floor(r.next() * 4) }, (_, n) => ({ series: r.chance(0.2) ? `${series} (2014)` : series, run: r.chance(0.3) ? '2014' : '', unitType: r.pick(['issue', 'issue', 'volume', 'annual', 'component']), number: String(n + 1), language: r.pick(['', 'en']), completeness: r.chance(0.85) ? 'full' : 'excerpt' }));
const inOrder = value => Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
const SERIES = ['Amber Knights', 'Star Harbor', 'Hollow Citadel', 'Winter Chronicle', 'Ember Echo'];

/** A title without a single letter or digit cannot be saved. */
const usableTitle = r => { for (;;) { const title = r.chance(0.35) ? r.pick(seedTitles) : alteredTitle(r, r.pick(seedTitles)); if (titleKey(title)) return title; } };

export function matchingLibrary(r, count) {
  const database = createEmptyDatabase(), accounts = Object.keys(PROVIDER_MEDIA).flatMap(provider => [newProviderProfile(provider, 'Main', true), ...(r.chance(0.3) ? [newProviderProfile(provider, 'Second')] : [])]); for (const account of accounts) database.providerProfiles[account.profileId] = account;
  const make = (n, title = usableTitle(r)) => {
    const account = r.pick(accounts), mediaType = r.pick(PROVIDER_MEDIA[account.provider]), book = ['book', 'audiobook'].includes(mediaType), sale = ['humble', 'fanatical'].includes(account.provider);
    const metadata = { ...(book && r.chance(0.4) ? { isbn: r.pick(ISBNS) } : {}), ...(r.chance(0.5) && book ? { authors: r.pick(AUTHORS).split('; ') } : {}), ...(mediaType === 'game' && r.chance(0.3) ? { steamAppId: String(600 + Math.floor(r.next() * 20)), steamAppIdVerified: r.chance(0.7) } : {}), ...(r.chance(0.15) ? { releaseYear: 2000 + Math.floor(r.next() * 4) } : {}), ...(book && r.chance(0.1) ? { workId: `OL${Math.floor(r.next() * 5)}W` } : {}), ...(sale && !book && r.chance(0.5) ? { entitlement: 'third-party-key', keyStatus: r.pick(['expired', 'revealed', 'unrevealed']) } : {}), ...(mediaType === 'game-addon' ? { parentProviderItemId: String(700 + Math.floor(r.next() * 20)) } : {}) };
    const native = account.provider === 'steam' && mediaType === 'game' ? String(100000 + n) : `m-${n}`;
    return normalizeProviderItem({ provider: account.provider, profileId: account.profileId, providerItemId: native, title, mediaType, ownership: r.pick(['owned', 'owned', 'owned', 'subscription', 'unknown', 'borrowed', 'returned']), metadata, acquiredAt: AT }, AT, { profileKeySpace: account.keySpace });
  };
  for (let n = 0; n < count; n++) { const item = make(n); database.providerItems[item.id] = item; }
  const items = Object.values(database.providerItems), alike = item => r.pick(items.filter(other => other !== item && other.mediaType === item.mediaType)), some = n => Array.from({ length: n }, () => r.pick(items));
  for (const item of some(count / 12)) { const other = alike(item); if (!other) continue; const itemIds = [item.id, other.id].sort(); database.manualMatchDecisions[itemIds.join('\u0000')] = { itemIds, decision: r.pick(['same-edition', 'same-work', 'same', 'different']), reviewedAt: AT }; }
  for (const item of some(count / 60)) { const others = [...new Set([alike(item), alike(item)])].filter(Boolean); if (others.length) database.editionSeparations[uuid(r)] = { itemId: item.id, otherItemIds: others.map(other => other.id), updatedAt: AT }; }
  for (const item of some(count / 15)) database.titleAliases[item.recordRef] = { titles: [r.chance(0.5) ? r.pick(seedTitles) : alteredTitle(r, r.pick(seedTitles))], note: '', updatedAt: AT };
  for (const item of some(count / 15)) database.ownershipReviews[item.recordRef] = { reviewRef: uuid(r), ownership: r.pick(['owned', 'returned', 'unknown', 'borrowed']), source: 'user-correction', note: '', evidenceDate: null, confirmedAt: AT, sourceUrl: '', expiresAt: null };
  for (const item of some(count / 6)) if (item.mediaType !== 'movie') database.contentReviews[item.id] = { entries: contents(r, r.pick(SERIES)), statement: '', sourceUrl: '', source: 'manual-review', verifiedAt: AT };
  for (let n = 0; n < count / 8; n++) { const item = r.chance(0.2) ? { ...r.pick(items), recordRef: crypto.randomUUID() } : make(count + n); database.providerHistory[item.recordRef] = { item, profileLabel: 'Main', missingSince: AT, reason: r.pick(['missing-from-complete-scan', 'missing-from-complete-scan', 'profile-switch']) }; }
  database.ownershipPolicy = { allOwned: r.chance(0.15), providers: r.chance(0.3) ? { humble: true } : {} };
  const valid = validateDatabase(database); return Object.fromEntries(Object.entries(valid).map(([name, value]) => [name, value && typeof value === 'object' && !Array.isArray(value) ? inOrder(value) : value]));
}

/** Half of the requests follow titles of the library, the rest are only similar. */
export function matchingRequest(r, library, count, apiVersion = r.pick([1, 2])) {
  const items = Object.values(library.providerItems), media = apiVersion === 1 ? ['game', 'book', 'audiobook', 'software'] : ['game', 'book', 'audiobook', 'software', 'movie', 'tv', 'game-addon'];
  return { type: 'MATCH_ITEMS', apiVersion, items: Array.from({ length: count }, (_, n) => {
    const held = r.pick(items), title = r.chance(0.5) ? r.chance(0.4) ? held.title : alteredTitle(r, held.title) : alteredTitle(r, r.pick(seedTitles), 3), mediaType = media.includes(held.mediaType) && r.chance(0.8) ? held.mediaType : r.pick(media), book = mediaType === 'book' || mediaType === 'audiobook';
    const identifiers = { ...(book && r.chance(0.25) ? { isbn: r.pick(ISBNS) } : {}), ...(book && r.chance(0.1) ? { workId: `OL${Math.floor(r.next() * 5)}W` } : {}), ...(book && r.chance(0.05) ? { asin: 'B00TEST' + Math.floor(r.next() * 3) } : {}), ...(apiVersion === 2 && mediaType === 'game' && r.chance(0.3) ? { steamAppId: r.chance(0.5) ? 600 + Math.floor(r.next() * 20) : String(held.metadata.steamAppId ?? 601) } : {}) };
    return { requestId: `r${n}`, title: title.slice(0, 500), mediaType, ...(Object.keys(identifiers).length ? { identifiers } : {}), ...(book && r.chance(0.3) ? { authors: r.pick(AUTHORS).split('; ') } : {}), ...(r.chance(0.1) ? { excludeProviders: ['steam', 'kindle'] } : {}), ...(book && r.chance(0.2) ? { contents: contents(r, r.pick(SERIES)), contentsComplete: r.chance(0.6) } : {}), ...(apiVersion === 2 && r.chance(0.15) ? { attributes: { releaseYear: 2000 + Math.floor(r.next() * 4) } } : {}), ...(apiVersion === 2 && r.chance(0.02) ? { mediaType: 'unknown-kind' } : {}) };
  }) };
}
