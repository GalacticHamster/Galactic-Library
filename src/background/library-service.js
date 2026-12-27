// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * The library as the background uses it. Every operation goes to the storage that holds the current
 * library: the database after the move, the existing storage before it or when it could not be moved
 * (docs/architecture/phase3b-activation.md). Also answers the pages that show and manage the storage.
 */
import { LIFECYCLE_KEYS, createLibraryLifecycle } from './library-lifecycle.js';
import { PERSONAL_CHANGES } from './personal-changes.js';
import { createLegacyBackup } from '../lib/legacy-backup.js';
import { backupPieces, libraryForPages } from '../lib/library-export.js';
import { LIBRARY_STORAGE_CHANGED_MESSAGE, LIBRARY_STORAGE_MESSAGE } from '../lib/library-status.js';
import { STORAGE_OPERATIONS } from '../lib/storage-protocol.js';
import { SCANS_KEY } from './library-operations.js';
import { UI_PREFERENCES_KEY, defaultUiPreferences } from '../lib/ui-preferences.js';

export const LIBRARY_COUNTS_MESSAGE = 'GL_LIBRARY_COUNTS';
/** The only page that may manage the storage. */
const STORAGE_PAGES = ['/options.html'];
/**
 * Sent to the pages after every saved change: the revision and which records changed, never their content.
 * Saving the same value again names nothing, but its revision is sent, so that no page waits for it.
 */
export const LIBRARY_CHANGED_MESSAGE = 'GL_LIBRARY_CHANGED', MAX_NAMED_CHANGES = 1000;
/** Single records for a page that cannot open the database itself (a private window in Firefox). */
export const LIBRARY_RECORDS_MESSAGE = 'GL_LIBRARY_RECORDS'; const RECORD_READS = ['getRevision', 'readRecords', 'listCompanionFeeds'];
const OPERATIONS = ['state', 'migrate', 'beginRestore', 'appendRestore', 'checkRestore', 'restore', 'currentToken', 'clear', 'deletePrevious', 'restorePrevious', 'restoreLeftover', 'deleteLeftover', 'previewRepair', 'repair', 'prepareForOlderVersion', 'finishPreparation', 'cancelPreparation', 'start', 'finishLookupKeys'];
/** Settings that never belonged to the library. They stay in extension storage and do not wait for the library. */
export const SETTINGS_OPERATIONS = Object.freeze(['getUiPreferences', 'saveUiPreferences', 'getShowEnrichmentActions', 'saveShowEnrichmentActions', 'getProviderDiagnosticsEnabled', 'saveProviderDiagnosticsEnabled', 'getAllowedExternalClientIds', 'saveAllowedExternalClientIds', 'addAllowedExternalClientId', 'getReminderNotificationSettings', 'saveReminderNotificationSettings', 'reserveReminderNotification', 'releaseReminderNotification', 'getGoogleBooksApiKey', 'saveGoogleBooksApiKey']);
const PROGRESS_MS = 400;
/** Versions before 1.4.0 cannot read the new storage. */
export const isOlder = version => { const [major = 0, minor = 0] = String(version ?? '').split('.').map(Number); return major < 1 || major === 1 && minor < 4; };

let current = null;
const lifecycle = async () => { await current?.started; return current?.life ?? null; };
/** Lifecycle steps run one after the other, and never before the library was looked at after the start. */
const steps = async () => { await current?.steps(); return current?.life ?? null; };
const expired = 'Backup restore session expired or worker restarted. Select the backup again.';
let restoring = null; // which storage receives the selected backup
const received = token => (restoring?.token === token ? restoring.moved : false);
const uncertain = ['missing', 'damaged', 'unavailable', 'newer'];
/**
 * The operations that replace the whole library, under the names the pages already use. The existing storage
 * keeps its own versions, so that a library that could not be moved can still be restored, prepared and cleared.
 */
