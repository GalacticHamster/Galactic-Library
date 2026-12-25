// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Applies the short answer of a personal change to the copy of the library a page shows. The packaged
 * `applyMutationDelta` does not know the parts that decide which titles belong together, because the
 * existing storage answers those changes with the complete library.
 * Not part of the packaged extension until the new storage is activated.
 */
import { MUTATION_DELTA_FORMAT, applyMutationDelta } from './mutation-delta.js';

export const GROUPING_PARTS = Object.freeze(['canonicalItems', 'manualMatchDecisions', 'editionSeparations']);
export function applyLibraryDelta(database, response) {
  const next = applyMutationDelta(database, response); if (response?.format !== MUTATION_DELTA_FORMAT || !response.delta) return next;
  for (const part of GROUPING_PARTS) if (response.delta[part]) {
    const changed = { ...next[part] };
    for (const [key, value] of Object.entries(response.delta[part])) if (value === null) delete changed[key]; else changed[key] = value;
    next[part] = changed;
  }
  return next;
}
