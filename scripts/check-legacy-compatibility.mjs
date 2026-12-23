#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Runs the released packages' own code against this version's legacy backup and
// prepared library: restore or open, read, edit, export, scan, then return to this
// version. Opening alone proves nothing, so every step compares stored data.
// Each released version runs in its own process. Synthetic data only.
//
// Usage: node scripts/check-legacy-compatibility.mjs [version ...]
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const self = fileURLToPath(import.meta.url), DB = 'galacticLibraryDatabase', FINGERPRINT = '1'.repeat(64);
if (process.argv[2] === '--released') await released(...process.argv.slice(3)); else await main();

/** Runs inside a released package: only that package's modules are loaded. */
async function released(root, input, output) {
  const load = path => import(pathToFileURL(join(root, path)).href), task = JSON.parse(readFileSync(input, 'utf8')), values = task.values;
  const area = {
    get: async defaults => { const keys = defaults === null ? Object.keys(values) : typeof defaults === 'string' ? [defaults] : Array.isArray(defaults) ? defaults : Object.keys(defaults), out = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? structuredClone(defaults) : {}; for (const key of keys) if (Object.hasOwn(values, key)) out[key] = structuredClone(values[key]); return out; },
    set: async patch => { Object.assign(values, structuredClone(patch)); }, remove: async keys => { for (const key of [keys].flat()) delete values[key]; },
  };
  const { createStorageWriter } = await load('src/background/storage-writer.js'), storage = await load('src/lib/storage.js'), snapshots = await load('src/lib/provider-snapshot.js'), ownership = await load('src/lib/ownership.js');
  const restart = () => createStorageWriter(area, Promise.resolve(), { cacheQuerySnapshots: true, observationCompletions: true });
  let writer = restart(); const steps = {};
  if (task.backup) { const backup = JSON.parse(task.backup); await writer.execute('restoreDatabase', [storage.parseBackup(backup), storage.parseBackupPreferences?.(backup)]); writer = restart(); }
  steps.opened = structuredClone(await writer.execute('getDatabase', [])); steps.stored = structuredClone(values[DB]);
  steps.shown = Object.fromEntries(Object.values(steps.opened.providerItems).map(item => [item.providerItemId, ownership.effectiveOwnershipRecord(item, steps.opened).ownership]));
  // Edit: an alias and a reading state.
  const { revisionRef: _revision, updatedAt: _updated, accessCheckedAt: _checked, ...readingState } = Object.values(steps.opened.readingStates)[0];
  const book = Object.values(steps.opened.providerItems).find(item => item.providerItemId === 'kobo-2'), game = Object.values(steps.opened.providerItems).find(item => item.providerItemId === '730');
  await writer.execute('saveTitleAliases', [game.recordRef, ['Synthetic alias from the older version']]);
  await writer.execute('saveReadingState', [book.recordRef, { ...readingState, status: 'reading' }, null]);
  // Scan: a new purchase through the ordinary confirmed import.
  writer = restart(); await writer.execute('getDatabase', []);
  const items = [{ provider: 'gog', providerItemId: 'gog-later', title: 'Synthetic later purchase', mediaType: 'game', ownership: 'owned' }], label = Object.values(steps.opened.providerProfiles).find(profile => profile.provider === 'gog').nickname;
  const { scanToken } = await writer.execute('beginProviderScan', ['gog', label, 'incremental', false, 41, null, false, null]);
  await writer.execute('commitProviderScan', ['gog', items, { syncMode: 'incremental' }, snapshots.completeProviderSnapshot('gog', items, [snapshots.completedScope('library', 1, 1, 'reported-count')]), scanToken, 41, false, null]);
  writer = restart(); const final = await writer.execute('getDatabase', []); steps.final = structuredClone(final);
  steps.export = JSON.stringify(storage.createBackup(final)); storage.parseBackup(JSON.parse(steps.export));
  writeFileSync(output, JSON.stringify({ values, steps }));
}