const REPLACEMENTS = {
  async beginBackupRestore(life, original, [meta]) {
    const moved = await life.isMoved(); if (!moved) { const begun = await original(); restoring = { token: begun.restoreToken, moved }; return begun; }
    const { token, maxChunkBytes } = life.beginRestore({ totalBytes: meta?.totalBytes }); restoring = { token, moved }; return { restoreToken: token, maxChunkBytes };
  },
  async appendBackupRestoreChunk(life, original, [token, index, chunk]) { if (!received(token)) return original(); life.appendRestore(token, index, chunk); return { received: index + 1 }; },
  async validateBackupRestore(life, original, [token]) { if (!received(token)) return original(); const { items, exportedAt } = life.checkRestore(token); return { valid: true, itemCount: items, exportedAt }; },
  async abortBackupRestore(life, original, [token]) { if (!received(token)) return original(); restoring = null; return life.abortRestore(token); },
  async getLibraryRevisionDigest(life, original) { if (!await life.isMoved()) return original(); const { items = 0, status } = await life.state(); return { digest: await life.currentToken(), itemCount: items, status }; },
  async commitBackupRestore(life, original, [token, { expectedDigest } = {}]) {
    if (!received(token)) { if (await life.isMoved()) throw Error(expired); return afterwards(await original()); }
    restoring = null; const { items } = await life.restore(token, { confirmed: true, expected: expectedDigest ?? null }); followUp(); return { restored: true, itemCount: items };
  },
  async restoreDatabase(life, original, [library, preferences]) {
    if (!await life.isMoved()) return afterwards(await original());
    await life.restoreLibrary(library, preferences, { confirmed: true }); followUp(); return { restored: true };
  },
  async getRecoveryReplacementState(life, original) {
    if (!await life.isMoved()) return original(); const { status } = await life.state();
    return uncertain.includes(status) ? { eligible: true, condition: status === 'newer' ? 'newer-format' : 'database-unreadable', sourceDigest: await life.currentToken() } : { eligible: false };
  },
  async commitRecoveryReplacement(life, original, [token, { expectedSourceDigest, confirmed } = {}]) {
    if (!received(token)) { if (await life.isMoved()) throw Error(expired); return afterwards(await original()); }
    restoring = null; const { items } = await life.restore(token, { confirmed, expected: expectedSourceDigest ?? null }); followUp(); return { restored: true, recovered: true, itemCount: items };
  },
  async getDowngradeState(life, original) {
    const existing = await original(); const { status, version, preparedAt } = await life.state();
    // The conversion for 1.2.0 can be finished while the database is still to be deleted. Both have to be done.
    if (existing.prepared) return { ...existing, version: '1.2.0', paused: true, complete: status !== 'prepared-legacy-unfinished' };
    return status === 'prepared' || status === 'prepared-unfinished' ? { prepared: true, version, preparedAt, paused: false, complete: status === 'prepared', notIncluded: [] } : { prepared: false };
  },
  async checkDowngradeBackup(life, original, [token, version = '1.3.1']) {
    if (received(token)) return life.checkForOlderVersion(token, { version }); if (version === '1.2.0') return original();
    throw Error('Your library has not moved to the new storage, so version 1.3.1 and 1.3.0 can use it as it is. You can install them without preparation.');
  },
  async prepareLibraryForDowngrade(life, original, [token, { confirmed, expectedDigest, version = '1.3.1' } = {}], writer) {
    if (!received(token)) return original();
    const { backup, complete } = await life.prepareForOlderVersion(token, { confirmed, version, expected: expectedDigest }); restoring = null;
    // For 1.2.0 the existing conversion follows. The library is complete in the old place, whatever happens to it.
    if (backup) try {
      const text = JSON.stringify(backup), { restoreToken } = await writer.beginBackupRestore({ totalBytes: Math.max(1, new TextEncoder().encode(text).length) });
      for (let at = 0, index = 0; at < text.length; at += PART, index++) await writer.appendBackupRestoreChunk(restoreToken, index, text.slice(at, at + PART));
      const { digest } = await writer.checkDowngradeBackup(restoreToken); await writer.prepareLibraryForDowngrade(restoreToken, { confirmed: true, expectedDigest: digest });
    } catch (error) { throw Error(`Your library is ready for version 1.3.1 or 1.3.0, but could not be converted for version 1.2.0. Nothing was left out. ${error.message}`); }
    return { prepared: true, complete };
  },
  async cancelDowngradePreparation(life, original) { const answer = await original(), { status } = await life.state(); if (status.startsWith('prepared')) await life.cancelPreparation(); void current.move(); return answer; },
  async clearDatabase(life) { restoring = null; const answer = await life.clear({ confirmed: true }); void current.move(); return answer; },
};
/** These replace the whole library. Changes that arrive later wait, so that they are kept in the new library. */
const WHOLE = ['commitBackupRestore', 'restoreDatabase', 'commitRecoveryReplacement', 'prepareLibraryForDowngrade', 'clearDatabase'];
/** A library that was restored in the existing storage gets a new chance to move. */
function afterwards(answer) { void current.area.remove([LIFECYCLE_KEYS.migration]).catch(() => {}).then(() => current.move()); return answer; }
/** Restored in the new storage: lookup data is built in the background, and companions look at the accounts again. */
function followUp() { void current.life.finishLookupKeys().catch(() => { /* continued by the next change that needs them, or the next start */ }); Promise.resolve().then(current.onPurchases).catch(() => {}); }

