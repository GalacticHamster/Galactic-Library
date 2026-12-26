// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * What a person reads about the storage of their library. One sentence says what is the case,
 * one says whether something needs to be done. Internal terms stay out of it.
 */
const day = value => (value ? new Date(value).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');
const titles = count => `${count.toLocaleString()} ${count === 1 ? 'title' : 'titles'}`;

const PHASES = {
  preparing: 'Checking your library', copying: 'Copying your library', checking: 'Comparing every record', keeping: 'Saving a copy of the previous library', activating: 'Finishing',
};
/** { text, share } for a progress bar; `share` is null when the length is unknown. */
export function describeProgress(progress) {
  if (!progress) return null;
  const { phase, done, total } = progress, share = total && done !== null ? Math.min(1, done / total) : null;
  return { text: `${PHASES[phase] ?? 'Working'}${share === null ? '…' : ` (${Math.round(share * 100)}%)`}`, share };
}

/** { tone: 'ok' | 'notice' | 'problem', title, text, actions }. The first action is the recommended one. */
export function describeState(state) {
  const items = state.items === undefined ? '' : `${titles(state.items)}. `, copy = Boolean(state.previous), older = state.version ?? '1.3.0', recover = copy ? ['restore', 'restore-previous', 'clear'] : ['restore', 'clear'];
  switch (state.status) {
    case 'active': return { tone: 'ok', title: 'Your library is ready', text: `${items}Your library uses the new storage.`, actions: ['export', 'restore', 'prepare', 'clear'] };
    case 'old': {
      const failed = state.migration?.error;
      if (failed) return { tone: 'notice', title: 'Your library has not moved to the new storage yet', text: `${failed.message} You can keep using it as usual.`, actions: failed.code === 'space-copy' ? ['move', 'move-with-backup'] : ['move'] };
      return { tone: 'ok', title: 'Your library is ready', text: `${items}It has not moved to the new storage yet. You can keep using it as usual.`, actions: ['move', 'restore', 'clear'] };
    }
    case 'empty': return { tone: 'ok', title: 'Your library is empty', text: 'Add a library, or restore a backup.', actions: ['restore'] };
    case 'prepared': return { tone: 'ok', title: `Ready for version ${older}`, text: `${items}Everything is included. You can install version ${older} now, or keep using this version.`, actions: ['cancel-preparation'] };
    case 'prepared-unfinished': return { tone: 'notice', title: `Almost ready for version ${older}`, text: 'Do not install it yet. Close all other Galactic Library pages, then choose Finish.', actions: ['finish-preparation', 'cancel-preparation'] };
    case 'prepared-legacy': return { tone: 'ok', title: 'Ready for an older version', text: 'Your library is paused until you install the older version or choose Keep using this version in Settings.', actions: [] };
    case 'clearing': return { tone: 'notice', title: 'Your library is being cleared', text: 'This finishes by itself the next time Galactic Library starts.', actions: ['clear'] };
    case 'unavailable': return { tone: 'problem', title: 'Your library cannot be opened right now', text: 'Nothing was changed or deleted. Try again. If that does not help, restart your browser.', actions: ['retry', ...recover] };
    case 'missing': return { tone: 'problem', title: 'Your library is missing from this browser', text: `The browser no longer has the data of your library.${copy ? ` There is a copy from ${day(state.previous.savedAt)}. Later changes are not in it.` : ' Restore a backup to continue.'}`, actions: ['restore', ...(copy ? ['restore-previous'] : []), 'retry', 'clear'] };
    case 'damaged': return { tone: 'problem', title: 'Your library is damaged', text: 'Nothing was deleted. Galactic Library can check which titles are still readable.', actions: ['repair', ...recover] };
    case 'newer': return { tone: 'problem', title: 'Your library was saved by a newer version', text: 'Nothing was changed. Install the newer version again, or restore a backup.', actions: ['restore', 'clear'] };
    default: return { tone: 'problem', title: 'Your library cannot be read', text: 'Galactic Library does not know this format. Nothing was changed.', actions: ['restore', 'clear'] };
  }
}
/** Further data that is kept for a time, with its end. */
export function describeKept(state) {
  const kept = [];
  if (state.previous) kept.push({ kind: 'previous', title: `Copy from ${day(state.previous.savedAt)}`, text: `${titles(state.previous.items ?? 0)}, made when your library moved. It is deleted on ${day(state.previous.until)}. Later changes are not in it.` });
  for (const other of state.leftovers ?? []) kept.push({ kind: 'leftover', generation: other.generation, title: `Library used since ${day(other.activatedAt)}`, text: `${titles(other.items)}. This library is not used at the moment.${other.until ? ` It is deleted on ${day(other.until)}.` : ''}` });
  return kept;
}
/** While titles are being indexed after a move or restore: what works now, and what waits. Empty when finished. */
export function describeIndexing({ status, lookup } = {}) {
  if (status !== 'active' || !lookup || lookup.ready) return '';
  const share = lookup.total ? ` (${Math.min(99, Math.floor(100 * lookup.done / lookup.total))}%)` : '';
  return `${lookup.waiting ? 'Your change is waiting and is saved as soon as your titles are compared' : 'Your titles are still being compared with each other'}${share}. You can use and edit your library. Only joining or separating editions takes effect when this has finished.`;
}
/** A storage refusal of the browser is worth one calm sentence, not a warning. */
export const describeProtection = state => (state.protected === false && state.status === 'active' ? 'Your browser may remove website and extension data when the computer is very low on space. Save a backup from time to time.' : '');
