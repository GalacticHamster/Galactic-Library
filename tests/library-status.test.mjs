// SPDX-License-Identifier: GPL-3.0-or-later
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { developmentFiles, TEST_PAGE } from '../scripts/package-development.mjs';
import { createRelease } from '../scripts/release.mjs';
import { describeIndexing, describeKept, describeProgress, describeProtection, describeState, storageNotice } from '../src/lib/library-status.js';

for (const target of ['chrome', 'firefox']) test(`the ${target} package holds the new storage and nothing that belongs to tests`, async () => {
  const { files } = await createRelease(undefined, undefined, target); for (const path of ['src/background/library-service.js', 'src/background/library-lifecycle.js', 'src/ui/library-storage-panel.js']) assert.equal(files.has(path), true, path);
  for (const path of [TEST_PAGE, 'src/ui/library-storage.js']) assert.equal(files.has(path), false, path); for (const [path, bytes] of files) if (/\.(?:js|html|json)$/u.test(path)) assert.equal(bytes.includes(TEST_PAGE), false, path);
  assert.match(files.get('src/background/library-service.js').toString('utf8'), /STORAGE_PAGES = \['\/options\.html'\]/u);
});
test('a test version differs only in its name, its Firefox identity and the test page', async () => {
  for (const firefox of [false, true]) {
    const files = await developmentFiles({ firefox }), released = (await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome')).files, manifest = JSON.parse(files.get('manifest.json')); assert.match(manifest.name, /test version/); assert.equal(manifest.key, undefined);
    if (firefox) assert.notEqual(manifest.browser_specific_settings.gecko.id, JSON.parse(released.get('manifest.json')).browser_specific_settings.gecko.id);
    for (const [path, bytes] of released) if (!['manifest.json', 'src/background/library-service.js'].includes(path)) assert.equal(files.get(path).equals(bytes), true, path);
  }
});

const previous = { savedAt: '2026-12-01T00:00:00.000Z', until: '2026-12-31T00:00:00.000Z', items: 1200 }, STATES = ['active', 'old', 'empty', 'prepared', 'prepared-unfinished', 'prepared-legacy', 'prepared-legacy-unfinished', 'clearing', 'unavailable', 'missing', 'damaged', 'newer', 'unknown'];
test('every state has a plain title, a sentence and only known actions', async () => {
  const page = await readFile(new URL('../src/ui/library-storage-panel.js', import.meta.url), 'utf8'), jargon = /indexeddb|database|generation|marker|schema|quarantine|transaction|worker|migrat|checksum|digest|quota/iu;
  for (const status of STATES) for (const copy of [null, previous]) {
    const { title, text, tone, actions } = describeState({ status, previous: copy, items: 1200 }); assert.ok(title && text && ['ok', 'notice', 'problem'].includes(tone), status); assert.doesNotMatch(`${title} ${text}`, jargon, status);
    for (const action of actions) assert.match(page, new RegExp(`(?:\\n    |\\], )'?${action}'?: \\[`, 'u'), `${status}: ${action}`);
    if (tone === 'problem') { assert.ok(actions.includes('restore'), `${status} offers a restore`); assert.ok(actions.includes('clear'), `${status} offers to clear`); assert.match(text, /Nothing was|Later changes|Restore a backup/u, `${status} says what happened to the data`); }
  }
  assert.ok(describeState({ status: 'missing', previous }).actions.includes('restore-previous')); assert.ok(!describeState({ status: 'missing', previous: null }).actions.includes('restore-previous'));
});
test('a failed move says that the library still works', () => {
  const failed = describeState({ status: 'old', items: 3, migration: { failures: 1, error: { code: 'space', message: 'There is not enough browser storage.' } } }); assert.match(failed.text, /You can keep using it as usual/); assert.deepEqual(failed.actions, ['move']);
  assert.deepEqual(describeState({ status: 'old', migration: { error: { code: 'space-copy', message: '' } } }).actions, ['move', 'move-with-backup']);
});
test('a preparation is not called ready while data is still to be deleted, for every older version', () => {
  for (const status of ['prepared-unfinished', 'prepared-legacy-unfinished']) for (const waitUntil of [undefined, '2026-12-27T12:00:00.000Z']) { const state = { status, version: '1.3.1', waitUntil }, shown = describeState(state); assert.match(shown.title, /^Almost ready/u); assert.match(shown.text, waitUntil ? /Do not install it yet\..* finishes by itself/u : /Do not install it yet\. Close all other/u); assert.ok(shown.actions.includes('finish-preparation')); assert.match(storageNotice(state).text, /Do not install it yet/u); }
});
test('a move that is no longer tried by itself says so, and a copy with a removed account is not offered', () => {
  const error = { code: 'gave-up', message: 'It was interrupted.' }; assert.match(describeState({ status: 'old', migration: { paused: true, error } }).text, /no longer tried by itself\. Choose Move now/u); assert.doesNotMatch(describeState({ status: 'old', migration: { paused: false, error } }).text, /no longer/u);
  for (const entry of describeKept({ previous: { ...previous, withheld: true }, leftovers: [{ generation: 'x', items: 1, activatedAt: previous.savedAt, until: null, withheld: true }] })) { assert.equal(entry.withheld, true); assert.match(entry.text, /cannot be used/u); }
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