/** Whether the library was moved while an operation waited in the queue of the existing storage, which then refused it. */
const target = async operation => {
  const life = await lifecycle(); if (!life) return null;
  if (PERSONAL_CHANGES.includes(operation)) { const changes = await life.personalChanges(); return changes && ((args) => changes.execute(operation, args)); }
  const operations = await life.operations(); return operations?.operations.includes(operation) ? (args, options) => operations.execute(operation, args, { page: Boolean(options.senderContext) }) : null;
};
/**
 * Read from the storage that holds the current library (`null`: the existing one). The library may move or be
 * replaced while it is read; the reading then starts again in the new place. Any other failure is reported.
 */
const MAX_PLACES = 3;
async function fromCurrent(read) {
  const place = async () => (await (await lifecycle())?.currentStorage()) ?? null;
  for (let tries = 1; ; tries++) {
    const storage = await place();
    try { return await read(storage); } catch (error) { if (tries === MAX_PLACES || await place().catch(() => storage) === storage) throw error; }
  }
}
/**
 * Every operation goes to the library that is current when it is made: the new storage after the move, the
 * existing storage before it. Settings that never belonged to the library stay with the existing writer.
 */
export function routeOperations(writer) {
  const reading = (operation, args, timing, options) => fromCurrent(storage => (storage && !(operation.endsWith('Slice') && !reads.has(args[0])) ? readForPage(current.area, storage, operation, args, options.senderContext ?? null) : writer.execute(operation, args, timing, options)));
  let whole = null;
  const routed = async (operation, args, timing, options) => {
    await whole; if (SETTINGS_OPERATIONS.includes(operation)) return writer.execute(operation, args, timing, options);
    const found = await target(operation); if (found) { const end = timing?.begin?.('storage_write'); try { return await (await lifecycle()).awake(() => found(args, options)); } finally { end?.(); } }
    // The existing storage may hold the current library while a library that was moved earlier is still kept.
    const life = operation === 'removeProviderProfile' ? await lifecycle() : null; await life?.forgetAccount(args[0], 'before');
    try { const answer = await writer.execute(operation, args, timing, options); await life?.forgetAccount(args[0], 'after'); return answer; }
    catch (error) { const moved = await target(operation).catch(() => null); if (!moved) throw error; return moved(args, options); }
  };
  const replacing = async (operation, args, timing, options) => {
    const existing = () => writer.execute(operation, args, timing, options), life = operation === 'appendBackupRestoreChunk' ? await lifecycle() : await steps();
    // Pages that show the storage look again, whatever came of it.
    try { return await (life ? REPLACEMENTS[operation](life, existing, args, writer) : existing()); } finally { if (WHOLE.includes(operation) || operation === 'cancelDowngradePreparation') current.progress(null); }
  };
  const execute = (operation, args = [], timing = null, options = {}) => {
    if (!current) return writer.execute(operation, args, timing, options); // no database in this browser
    if (!REPLACEMENTS[operation]) return (READS.includes(operation) ? reading : routed)(operation, args, timing, options);
    if (!WHOLE.includes(operation)) return replacing(operation, args, timing, options);
    const answer = Promise.resolve(whole).then(() => replacing(operation, args, timing, options)), ended = answer.then(() => {}, () => {}).then(() => { if (whole === ended) whole = null; }); whole = ended; return answer;
  };
  const operations = async () => (await lifecycle())?.operations();
  return Object.freeze({
    ...writer, ...Object.fromEntries(STORAGE_OPERATIONS.map(name => [name, (...args) => execute(name, args)])), execute,
    getQueryDatabase: options => fromCurrent(async storage => (storage ? (await storage.readLibrary()).library : writer.getQueryDatabase(options))),
    getProviderDatabase: (provider, options) => fromCurrent(async () => await (await operations())?.providerLibrary(provider) ?? writer.getProviderDatabase(provider, options)),
    /** The accounts, and the titles of the selected account of one store. */
    providerLibrary: provider => fromCurrent(async () => await (await operations())?.providerLibrary(provider) ?? writer.execute('getDatabase')),
    purchaseLibrary: () => fromCurrent(async () => await (await operations())?.purchaseLibrary() ?? writer.getQueryDatabase()),
    /** The scans that are running now, from the place where the current library keeps them. */
    async runningScans() { const work = await (await operations())?.readWork(); return (work ?? await current.area.get({ [SCANS_KEY]: {} }))[SCANS_KEY] ?? {}; },
  });
}
/** The notes of purchase sharing about its connections, one after the other (library-lifecycle.js, `connections`). */
export const connectionSteps = writer => work => (current ? current.life.connections(work) : writer.runExclusive(work));
/** Purchase sharing needs the Humble and Fanatical accounts only. */
export const purchaseWriter = writer => ({ ...writer, getQueryDatabase: () => writer.purchaseLibrary() });

/** The answer to a request that only reads, or `null` while the existing storage is current. */
export const answerFromRecords = (request, options = { cacheImmutableRecords: true, cacheCommittedProjection: true }) => fromCurrent(async () => (await (await current?.life.matching())?.handle(request, options)) ?? null);
/** Reminders need the few titles that can have one, not the library. */
export const reminderSource = writer => ({ ...writer, getDatabase: () => fromCurrent(async () => { const matching = await current?.life.matching(); return matching ? matching.reminderLibrary() : writer.getDatabase(); }) });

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

