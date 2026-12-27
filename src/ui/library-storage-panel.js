// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Settings, Library storage: how the library is stored, what is still happening, and what a person can do about it.
 * Restore, Clear and Prepare for an older version keep their own controls beside it. The background decides
 * everything; this page only shows it and asks.
 */
import { LIBRARY_STORAGE_CHANGED_MESSAGE, LIBRARY_STORAGE_MESSAGE } from '../lib/library-status.js';
import { describeIndexing, describeKept, describeProgress, describeProtection, describeState, storageNotice } from '../lib/library-status.js';
import { streamFileChunks } from './backup-restore.js';
import { createConfirmation } from './confirmation.js';
import { createOperation } from './operation-feedback.js';

const YES = { confirmed: true };
export async function callStorage(operation, ...args) {
  const answer = await chrome.runtime.sendMessage({ type: LIBRARY_STORAGE_MESSAGE, operation, args });
  if (!answer?.ok) throw Object.assign(Error(answer?.error?.message ?? 'Galactic Library did not answer. Reload this page.'), { code: answer?.error?.code }); return answer.value;
}
const element = (tag, text = '', attributes = {}) => Object.assign(document.createElement(tag), { textContent: text }, attributes);

/**
 * `reload()` reads the library again. `restore` and `clear` are the existing controls. `saveCopy(kind, generation)`
 * hands a kept library to the browser as a file. `damagedRecords()`: the page found records it could not read. `canStart()`: no other replacement of the library is running.
 */
