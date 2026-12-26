#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// Builds an unpacked development version with the new library storage switched on, for disposable
// browser profiles. The ordinary package never contains these modules (tests/development-build.test.mjs).
//   node scripts/package-development.mjs [--firefox] [--output=<folder>]
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { createRelease, projectRoot, runtimeZip } from './release.mjs';

export const DEVELOPMENT_MODULES = ['src/background/development-storage.js', 'src/background/indexeddb-library.js', 'src/background/library-database.js', 'src/background/library-lifecycle.js', 'src/background/library-repair.js', 'src/background/personal-changes.js', 'src/lib/library-check.js', 'src/lib/library-copy.js', 'src/lib/library-records.js', 'src/lib/library-status.js', 'src/ui/library-storage.js', 'src/background/library-matching.js', 'src/background/library-operations.js', 'src/lib/library-blocks.js', 'src/lib/library-export.js', 'src/lib/title-lookup.js', 'src/ui/library-pages.js', 'src/ui/library-rows.js', 'src/ui/library-summary.js'];
/**
 * Where the packaged pages and the background meet the new storage. Every text must exist exactly once
 * (or `count` times), so a change of the packaged file is noticed when the development build is made.
 */
export const CONNECTIONS = {
  'src/background/service-worker.js': [
    // Every operation of pages, stores, companions and jobs goes to the library that is current.
    ['const storageWriter = createStorageWriter(privateArea,', 'const existingWriter = createStorageWriter(privateArea,'],
    ['downgradeSettleMs: 400 });', 'downgradeSettleMs: 400 });\nconst storageWriter = routeOperations(existingWriter);'],
    // Purchase sharing reads two stores, and a store page reads its own account, not the library.
    ['createPurchaseHandoff({ runtime: chrome.runtime, area: privateArea, writer: storageWriter })', 'createPurchaseHandoff({ runtime: chrome.runtime, area: privateArea, writer: purchaseWriter(storageWriter) })'],
    ['purchaseAccounts(await storageWriter.getQueryDatabase(), provider)', 'purchaseAccounts(await storageWriter.purchaseLibrary(), provider)'],
    ['Boolean((await privateArea.get({ galacticLibraryProviderScans: {} })).galacticLibraryProviderScans[provider])', 'Boolean((await storageWriter.runningScans())[provider])'],
    ['committedIdentityView(database ?? await storageWriter.getQueryDatabase())', 'committedIdentityView(database ?? await storageWriter.purchaseLibrary())'],
    [': getDatabase()).then(database => ({ database }))', ': storageWriter.providerLibrary(request.provider)).then(database => ({ database }))'],
    ["storageWriter.execute('getDatabase', [], timing)", "storageWriter.providerLibrary('kindle')"],
    // Library comparisons of the own pages and of companions, and the reminder notice.
    [`storageWriter.getQueryDatabase()
      .then(database => handleExternalApiRequestAsync(database, { ...request, apiVersion: request.apiVersion ?? 1 }, { cacheImmutableRecords: true, cacheCommittedProjection: true })).then(sendResponse)`, `answerFromRecords({ ...request, apiVersion: request.apiVersion ?? 1 }).then(found => found ?? storageWriter.getQueryDatabase()
      .then(database => handleExternalApiRequestAsync(database, { ...request, apiVersion: request.apiVersion ?? 1 }, { cacheImmutableRecords: true, cacheCommittedProjection: true }))).then(sendResponse)`],
    ['      return storageWriter.getQueryDatabase({ beginSpan,', '      return answerFromRecords(request).then(found => { if (found) { respond(found); return null; } return storageWriter.getQueryDatabase({ beginSpan,'],
    ['        respond(result);\n      });\n    })', '        respond(result);\n      }); });\n    })'],
    ['reconcileReminderNotifications(storageWriter, chrome, notify)', 'reconcileReminderNotifications(reminderSource(storageWriter), chrome, notify)'],
  ],
  'src/ui/options.js': [
    [`from '../lib/storage.js'`, `from './library-pages.js'`, 14],
    [`import {applyMutationDelta} from '../lib/mutation-delta.js';`, `import {applyMutationDelta,followLibrary} from './library-pages.js';`],
    [`from './library-browse.js'`, `from './library-rows.js'`],
    [`import {combinedProviderStates} from '../lib/profile-management.js';`, `import {combinedProviderStates,placeRows,receiptRecords,reminderRecords,withoutTitles,recordsByRef,editionsOf} from './library-rows.js';`],
    [`import {bookReviewCounts,receiptReviewCounts} from './review-status.js';`, `import {bookReviewCounts,receiptReviewCounts} from './library-rows.js';`],
    // Questions about a few records no longer pass through all of them.
    ['const current=new Map(Object.values(database?.providerItems??{}).map(', 'const current=new Map(recordsByRef(database,[...selectedAccessRecords.keys()]).map('],
    ['Object.values(database.providerItems).filter(record=>selectedAccessRecords.has(record.recordRef))', 'recordsByRef(database,[...selectedAccessRecords.keys()])', 2],
    ['Object.values(database?.providerItems??{}).filter(record=>refs.includes(record.recordRef))', 'recordsByRef(database,refs)'],
    ['Object.values(database?.canonicalItems??{}).filter(item=>item.providerItemIds.some(id=>records.some(record=>record.id===id)))', 'editionsOf(database,records)'],
    ['Object.values(database.providerItems).find(record=>record.recordRef===ref)', 'recordsByRef(database,[ref])[0]'],
    [`notice.textContent=!health?'':health.kind`, `notice.textContent=!health?'':health.text?health.text:health.kind`],
    // Filter lists change only with accounts, series or genres; reminders come from few titles; numbers are counted once.
    ['if(browseFacetDatabase===browse.database)return;browseFacetDatabase=browse.database;', 'if(browseFacetDatabase===browse.facets)return;browseFacetDatabase=browse.facets;'],
    ['createRemindersView(database,{', 'createRemindersView(reminderRecords(database),{'],
    ['createPurchaseEvidenceWorkbench(database,{', 'createPurchaseEvidenceWorkbench(receiptRecords(database),{'],
    ['  renderOnboarding(database);', '  renderOnboarding(withoutTitles(database));'],
    ['!Object.keys(database.providerItems).length', '!Object.keys(withoutTitles(database).providerItems).length'],
    ['const canonical=result.matches.map(row=>row.canonical);', 'const canonical=result.matches;'],
    ['const visibleRecords=result.matches.flatMap(row=>row.qualifying);', 'const visibleRecords={length:result.summary.records};'],
    ['const types=new Map();for(const item of canonical)types.set(item.mediaType,(types.get(item.mediaType)??0)+1);', 'const types=result.summary.types;'],
    ['new Set([...result.matches.flatMap(row=>row.addons),...orphanValues].map(value=>value.record.id)).size', 'result.summary.addOns(orphanValues)'],
    // Rows that look the same keep their element.
    ['  items.replaceChildren(...result.rows.map((row) => {', '  placeRows(items,result.rows,{layout:workspace.libraryLayout,filters,expanded:expandedLibraryRows,selected:selectedAccessRecords,information:filters.information},(row) => {'],
    [`    return node;\n  }));\n\n  endSegment?.();endSegment=timing?.begin('options_reviews');`, `    return node;\n  });\n\n  endSegment?.();endSegment=timing?.begin('options_reviews');`],
    ['\nloadLibrary();\n', '\nloadLibrary();\nfollowLibrary({show:next=>{database=next;render();},reload:()=>refresh()});\n'],
  ],
  // The complete check accepts what saving has accepted since 1.2.0 (LIMITS in library-records.js).
  'src/lib/reading.js': [["if(Object.keys(value).length>1000)throw new Error('Too many reading orders.');", "if(Object.keys(value).length>10000)throw new Error('Too many reading orders.');"], [">100000)throw new Error('Reading orders contain too many entries.')", ">5000000)throw new Error('Reading orders contain too many entries.')"]],
  'src/lib/reminders.js': [[">100000)throw new Error('Too many reminder reviews.')", ">500000)throw new Error('Too many reminder reviews.')"]],
  'src/lib/legacy-backup.js': [['export function projectLegacyDatabase(database) {\n', "import { refuseTooLargeForOlder } from './library-records.js';\nexport function projectLegacyDatabase(database) {\n  refuseTooLargeForOlder(database);\n"]],
  'src/ui/popup.js': [[`import { getCommittedLibraryView } from '../lib/storage.js';`, `import { getLibrarySummary as getCommittedLibraryView } from './library-summary.js';`]],
};
export function connected(path, text) {
  for (const [from, to, count = 1] of CONNECTIONS[path]) { const parts = text.split(from); if (parts.length !== count + 1) throw Error(`${path} no longer contains the expected text ${count} time(s), but ${parts.length - 1}: ${from.slice(0, 80)}`); text = parts.join(to); } return text;
}
/** Added to the background of the development build. */
export const WORKER_END = `
// Development build only.
import { answerFromRecords, purchaseWriter, registerDevelopmentStorage, reminderSource, routeOperations } from './development-storage.js';
registerDevelopmentStorage({ writer: existingWriter, area: privateArea, ready: storageReady, onPurchaseSyncInvalidated: events => purchaseSync?.notifyInvalidated(events), onPurchases: () => observePurchaseSync() });
`;
const VERSION = '1.4.0', PAGE = 'library-storage.html';
/** `sameIdentity` keeps the identity of the released add-on, for upgrade and downgrade tests in one disposable profile. */
export async function developmentFiles({ firefox = false, sameIdentity = false } = {}) {
  const files = new Map((await createRelease(projectRoot, undefined, firefox ? 'firefox' : 'chrome')).files), text = async path => (await readFile(resolve(projectRoot, path), 'utf8')).replace(/\r\n?/gu, '\n');
  for (const path of DEVELOPMENT_MODULES) files.set(path, Buffer.from(await text(path))); files.set(PAGE, Buffer.from(await text('src/ui/library-storage.html')));
  const manifest = JSON.parse(files.get('manifest.json')); manifest.version = VERSION; manifest.name = 'Galactic Library (storage development)'; if (manifest.permissions && !manifest.permissions.includes('unlimitedStorage')) manifest.permissions.push('unlimitedStorage');
  if (firefox && !sameIdentity) manifest.browser_specific_settings.gecko.id = 'galactic-library-storage-development@example.invalid';
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  const worker = 'src/background/service-worker.js'; files.set(worker, Buffer.from(connected(worker, files.get(worker).toString('utf8').replace(/\r\n?/gu, '\n')) + WORKER_END));
  for (const path of Object.keys(CONNECTIONS)) if (path !== worker) files.set(path, Buffer.from(connected(path, files.get(path).toString('utf8').replace(/\r\n?/gu, '\n'))));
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
