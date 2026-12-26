// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Libraries this page reads itself to save them as a file: a copy kept for a limited time, or what is still
 * readable of a damaged one. A large library does not fit into one message of the background. Reads only.
 */
import { createLibraryLifecycle, libraryKind } from '../background/library-lifecycle.js';
import { salvageLibrary } from '../background/library-repair.js';
import { libraryStorageArea } from '../background/private-storage.js';

const reader = () => createLibraryLifecycle({ area: libraryStorageArea(chrome, globalThis.indexedDB), writer: {}, locks: null });
export const keptLibraryBackup = (kind, generation) => (kind === 'previous' ? reader().exportPrevious() : reader().exportLeftover(generation));
/** The value of the library key, or the readable records of the database it names. */
export async function storedLibrary(value) {
  if (libraryKind(value) !== 'marker') return value;
  try { return (await salvageLibrary(globalThis.indexedDB, value.generation)).library; } catch { return null; }
}