export function registerLibraryService({ writer, area, ready, onPurchaseSyncInvalidated, onPurchases = () => {} }) {
  // Without a database in this browser everything stays with the existing storage.
  if (typeof globalThis.indexedDB?.open !== 'function') return null;
  const { runtime } = chrome, isStoragePage = url => { try { return url.startsWith(runtime.getURL('')) && STORAGE_PAGES.includes(new URL(url).pathname); } catch { return false; } }, announce = ({ revision, changed }, providers) => { if (providers?.has('humble') || providers?.has('fanatical')) Promise.resolve().then(onPurchases).catch(() => {}); runtime.sendMessage({ type: LIBRARY_CHANGED_MESSAGE, revision, changed: changed.length > MAX_NAMED_CHANGES ? null : changed }).catch(() => { /* no page is open */ }); };
  let told = 0; const progress = value => { const time = Date.now(); if (value && value.done !== null && value.done !== value.total && time - told < PROGRESS_MS) return; told = time; Promise.resolve().then(() => runtime.sendMessage({ type: LIBRARY_STORAGE_CHANGED_MESSAGE, progress: value })).catch(() => { /* no page is open */ }); };
  const life = createLibraryLifecycle({ area, writer, onProgress: progress, onPurchaseSyncInvalidated, onChanged: announce, onWork: keys => { runtime.sendMessage({ type: 'GL_PRIVATE_STORAGE_CHANGED', keys }).catch(() => {}); }, importSessionArea: chrome.storage.session, appVersion: () => runtime.getManifest().version, keepAlive: () => { void runtime.getPlatformInfo(); }, inTurn: work => { const turn = queue.catch(() => {}).then(work); queue = turn.catch(() => {}); return turn; } });
  // The browser reports an update shortly after the start. Both lead to the same steps, one after the other.
  let queue = Promise.resolve(ready).then(() => life.start());
  const move = () => { queue = queue.catch(() => {}).then(() => life.migrate({ automatic: true })).catch(() => { /* kept in the state and shown there */ }).then(() => { progress(null); });
    // Nothing waits for the lookup keys except the changes that need them.
    void queue.then(() => life.finishLookupKeys()).then(() => progress(null)).catch(() => { /* continued by the next change that needs them, or the next start */ }); return queue; };
  current = { life, writer, area, move, onPurchases, progress, steps: () => queue.catch(() => {}), started: queue.catch(() => {}) };
  runtime.onInstalled.addListener(({ reason, previousVersion }) => { if (reason === 'update' && isOlder(previousVersion)) { queue = queue.catch(() => {}).then(() => life.olderVersionRan()); void move(); } });
  void move().then(async () => { await life.awake(async () => (await life.operations())?.resume()); }).catch(() => { /* continued at the next start or by the next scan */ });
  // The numbers in the popup. Without an answer the popup counts the titles itself.
  runtime.onMessage.addListener((request, sender, respond) => {
    if (request?.type !== LIBRARY_COUNTS_MESSAGE || sender.id !== runtime.id || !sender.url?.startsWith(runtime.getURL('popup.html'))) return undefined;
    current.started.then(() => life.currentStorage()).then(storage => storage?.readCounts()).then(counts => respond({ counts: counts ?? null }), () => respond({ counts: null })); return true;
  });
  runtime.onMessage.addListener((request, sender, respond) => {
    if (request?.type !== LIBRARY_RECORDS_MESSAGE || sender.id !== runtime.id || !sender.url?.startsWith(runtime.getURL('')) || !RECORD_READS.includes(request.read)) return undefined;
    current.started.then(() => life.currentStorage()).then(storage => storage?.[request.read](...(request.names ? [request.names] : []))).then(value => respond({ value: value ?? null }), () => respond({ value: null })); return true;
  });
  runtime.onMessage.addListener((request, sender, respond) => {
    if (request?.type !== LIBRARY_STORAGE_MESSAGE) return undefined;
    if (sender.id !== runtime.id || !isStoragePage(sender.url) || !OPERATIONS.includes(request.operation)) { respond({ ok: false, error: { code: 'refused', message: 'Not allowed.' } }); return undefined; }
    // The state must also be visible while an operation runs.
    Promise.resolve(request.operation === 'state' ? undefined : current.steps()).then(() => life[request.operation](...(request.args ?? []))).then(value => respond({ ok: true, value: value ?? null }), error => respond({ ok: false, error: { code: error.code ?? 'failed', message: error.message } })).finally(() => { if (request.operation !== 'state') progress(null); });
    return true;
  });
  return life;
}
