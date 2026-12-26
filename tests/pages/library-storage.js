// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/** Test page (scripts/package-development.mjs): calls every storage operation directly. Not part of the package. */
import { createLibraryLifecycle } from '../background/library-lifecycle.js';
import { libraryStorageArea } from '../background/private-storage.js';
import { describeIndexing, describeKept, describeProgress, describeProtection, describeState, LIBRARY_STORAGE_MESSAGE } from '../lib/library-status.js';

const element = id => document.getElementById(id), YES = { confirmed: true };
async function call(operation, ...args) {
  const answer = await chrome.runtime.sendMessage({ type: LIBRARY_STORAGE_MESSAGE, operation, args });
  if (!answer?.ok) throw Object.assign(Error(answer?.error?.message ?? 'Galactic Library did not answer. Reload this page.'), { code: answer?.error?.code }); return answer.value;
}
/** Files are read by this page itself, because a large library does not fit into one message. It writes nothing. */
const reader = createLibraryLifecycle({ area: libraryStorageArea(chrome, globalThis.indexedDB), writer: {}, locks: null });
function save(backup, name) {
  const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })); link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}
async function choose() {
  const input = element('file'); input.value = ''; const chosen = new Promise(done => { input.onchange = () => done(input.files[0]); input.oncancel = () => done(null); }); input.click(); const file = await chosen; if (!file) return null;
  const text = await file.text(), { token, maxChunkBytes } = await call('beginRestore', { totalBytes: text.length }); for (let at = 0, index = 0; at < text.length; at += maxChunkBytes, index++) await call('appendRestore', token, index, text.slice(at, at + maxChunkBytes));
  return { token, ...await call('checkRestore', token) };
}
const ask = text => globalThis.confirm(text);
const LATER = 'Your current library is replaced. This cannot be undone.';
const actions = {
  retry: ['Try again', async () => { await call('start'); return 'Checked again.'; }],
  move: ['Move now', async () => { const { moved } = await call('migrate'); void call('finishLookupKeys').catch(() => {}); return moved ? 'Your library has moved. Nothing was lost.' : 'Your library had already moved.'; }],
  'move-with-backup': ['Move without a copy', async () => { const file = await choose(); if (!file) return ''; await call('migrate', { backupToken: file.token }); return 'Your library has moved. Keep the backup.'; }],
  export: ['Save a backup', async () => { const { backup, leftOut } = await reader.exportCurrent(); save(backup, 'galactic-library-backup.json'); return leftOut ? `The backup was handed to your browser. ${leftOut} damaged records are not in it.` : 'The backup was handed to your browser.'; }],
  restore: ['Restore a backup', async () => { const expected = await call('currentToken'), file = await choose(); if (!file || !ask(`Restore ${file.items} titles? ${LATER}`)) return ''; await call('restore', file.token, { ...YES, expected }); void call('finishLookupKeys').catch(() => {}); return 'Your library was replaced from the backup.'; }],
  'restore-previous': ['Restore the earlier copy', async () => { if (!ask(`Return to the earlier copy? Every later change is lost. ${LATER}`)) return ''; await call('restorePrevious', YES); return 'The earlier copy is your library again.'; }],
  repair: ['Check and repair', async () => { const found = await call('previewRepair'); if (!ask(`${found.items} titles are readable. ${found.damaged.length} damaged records would be set aside, not deleted. Repair now?`)) return ''; await call('repair', { ...YES, expected: found.expected }); return 'Your library was repaired.'; }],
  prepare: ['Prepare for an older version', async () => { if (!ask('First save a complete backup and select it in the next step. Do you have a backup of your library as it is now?')) return 'Choose Save a backup first.'; const file = await choose(); if (!file) return ''; try { await call('prepareForOlderVersion', file.token, YES); } catch (error) { if (error.code !== 'too-large-for-older' || !ask('Your library is too large for version 1.3.0, but version 1.3.1 can open it. Prepare it for version 1.3.1? Do not install 1.3.0 afterwards.')) throw error; await call('prepareForOlderVersion', file.token, { ...YES, version: '1.3.1' }); } return ''; }],
  'finish-preparation': ['Finish', async () => ((await call('finishPreparation')) ? '' : 'Another Galactic Library page is still open. Close it and choose Finish again.')],
  'cancel-preparation': ['Keep using this version', async () => { await call('cancelPreparation'); await call('migrate'); return 'Your library is back in the new storage.'; }],
  clear: ['Clear library', async () => { if (!ask('Delete your library, its copies and its settings from this browser? This cannot be undone.')) return ''; const { remaining } = await call('clear', YES); return remaining ? 'Your library was cleared. Close other Galactic Library pages, so that the remaining data can be deleted.' : 'Your library was cleared.'; }],
};
const keptActions = {
  previous: { 'Save as file': async () => { save(await reader.exportPrevious(), 'galactic-library-previous.json'); return 'The file was handed to your browser.'; }, 'Restore': actions['restore-previous'][1], 'Delete now': async () => { if (!ask('Delete this copy?')) return ''; await call('deletePrevious', YES); return 'The copy was deleted.'; } },
  leftover: { 'Save as file': async entry => { save(await reader.exportLeftover(entry.generation), 'galactic-library-unused.json'); return 'The file was handed to your browser.'; }, 'Restore': async entry => { if (!ask(`Use this library again? ${LATER}`)) return ''; await call('restoreLeftover', entry.generation, YES); return 'This is your library again.'; }, 'Delete now': async entry => { if (!ask('Delete this library?')) return ''; await call('deleteLeftover', entry.generation, YES); return 'It was deleted.'; } },
};
let working = false, shown = '';
const button = (label, work, name = '') => { const control = document.createElement('button'); control.type = 'button'; control.textContent = label; if (name) control.dataset.action = name; control.addEventListener('click', () => run(work)); return control; };
function tell(text, problem = false) { const place = element('result'); place.textContent = text; place.hidden = !text; place.dataset.tone = problem ? 'problem' : 'ok'; }
async function run(work) {
  if (working) return; working = true; tell(''); for (const control of document.querySelectorAll('button')) control.disabled = true;
  try { tell(await work()); } catch (error) { tell(error.message, true); } finally { working = false; shown = ''; await refresh(); }
}
async function refresh() {
  let state; try { state = await call('state'); } catch (error) { element('state-title').textContent = 'Galactic Library does not answer'; element('state-text').textContent = error.message; return; }
  const running = describeProgress(state.progress); element('progress').hidden = !running; if (running) { element('progress-text').textContent = running.text; if (running.share === null) element('progress-bar').removeAttribute('value'); else element('progress-bar').value = running.share; }
  const { progress: _progress, ...rest } = state, next = JSON.stringify(rest); if (working || next === shown) return; shown = next;
  const now = describeState(state), kept = describeKept(state); document.body.dataset.status = state.status; element('state-title').textContent = now.title; element('state-text').textContent = now.text; element('protection').textContent = [describeIndexing(state), describeProtection(state)].filter(Boolean).join(' ');
  element('actions').replaceChildren(...(state.busy ? [] : [...new Set([...now.actions, ...(state.status === 'active' ? ['export', 'restore', 'prepare', 'clear'] : [])])].map(name => button(actions[name][0], actions[name][1], name))));
  element('kept').hidden = !kept.length; element('kept-list').replaceChildren(...kept.map(entry => { const card = document.createElement('article'), title = document.createElement('h3'), text = document.createElement('p'), controls = document.createElement('div'); card.className = 'tool-card'; title.textContent = entry.title; text.textContent = entry.text; controls.className = 'actions'; controls.append(...Object.entries(keptActions[entry.kind]).map(([label, work]) => button(label, () => work(entry)))); card.append(title, text, controls); return card; }));
}
await refresh(); setInterval(() => { void refresh(); }, 500);
