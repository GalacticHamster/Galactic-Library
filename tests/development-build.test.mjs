// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { CONNECTIONS, DEVELOPMENT_MODULES, connected, PERSONAL_OPERATIONS, developmentFiles } from '../scripts/package-development.mjs';
import { createRelease } from '../scripts/release.mjs';
import { describeIndexing, describeKept, describeProgress, describeProtection, describeState } from '../src/lib/library-status.js';

for (const target of ['chrome', 'firefox']) test(`the ordinary ${target} package neither contains nor names the new storage`, async () => {
  const { files } = await createRelease(undefined, undefined, target), names = DEVELOPMENT_MODULES.map(path => path.split('/').at(-1));
  for (const path of [...DEVELOPMENT_MODULES, 'library-storage.html']) assert.equal(files.has(path), false, path);
  for (const [path, bytes] of files) if (/\.(?:js|html|json)$/u.test(path)) for (const name of names) assert.equal(bytes.includes(`/${name}`), false, `${path} refers to ${name}`);
});
test('the development build is marked and does not take the identity of the released add-on', async () => {
  for (const firefox of [false, true]) {
    const files = await developmentFiles({ firefox }), released = (await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome')).files, manifest = JSON.parse(files.get('manifest.json')); assert.match(manifest.name, /development/); assert.equal(manifest.key, undefined);
    if (firefox) assert.notEqual(manifest.browser_specific_settings.gecko.id, JSON.parse(released.get('manifest.json')).browser_specific_settings.gecko.id);
    // Everything that is not part of the new storage stays as released.
    for (const [path, bytes] of released) if (path !== 'manifest.json' && !CONNECTIONS[path]) assert.equal(files.get(path).equals(bytes), true, path);
    const packaged = path => connected(path, released.get(path).toString('utf8')); assert.equal(files.get('src/background/service-worker.js').toString('utf8').startsWith(packaged('src/background/service-worker.js').replace(PERSONAL_OPERATIONS, 'createStorageMessageHandler(routePersonalChanges(storageWriter), chrome.runtime)')), true);
    for (const path of Object.keys(CONNECTIONS)) if (path !== 'src/background/service-worker.js') assert.equal(files.get(path).toString('utf8'), packaged(path), path);
  }
});

const previous = { savedAt: '2026-12-01T00:00:00.000Z', until: '2026-12-31T00:00:00.000Z', items: 1200 }, STATES = ['active', 'old', 'empty', 'prepared', 'prepared-unfinished', 'prepared-legacy', 'clearing', 'unavailable', 'missing', 'damaged', 'newer', 'unknown'];
test('every state has a plain title, a sentence and only known actions', async () => {
  const page = await readFile(new URL('../src/ui/library-storage.js', import.meta.url), 'utf8'), jargon = /indexeddb|database|generation|marker|schema|quarantine|transaction|worker|migrat|checksum|digest|quota/iu;
  for (const status of STATES) for (const copy of [null, previous]) {
    const { title, text, tone, actions } = describeState({ status, previous: copy, items: 1200 }); assert.ok(title && text && ['ok', 'notice', 'problem'].includes(tone), status); assert.doesNotMatch(`${title} ${text}`, jargon, status);
    for (const action of actions) assert.match(page, new RegExp(`\\n  '?${action}'?: \\[`, 'u'), `${status}: ${action}`);
    if (tone === 'problem') { assert.ok(actions.includes('restore'), `${status} offers a restore`); assert.ok(actions.includes('clear'), `${status} offers to clear`); assert.match(text, /Nothing was|Later changes|Restore a backup/u, `${status} says what happened to the data`); }
  }
  assert.ok(describeState({ status: 'missing', previous }).actions.includes('restore-previous')); assert.ok(!describeState({ status: 'missing', previous: null }).actions.includes('restore-previous'));
});
test('a failed move says that the library still works', () => {
  const failed = describeState({ status: 'old', items: 3, migration: { failures: 1, error: { code: 'space', message: 'There is not enough browser storage.' } } }); assert.match(failed.text, /You can keep using it as usual/); assert.deepEqual(failed.actions, ['move']);
  assert.deepEqual(describeState({ status: 'old', migration: { error: { code: 'space-copy', message: '' } } }).actions, ['move', 'move-with-backup']);
});
test('progress, kept data and a refused protection are described calmly', () => {
  assert.equal(describeProgress(null), null); assert.deepEqual(describeProgress({ phase: 'copying', done: 250, total: 1000 }), { text: 'Copying your library (25%)', share: 0.25 }); assert.equal(describeProgress({ phase: 'activating', done: null, total: null }).share, null);
  const kept = describeKept({ previous, leftovers: [{ generation: 'x', items: 1, activatedAt: previous.savedAt, until: previous.until }] }); assert.equal(kept.length, 2); assert.match(kept[0].text, /Later changes are not in it/); assert.match(kept[1].text, /1 title\. .*is not used.*deleted on/);
  assert.equal(describeProtection({ protected: true, status: 'active' }), ''); assert.match(describeProtection({ protected: false, status: 'active' }), /Save a backup/);
});
test('unfinished indexing says what works now and what waits', () => {
  const lookup = { ready: false, done: 250, total: 1000, waiting: 0 }; assert.equal(describeIndexing({ status: 'active', lookup: { ...lookup, ready: true } }), ''); assert.equal(describeIndexing({ status: 'old', lookup }), ''); assert.equal(describeIndexing({ status: 'active' }), '');
  assert.match(describeIndexing({ status: 'active', lookup }), /\(25%\)\. You can use and edit your library\./); assert.match(describeIndexing({ status: 'active', lookup: { ...lookup, waiting: 1 } }), /^Your change is waiting and is saved as soon as/);
  assert.doesNotMatch(describeIndexing({ status: 'active', lookup }), /indexeddb|database|lookup|key|transaction|worker/iu);
});
