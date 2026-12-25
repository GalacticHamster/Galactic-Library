// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Connects the new library storage to the background of a development build
 * (scripts/package-development.mjs). The packaged extension contains no part of it.
 */
import { createLibraryLifecycle } from './library-lifecycle.js';
import { PERSONAL_CHANGES } from './personal-changes.js';
import { createLegacyBackup } from '../lib/legacy-backup.js';
import { backupPieces, libraryForPages } from '../lib/library-export.js';
import { UI_PREFERENCES_KEY, defaultUiPreferences } from '../lib/ui-preferences.js';

export const DEVELOPMENT_STORAGE_MESSAGE = 'GL_DEVELOPMENT_STORAGE', LIBRARY_COUNTS_MESSAGE = 'GL_LIBRARY_COUNTS', DEVELOPMENT_PAGE = 'library-storage.html';
/**
 * Sent to the pages after every saved change: the revision and which records changed, never their content.
 * Saving the same value again names nothing, but its revision is sent, so that no page waits for it.
 */
export const LIBRARY_CHANGED_MESSAGE = 'GL_LIBRARY_CHANGED', MAX_NAMED_CHANGES = 1000;
const OPERATIONS = ['state', 'migrate', 'beginRestore', 'appendRestore', 'checkRestore', 'restore', 'currentToken', 'clear', 'deletePrevious', 'restorePrevious', 'restoreLeftover', 'deleteLeftover', 'previewRepair', 'repair', 'prepareForOlderVersion', 'finishPreparation', 'cancelPreparation', 'start', 'finishLookupKeys'];
/** Versions before 1.4.0 cannot read the new storage. */
export const isOlder = version => { const [major = 0, minor = 0] = String(version ?? '').split('.').map(Number); return major < 1 || major === 1 && minor < 4; };

let current = null;
/**
 * Personal changes go to the library that is current when they are made: the new storage after the move,
 * the existing operations before it. All other operations stay with the existing storage.
 */
export function routePersonalChanges(writer) {
  const target = async () => { await current?.started; return (await current?.life.personalChanges()) ?? null; };
  const routed = async (operation, args, timing, options) => {
    const changes = await target(); if (changes) return changes.execute(operation, args);
    try { return await writer.execute(operation, args, timing, options); }
    // The library moved while this change waited in the queue. The existing storage refused it, so nothing was saved.
    catch (error) { const moved = await target().catch(() => null); if (!moved) throw error; return moved.execute(operation, args); }
  };
  const reading = async (operation, args, timing, options) => { await current?.started; const storage = await current?.life.currentStorage(); return storage && !(operation.endsWith('Slice') && !reads.has(args[0])) ? readForPage(current.area, storage, operation, args, options.senderContext ?? null) : writer.execute(operation, args, timing, options); };
  return { ...writer, execute: (operation, args = [], timing = null, options = {}) => (READS.includes(operation) ? reading(operation, args, timing, options) : PERSONAL_CHANGES.includes(operation) ? routed(operation, args, timing, options) : writer.execute(operation, args, timing, options)) };
}

/** The answer to a request that only reads, or `null` while the existing storage is current. */
export async function answerFromRecords(request, options = { cacheImmutableRecords: true, cacheCommittedProjection: true }) { await current?.started; return (await (await current?.life.matching())?.handle(request, options)) ?? null; }
/** Reminders need the few titles that can have one, not the library. */
export const reminderSource = writer => ({ ...writer, async getDatabase() { await current?.started; const matching = await current?.life.matching(); return matching ? matching.reminderLibrary() : writer.getDatabase(); } });