async function main() {
  const { currentLibrary, memory, preserved, stage, writerFor, SETTINGS } = await import('../tests/downgrade-fixture.mjs');
  const { exportLegacyBackupFromClient, createBackup, parseBackup } = await import('../src/lib/storage.js');
  const dist = fileURLToPath(new URL('../dist/', import.meta.url)), chosen = process.argv.slice(2), versions = chosen.length ? chosen : ['1.0.0', '1.0.2', '1.0.7', '1.0.8', '1.1.0', '1.2.0'];
  const temporary = mkdtempSync(join(tmpdir(), 'gl-legacy-')), tar = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar';
  const library = await currentLibrary(), full = await writerFor(library).getDatabase(), expected = preserved(full);
  const withoutManning = structuredClone(full), manning = Object.values(withoutManning.providerProfiles).find(profile => profile.provider === 'manning').profileId;
  for (const [id, item] of Object.entries(withoutManning.providerItems)) if (item.profileId === manning) delete withoutManning.providerItems[id];
  delete withoutManning.providerProfiles[manning]; delete withoutManning.providers.manning;
  const run = (root, name, task) => new Promise((done, fail) => {
    const input = join(temporary, name + '.in.json'), output = join(temporary, name + '.out.json'); writeFileSync(input, JSON.stringify(task));
    const child = spawn(process.execPath, [self, '--released', root, input, output], { stdio: ['ignore', 'inherit', 'pipe'], windowsHide: true }); let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; }); child.on('exit', code => code ? fail(Error(`${name}: ${errors.slice(0, 1200)}`)) : done(JSON.parse(readFileSync(output, 'utf8'))));
  });
  const check = (version, route, projected, result, expectedData) => {
    const { opened, stored, final, shown } = result.steps;
    assert.deepEqual(preserved(opened), expectedData, 'every record, identity and saved decision');
    if (route === 'prepared') { assert.deepEqual(stored, projected, 'the older version stores nothing different: no repair on its first read'); assert.deepEqual(opened.providerProfiles, projected.providerProfiles); }
    assert.deepEqual(Object.fromEntries(Object.values(opened.providerItems).map(item => [item.id, item.ownership])), Object.fromEntries(Object.values(projected.providerItems).map(item => [item.id, item.ownership])), 'access states');
    assert.equal(shown['kobo-1'], 'unknown'); assert.equal(shown['kobo-2'], 'owned'); assert.equal(Object.keys(final.readingStates).length, Object.keys(opened.readingStates).length + 1); assert(JSON.stringify(final.titleAliases).includes('Synthetic alias from the older version'));
    assert(Object.values(final.providerItems).some(item => item.providerItemId === 'gog-later')); assert.equal(Object.keys(final.providerItems).length, Object.keys(opened.providerItems).length + 1);
  };
  const returned = (route, final, back) => {
    assert.equal(back.schemaVersion, 14); assert.deepEqual(preserved(back), preserved(final), 'edits and imports made in the older version survive the upgrade');
    for (const item of Object.values(back.providerItems)) assert(item.entitlement, item.providerItemId);
    assert.equal(Object.values(back.providerItems).find(item => item.providerItemId === 'kobo-1').ownership, 'owned');
  };
  let failed = false;
  try {
    await Promise.all(versions.map(async version => {
      try {
        const archive = join(dist, `GalacticLibrary-${version}.zip`); if (!existsSync(archive)) throw Error('finalized package not found');
        const root = join(temporary, version); mkdirSync(root); execFileSync(tar, ['-xf', archive, '-C', root], { windowsHide: true }); writeFileSync(join(root, 'package.json'), '{"type":"module"}');
        const old = version.startsWith('1.0.') && Number(version.split('.')[2]) < 7;
        // Route 1: restore the exported legacy backup into an empty installation.
        const source = old ? memory({}) : library; if (old) await writerFor(source).restoreDatabase(withoutManning);
        const text = await (await exportLegacyBackupFromClient(writerFor(source))).blob.text(), data = old ? preserved(await writerFor(source).getDatabase()) : expected;
        const restored = await run(root, version + '-restore', { values: {}, backup: text }); check(version, 'restore', JSON.parse(text).database, restored, data);
        returned('restore', restored.steps.final, await writerFor(memory(restored.values)).getDatabase()); assert.deepEqual(preserved(parseBackup(JSON.parse(restored.steps.export))), preserved(restored.steps.final));
        console.log(`PASS ${version}: restores the legacy backup, reads, edits, scans and exports it; the result upgrades again`);
        if (old) return;
        // Route 2: the library prepared in place, opened by the older version.
        const mem = memory(structuredClone(library.values)), writer = writerFor(mem), token = await stage(writer, JSON.stringify(createBackup(await writer.getDatabase()))), { digest } = await writer.checkDowngradeBackup(token);
        await writer.prepareLibraryForDowngrade(token, { confirmed: true, expectedDigest: digest });
        const settings = ['galacticPurchaseSync', 'galacticLibraryUiPreferences', ...Object.keys(SETTINGS)], before = structuredClone(mem.values), prepared = await run(root, version + '-prepared', { values: mem.values });
        check(version, 'prepared', before[DB], prepared, expected);
        for (const key of settings) assert.deepEqual(prepared.values[key], before[key], `setting ${key}`);
        const back = memory(prepared.values), current = writerFor(back); returned('prepared', prepared.steps.final, await current.getDatabase()); await current.execute('migrateConsoleAccountBindings');
        for (const key of settings) assert.deepEqual(back.values[key], before[key], `setting ${key} after returning`);
        assert.equal((await current.getDowngradeState()).prepared, false); assert(!JSON.stringify(back.values[DB]).includes(FINGERPRINT)); await current.saveOwnershipPolicy({ allOwned: true });
        console.log(`PASS ${version}: opens the prepared library without repairing it, keeps settings and connections, reads, edits, scans and exports; this version resumes with the changes`);
      } catch (error) { failed = true; console.error(`FAIL ${version}: ${error.stack}`.slice(0, 3000)); }
    }));
  } finally { rmSync(temporary, { recursive: true, force: true }); }
  if (failed) process.exitCode = 1;
}
