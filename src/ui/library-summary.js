// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * What the popup counts: titles and editions by media type. The background answers with a few numbers,
 * so the popup loads neither the library nor the code of the library page. Only when the numbers are not
 * available (before the move, or while lookup data is built) are the titles counted as before.
 *
 * Not part of the packaged extension until the new storage is activated.
 */
export const LIBRARY_COUNTS_MESSAGE = 'GL_LIBRARY_COUNTS';

export async function getLibrarySummary() {
  const counts = (await chrome.runtime.sendMessage({ type: LIBRARY_COUNTS_MESSAGE }).catch(() => null))?.counts; if (!counts) return (await import('./library-pages.js')).getCommittedLibraryView();
  const list = numbers => Object.entries(numbers).flatMap(([mediaType, count]) => Array.from({ length: count }, () => ({ mediaType }))); return { database: { providerItems: list(counts.items), canonicalItems: list(counts.editions), providerProfiles: counts.accounts } };
}
