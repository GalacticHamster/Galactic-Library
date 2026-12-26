// SPDX-License-Identifier: GPL-3.0-or-later
// Which storage answers which operation, and what happens without a database. The storages themselves are
// checked in real browsers (tests/library-lifecycle.mjs, tests/library-operations.mjs).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLibraryOperations } from '../src/background/library-operations.js';
import { isOlder, registerLibraryService, routeOperations } from '../src/background/library-service.js';
import { PERSONAL_CHANGES } from '../src/background/personal-changes.js';
import { STORAGE_OPERATIONS } from '../src/lib/storage-protocol.js';

const READS = ['getDatabase', 'getCommittedLibraryView', 'beginChunkedRead', 'readChunkedSlice', 'closeChunkedRead'];
/** Not part of the library. They stay in extension storage on purpose, whichever storage holds the library. */
const SETTINGS = ['getUiPreferences', 'saveUiPreferences', 'getShowEnrichmentActions', 'saveShowEnrichmentActions', 'getProviderDiagnosticsEnabled', 'saveProviderDiagnosticsEnabled', 'getAllowedExternalClientIds', 'saveAllowedExternalClientIds', 'addAllowedExternalClientId', 'getReminderNotificationSettings', 'saveReminderNotificationSettings', 'reserveReminderNotification', 'releaseReminderNotification', 'getGoogleBooksApiKey', 'saveGoogleBooksApiKey'];
const recorder = () => { const calls = []; return { calls, writer: { execute: async (operation, args) => { calls.push([operation, args]); return `${operation} answered`; }, runExclusive: work => work(), getQueryDatabase: async () => 'library' } }; };

test('every storage operation has exactly one place in the new storage or is a setting that stays', async () => {
  const source = await readFile(new URL('../src/background/library-service.js', import.meta.url), 'utf8');
  const replacements = [...source.slice(source.indexOf('const REPLACEMENTS = {'), source.indexOf('/** These replace the whole library.')).matchAll(/^ {2}async (\w+)\(/gmu)].map(match => match[1]);
  const places = [...PERSONAL_CHANGES, ...createLibraryOperations({ storage: {}, area: {} }).operations, ...READS, ...replacements, ...SETTINGS];
  assert.equal(replacements.length, 14); assert.equal(new Set(places).size, places.length, 'no operation has two places');
  assert.deepEqual([...places].sort(), [...STORAGE_OPERATIONS].sort());
});

test('without a database in this browser the existing storage does everything', async () => {
  assert.equal(registerLibraryService({ writer: {}, area: {}, ready: Promise.resolve() }), null, 'nothing is registered');
  const { calls, writer } = recorder(), routed = routeOperations(writer);
  for (const operation of STORAGE_OPERATIONS) assert.equal(await routed.execute(operation, ['one']), `${operation} answered`);
  assert.deepEqual(calls.map(([operation]) => operation), [...STORAGE_OPERATIONS]); assert.ok(calls.every(([, args]) => args[0] === 'one'));
  assert.equal(await routed.saveUiPreferences({}), 'saveUiPreferences answered', 'operations are also offered by name');
  assert.equal(await routed.getQueryDatabase(), 'library'); assert.equal(await routed.purchaseLibrary(), 'library');
});

test('errors of the existing storage reach the caller unchanged', async () => {
  const error = Error('Synthetic refusal'), routed = routeOperations({ execute: async () => { throw error; } });
  await assert.rejects(routed.execute('clearDatabase'), found => found === error);
});

test('only versions before 1.4.0 count as older', () => {
  for (const version of ['1.0.7', '1.2.0', '1.3.1', '0.9', '', undefined]) assert.equal(isOlder(version), true, String(version));
  for (const version of ['1.4.0', '1.4.1', '1.10.0', '2.0.0']) assert.equal(isOlder(version), false, version);
});
