// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Finds the records a match can depend on, without looking at every title.
 *
 * The matcher (matcher.js) stays the only place that decides anything. This module answers one question:
 * which records could the matcher mention, or let influence its answer? Everything else is left out. A
 * record too many costs a little time; a record too few would be a wrong answer. Each rule below is
 * therefore a condition the matcher cannot do without, and tests/title-lookup.test.mjs compares the
 * answers with those of the complete library.
 *
 * Titles are prepared once. What is stored are numbers (32-bit hashes) of the words and shortened forms.
 * Two different texts can share a number; that only adds a record.
 *
 * Not part of the packaged extension until the new storage is activated.
 */
import './matching-policy.js';
import { finishWork } from './cooperative-work.js';
import { identityEvidence, identityKey, titleIdentity } from './identity.js';
import { titleKey } from './normalization.js';
import { presentationTitle } from './title-candidates.js';

const policy = globalThis.LibraryMatchingPolicy;
const normal = value => presentationTitle(value, 'other');
/** FNV-1a. `tag` keeps the different kinds of keys apart. */
export function hash(tag, text) {
  let value = 2166136261; const source = `${tag}:${text}`;
  for (let index = 0; index < source.length; index++) value = Math.imul(value ^ source.charCodeAt(index), 16777619);
  return value >>> 0;
}

// --- The shortened forms of a title. title-candidates.js and matching-policy.js compare them, but do not
// --- export them. The two copies below are compared with the originals in tests/title-lookup.test.mjs.

const EDITION = /\s*(?:[,;:\-\u2013\u2014]\s*)?((?:\d+(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|revised|updated|expanded|annotated|new|deluxe)(?:\s+(?:revised|updated))?\s+(?:edition|ed\.?))\s*$/iu;
/** The main title, and the complete title without edition and catalog wording. */
export function mainTitles(value, kind) {
  let title = String(value ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim();
  const revision = policy.revisionTitleParts(title, kind); if (revision.qualifier) title = revision.base;
  if (kind === 'software') { const version = /^(.*?)\s*(?:[,;:\-\u2013\u2014]\s*)?(?:v(?:ersion)?\.?\s*\d+(?:\.\d+){0,3}|(?:19|20)\d{2})\s*$/iu.exec(title); return [normal(version?.[1]?.trim() || title)]; }
  const strip = () => { const found = EDITION.exec(title); if (found && found.index > 0) title = title.slice(0, found.index).trim(); };
  strip(); const catalog = policy.trailingTitleQualifier(title); if (catalog.qualifier && catalog.base) { title = catalog.base; strip(); }
  const main = /^(.*?)\s*:\s+(.+)$/u.exec(title)?.[1]?.trim() || title;
  return [kind === 'book' ? presentationTitle(main, kind) : normal(main), presentationTitle(title, kind)];
}
const FORMAT = /\s+(?:[\[(]\s*)?(?:digital|digital edition|tp|tpb|hc|paperback|hardcover|trade paperback|pdf|epub|cbz|cbr)(?:\s*[\])])?\s*$/iu;
/** The series of a numbered collection, or null when its wording is not understood. */
export function numberedSeries(value, kind) {
  let title = String(value ?? '').normalize('NFKC').trim(); while (FORMAT.test(title)) title = title.replace(FORMAT, '').trim();
  const match = /^(.*?)\b(?:vol(?:ume)?\.?|book)\s*(\d+(?:\.\d+)?)(?=$|\s|:)/iu.exec(title); if (!match) return presentationTitle(title, kind);
  const tail = title.slice(match[0].length).trim(); if (tail && !tail.startsWith(':')) return null;
  return presentationTitle(match[1].replace(/\(\d{4}(?:\s*[-\u2013\u2014]\s*\d{4})?\)/gu, '').replace(/[,;:\s]+$/u, '').replace(/\s+(?:deluxe|new|revised|updated|expanded|\d+(?:st|nd|rd|th)?)\s+edition$/iu, ''), kind);
}
const withoutAccess = value => value.replace(/\s+(?:preview|sample|excerpt|read now|demo|trial)$/iu, '').trim();
/** A game collection stripped to the name its games can start with. */
const collectionName = value => (/\b(?:collection|trilogy|complete pack|ultimate collection)\b/iu.test(value) ? normal(value).replace(/\b(?:the|complete|ultimate|collection|trilogy|pack)\b/gu, ' ').replace(/\s+/gu, ' ').trim() : '');
const acronym = title => presentationTitle(String(title ?? '').replace(/\b(?:[A-Za-z]\.){2,}[A-Za-z]\.?(?=$|[\s:,\-\u2013\u2014)\]])/gu, value => value.replace(/\./gu, '')), 'game');
const BOOKS = new Set(['book', 'audiobook']), STOP = new Set(['the', 'a', 'an', 'and', 'of', 'to', 'in', 'for', 'with', 'by', 'vol', 'volume', 'edition', 'book', 'game', 'software']);
/** The words compared for a close word match. */
export const comparedWords = text => [...new Set(text.split(' ').filter(word => !STOP.has(word)))];

