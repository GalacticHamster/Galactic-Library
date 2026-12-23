// SPDX-License-Identifier: GPL-3.0-or-later
// Export for an older version: format 13, complete within what that format can
// hold, honest about the rest, and without any change to the installed library.
// Restoring it in the released packages is checked by scripts/check-legacy-compatibility.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { currentLibrary, memory, preserved, writerFor, API_KEY } from './downgrade-fixture.mjs';
import { projectLegacyDatabase, describeLegacyLimits } from '../src/lib/legacy-backup.js';
import { exportLegacyBackupFromClient, exportBackupBlobFromClient, parseBackup, createBackup } from '../src/lib/storage.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { createEmptyDatabase } from '../src/lib/models.js';

test('legacy export: format 13, nothing written, every user decision and identity kept', async () => {
  const mem = await currentLibrary(), before = structuredClone(mem.values), writer = writerFor(mem), current = await writer.getDatabase();
  mem.state.log.length = 0;
  const { blob, notIncluded } = await exportLegacyBackupFromClient(writer), text = await blob.text(), file = JSON.parse(text);
  assert.deepEqual(mem.state.log.filter(w => w.keys.includes(DATABASE_STORAGE_KEY)), []); assert.deepEqual(mem.values, before, 'legacy export changes nothing');
  assert.equal(file.database.schemaVersion, 13); assert.deepEqual(file.legacyExport.notIncluded, notIncluded);
  assert.deepEqual(preserved(file.database), preserved(current));
  for (const word of ['"entitlement":{', '"entitlements"', 'accountBinding', 'missingCandidates', 'epicNamespace', 'steamAppIdVerified', 'sourceAccountFingerprint', '1'.repeat(64), before.galacticLibraryInstallSecret.secretHex, before.galacticLibraryInstallSecret.secretId, API_KEY]) assert(!text.replace(/\s/gu, '').includes(word), word);
  // The normal backup still carries the complete current format.
  const normal = JSON.parse(await (await exportBackupBlobFromClient(writer)).text());
  assert.equal(normal.database.schemaVersion, 14); assert.equal(normal.legacyExport, undefined);
  assert(Object.values(normal.database.providerItems).every(i => i.entitlement)); assert(Object.values(normal.database.providers).some(s => s.missingCandidates));
  // Restoring the legacy file here is an ordinary upgrade.
  assert.deepEqual(preserved(parseBackup(file)), preserved(current));
});

test('legacy export: access states match what older versions store for the same evidence, and evidence is kept', async () => {
  const mem = await currentLibrary(), db = await writerFor(mem).getDatabase(), untouched = structuredClone(db), { database, report } = projectLegacyDatabase(db);
  const access = id => Object.values(database.providerItems).find(i => i.providerItemId === id);
  assert.deepEqual(['kobo-1', 'kobo-2', 'unavailable', 'expired', 'revealed', 'unrevealed', 'direct', 'epic-1', 'B000000010'].map(id => access(id).ownership), ['unknown', 'owned', 'unknown', 'unknown', 'owned', 'owned', 'unknown', 'owned', 'unknown']);
  assert.equal(access('expired').metadata.keyStatus, 'expired'); assert.equal(access('kobo-1').metadata.ownershipBasis, 'library-presence-only');
  assert.deepEqual(db, untouched, 'the source library is not modified');
  assert.equal(report.shownUnconfirmed, 4); assert.equal(report.pendingRemovals, 1); assert.deepEqual(report.consoleAccounts, ['Xbox (Console)']); assert.equal(report.multipleAccessRecords, 1); assert.equal(report.productIdentifiers, 2);
  const lines = describeLegacyLimits(report).join('\n');
  for (const expected of [/4 titles shown as Owned here/, /Xbox \(Console\)/, /1 title waiting for a second scan/, /Versions before 1\.0\.7/]) assert.match(lines, expected);
});

test('legacy export: an empty library and a saved ownership correction are represented as they are', async () => {
  assert.equal(projectLegacyDatabase(createEmptyDatabase()).database.schemaVersion, 13);
  const mem = await currentLibrary(), writer = writerFor(mem), db = await writer.getDatabase(), kobo = Object.values(db.providerItems).find(i => i.providerItemId === 'kobo-1');
  db.ownershipReviews[kobo.recordRef] = { ...Object.values(db.ownershipReviews)[0] };
  assert.equal(projectLegacyDatabase(db).report.shownUnconfirmed, 3, 'a reviewed title keeps its reviewed access');
});

test('a backup from a newer version is refused with a plain explanation', () => {
  const file = createBackup(createEmptyDatabase()); file.database.schemaVersion = 15;
  assert.throws(() => parseBackup(file), /made by a newer version of Galactic Library.*Your library was not changed/);
  assert(memory());
});
