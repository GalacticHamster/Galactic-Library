// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Makes sure that everything saved in extension storage so far would survive a power failure.
 * Needed before a database is deleted because of a value in extension storage: the deletion could
 * otherwise reach the disk and that value not.
 *
 * Firefox: the private storage is a database of its own. One strict transaction writes its log to the
 * disk, and with it every transaction before. The IndexedDB standard defines this.
 *
 * Chrome confirms `storage.local` before the data is on the disk, and offers no call to wait for it. Its
 * storage (LevelDB) collects writes and saves them in synchronized files of 4 MB. A write that finds the
 * collection full starts that; the next one that finds it full waits until the previous file is complete.
 * Two large writes and a small one therefore return only after everything before them is on the disk.
 *
 * This is the behavior of the browser, not a promise of its interface, and an extension cannot see from the
 * inside whether it still holds. `scripts/check-power-loss-browser.mjs` proves it with the installed browser: it
 * removes everything that was not synchronized and reads the library again. Only the versions it was run with
 * count as proven. With every other one the same writes are made, but nothing is deleted before the operating
 * system has had time to write by itself (SETTLE_MS).
 */
export const FLUSH_KEY = 'galacticLibraryFlush';
/** Chrome versions for which the check has passed. Run it for every release, then add the version here. */
export const PROVEN_CHROME = Object.freeze([158, 159]);
/** Operating systems write changed files after at most about half a minute, without any help from the browser. */
export const SETTLE_MS = 2 * 60 * 1000;
const COLLECTED = 4.4 * 2 ** 20, BRANDS = /^(?:Chromium|Google Chrome|HeadlessChrome|Google Chrome for Testing)$|not.*brand/iu;

/** Whether `flushStorage` is known to work here. Unknown browsers and versions are not. */
export function flushIsProven(area, browser = globalThis.navigator) {
  if (typeof area?.flush === 'function') return true;
  const brands = browser?.userAgentData?.brands; if (!Array.isArray(brands) || !brands.length || !brands.every(({ brand }) => BRANDS.test(brand))) return false;
  return PROVEN_CHROME.includes(Number(brands.find(({ brand }) => brand === 'Chromium')?.version));
}
export async function flushStorage(area) {
  if (typeof area.flush === 'function') return area.flush();
  // Equal values are not written again, so every write is different.
  const mark = crypto.randomUUID(), filling = ' '.repeat(COLLECTED);
  try { await area.set({ [FLUSH_KEY]: `1${mark}${filling}` }); await area.set({ [FLUSH_KEY]: `2${mark}${filling}` }); await area.set({ [FLUSH_KEY]: mark }); }
  finally { await area.remove([FLUSH_KEY]).catch(() => { /* a few bytes without meaning; the next one replaces them */ }); }
}
