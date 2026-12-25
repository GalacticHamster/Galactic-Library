#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Builds an unpacked development version with the new library storage switched on, for disposable
// browser profiles. The ordinary package never contains these modules (tests/development-build.test.mjs).
//   node scripts/package-development.mjs [--firefox] [--output=<folder>]
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createRelease, projectRoot, runtimeZip } from './release.mjs';

export const DEVELOPMENT_MODULES = ['src/background/development-storage.js', 'src/background/indexeddb-library.js', 'src/background/library-database.js', 'src/background/library-lifecycle.js', 'src/background/library-repair.js', 'src/background/personal-changes.js', 'src/lib/library-check.js', 'src/lib/library-copy.js', 'src/lib/library-delta.js', 'src/lib/library-records.js', 'src/lib/library-status.js', 'src/ui/library-storage.js'];
/** The one place where the background receives storage operations from its pages. */
export const PERSONAL_OPERATIONS = 'createStorageMessageHandler(storageWriter, chrome.runtime)';
const VERSION = '1.4.0', PAGE = 'library-storage.html';
/** `sameIdentity` keeps the identity of the released add-on, for upgrade and downgrade tests in one disposable profile. */
export async function developmentFiles({ firefox = false, sameIdentity = false } = {}) {
  const files = new Map((await createRelease(projectRoot, undefined, firefox ? 'firefox' : 'chrome')).files), text = async path => (await readFile(resolve(projectRoot, path), 'utf8')).replace(/\r\n?/gu, '\n');
  for (const path of DEVELOPMENT_MODULES) files.set(path, Buffer.from(await text(path))); files.set(PAGE, Buffer.from(await text('src/ui/library-storage.html')));
  const manifest = JSON.parse(files.get('manifest.json')); manifest.version = VERSION; manifest.name = 'Galactic Library (storage development)'; if (manifest.permissions && !manifest.permissions.includes('unlimitedStorage')) manifest.permissions.push('unlimitedStorage');
  if (firefox && !sameIdentity) manifest.browser_specific_settings.gecko.id = 'galactic-library-storage-development@example.invalid';
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  const worker = 'src/background/service-worker.js', source = files.get(worker).toString('utf8').split(PERSONAL_OPERATIONS); if (source.length !== 2) throw Error('The background no longer registers its storage operations as expected.');
  files.set(worker, Buffer.from(`${source.join(PERSONAL_OPERATIONS.replace('storageWriter', 'routePersonalChanges(storageWriter)'))}\n// Development build only.\nimport { registerDevelopmentStorage, routePersonalChanges } from './development-storage.js';\nregisterDevelopmentStorage({ writer: storageWriter, area: privateArea, ready: storageReady, onPurchaseSyncInvalidated: events => purchaseSync?.notifyInvalidated(events) });\n`));
  return files;
}
export const developmentZip = async options => runtimeZip(await developmentFiles(options));
if (process.argv[1]?.endsWith('package-development.mjs')) {
  const firefox = process.argv.includes('--firefox'), output = resolve(projectRoot, process.argv.find(value => value.startsWith('--output='))?.slice(9) ?? `audit-artifacts/storage-development/${firefox ? 'firefox' : 'chrome'}`), files = await developmentFiles({ firefox });
  // Only a folder this script made before may be replaced.
  const marker = resolve(output, '.storage-development'); let empty = false; try { empty = !(await import('node:fs/promises').then(({ readdir }) => readdir(output))).length; } catch { empty = true; }
  if (!empty) { try { await readFile(marker); } catch { throw Error('The output folder is not empty and was not made by this script. Choose another folder.'); } await rm(output, { recursive: true }); }
  for (const [path, bytes] of files) { const target = resolve(output, path); await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes); } await writeFile(marker, 'Development build. Safe to delete.\n');
  console.log(`Created ${files.size} files in ${output}. Load them in a disposable browser profile only.`);
}
