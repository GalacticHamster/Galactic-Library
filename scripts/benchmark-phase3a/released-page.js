// SPDX-License-Identifier: GPL-3.0-or-later
// Measures a released package through its own worker messages.
import { createStorageClient, createBackup, readCommittedLibraryView, exportBackupBlobFromClient, BACKUP_RESTORE_CHUNK_BYTES } from './src/lib/storage.js';
import { library, queriesFor, summary, timed } from './phase3a-library.js';
const send = message => chrome.runtime.sendMessage(message);
globalThis.run = async ({ size, edits, seed, companion, dense }) => {
  const full = createStorageClient(send), compact = createStorageClient(send, { responseMode: 'delta' });
  const database = library(size, seed, dense), text = JSON.stringify(createBackup(database)), bytes = new TextEncoder().encode(text).length;
  const [restoreMs] = await timed(async () => {
    const digest = (await full.getLibraryRevisionDigest()).digest, { restoreToken, maxChunkBytes } = await full.beginBackupRestore({ totalBytes: bytes }), step = Math.min(BACKUP_RESTORE_CHUNK_BYTES, maxChunkBytes);
    for (let offset = 0, n = 0; offset < text.length; offset += step) await full.appendBackupRestoreChunk(restoreToken, n++, text.slice(offset, offset + step));
    await full.validateBackupRestore(restoreToken); await full.commitBackupRestore(restoreToken, { expectedDigest: digest });
  });
  await full.addAllowedExternalClientId(companion);
  const books = Object.values(database.providerItems).filter(i => i.mediaType === 'book'), reading = [];
  for (let i = 0; i < edits; i++) reading.push((await timed(() => compact.saveReadingState(books[i * 7 % books.length].recordRef, { status: 'reading', progress: 10 + i, downloaded: true, access: 'accessible' }, null)))[0]);
  const [viewMs] = await timed(() => readCommittedLibraryView(full)), [exportMs] = await timed(() => exportBackupBlobFromClient(full));
  return { backupMiB: +(bytes / 2 ** 20).toFixed(2), restoreMs, readingEditMs: summary(reading), readingEdits: reading, viewMs, exportMs, queries: queriesFor(database, 200).slice(0, 200) };
};
globalThis.ready = true;
