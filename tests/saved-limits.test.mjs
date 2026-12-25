// SPDX-License-Identifier: GPL-3.0-or-later
// Whatever saving permits must open again. Versions 1.2.0 and 1.3.0 saved up to 10,000 reading orders and
// 500,000 reminder reviews, but opened at most 1,000 and 100,000. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateReadingOrders, READING_ORDER_LIMITS } from '../src/lib/reading.js';
import { validateReminderReviews, MAX_REMINDER_REVIEWS } from '../src/lib/reminders.js';
import { currentLibrary, preserved, stage, uuid, writerFor, AT } from './downgrade-fixture.mjs';

const KEY = 'galacticLibraryDatabase', order = (n, titles = 0) => [uuid(1000000 + n), { title: `Order ${n}`, revisionRef: uuid(2000000 + n), recordRefs: Array.from({ length: titles }, (_, at) => uuid(5000000 + at)), updatedAt: AT }];
const orders = (count, titles = 0) => Object.fromEntries(Array.from({ length: count }, (_, n) => order(n, titles)));
const reviews = count => Object.fromEntries(Array.from({ length: count }, (_, n) => [`${uuid(3000000 + n)}:activation`, { action: 'dismissed', basis: 'synthetic', until: null, updatedAt: AT }]));
/** A stored library as an affected version left it. */
async function affected({ readingOrders, reminderReviews }) {
  const mem = await currentLibrary(), writer = writerFor(mem), library = structuredClone(await writer.getDatabase());
  if (readingOrders) library.readingOrders = readingOrders; if (reminderReviews) library.reminderReviews = { ...library.reminderReviews, ...reminderReviews }; await writer.restoreDatabase(library);
  return { mem, writer: writerFor(mem), added: structuredClone({ readingOrders: library.readingOrders, reminderReviews: library.reminderReviews }) };
}
const backupOf = async writer => { const { readToken, chunkCount, inline, payload } = await writer.beginChunkedRead('backupExport'); if (inline) return JSON.stringify(payload); let text = ''; for (let index = 0; index < chunkCount; index++) text += (await writer.readChunkedSlice(readToken, index)).chunk; return text; };

test('the complete check accepts exactly what saving permits', () => {
  assert.equal(Object.keys(validateReadingOrders(orders(READING_ORDER_LIMITS.orders))).length, 10000);
  assert.throws(() => validateReadingOrders(orders(READING_ORDER_LIMITS.orders + 1)), /Too many reading orders/);
  assert.equal(READING_ORDER_LIMITS.entries, READING_ORDER_LIMITS.orders * 500, 'every permitted order may be full');
  assert.equal(Object.keys(validateReadingOrders(orders(201, 500))).length, 201);
  assert.equal(Object.keys(validateReminderReviews(reviews(MAX_REMINDER_REVIEWS))).length, 500000);
  assert.throws(() => validateReminderReviews(reviews(MAX_REMINDER_REVIEWS + 1)), /Too many reminder reviews/);
});

for (const [label, parts, older] of [
  ['1,000 reading orders', { readingOrders: orders(1000) }, null], ['1,001 reading orders', { readingOrders: orders(1001) }, /at most 1,000 reading orders\. Yours has 1,001/],
  ['100,000 titles in reading orders', { readingOrders: orders(200, 500) }, null], ['100,500 titles in reading orders', { readingOrders: orders(201, 500) }, /at most 100,000 titles in all reading orders together\. Yours has 100,500/],
  ['more than 100,000 reminder reviews', { readingOrders: orders(1), reminderReviews: reviews(100001) }, /at most 100,000 dismissed or snoozed reminders/],
]) test(`a stored library with ${label} opens, changes, exports and restores`, async () => {
  const { mem, writer, added } = await affected(parts), before = await writer.getDatabase();
  assert.deepEqual(before.readingOrders, added.readingOrders); assert.deepEqual(before.reminderReviews, added.reminderReviews);
  // Another worker start reads the same library again after changes.
  const { orderRef } = await writer.saveReadingOrder(null, 'Added after the update', []); const [first, value] = Object.entries(added.readingOrders)[0]; await writer.saveReadingOrder(first, 'Renamed', value.recordRefs, value.revisionRef);
  const reopened = await writerFor(mem).getDatabase(); assert.equal(reopened.readingOrders[orderRef].title, 'Added after the update'); assert.equal(reopened.readingOrders[first].title, 'Renamed'); assert.equal(Object.keys(reopened.readingOrders).length, Object.keys(added.readingOrders).length + 1);
  await writer.removeReadingOrder(orderRef, reopened.readingOrders[orderRef].revisionRef);
  const text = await backupOf(writer), expected = preserved(await writer.getDatabase()), empty = writerFor(await currentLibrary()); await empty.commitBackupRestore(await stage(empty, text)); assert.deepEqual(preserved(await empty.getDatabase()), expected);
  if (older) await assert.rejects(writer.beginChunkedRead('legacyBackupExport'), older); else assert.ok(await writer.beginChunkedRead('legacyBackupExport'));
  assert.deepEqual(preserved(await writerFor(mem).getDatabase()), expected, 'an export for older versions changes nothing');
});

test('10,000 reading orders open and can be changed, and one more is refused without a change', async () => {
  const { mem, writer, added } = await affected({ readingOrders: orders(10000) }), [ref, value] = Object.entries(added.readingOrders)[5];
  await writer.saveReadingOrder(ref, 'Changed at the limit', [], value.revisionRef); await assert.rejects(writer.saveReadingOrder(null, 'One more', []), /Too many reading orders/);
  const saved = await writerFor(mem).getDatabase(); assert.equal(Object.keys(saved.readingOrders).length, 10000); assert.equal(saved.readingOrders[ref].title, 'Changed at the limit');
});

test('a library above the opening limits of older versions is never prepared for them', async () => {
  const { mem, writer, added } = await affected({ readingOrders: orders(1001) }); await writer.getDatabase();
  const text = await backupOf(writer), token = await stage(writer, text), stored = structuredClone(mem.values[KEY]);
  await assert.rejects(writer.checkDowngradeBackup(token), /1\.3\.0 and earlier can open a library with at most 1,000 reading orders.*Nothing was changed/);
  assert.deepEqual(mem.values[KEY], stored); assert.equal((await writer.getDowngradeState()).prepared, false); assert.equal(Object.keys((await writer.getDatabase()).readingOrders).length, Object.keys(added.readingOrders).length);
});
