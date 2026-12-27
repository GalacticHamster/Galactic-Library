// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * What a person reads about the storage of their library. One sentence says what is the case,
 * one says whether something needs to be done. Internal terms stay out of it.
 */
/** Between the background and the Settings page. */
export const LIBRARY_STORAGE_MESSAGE = 'GL_LIBRARY_STORAGE', LIBRARY_STORAGE_CHANGED_MESSAGE = 'GL_LIBRARY_STORAGE_CHANGED';
const day = value => (value ? new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');
const titles = count => `${count.toLocaleString()} ${count === 1 ? 'title' : 'titles'}`;

const PHASES = {
  preparing: 'Checking your library', copying: 'Copying your library', checking: 'Comparing every record', keeping: 'Saving a copy of the previous library', activating: 'Finishing',
  waiting: 'Waiting for your browser. If this does not end, restart your browser. Your library is complete',
};
/** { text, share } for a progress bar; `share` is null when the length is unknown. */
export function describeProgress(progress) {
  if (!progress) return null;
  const { phase, done, total } = progress, share = total && done !== null ? Math.min(1, done / total) : null;
  return { text: `${PHASES[phase] ?? 'Working'}${share === null ? '…' : ` (${Math.round(share * 100)}%)`}`, share };
}

const clock = value => new Date(value).toLocaleTimeString(undefined, { timeStyle: 'short' });
/** Why an older version should not be installed yet, and what ends that. */
const unfinished = state => (state.waitUntil ? `Do not install it yet. Galactic Library waits until about ${clock(state.waitUntil)}, so that your browser has certainly saved everything, and then finishes by itself. Keep your browser open.` : 'Do not install it yet. Close all other Galactic Library pages, then choose Finish.');

/** { tone: 'ok' | 'notice' | 'problem', title, text, actions }. The first action is the recommended one. */
export function describeState(state) {
  const items = state.items === undefined ? '' : `${titles(state.items)}. `, copy = Boolean(state.previous), older = state.version ?? '1.3.0', recover = copy ? ['restore', 'restore-previous', 'clear'] : ['restore', 'clear'];
  switch (state.status) {
    case 'active': if (state.damagedRecords) return { tone: 'notice', title: 'Some saved records cannot be read', text: `${items}Your library is shown without the damaged records. Nothing was deleted. Restore a recent backup to bring them back, or continue without them after a repair.`, actions: ['repair', 'restore'] };
      return { tone: 'ok', title: 'Your library is ready', text: `${items}Everything is saved in this browser, and only what changes is saved again.`, actions: [] };
    case 'old': {
      const failed = state.migration?.error;
      if (failed?.code === 'unverified') return { tone: 'notice', title: 'Your library could not move to the faster storage yet', text: failed.message, actions: ['restore', 'move'] };
      if (failed) return { tone: 'notice', title: 'Your library could not move to the faster storage yet', text: `${failed.message} You can keep using it as usual.${state.migration.paused ? ' It is no longer tried by itself. Choose Move now to try again.' : ''}`, actions: failed.code === 'space-copy' ? ['move', 'move-with-backup'] : ['move'] };
      return { tone: 'ok', title: 'Your library is ready', text: `${items}It has not moved to the faster storage of this version yet. That happens by itself. You can keep using it as usual.`, actions: ['move'] };
    }
    case 'empty': return { tone: 'ok', title: 'Your library is empty', text: 'Add a library in Providers, or restore a backup.', actions: [] };
    case 'prepared': return { tone: 'ok', title: `Ready for version ${older}`, text: `${items}Everything is included, and you can go on using it here. Install version ${older} over this one without removing Galactic Library: removing it deletes the saved library.`, actions: ['cancel-preparation'] };
    case 'prepared-unfinished': return { tone: 'notice', title: `Almost ready for version ${older}`, text: unfinished(state), actions: ['finish-preparation', 'cancel-preparation'] };
    case 'prepared-legacy-unfinished': return { tone: 'notice', title: 'Almost ready for version 1.2.0', text: `${unfinished(state)} To keep using this version instead, use the buttons at the top of this page.`, actions: ['finish-preparation'] };
    case 'prepared-legacy': return { tone: 'ok', title: 'Ready for an older version', text: 'Your library is paused until you install the older version or choose Keep using this version at the top of this page.', actions: [] };
    case 'clearing': return { tone: 'notice', title: 'Your library is being cleared', text: 'This finishes by itself the next time Galactic Library starts.', actions: ['clear'] };
    case 'unavailable': return { tone: 'problem', title: 'Your library cannot be opened right now', text: 'Nothing was changed or deleted. Try again. If that does not help, restart your browser.', actions: ['retry', ...recover] };
    case 'missing': return { tone: 'problem', title: 'Your library is missing from this browser', text: `The browser no longer has the data of your library.${copy ? ` There is a copy from ${day(state.previous.savedAt)}. Later changes are not in it.` : ' Restore a backup to continue.'}`, actions: ['restore', ...(copy ? ['restore-previous'] : []), 'retry', 'clear'] };
    case 'damaged': return { tone: 'problem', title: 'Your library is damaged', text: 'Nothing was deleted. Galactic Library can check which titles are still readable.', actions: ['repair', ...recover] };
    case 'newer': return { tone: 'problem', title: 'Your library was saved by a newer version', text: 'Nothing was changed. Install the newer version again, or restore a backup.', actions: ['restore', 'clear'] };
    default: return { tone: 'problem', title: 'Your library cannot be read', text: 'Galactic Library does not know this format. Nothing was changed.', actions: ['restore', 'clear'] };
  }
}
/** A copy that still holds an account the person removed cannot be used or saved, only deleted. */
const withheld = copy => (copy.withheld ? { withheld: true, text: 'This copy still contains an account that you removed, so it cannot be used. It is cleaned or deleted when Galactic Library starts again. Close other library pages, or delete it now.' } : {});
/** Further data that is kept for a time, with its end. */
export function describeKept(state) {
  const kept = [];
  if (state.previous) kept.push({ kind: 'previous', title: `Copy from ${day(state.previous.savedAt)}`, text: `${titles(state.previous.items ?? 0)}, made when your library moved. It is deleted on ${day(state.previous.until)}. Later changes are not in it.`, ...withheld(state.previous) });
  for (const other of state.leftovers ?? []) kept.push({ kind: 'leftover', generation: other.generation, title: `Library used since ${day(other.activatedAt)}`, text: `${titles(other.items)}. This library is not used at the moment.${other.until ? ` It is deleted on ${day(other.until)}.` : ''}`, ...withheld(other) });
  return kept;
}
/** While titles are being indexed after a move or restore: what works now, and what waits. Empty when finished. */
export function describeIndexing({ status, lookup } = {}) {
  if (status !== 'active' || !lookup || lookup.ready) return '';
  const share = lookup.total ? ` (${Math.min(99, Math.floor(100 * lookup.done / lookup.total))}%)` : '';
  return `${lookup.waiting ? 'Your change is waiting and is saved as soon as your titles are compared' : 'Your titles are still being compared with each other'}${share}. You can use and edit your library. Only joining or separating editions takes effect when this has finished.`;
}
/**
 * One line above every view, only when a person should know something now. `settings`: there is something to decide.
 * Ordinary progress of an update is shown, because changes wait for it.
 */
export function storageNotice(state, progress = state?.progress) {
  if (progress?.operation === 'migrate') return { text: `Galactic Library is moving your library to a faster storage. ${describeProgress(progress).text}. You can browse it meanwhile. Changes are saved when this has finished. Keep your browser open.`, settings: false };
  if (!state) return null;
  // A library that cannot be verified has its own message on this page.
  if (state.status === 'old' && state.migration?.error?.code === 'unverified') return null;
  if (state.status === 'old' && state.migration?.error) return { text: `Your library works as usual, but could not move to the faster storage yet. ${state.migration.error.message}`, settings: true };
  if (['unavailable', 'missing', 'damaged', 'clearing', 'prepared', 'prepared-unfinished', 'prepared-legacy-unfinished'].includes(state.status)) { const { title, text } = describeState(state); return { text: `${title}. ${text}`, settings: true }; }
  return null;
}
/** A storage refusal of the browser is worth one calm sentence, not a warning. */
export const describeProtection = state => (state.protected === false && state.status === 'active' ? 'Your browser may remove website and extension data when the computer is very low on space. Save a backup from time to time.' : '');
