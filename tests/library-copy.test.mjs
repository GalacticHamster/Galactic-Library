// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import test from 'node:test';
import { FLUSH_KEY, PROVEN_CHROME, flushIsProven, flushStorage } from '../src/background/storage-flush.js';
import { checkCopy, libraryDigest, packLibrary, unpackLibrary } from '../src/lib/library-copy.js';

const title = n => ({ id: `t${n}`, title: `Título ${n} \u{1F600}`, metadata: { b: n, a: [1, { z: null, y: 'x'.repeat(n % 900) }] } });
const library = (count, reverse = false) => { const numbers = Array.from({ length: count }, (_, n) => n); if (reverse) numbers.reverse(); return { schemaVersion: 14, providers: {}, providerItems: Object.fromEntries(numbers.map(n => [`t${n}`, title(n)])), notes: { 10: 'ten', 9: 'nine', x: undefined } }; };
const shuffled = value => (Array.isArray(value) ? value.map(shuffled) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, entry]) => [key, shuffled(entry)])) : value);

test('equal libraries have one digest whatever the order of their properties, and every difference changes it', async () => {
  const one = library(3000), digest = await libraryDigest(one); assert.equal(await libraryDigest(shuffled(one)), digest); assert.equal(await libraryDigest(JSON.parse(JSON.stringify(one))), digest);
  for (const change of [value => { value.providerItems.t2999.title += ' '; }, value => { delete value.providerItems.t5; }, value => { value.providerItems.t5.metadata.a.reverse(); }, value => { value.providerItems.t5.metadata.b = '5'; }, value => { value.notes = [value.notes]; }, value => { value.extra = {}; }]) { const other = structuredClone(one); change(other); assert.notEqual(await libraryDigest(other), digest, String(change)); }
});
test('a copy is read back completely, and any altered, shortened or lengthened content is refused', async () => {
  const one = library(3000); let visits = 0; const copy = await packLibrary(one, { generation: 'g' }, () => { visits++; }); assert.ok(visits >= 1); assert.equal(copy.size, Buffer.byteLength(JSON.stringify(one))); assert.equal(copy.items, 3000); assert.equal(copy.digest, await libraryDigest(one)); assert.equal(await checkCopy(copy), copy.digest); assert.deepEqual(await unpackLibrary(copy), JSON.parse(JSON.stringify(one)));
  const other = await packLibrary(library(2999), {}), middle = Math.floor(copy.content.length / 2), flipped = copy.content.slice(0, middle) + (copy.content[middle] === 'A' ? 'B' : 'A') + copy.content.slice(middle + 1);
  for (const bad of [{ ...copy, content: flipped }, { ...copy, content: copy.content.slice(0, -8) }, { ...copy, content: other.content }, { ...copy, digest: other.digest }, { ...copy, format: 1 }, null]) { await assert.rejects(checkCopy(bad)); await assert.rejects(unpackLibrary(bad)); }
});
test('only the browsers whose storage was checked count as proven', () => {
  const browser = (version, ...more) => ({ userAgentData: { brands: [{ brand: 'Chromium', version: String(version) }, { brand: 'Not/A)Brand', version: '8' }, ...more.map(brand => ({ brand, version: String(version) }))] } }), known = PROVEN_CHROME[0];
  assert.equal(flushIsProven({}, browser(known, 'Google Chrome')), true); assert.equal(flushIsProven({ flush() {} }, {}), true, 'Firefox has a promise of its own');
  for (const unknown of [browser(Math.max(...PROVEN_CHROME) + 1, 'Google Chrome'), browser(100, 'Google Chrome'), browser(known, 'Microsoft Edge'), {}, undefined, { userAgentData: { brands: [] } }]) assert.equal(flushIsProven({}, unknown), false);
});
test('the flush writes more than the storage collects twice, never the same value, and leaves nothing', async () => {
  const writes = [], values = {}, area = { async set(next) { Object.assign(values, next); writes.push(...Object.values(next)); }, async remove(keys) { for (const key of keys) delete values[key]; } }; await flushStorage(area); await flushStorage(area);
  assert.equal(writes.filter(value => value.length > 4 * 2 ** 20).length, 4); assert.equal(new Set(writes).size, writes.length); assert.equal(FLUSH_KEY in values, false);
});