/** Forms that are equal on both sides of a possible match. */
function sharedForms(title, kind, forms) {
  const own = presentationTitle(title, kind), base = normal(title), keys = [hash('form', base), hash('form', own), hash('form', withoutAccess(base))];
  // Differences of an article, an accent, or the writing of a number.
  for (const form of policy.relatedTitleKeys(title, kind)) keys.push(hash('near', form));
  for (const form of forms) if (form) keys.push(hash('form', form));
  if (BOOKS.has(kind) || kind === 'software') keys.push(hash('form', presentationTitle(policy.revisionTitleParts(title, kind).base, kind)));
  if (BOOKS.has(kind)) {
    const collection = policy.collectionTitleParts(title, kind); if (collection) keys.push(hash('story', `${collection.scope}|${collection.story}`));
    const series = numberedSeries(title, kind); if (series) keys.push(hash('series', series));
  }
  return { keys, own, base };
}
/** One title is the beginning of the other: the first two words, or the only one. */
const beginning = (tag, words) => (words.length > 1 ? hash(`${tag}2`, `${words[0]} ${words[1]}`) : hash(`${tag}1`, words[0] ?? ''));

function identifierKeys(evidence, mediaType) {
  const keys = evidence.isbn.map(isbn => hash('isbn', isbn)); if (evidence.asin) keys.push(hash('asin', evidence.asin));
  if (mediaType === 'game' && evidence.steamAppId) keys.push(hash('steam', evidence.steamAppId)); for (const work of evidence.workIds) keys.push(hash('work', work)); return keys;
}
/** Which letters a title contains, as 32 bits. One changed letter changes at most two of them. */
export function letters(text) { let mask = 0, length = 0; for (const letter of text) { mask |= 1 << (letter.codePointAt(0) % 32); length++; } return { mask: mask >>> 0, length }; }

/**
 * The stored keys of one title. `aliases` are the alternate titles the person entered, `review` the
 * confirmed contents; both can be missing. `extra` adds keys for a purpose of the caller.
 */
