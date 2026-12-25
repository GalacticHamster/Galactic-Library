// SPDX-License-Identifier: GPL-3.0-or-later
// Page of scripts/benchmark-phase3b-migration.mjs: the same steps through the messages of each version.
import { BACKUP_RESTORE_CHUNK_BYTES, createStorageClient } from './src/lib/storage.js';
import { libraryStorageArea } from './src/background/private-storage.js';
const client = createStorageClient(message => chrome.runtime.sendMessage(message)), area = libraryStorageArea(chrome, indexedDB), round = value => Math.round(value);
async function call(operation, ...args) { const reply = await chrome.runtime.sendMessage({ type: 'GL_DEVELOPMENT_STORAGE', operation, args }); if (!reply?.ok) throw Error(`${reply?.error?.code}: ${reply?.error?.message}`); return reply.value; }
globalThis.settle = async () => { await call('currentToken'); await call('finishLookupKeys'); return true; };
/** From the text of the file to the confirmed library, as the pages do it. */
globalThis.restore = async (name, next) => {
  const text = await (await fetch(`/bench-${name}.json`)).text(), bytes = new TextEncoder().encode(text).length, started = performance.now(), laps = {}; let mark = started; const lap = label => { const now = performance.now(); laps[label] = round(now - mark); mark = now; };
  if (next) {
    const expected = await call('currentToken'), { token, maxChunkBytes } = await call('beginRestore', { totalBytes: bytes }); for (let at = 0, index = 0; at < text.length; at += maxChunkBytes, index++) await call('appendRestore', token, index, text.slice(at, at + maxChunkBytes)); lap('upload'); await call('checkRestore', token); lap('check'); const { timings } = await call('restore', token, { confirmed: true, expected }); lap('replace');
    const ms = round(performance.now() - started), keysFrom = performance.now(); await call('finishLookupKeys'); return { ms, laps, timings, lookupKeysMs: round(performance.now() - keysFrom) };
  }
  const { digest } = await client.getLibraryRevisionDigest(), { restoreToken, maxChunkBytes } = await client.beginBackupRestore({ totalBytes: bytes }), step = Math.min(BACKUP_RESTORE_CHUNK_BYTES, maxChunkBytes);
  for (let at = 0, index = 0; at < text.length; at += step) await client.appendBackupRestoreChunk(restoreToken, index++, text.slice(at, at + step)); lap('upload'); await client.validateBackupRestore(restoreToken); lap('check'); await client.commitBackupRestore(restoreToken, { expectedDigest: digest }); lap('replace'); return { ms: round(performance.now() - started), laps };
};
/** The library of 1.3.0 in the old place, ready to be moved. */
globalThis.placeOld = async () => { await call('clear', { confirmed: true }); const { database } = await (await fetch('/bench-first.json')).json(); await area.set({ galacticLibraryDatabase: database }); return true; };
globalThis.move = async () => { const started = performance.now(), { timings, items } = await call('migrate'), ms = round(performance.now() - started), keysFrom = performance.now(); await call('finishLookupKeys'); const { galacticLibraryPreviousLibrary: copy } = await area.get({ galacticLibraryPreviousLibrary: null }); return { ms, items, timings, lookupKeysMs: round(performance.now() - keysFrom), copyMiB: +(copy.content.length / 2 ** 20).toFixed(2) }; };
globalThis.exported = async () => { const { createLibraryLifecycle } = await import('./src/background/library-lifecycle.js'), life = createLibraryLifecycle({ area, writer: {}, locks: null }), started = performance.now(); try { const { backup } = await life.exportCurrent(), text = JSON.stringify(backup); return { ms: round(performance.now() - started), mib: +(text.length / 2 ** 20).toFixed(1) }; } finally { await life.close(); } };
globalThis.ready = true;
