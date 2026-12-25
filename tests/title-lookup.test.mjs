// SPDX-License-Identifier: GPL-3.0-or-later
// The indexed title lookup must find every record the complete matcher can depend on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { candidateTitleKeys, possibleTitleRelation, presentationTitle } from '../src/lib/title-candidates.js';
import { titleIdentity, identityEvidence } from '../src/lib/identity.js';
import { closeSpelling, findCandidates, lookupEntry, lookupRequest, mainTitles, numberedSeries } from '../src/lib/title-lookup.js';
import { titleKey } from '../src/lib/normalization.js';
import { random } from './storage-contract.js';
import { alteredTitle, seedTitles } from './matching-titles.js';

const KINDS = ['book', 'audiobook', 'game', 'game-addon', 'software', 'movie', 'tv'], policy = globalThis.LibraryMatchingPolicy;
const cases = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'));
const strings = value => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []);
const corpus = async () => [...new Set([...seedTitles, ...strings(await cases('./common-matching-cases.json')), ...strings(await cases('./revision-matching-cases.json'))])].filter(title => title.trim() && title.length < 200);
export function group(entries) { const ends = [], keys = []; for (const entry of entries) { keys.push(...entry.keys); ends.push(keys.length); } return { media: entries.map(e => e.media), base: entries.map(e => e.base), own: entries.map(e => e.own), mask: Uint32Array.from(entries, e => e.mask), length: Uint16Array.from(entries, e => e.length), keys: Uint32Array.from(keys), ends: Uint32Array.from(ends) }; }
const item = (title, mediaType) => ({ title, mediaType, normalizedTitle: titleKey(title), metadata: {} });
const request = (title, mediaType) => lookupRequest({ title, mediaType, evidence: identityEvidence(item(title, mediaType)) });
/** What the matcher accepts as a possible match, apart from its other checks. */
const related = (left, right, kind) => { const numbered = titleIdentity(right, kind); return kind === 'book' && Boolean(numbered.unit) && presentationTitle(numbered.series, 'book') === presentationTitle(left, 'book') || Boolean(possibleTitleRelation(left, right, kind)); };

// The complete comparison is the slow part, so four workers share the rounds.
const PARTS = 4, ROUNDS = 60;
async function relatedRounds(part) {
  const titles = await corpus(); let relations = 0; const reasons = new Set();
  for (let round = part; round < ROUNDS; round += PARTS) {
    const r = random(23 + round);
    const kind = KINDS[round % KINDS.length], stored = [], asked = [];
    for (let n = 0; n < 40; n++) { const title = r.pick(titles); asked.push(r.chance(0.7) ? alteredTitle(r, title) : title); for (let copy = 0; copy < 5; copy++) stored.push(alteredTitle(r, title, copy < 2 ? 1 : 3)); stored.push(r.pick(titles)); }
    const usable = stored.filter(title => title.trim()), questions = asked.filter(title => title.trim());
    const found = findCandidates([group(usable.slice(0, 99).map(title => lookupEntry(item(title, kind)))), group(usable.slice(99).map(title => lookupEntry(item(title, kind))))], questions.map(title => request(title, kind)));
    questions.forEach((title, index) => usable.forEach((other, position) => { const reason = related(title, other, kind); if (!reason) return; relations++; reasons.add(possibleTitleRelation(title, other, kind)); assert.ok(found[index].has(position), `${kind}: "${title}" and "${other}": ${possibleTitleRelation(title, other, kind)}`); }));
  }
  return { relations, reasons: [...reasons] };
}
if (!isMainThread && workerData?.part !== undefined) parentPort.postMessage(await relatedRounds(workerData.part));
else {
test('the copied title rules give the same forms as the originals', async () => {
  const r = random(11), titles = await corpus(), many = [...titles]; for (let n = 0; n < 6000; n++) many.push(alteredTitle(r, r.pick(titles)));
  for (const title of many) for (const kind of KINDS) assert.equal(candidateTitleKeys(title, kind).at(-1).replace(/^primary:/u, ''), mainTitles(title, kind)[0], `${kind}: ${title}`);
  // The series is compared through the decision it leads to.
  for (let n = 0; n < 20000; n++) { const left = r.pick(many), right = r.chance(0.6) ? alteredTitle(r, left) : r.pick(many), kind = r.pick(['book', 'audiobook']); if (policy.numberedCollectionRelation(left, right, kind)) assert.ok(numberedSeries(left, kind) && numberedSeries(left, kind) === numberedSeries(right, kind), `${left} | ${right}`); }
});

test('every related title is found', async () => {
  const parts = await Promise.all(Array.from({ length: PARTS }, (_, part) => new Promise((resolve, reject) => { const worker = new Worker(new URL(import.meta.url), { workerData: { part } }); worker.once('message', resolve); worker.once('error', reject); })));
  const relations = parts.reduce((sum, part) => sum + part.relations, 0), reasons = new Set(parts.flatMap(part => part.reasons));
  assert.ok(relations > 5000, String(relations)); assert.ok(reasons.size >= 10, [...reasons].join(' | '));
});

test('unrelated titles that only share common words are left out', () => {
  const words = 'adventure star world night city dragon'.split(' '), r = random(5), entries = Array.from({ length: 4000 }, (_, n) => lookupEntry(item(`${r.pick(words)} ${r.pick(words)} number${n}`, 'game')));
  const [found] = findCandidates([group(entries)], [request('Star World', 'game')]); assert.ok(found.size < 200, String(found.size));
});

test('small spelling differences', () => {
  assert.ok(closeSpelling('crystal shadows', 'cristal shadows', 1)); assert.ok(!closeSpelling('crystal shadows', 'cristl shadow', 1)); assert.ok(closeSpelling('the great adventure of x', 'the grat adventure of xy', 2));
});
}
