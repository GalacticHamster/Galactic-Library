// SPDX-License-Identifier: GPL-3.0-or-later
// Deterministic synthetic library shared by both benchmark modes (record references stay random).
import { createEmptyDatabase, normalizeProviderItem, rebuildCanonicalItems } from './src/lib/models.js';
const PROVIDERS = ['steam', 'gog', 'epic', 'kindle', 'kobo', 'audible', 'fanatical', 'humble', 'amazon-video', 'fandango-at-home'];
const MEDIA = { steam: 'game', gog: 'game', epic: 'game', kindle: 'book', kobo: 'book', audible: 'audiobook', fanatical: 'game', humble: 'book', 'amazon-video': 'movie', 'fandango-at-home': 'movie' };
const WORDS = 'shadow crystal iron silent northern emerald ember fallen rising echo hollow silver obsidian amber broken sacred velvet cobalt astral crimson golden ancient storm harbor horizon winter summer atlas chronicle odyssey frontier signal citadel labyrinth nexus sanctum vanguard bastion meridian aurora'.split(' ');
export function random(seed) { let s = seed >>> 0; return () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 4294967296; }; }
const SYLLABLES = 'ka ro mi ten var sol be lun dra fi no ques tor ela gri mon sha pel ur vin'.split(' ');
/** Realistic titles use a large vocabulary with a few common words; dense titles reuse 40 words (worst case for title lookup). */
function vocabulary(r, dense) {
  if (dense) return () => WORDS[Math.floor(r() * WORDS.length)];
  const words = [...WORDS]; for (let i = 0; words.length < 8000; i++) words.push([i % 20, Math.floor(i / 20) % 20, Math.floor(i / 400) % 20].slice(0, i < 400 ? 2 : 3).map(n => SYLLABLES[n]).join(''));
  const limit = Math.log(words.length); return () => words[Math.min(words.length - 1, Math.floor(Math.exp(r() * limit)) - 1 + (r() < 0.5 ? 0 : Math.floor(r() * 40)))];
}
/** About 15% of records repeat a title already held through another store. */
export function records(count, seed, prefix = 'p3', dense = false) {
  const r = random(seed), items = {}, titles = {}, word = vocabulary(r, dense);
  for (let i = 0; i < count; i++) {
    const provider = PROVIDERS[i % PROVIDERS.length], mediaType = MEDIA[provider], held = titles[mediaType] ??= [];
    let title = `${word()} ${word()} ${word()}${dense || i % 3 === 0 ? ' ' + ((i % 200) + 1) : ''}${i % 5 === 0 ? ` Vol. ${(i % 12) + 1}` : ''}`;
    if (held.length > 20 && r() < 0.15) title = held[Math.floor(r() * held.length)]; else held.push(title);
    const n = normalizeProviderItem({ provider, providerItemId: `${prefix}-${i}`, title: title[0].toUpperCase() + title.slice(1), mediaType, ownership: i % 20 === 0 ? 'subscription' : 'owned', metadata: { source: 'bench-' + provider, ...(mediaType === 'book' ? { authors: ['Author ' + (Math.abs(Math.imul(title.length * 31 + title.charCodeAt(3), 7)) % 200)] } : {}) }, acquiredAt: new Date(Date.UTC(2018 + (i % 8), i % 12, 1 + (i % 28))).toISOString() });
    items[n.id] = n;
  }
  return items;
}
export function library(count, seed, dense = false) {
  // Chrome returns stored records in identifier order; use it everywhere so answers compare equal.
  const database = createEmptyDatabase(); database.providerItems = Object.fromEntries(Object.entries(records(count, seed, 'p3', dense)).sort(([a], [b]) => a < b ? -1 : 1));
  database.canonicalItems = rebuildCanonicalItems(database.providerItems); return database;
}
export const queriesFor = (database, count = 200) => {
  // Version 1 of the companion API answers games, books and audiobooks.
  const all = Object.values(database.providerItems).filter(i => ['game', 'book', 'audiobook'].includes(i.mediaType)), step = Math.max(1, Math.floor(all.length / count)); return Array.from({ length: count }, (_, i) => { const item = all[(i * step) % all.length]; return { title: i % 5 === 4 ? item.title + ' Unlisted' : item.title, mediaType: item.mediaType }; }); };
export const round = value => +value.toFixed(value < 10 ? 2 : 1);
export const summary = values => { const s = [...values].sort((a, b) => a - b); return { n: s.length, median: round(s[Math.floor(s.length / 2)]), p95: round(s[Math.min(s.length - 1, Math.ceil(s.length * 0.95) - 1)]), max: round(s.at(-1)) }; };
export const timed = async work => { const t = performance.now(), value = await work(); return [round(performance.now() - t), value]; };
