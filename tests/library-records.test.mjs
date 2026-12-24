// SPDX-License-Identifier: GPL-3.0-or-later
// Phase 3B, without a browser: the detailed contract on the existing backend, and the record layout.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DETAILED_CONTRACT, compareBackends, monolithBackend } from './storage-contract.js';
import { accumulatedLibraries } from './storage-libraries.mjs';
import { createAssembler, keyRow, splitLibrary, STORE_LAYOUT } from '../src/lib/library-records.js';
import { validateDatabase } from '../src/lib/models.js';

for (const [name, run] of DETAILED_CONTRACT) test(`Phase 3B contract, existing backend: ${name}`, () => run((library, options) => monolithBackend(library, options)));

test('Phase 3B contract: the random comparison is deterministic and reaches saved and refused changes', async () => {
  const { outcomes } = await compareBackends({ seed: 3, steps: 60, titles: 60, open: library => monolithBackend(library) });
  assert(outcomes.saved > 20); assert(outcomes['storage-validation'] > 0);
});

test('Phase 3B: accumulated libraries are identical after being divided into records and reassembled', async () => {
  const used = new Set();
  for (const [version, library] of Object.entries(await accumulatedLibraries())) {
    const rows = [...splitLibrary(library)].map(row => structuredClone(row)).reverse(), build = createAssembler();
    for (const [store, row] of rows) { used.add(store); assert(STORE_LAYOUT[store], store); if (store !== 'keys') build.add(store, row); }
    const back = build.finish(); assert.deepEqual(back, structuredClone(library), version); assert.deepEqual(validateDatabase(back), validateDatabase(structuredClone(library)), `${version} validates the same`);
  }
  assert.deepEqual([...used].sort(), Object.keys(STORE_LAYOUT).filter(name => !['work', 'quarantine'].includes(name)).sort(), 'the libraries use every library store');
});
test('Phase 3B: an unknown part or format is refused instead of being lost', async () => {
  const { current } = await accumulatedLibraries();
  assert.throws(() => [...splitLibrary({ ...current, futurePart: {} })], /futurePart/u); assert.throws(() => [...splitLibrary({ ...current, schemaVersion: 15 })], /current format/u);
  const item = Object.values(current.providerItems)[0]; assert(keyRow(item).keys.includes(`title:${item.mediaType}:${item.normalizedTitle}`));
});