export function lookupEntry(item, { aliases = [], review = null, extra = [] } = {}) {
  const kind = item.mediaType, title = item.title, evidence = identityEvidence(item), { keys, own, base } = sharedForms(title, kind, mainTitles(title, kind)), ownWords = own.split(' '), baseWords = base.split(' ');
  for (const form of policy.ownershipTitleKeys(title, kind)) keys.push(hash('form', form));
  if (kind === 'game') { keys.push(hash('acronym', acronym(title))); const collection = collectionName(title); if (collection) keys.push(beginning('pack', collection.split(' '))); }
  keys.push(hash('title', item.normalizedTitle), hash('base', evidence.candidateKey), ...identifierKeys(evidence, kind));
  for (const alias of aliases) keys.push(hash('alias', titleKey(alias)));
  if (kind === 'book') { const numbered = titleIdentity(title, kind); if (numbered.unit) keys.push(hash('issue', presentationTitle(numbered.series, 'book'))); }
  for (const words of base === own ? [ownWords] : [ownWords, baseWords]) { keys.push(hash('start1', words[0] ?? '')); if (words.length > 1) keys.push(beginning('start', words)); else keys.push(hash('only', words[0] ?? '')); }
  const compared = comparedWords(base); if (compared.length >= 3) for (const word of compared) keys.push(hash('word', word));
  for (const series of new Set((review?.entries ?? []).filter(entry => entry.completeness === 'full').map(entry => identityKey(entry.series)))) keys.push(hash('contents', series));
  return { media: kind, base, own: own === base ? '' : own, ...letters(base), keys: Uint32Array.from(new Set([...keys, ...extra])) };
}

/** What a request asks for. `contents` are the entries whose coverage is compared. */
export function lookupRequest({ title, mediaType, evidence, contents = [] }) {
  const { keys, own, base } = sharedForms(title, mediaType, mainTitles(title, mediaType)), ownWords = own.split(' '), baseWords = base.split(' '), starts = [];
  // Answered by the record alone.
  if (mediaType === 'game') keys.push(hash('acronym', acronym(title)));
  keys.push(hash('title', titleKey(title)), hash('alias', titleKey(title)), hash('base', evidence.candidateKey), ...identifierKeys(evidence, mediaType));
  if (mediaType === 'book') keys.push(hash('issue', own));
  // Compared once more with the text of the title.
  for (const words of base === own ? [ownWords] : [ownWords, baseWords]) starts.push(words.length > 1 ? beginning('start', words) : hash('start1', words[0]), hash('only', words[0]));
  if (mediaType === 'game') { starts.push(beginning('pack', baseWords), hash('pack1', baseWords[0])); const collection = collectionName(title).split(' '); if (collection[0]) starts.push(collection.length > 1 ? beginning('start', collection) : hash('start1', collection[0]), hash('only', collection[0])); }
  const words = comparedWords(base);
  return {
    media: mediaType, own, base, collection: mediaType === 'game' ? collectionName(title) : '', ...letters(base), words,
    keys: [...new Set(keys)], starts: [...new Set(starts)], wordKeys: words.length >= 3 ? words.map(word => hash('word', word)) : [],
    contents: [...new Set(contents.filter(entry => entry.completeness !== 'excerpt').map(entry => hash('contents', identityKey(entry.series))))],
  };
}

