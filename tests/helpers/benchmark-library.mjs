// SPDX-License-Identifier: GPL-3.0-or-later
// The synthetic library of the storage benchmarks, for Node. Its module is written for extension pages.
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

let loaded = null;
async function load() {
  const folder = await mkdtemp(join(tmpdir(), 'gl-benchmark-library-')), path = join(folder, 'library.mjs'), source = await readFile(new URL('../../scripts/benchmark-phase3a/library.js', import.meta.url), 'utf8');
  try { await writeFile(path, source.replace('./src/lib/models.js', new URL('../../src/lib/models.js', import.meta.url).href)); return await import(pathToFileURL(path).href); } finally { await rm(folder, { recursive: true, force: true }); }
}
export const benchmarkLibrary = async (...options) => (await (loaded ??= load())).library(...options);