export function bindLibraryStorage({ panel, notice, reload, restore, clear, saveCopy, openSettings, canStart = () => true, damagedRecords = () => false, call = callStorage, prompt = createConfirmation }) {
  const title = panel.querySelector('[data-storage-title]'), text = panel.querySelector('[data-storage-text]'), more = panel.querySelector('[data-storage-more]'), progress = panel.querySelector('[data-storage-progress]'), bar = panel.querySelector('progress'), controls = panel.querySelector('[data-storage-actions]'), kept = panel.querySelector('[data-storage-kept]'), status = panel.querySelector('[data-storage-status]'), file = panel.querySelector('input[type=file]');
  const operation = createOperation({ id: 'library-storage', name: 'Working on your library...', status }); let shown = '', reading = null, again = false, timer = null, state = null;
  const ask = (heading, message, confirmLabel) => prompt({ title: heading, message, confirmLabel }).result, REPLACED = 'Your current library is replaced. This cannot be undone. Export a backup first if you might need it.';
  async function selectBackup(context) {
    file.value = ''; const chosen = new Promise(done => { file.onchange = () => done(file.files[0] ?? null); file.oncancel = () => done(null); }); file.click(); const selected = await chosen; if (!selected) return null;
    await context.phase('Reading backup...'); const { token, maxChunkBytes } = await call('beginRestore', { totalBytes: Math.max(1, selected.size) });
    await streamFileChunks(selected, maxChunkBytes, (index, chunk) => call('appendRestore', token, index, chunk), () => false); return token;
  }
  const moved = answer => (answer?.moved ? 'Your library now uses the faster storage. Nothing was left out.' : 'Your library already uses the faster storage.');
  const actions = {
    retry: ['Try again', async () => { await call('start'); return 'Checked again.'; }],
    move: ['Move now', async () => moved(await call('migrate'))],
    'move-with-backup': ['Continue without a copy', async context => { const token = await selectBackup(context); return token ? `${moved(await call('migrate', { backupToken: token }))} Keep the backup.` : null; }],
    restore: ['Restore backup', restore], clear: ['Clear local library', clear],
    'restore-previous': ['Use the earlier copy', async () => (await ask('Use the earlier copy?', `Every change made after it is lost. ${REPLACED}`, 'Use the earlier copy') ? (await call('restorePrevious', YES), 'The earlier copy is your library again.') : null)],
    repair: ['Check and repair', async () => { const found = await call('previewRepair'); return await ask('Repair your library?', `${found.items.toLocaleString()} titles can be read. ${found.damaged.length.toLocaleString()} damaged records are set aside, not deleted.`, 'Repair library') ? (await call('repair', { ...YES, expected: found.expected }), 'Your library was repaired.') : null; }],
    'finish-preparation': ['Finish', async () => { if (await call('finishPreparation')) return 'Finished. You can install the older version now.'; if ((await call('state')).waitUntil) throw Error('Your browser is still saving. This finishes by itself after about two minutes. Do not install the older version yet.'); throw Error('Another Galactic Library page is still open. Close it, then choose Finish again.'); }],
    'cancel-preparation': ['Keep using this version', async () => { await call('cancelPreparation'); await call('migrate'); return 'Your complete library is used by this version again.'; }],
  };
  const keptActions = {
    previous: [['Save as file', async () => { await saveCopy('previous'); return 'The file was handed to your browser.'; }], ['Use this copy', actions['restore-previous'][1]], ['Delete now', async () => (await ask('Delete this copy?', 'Your current library stays as it is.', 'Delete copy') ? (await call('deletePrevious', YES), 'The copy was deleted.') : null)]],
    leftover: [['Save as file', async (_context, { generation }) => { await saveCopy('leftover', generation); return 'The file was handed to your browser.'; }], ['Use this library', async (_context, { generation }) => (await ask('Use this library again?', REPLACED, 'Use this library') ? (await call('restoreLeftover', generation, YES), 'This is your library again.') : null)], ['Delete now', async (_context, { generation }) => (await ask('Delete this library?', 'Your current library stays as it is.', 'Delete library') ? (await call('deleteLeftover', generation, YES), 'It was deleted.') : null)]],
  };
  const CHANGES = new Set(['Move now', 'Continue without a copy', 'Use the earlier copy', 'Check and repair', 'Keep using this version', 'Use this copy', 'Use this library', 'Try again']);
  function button(label, work, entry) {
    const control = element('button', label, { type: 'button', className: ['Delete now', 'Clear local library'].includes(label) ? 'danger' : entry ? 'secondary' : '' });
    control.addEventListener('click', () => {
      if ([restore, clear].includes(work)) { work(); return; } if (operation.busy) return; if (!canStart()) { status.textContent = 'Wait for the current backup, restore or clear to finish, then try again.'; return; }
      void operation.run(async context => { const message = await work(context, entry); if (message === null) return { cancelled: true, message: 'Cancelled. Nothing was changed.' }; if (CHANGES.has(label)) await reload().catch(() => {}); return { message }; }, { success: result => result.message }).catch(() => {}).finally(() => { shown = ''; void refresh(); });
    }); return control;
  }
  function drawProgress(value) {
    const running = describeProgress(value); progress.hidden = !running; if (running) { progress.querySelector('p').textContent = running.text; if (running.share === null) bar.removeAttribute('value'); else bar.value = running.share; }
    const message = storageNotice(state, value); notice.hidden = !message; if (!message) return;
    notice.querySelector('span').textContent = message.text; notice.querySelector('button').hidden = !message.settings;
  }
  function draw() {
    drawProgress(state.progress); const { progress: _progress, ...rest } = state, next = JSON.stringify(rest); if (next === shown || operation.busy) return; shown = next;
    const now = describeState(state); panel.dataset.status = state.status; title.textContent = now.title; text.textContent = now.text; more.textContent = [describeIndexing(state), describeProtection(state)].filter(Boolean).join(' '); more.hidden = !more.textContent;
    controls.replaceChildren(...(state.busy ? [] : now.actions.filter(name => actions[name]).map(name => { const control = button(actions[name][0], actions[name][1]); control.dataset.storageAction = name; return control; })));
    const entries = describeKept(state); kept.hidden = !entries.length;
    kept.querySelector('div').replaceChildren(...entries.map(entry => { const card = element('article', '', { className: 'tool-card' }), row = element('p', '', { className: 'actions' }); row.append(...keptActions[entry.kind].filter(([label]) => !entry.withheld || label === 'Delete now').map(([label, work]) => button(label, work, entry))); card.append(element('h4', entry.title), element('p', entry.text), row); return card; }));
  }
  /** Reads the state again. While something is running or being compared, it is read again a little later. */
  function refresh() {
    if (reading) { again = true; return reading; } clearTimeout(timer);
    reading = call('state').then(found => { state = damagedRecords() ? { ...found, damagedRecords: true } : found; draw(); }, () => { /* the page itself reports a background that does not answer */ }).finally(() => { reading = null; if (again) { again = false; void refresh(); return; } if (document.visibilityState !== 'hidden' && (state?.busy || state?.status === 'active' && state.lookup && !state.lookup.ready)) timer = setTimeout(refresh, 1500); });
    return reading;
  }
  chrome.runtime.onMessage.addListener((message, sender) => { if (sender.id !== chrome.runtime.id || message?.type !== LIBRARY_STORAGE_CHANGED_MESSAGE) return undefined; if (message.progress && state) { state = { ...state, progress: message.progress, busy: message.progress.operation }; draw(); } else void refresh(); return undefined; });
  notice.querySelector('button').addEventListener('click', openSettings); document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'hidden') void refresh(); });
  void refresh(); return { refresh, get busy() { return operation.busy; }, get state() { return state; } };
}