const startsWithWords = (longer, shorter) => shorter.length > 0 && longer.length > shorter.length && longer.startsWith(shorter) && longer.charCodeAt(shorter.length) === 32;
function oneStartsTheOther(request, own, base) {
  if (startsWithWords(request.own, own) || startsWithWords(own, request.own)) return true;
  if (request.media !== 'game') return false;
  const collection = collectionName(base); const within = (title, name) => Boolean(name) && (title === name || startsWithWords(title, name)); return within(base, request.collection) || within(request.base, collection);
}
function closeWords(words, base) { const other = comparedWords(base); if (Math.min(words.length, other.length) < 3) return false; const own = new Set(words), shared = other.filter(word => own.has(word)).length; return shared / (words.length + other.length - shared) >= 0.8; }
/** At most `limit` letters added, removed or replaced. */
export function closeSpelling(left, right, limit) {
  const a = Array.from(left), b = Array.from(right); if (Math.abs(a.length - b.length) > limit) return false;
  let before = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i]; let least = i; for (let j = 1; j <= b.length; j++) { const value = Math.min(row[j - 1] + 1, before[j] + 1, before[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); row.push(value); if (value < least) least = value; }
    if (least > limit) return false; before = row;
  }
  return before[b.length] <= limit;
}
const bits = value => { let v = value - ((value >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };

/**
 * Searches groups of stored entries. A group holds columns: `media`, `base`, `own` (empty when equal to
 * `base`), `mask`, `length`, all `keys` in one list, and `ends`, the end of each entry in that list.
 * Every group is read once for all requests together. Returns one set of [group, position] numbers per request.
 */
export const findCandidates = (groups, requests) => finishWork(findCandidatesSteps(groups, requests));
/** The same in steps, so that other work of the background is not held up (cooperative-work.js). */
export function* findCandidatesSteps(groups, requests) {
  const wanted = new Map(), seen = new Uint32Array(1 << 15), found = requests.map(() => new Set()), hits = requests.map(() => new Map()), sizes = [];
  const want = (key, use) => { const uses = wanted.get(key); if (uses) uses.push(use); else wanted.set(key, [use]); const bit = (key ^ (key >>> 12)) & 0xfffff; seen[bit >>> 5] |= 1 << (bit & 31); };
  requests.forEach((request, index) => {
    for (const key of [...request.keys, ...request.contents]) want(key, { index, kind: 0 }); for (const key of request.starts) want(key, { index, kind: 1 });
    request.wordKeys.forEach(key => { want(key, { index, kind: 2 }); hits[index].set(key, []); });
    if (request.length >= 7) for (let size = request.length - 2; size <= request.length + 2; size++) (sizes[size] ??= []).push(index);
  });
  const contents = requests.map(request => new Set(request.contents)); let base = 0;
  for (const group of groups) {
    const { keys, ends, media, mask, length } = group; let from = 0;
    for (let position = 0; position < ends.length; position++) {
      const to = ends[position], id = base + position;
      for (let at = from; at < to; at++) {
        const key = keys[at], bit = (key ^ (key >>> 12)) & 0xfffff; if (!(seen[bit >>> 5] & (1 << (bit & 31)))) continue; const uses = wanted.get(key); if (!uses) continue;
        for (const { index, kind } of uses) {
          // Contents may be held by a record of another kind; every other rule compares the same kind only.
          if (requests[index].media !== media[position]) { if (kind === 0 && contents[index].has(key)) found[index].add(id); continue; }
          if (kind === 0) found[index].add(id);
          else if (kind === 1) { if (!found[index].has(id) && oneStartsTheOther(requests[index], group.own[position] || group.base[position], group.base[position])) found[index].add(id); }
          else hits[index].get(key).push(id);
        }
      }
      from = to;
      const near = sizes[length[position]]; if (near) for (const index of near) {
        const request = requests[index]; if (bits((mask[position] ^ request.mask) >>> 0) > 4 || request.media !== media[position]) continue;
        const shortest = Math.min(length[position], request.length); if (shortest < 8) continue; const limit = shortest >= 16 ? 2 : 1;
        if (Math.abs(length[position] - request.length) <= limit && bits((mask[position] ^ request.mask) >>> 0) <= 2 * limit && !found[index].has(id) && closeSpelling(request.base, group.base[position], limit)) found[index].add(id);
      }
    }
    base += ends.length; yield;
  }
  // Four of five words are shared: some words of the request cannot be missing. The rarest are enough.
  const starts = []; let total = 0; for (const group of groups) { starts.push(total); total += group.ends.length; }
  const baseOf = id => { let low = 0, high = starts.length - 1; while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= id) low = middle; else high = middle - 1; } return groups[low].base[id - starts[low]]; };
  for (const [index, request] of requests.entries()) {
    if (!request.wordKeys.length) continue; const lists = [...hits[index].values()].sort((a, b) => a.length - b.length).slice(0, Math.floor(request.words.length * 0.2 + 1e-9) + 1);
    for (const list of lists) for (const id of list) if (!found[index].has(id) && closeWords(request.words, baseOf(id))) found[index].add(id); yield;
  }
  return found;
}
export { identityEvidence };