/** For pages that cannot open the database themselves (private windows in Firefox): in parts, as today. */
const READS = ['getDatabase', 'getCommittedLibraryView', 'beginChunkedRead', 'readChunkedSlice', 'closeChunkedRead'], PART = 500000, reads = new Map(), READ_MS = 120000;
async function readForPage(area, storage, operation, [first, second], owner) {
  for (const [token, read] of reads) if (read.expires < Date.now()) reads.delete(token);
  const open = async () => ({ library: libraryForPages((await storage.readLibrary()).library), preferences: (await area.get({ [UI_PREFERENCES_KEY]: null }))[UI_PREFERENCES_KEY] ?? defaultUiPreferences() });
  const view = async () => { const { library } = await open(); return { database: library, preferences: await current.writer.execute('getUiPreferences') }; };
  if (operation === 'getDatabase') return (await open()).library; if (operation === 'getCommittedLibraryView') return view();
  if (operation === 'beginChunkedRead') {
    if (!['committedView', 'backupExport', 'legacyBackupExport'].includes(first)) throw Error('Unsupported chunked read kind.'); let pieces, summary = {};
    if (first === 'committedView') pieces = [JSON.stringify(await view())];
    else { const { library, preferences } = await open(); if (first === 'backupExport') pieces = await backupPieces(library, preferences); else { const backup = createLegacyBackup(library, preferences); summary = { summary: backup.legacyExport }; pieces = [JSON.stringify(backup)]; } }
    const text = pieces.join(''), readToken = crypto.randomUUID(), chunkCount = Math.ceil(text.length / PART); while (reads.size >= 2) reads.delete(reads.keys().next().value); reads.set(readToken, { text, owner, expires: Date.now() + READ_MS }); return { inline: false, readToken, totalChars: text.length, chunkCount, maxChunkBytes: PART, ...summary };
  }
  const read = reads.get(first); if (operation === 'closeChunkedRead') { if (read?.owner === owner) reads.delete(first); return { closed: true }; }
  if (!read || read.owner !== owner) throw Error('Chunked read session expired or worker restarted. Retry the operation.'); if (!Number.isInteger(second) || second < 0 || second * PART >= read.text.length) throw Error('Chunked read index out of range.');
  const chunk = read.text.slice(second * PART, (second + 1) * PART), done = (second + 1) * PART >= read.text.length; read.expires = Date.now() + READ_MS; if (done) reads.delete(first); return { chunk, index: second, done };
}

export function registerDevelopmentStorage({ writer, area, ready, onPurchaseSyncInvalidated }) {
  const { runtime } = chrome, announce = ({ revision, changed }) => { runtime.sendMessage({ type: LIBRARY_CHANGED_MESSAGE, revision, changed: changed.length > MAX_NAMED_CHANGES ? null : changed }).catch(() => { /* no page is open */ }); };
  const life = createLibraryLifecycle({ area, writer, onPurchaseSyncInvalidated, onChanged: announce, appVersion: () => runtime.getManifest().version, keepAlive: () => { void runtime.getPlatformInfo(); } });
  // The browser reports an update shortly after the start. Both lead to the same steps, one after the other.
  let steps = Promise.resolve(ready).then(() => life.start()); current = { life, writer, area, started: steps.catch(() => {}) };
  const move = () => { steps = steps.catch(() => {}).then(() => life.migrate({ automatic: true })).catch(() => { /* kept in the state and shown there */ });
    // Nothing waits for the lookup keys except the changes that need them.
    void steps.then(() => life.finishLookupKeys()).catch(() => { /* continued by the next change that needs them, or the next start */ }); return steps; };
  runtime.onInstalled.addListener(({ reason, previousVersion }) => { if (reason === 'update' && isOlder(previousVersion)) { steps = steps.catch(() => {}).then(() => life.olderVersionRan()); void move(); } });
  void move();
  // The numbers in the popup. Without an answer the popup counts the titles itself.
  runtime.onMessage.addListener((request, sender, respond) => {
    if (request?.type !== LIBRARY_COUNTS_MESSAGE || sender.id !== runtime.id || !sender.url?.startsWith(runtime.getURL('popup.html'))) return undefined;
    current.started.then(() => life.currentStorage()).then(storage => storage?.readCounts()).then(counts => respond({ counts: counts ?? null }), () => respond({ counts: null })); return true;
  });
  runtime.onMessage.addListener((request, sender, respond) => {
    if (request?.type !== DEVELOPMENT_STORAGE_MESSAGE) return undefined;
    if (sender.id !== runtime.id || !sender.url?.startsWith(runtime.getURL(DEVELOPMENT_PAGE)) || !OPERATIONS.includes(request.operation)) { respond({ ok: false, error: { code: 'refused', message: 'Not allowed.' } }); return undefined; }
    // The state must also be visible while an operation runs.
    Promise.resolve(request.operation === 'state' ? undefined : steps.catch(() => {})).then(() => life[request.operation](...(request.args ?? []))).then(value => respond({ ok: true, value: value ?? null }), error => respond({ ok: false, error: { code: error.code ?? 'failed', message: error.message } }));
    return true;
  });
  return life;
}
