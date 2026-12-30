#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Unpacks the ordinary package for a disposable browser profile. It is the same extension; only the name says that
// it is a test version, and in Firefox it has its own identity, so that it never opens the library of the installed one.
//   node scripts/package-development.mjs [--firefox] [--output=<folder>]
// Tests also get a page that calls every storage operation directly (tests/pages/library-storage.html).
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createRelease, projectRoot, readRuntimeZip, runtimeZip } from './release.mjs';

export const TEST_PAGE = 'library-storage.html', TEST_GECKO_ID = 'galactic-library-storage-development@example.invalid';
/** GL_CANDIDATE names a folder with finished packages, such as dist/1.4.0-rc1: then exactly those are tested. */
export async function packagedFiles(firefox) {
  if (process.env.GL_RUNTIME_PACKAGE) {
    const files = readRuntimeZip(await readFile(resolve(projectRoot, process.env.GL_RUNTIME_PACKAGE)));
    const manifest = JSON.parse(files.get('manifest.json'));
    if (Boolean(manifest.browser_specific_settings?.gecko) !== firefox) {
      throw new Error(`GL_RUNTIME_PACKAGE must point to the ${firefox ? 'Firefox' : 'Chrome'} archive.`);
    }
    return new Map(files);
  }
  const candidate = process.env.GL_CANDIDATE && (await readdir(resolve(projectRoot, process.env.GL_CANDIDATE))).find(name => name.startsWith('GalacticLibrary-') && name.endsWith('.zip') && name.endsWith('-firefox.zip') === firefox);
  return new Map(candidate ? readRuntimeZip(await readFile(resolve(projectRoot, process.env.GL_CANDIDATE, candidate))) : (await createRelease(projectRoot, undefined, firefox ? 'firefox' : 'chrome')).files);
}
/** `sameIdentity` keeps the identity of the released add-on, for upgrade and downgrade tests in one disposable profile. */
export async function developmentFiles({ firefox = false, sameIdentity = false, testPage = true } = {}) {
  const files = await packagedFiles(firefox), text = async path => (await readFile(resolve(projectRoot, path), 'utf8')).replace(/\r\n?/gu, '\n');
  const manifest = JSON.parse(files.get('manifest.json')); manifest.name = 'Galactic Library (test version)';
  if (firefox && !sameIdentity) manifest.browser_specific_settings.gecko.id = TEST_GECKO_ID;
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  if (!testPage) return files;
  files.set(TEST_PAGE, Buffer.from(await text('tests/pages/library-storage.html'))); files.set('src/ui/library-storage.js', Buffer.from(await text('tests/pages/library-storage.js')));
  // The storage answers only the page of the extension itself. The test page is added to that list.
  const service = 'src/background/library-service.js', before = "const STORAGE_PAGES = ['/options.html'];", content = files.get(service).toString('utf8'); if (content.split(before).length !== 2) throw Error('The list of pages that may manage the storage has changed.');
  files.set(service, Buffer.from(content.replace(before, `const STORAGE_PAGES = ['/options.html', '/${TEST_PAGE}'];`))); return files;
}
export const developmentZip = async options => runtimeZip(await developmentFiles(options));
if (process.argv[1]?.endsWith('package-development.mjs')) {
  const firefox = process.argv.includes('--firefox'), output = resolve(projectRoot, process.argv.find(value => value.startsWith('--output='))?.slice(9) ?? `audit-artifacts/storage-development/${firefox ? 'firefox' : 'chrome'}`), files = await developmentFiles({ firefox, testPage: false });
  // Only a folder this script made before may be replaced.
  const marker = resolve(output, '.storage-development'); let empty = false; try { empty = !(await readdir(output)).length; } catch { empty = true; }
  if (!empty) { try { await readFile(marker); } catch { throw Error('The output folder is not empty and was not made by this script. Choose another folder.'); } await rm(output, { recursive: true }); }
  for (const [path, bytes] of files) { const target = resolve(output, path); await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes); } await writeFile(marker, 'Development build. Safe to delete.\n');
  console.log(`Created ${files.size} files in ${output}. Load them in a disposable browser profile only.`);
}
