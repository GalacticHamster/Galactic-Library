// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Makes sure that everything saved in extension storage so far would survive a power failure.
 * Needed before a database is deleted because of a value in extension storage: the deletion could
 * otherwise reach the disk and that value not.
 *
 * Firefox: the private storage is a database of its own. One strict transaction writes its log to the
 * disk, and with it every transaction before.
 *
 * Chrome confirms `storage.local` before the data is on the disk, and offers no call to wait for it. Its
 * storage (LevelDB) collects writes and saves them in synchronized files of 4 MB. A write that finds the
 * collection full starts that; the next one that finds it full waits until the previous file is complete.
 * Two large writes and a small one therefore return only after everything before them is on the disk.
 * `scripts/check-power-loss-browser.mjs` proves this with the installed browser: it removes everything that
 * was not synchronized and reads the library again. Run it for every release, because this is the
 * behavior of the browser and not a promise of its interface.
 */
export const FLUSH_KEY = 'galacticLibraryFlush';
const COLLECTED = 4.4 * 2 ** 20;
export async function flushStorage(area) {
  if (typeof area.flush === 'function') return area.flush();
  // Equal values are not written again, so every write is different.
  const mark = crypto.randomUUID(), filling = ' '.repeat(COLLECTED);
  try { await area.set({ [FLUSH_KEY]: `1${mark}${filling}` }); await area.set({ [FLUSH_KEY]: `2${mark}${filling}` }); await area.set({ [FLUSH_KEY]: mark }); }
  finally { await area.remove([FLUSH_KEY]).catch(() => { /* a few bytes without meaning; the next one replaces them */ }); }
}
