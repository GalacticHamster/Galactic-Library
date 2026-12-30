// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Which library is the current one, and every step that changes the answer: moving to the new
 * storage, restore, clear, repair, and preparing for an older version
 * (docs/architecture/phase3a/migration-and-downgrade.md).
 *
 * Three rules make every interruption safe:
 * 1. The library key in the old location decides alone. It holds a library or a marker that
 *    names a database. A database that is not named there is never used as the library.
 * 2. Everything is prepared first, then decided in one write, then tidied up.
 * 3. An uncertain write is read again. The stored value decides, not the error message.
 *
 * A fourth rule covers a power failure: a database is deleted only after everything that makes it
 * unnecessary is certainly on the disk (`secure`, storage-flush.js). Its own data is always written so.
 */
import '../../shared/purchase-sync.js';
import { CONSOLE_BINDING_PROVIDERS, INSTALL_SECRET_META_KEY, generateInstallSecretRecord, isValidInstallSecretRecord, migrateConsoleFingerprints } from '../lib/account-binding.js';
import { FEED_UPLOAD_KEY } from '../lib/companion-entitlements.js';
import { BACKUP_FORMAT, BACKUP_VERSION, DATABASE_SCHEMA_VERSION, DATABASE_STORAGE_KEY, DOWNGRADE_STORAGE_KEY, GOOGLE_BOOKS_ENRICHMENT_JOB_STORAGE_KEY } from '../lib/constants.js';
import { equalStoredJson } from '../lib/data-equality.js';
import { KINDLE_REFRESH_ARCHIVES_KEY, KINDLE_REFRESH_KEY } from '../lib/kindle-contents-refresh.js';
import { checkCopy, libraryDigest, packLibrary, unpackLibrary } from '../lib/library-copy.js';
import { validateDatabase } from '../lib/models.js';
import { OBSERVATION_HEAD_KEY, OBSERVATION_KEY } from '../lib/observation-overlays.js';
import { PROVIDER_CHECKS_KEY, providerCheckDigest } from '../lib/provider-scan-checks.js';
import { StorageInterfaceError } from '../lib/storage-interface.js';
import { BACKUP_RESTORE_CHUNK_BYTES, createBackup, parseBackup, parseBackupPreferences } from '../lib/storage.js';
import { validateSyncHealth } from '../lib/sync-health.js';
import { UI_PREFERENCES_KEY, validateUiPreferences } from '../lib/ui-preferences.js';
import { refuseTooLargeForOlder } from '../lib/library-records.js';
import { describeLegacyLimits, projectLegacyDatabase, refuseUnsupportedLegacyProviders } from '../lib/legacy-backup.js';
import { createLibraryMatching } from './library-matching.js';
import { createPersonalChanges } from './personal-changes.js';
import { createIndexedDbStoreAdapter } from './indexeddb-library.js';
import { SCANS_KEY as SCANS, WORK_KEYS, createLibraryOperations, readWork, removeRetainedAccount, withoutAccount } from './library-operations.js';
import { deleteClearNote, deleteLibraryDatabase, generationState, libraryDatabaseName, listLibraryGenerations, loadLibraryGeneration, readClearNote, sealLibraryGeneration, setAsideInGeneration, storageError, verifyLibraryGeneration, writeClearNote } from './library-database.js';
import { salvageLibrary } from './library-repair.js';
import { FLUSH_KEY, SETTLE_MS, flushIsProven, flushStorage } from './storage-flush.js';

/** Reserved for the marker. No library format ever uses this number. */
export const MARKER_VERSION = 15;
export const LIFECYCLE_KEYS = Object.freeze({
  info: 'galacticLibraryStorageInfo', // which database was activated, and what is still to be deleted
  migration: 'galacticLibraryMigration', // an unfinished move, its attempts and why the last one ended
  previous: 'galacticLibraryPreviousLibrary', // the compressed copy
  returned: 'galacticLibraryReturnPrepared', // prepared for 1.3.0: do not move again by itself
  clearing: 'galacticLibraryClearing', // Clear library has started and must be finished
  cleared: 'galacticLibraryCleared', // the last Clear library that was finished
  forgetting: 'galacticLibraryForgetting', // accounts whose titles must also leave the retained copies, and the copies they are still in
});
const { info: INFO, migration: MIGRATION, previous: PREVIOUS, returned: RETURNED, clearing: CLEARING, cleared: CLEARED, forgetting: FORGETTING } = LIFECYCLE_KEYS;
const NOTIFICATIONS = 'galacticLibraryReminderNotifications', PROFILE_HINTS = 'galacticLibraryProviderProfileHints';
/** Everything that belongs to the old library value. A change in any of them is a change of the source. */
const LAYERS = [OBSERVATION_KEY, OBSERVATION_HEAD_KEY, PROVIDER_CHECKS_KEY, SCANS], SOURCE = [DATABASE_STORAGE_KEY, ...LAYERS];
const DAY = 24 * 60 * 60 * 1000;
export const KEEP_DAYS = 30;
const CONNECTIONS = globalThis.GalacticPurchaseSync.KEY, RENEWAL_MS = 400, ACTIVE_WORK_MS = 10 * 60 * 1000, SPACE_FACTOR = 4, SESSION_MS = 10 * 60 * 1000, MAX_BACKUP_BYTES = 200 * 1024 * 1024;

export class LifecycleError extends Error {
  constructor(code, message, { cause, details } = {}) { super(message, { cause }); this.name = 'LifecycleError'; this.code = code; if (details) this.details = details; }
}
/**
 * How often a move is tried by itself. An attempt that ended without an answer (the browser was closed, the background
 * was ended or ran out of memory) counts as a failure too, unless it had saved more of the copy than the one before.
 * Even then it is not repeated without end.
 */
export const MAX_AUTOMATIC_FAILURES = 3, MAX_INTERRUPTIONS = 6;
/** Longest time without any progress. The longest single step with 100,000 titles takes some seconds. */
export const STALL_MS = 5 * 60 * 1000;
/** Ends that say nothing about whether a move can succeed. The next start tries again. */
const NOT_COUNTED = ['changed', 'active-work', 'unverified', 'prepared', 'not-movable'];
const exhausted = note => (note?.failures ?? 0) >= MAX_AUTOMATIC_FAILURES || (note?.interruptions ?? 0) >= MAX_INTERRUPTIONS;
const stop = (code, message, options) => { throw new LifecycleError(code, message, options); };
const plain = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** What the library key holds: 'none', 'library', 'marker', 'newer' or 'unknown'. */
export function libraryKind(value) {
  if (value === null || value === undefined) return 'none';
  if (plain(value) && value.schemaVersion === MARKER_VERSION && value.storage === 'indexeddb-v1') { try { libraryDatabaseName(value.generation); return 'marker'; } catch { return 'unknown'; } }
  if (plain(value) && Number.isSafeInteger(value.schemaVersion)) { if (value.schemaVersion > DATABASE_SCHEMA_VERSION) return 'newer'; if (value.schemaVersion >= 1) return 'library'; }
  return 'unknown';
}

export function createLibraryLifecycle({ area, indexedDB: factory = globalThis.indexedDB, writer, appVersion = () => null, now = () => Date.now(), storageManager = globalThis.navigator?.storage, locks = globalThis.navigator?.locks, keepAlive = () => {}, onProgress = () => {}, onPurchaseSyncInvalidated = () => {}, onChanged = () => {}, onWork = () => {}, importSessionArea = null, deletePatience = 5000, stallMs = STALL_MS, proven = flushIsProven(area), settleMs = SETTLE_MS, inTurn = work => work() }) {
  const read = async (...keys) => area.get(Object.fromEntries(keys.map(key => [key, null])));
  const at = () => new Date(now()).toISOString();
  let busy = null, progress = null, session = null, adapter = null, moving = null;
  /** Whether something saved in extension storage may not be on the disk yet. Unknown after a start. */
  let unsaved = true;
  /** Until then nothing that was replaced is deleted: this browser is not known to answer only when everything is on the disk. */
  let settled = 0, settling = null;
  const untilSettled = () => (proven ? {} : { wait: new Date(now() + settleMs).toISOString() });
  function waitUntil(...notes) {
    if (!proven) for (const { wait } of notes.filter(Boolean)) settled = Math.max(settled, Math.min(Date.parse(wait) || 0, now() + settleMs));
    const left = settled - now(); if (left <= 0 || settling) return;
    settling = awake(() => new Promise(done => setTimeout(done, left + 50))).then(() => inTurn(() => alone('tidy', async () => { await tidy(); if ((await read(RETURNED))[RETURNED]?.cleanup?.length) await finishPreparation(); }))).then(() => onProgress(null)).catch(() => { /* the next start continues */ }).finally(() => { settling = null; waitUntil(); });
  }
  async function secure() { if (!unsaved) return; unsaved = false; try { await flushStorage(area); } catch (error) { unsaved = true; throw error; } }

  /** The browser would end a background in the middle of long work: Firefox after 30 seconds without a call to the browser. */
  async function awake(work) {
    const timer = setInterval(() => { try { keepAlive(); } catch { /* only a hint to the browser */ } }, 10000);
    try { return await work(); } finally { clearInterval(timer); }
  }
  // One lifecycle step at a time.
  async function alone(name, work) {
    const occupied = () => stop('busy', 'Another library operation is still running. Wait for it to finish.'); if (busy) occupied();
    busy = name; const begin = async () => { await forgetting; return work(); };
    // The browser may run two backgrounds for a moment, for example during an update. Its lock ends with the background that holds it.
    try { return await awake(() => (locks ? locks.request('galactic-library-lifecycle', name === 'start' ? {} : { ifAvailable: true }, lock => (lock ? begin() : occupied())) : begin())); }
    finally { busy = null; progress = null; }
  }
  const report = (phase, done = null, total = null) => { progress = { operation: busy, phase, done, total }; try { onProgress(progress); } catch { /* a listener cannot stop the work */ } };
  const tryTo = async work => { try { await work(); return true; } catch { return false; } };

  /**
   * The deciding write. A rejected write normally stored nothing, but its answer alone can be lost,
   * so the stored value is read before anything is reported.
   */
  async function decide(updates, decided, failure) {
    // Forgotten before and after: a look at the library during this write may have seen either state.
    const forget = () => { decisions++; notCurrent = null; unsaved = true; }; forget();
    try { await area.set(updates); return; }
    catch (error) {
      let stored; try { stored = (await read(DATABASE_STORAGE_KEY))[DATABASE_STORAGE_KEY]; }
      catch { stop('unconfirmed', 'Galactic Library could not confirm whether the last step was saved. Reload this page to see your current library.', { cause: error }); }
      if (decided(stored)) return;
      const reason = storageError(error);
      stop(reason.code === 'storage-quota' ? 'space' : 'not-saved', failure, { cause: error });
    } finally { forget(); }
  }
  /**
   * The database a note still names although the library key holds a complete library again, for example after
   * a restore with the older controls. Remembered here, so that not every operation reads that library to find out.
   */
  let notCurrent = null, decisions = 0;
  /** Retained copies that are freed from a removed account. Nothing reads or replaces a copy meanwhile. */
  let forgetting = Promise.resolve();
  async function openNoted() {
    const generation = (await read(INFO))[INFO]?.generation; if (!generation || generation === notCurrent) return null;
    const before = decisions, { [DATABASE_STORAGE_KEY]: value } = await read(DATABASE_STORAGE_KEY), kind = libraryKind(value);
    if (kind === 'marker') return activeAdapter(value.generation); if (kind === 'library' && before === decisions) notCurrent = generation; return null;
  }
  async function dropAdapter() { const open = adapter; adapter = null; await open?.value.close(); }
  function activeAdapter(generation) {
    if (adapter?.generation !== generation) { adapter?.value.close(); adapter = { generation, value: createIndexedDbStoreAdapter({ indexedDB: factory, generation, settingsArea: area, runExclusive: writer.runExclusive, appVersion: appVersion(), onCommitted: onChanged }) }; }
    return adapter.value;
  }

  /** How the database named by the marker is doing. Only an answer of the browser counts as "missing". */
  async function probe(generation) {
    try {
      const { state } = await generationState(factory, generation);
      return state?.ready && plain(state.totals) ? { status: 'active', state } : { status: 'damaged', message: 'The library database has no valid beginning.' };
    } catch (error) {
      const cause = error?.cause?.name;
      if (error?.code === 'storage-not-found') return { status: 'missing' };
      if (cause === 'VersionError') return { status: 'newer' };
      if (error?.code === 'storage-corrupt') return { status: 'damaged', message: error.message };
      return { status: 'unavailable', message: error.message };
    }
  }
  /**
   * Deletes a database that is not the library. What makes it unnecessary is on the disk first. `draft`: it never
   * was the library, so nothing depends on it. The deletion itself can also be lost with the power; the note in
   * the database then says that it was given up, and the next start deletes it instead of offering it.
   */
  async function removeGeneration(generation, { draft = false, saved = false } = {}) {
    if (!draft && !saved) { if (now() < settled) throw new StorageInterfaceError('storage-aborted', 'Your browser is still saving. Wait two minutes, then try again.', { retryable: true }); await secure(); }
    if (adapter?.generation === generation) await dropAdapter();
    if (!draft) await tryTo(() => otherState(generation, { discarded: true, activatedAt: null }));
    await deleteLibraryDatabase(factory, generation, { patience: deletePatience });
  }
  /** A database that waits for its deletion answers nothing at all. Nobody waits for it: it is not the library. */
  const otherState = (generation, change = null) => { let timer; return Promise.race([generationState(factory, generation, change), new Promise((_, reject) => { timer = setTimeout(() => reject(new StorageInterfaceError('storage-aborted', 'This database does not answer.', { retryable: true })), deletePatience); })]).finally(() => clearTimeout(timer)); };
  /** Delete what is no longer needed. What cannot be deleted now stays listed and is tried again at the next start. */
  async function tidy() {
    const { [INFO]: info } = await read(INFO); if (!info?.cleanup?.length) return true;
    const left = []; for (const generation of info.cleanup) if (!await tryTo(() => removeGeneration(generation))) left.push(generation);
    const { [INFO]: latest } = await read(INFO); if (latest?.generation !== info.generation) return !left.length; // replaced meanwhile, with a list of its own
    if (!left.length && !info.generation) await area.remove([INFO]); else await area.set({ [INFO]: { ...latest, cleanup: left } }); return !left.length;
  }
  /** The writer refuses other work while the library is prepared for 1.2.0; replacing it must still be possible. */
  const exclusive = async work => ((await read(DOWNGRADE_STORAGE_KEY))[DOWNGRADE_STORAGE_KEY] ? work() : writer.runExclusive(work));
  /**
   * Steps of the companion connections: short notes in extension storage, never a change of the library. A replacement
   * renews the connections in its deciding write. Until each companion has agreed, a purchase saved there meets a
   * connection that no longer exists, so these steps do not wait until that write has certainly reached the disk.
   * They are saved after it in the same place and cannot reach the disk without it. Changes of the library do wait.
   * The browser reports the write before it is confirmed here, so steps that come early wait for the decision only.
   */
  let renewing = null;
  const connections = work => { if (!renewing) return writer.runExclusive(work); const step = renewing.then(work); renewing = step.then(() => {}, () => {}); return step; };
  /** From here connection steps wait for the answer of `work`, the deciding write, and no longer for the whole replacement. */
  async function decideConnections(work) { let go; renewing = new Promise(done => { go = done; }); try { return await work(); } finally { go(); } }
  /**
   * Lets the companions agree first, which normally takes less than 100 ms: securing the deciding write keeps the extension
   * storage of Chrome busy, and every step of the renewal would wait behind it. A companion that does not answer is not waited for.
   */
  async function connectionsRenewed(names) {
    const until = performance.now() + RENEWAL_MS;
    while (names.length && performance.now() < until) { const saved = (await read(CONNECTIONS))[CONNECTIONS] ?? {}; names = names.filter(name => saved[name]?.recovery || saved[name]?.setup && saved[name].status !== 'attention'); if (names.length) await new Promise(done => setTimeout(done, 10)); }
  }
  async function connectionsSettled() { for (let last = null; last !== renewing;) { last = renewing; await last; } renewing = null; }
  const freeze = (generation, frozen) => generationState(factory, generation, { frozen });
  const within = (time, work) => { let timer; return Promise.race([work(), new Promise((_, reject) => { timer = setTimeout(() => reject(new LifecycleError('stalled', 'The browser did not answer.')), time); })]).finally(() => clearTimeout(timer)); };

  /**
   * Watches work that prepares a new library. Only the time without progress counts, never the whole duration: each saved
   * or compared group, each block and each finished step is progress. Time is counted in ticks, so neither a computer
   * that sleeps nor a long calculation, during which no tick arrives, looks like a standstill.
   * Work that is given up can still have one request on its way. Until `decide` it can only reach the unfinished copy, which
   * nothing names as the library, and no further step begins. After `decide` nothing is given up: that write may still arrive.
   */
  function watch(message) {
    const control = new AbortController(), { signal } = control, tick = Math.min(10000, stallMs / 6); let quiet = 0, deciding = false, giveUp; const given = new Promise((_, reject) => { giveUp = reject; }); given.catch(() => {});
    const timer = setInterval(() => { if (++quiet * tick < stallMs) return; if (deciding) { report('waiting'); return; } const error = new LifecycleError('stalled', message); control.abort(error); giveUp(error); }, tick);
    const beat = () => { quiet = 0; }, step = async work => { signal.throwIfAborted(); const value = await work(); signal.throwIfAborted(); beat(); return value; };
    return { signal, beat, step, decide() { signal.throwIfAborted(); beat(); deciding = true; }, run: work => Promise.race([work(), given]), end: () => clearInterval(timer) };
  }

  /** How much of a copy is saved. A completed one counts as more than any part. */
  const writtenOf = async generation => (generation ? otherState(generation).then(({ state, load }) => (state?.ready ? Number.MAX_SAFE_INTEGER : load?.written ?? 0), () => 0) : 0);
  /** An attempt that is still noted when no move is running ended without an answer. It is counted once, wherever that is noticed first. */
  async function settleAttempt(note) {
    if (!note?.attempt) return note ?? null;
    const { attempt, ...rest } = note, further = await writtenOf(note.generation) > (attempt.written ?? 0), next = { ...rest, failures: (note.failures ?? 0) + (further ? 0 : 1), interruptions: (note.interruptions ?? 0) + 1 };
    if (exhausted(next)) next.error = { code: 'gave-up', message: 'Moving your library was interrupted several times, for example because the browser was closed or ran out of memory.', at: at() };
    await area.set({ [MIGRATION]: next }); return next;
  }

  // --- Start ------------------------------------------------------------------------------

  /**
   * Runs before anything else after every start of the background. Finishes or withdraws what was
   * interrupted. Never decides between two libraries: it only follows what the library key says.
   */
  const start = () => alone('start', async () => {
    // The copy of the previous library can be large and every first request waits here, so it is read only when it has to be looked at.
    const saved = await read(DATABASE_STORAGE_KEY, DOWNGRADE_STORAGE_KEY, ...Object.values(LIFECYCLE_KEYS).filter(key => key !== PREVIOUS));
    if (saved[CLEARING]) { return { finished: 'clear', ...await finishClear(saved[CLEARING]) }; }
    // The database remembers a Clear that extension storage has forgotten with the power. Everything here is older than it.
    const cleared = await within(deletePatience, () => readClearNote(factory)).catch(() => null);
    if (cleared?.id && saved[CLEARED]?.id !== cleared.id) return { finished: 'clear', ...await finishClear({ format: 1, id: cleared.id, generations: [] }) };
    if (cleared && !(Math.abs(now() - Date.parse(cleared.at)) < settleMs)) await tryTo(async () => { await deleteClearNote(factory); await area.remove([CLEARED]); });
    waitUntil(saved[INFO], saved[RETURNED]);
    const value = saved[DATABASE_STORAGE_KEY], kind = libraryKind(value), result = {};
    if (kind === 'newer' || kind === 'unknown') return result; await tryTo(() => area.remove([FLUSH_KEY])); if (kind === 'library') await tryTo(async () => { saved[MIGRATION] = await settleAttempt(saved[MIGRATION]); });
    let info = saved[INFO]; const known = await listLibraryGenerations(factory);
    const others = new Set([...(known ?? []), ...(info?.cleanup ?? []), ...(info?.generation ? [info.generation] : []), ...(saved[MIGRATION]?.generation ? [saved[MIGRATION].generation] : []), ...(saved[RETURNED]?.cleanup ?? [])]);
    if (kind === 'marker') {
      others.delete(value.generation);
      const { status, state } = await probe(value.generation);
      // Without a working library nothing is deleted: another generation may be the only readable data.
      if (status !== 'active') return result;
      if (state.frozen || !state.activatedAt) await tryTo(() => generationState(factory, value.generation, { frozen: null, activatedAt: state.activatedAt ?? value.activatedAt }));
      if (info?.generation !== value.generation) { info = { format: 1, generation: value.generation, activatedAt: value.activatedAt, cleanup: info?.cleanup ?? [] }; await area.set({ [INFO]: info }); }
      if (saved[MIGRATION]) await tryTo(() => area.remove([MIGRATION]));
    }
    if (kind === 'none' && info?.generation) {
      // The library key was removed while its companion key stayed. Only Clear library in an older
      // version does that. It could not reach this database, so its work is completed here.
      return { finished: 'older-clear', ...await finishClear({ generations: [...others], keepSettings: true }) };
    }
    const waiting = kind === 'library' && saved[MIGRATION] && !saved[RETURNED] && !saved[DOWNGRADE_STORAGE_KEY] && !exhausted(saved[MIGRATION]);
    if (kind === 'none' && saved[MIGRATION]) await tryTo(() => area.remove([MIGRATION]));
    const discard = new Set([...(info?.cleanup ?? []), ...(saved[RETURNED]?.cleanup ?? [])]), leftovers = [];
    for (const generation of others) {
      // Continued by migrate(), unless no attempt will follow by itself.
      if (waiting && generation === saved[MIGRATION].generation) continue;
      let state = null; if (!discard.has(generation)) try { ({ state } = await otherState(generation)); } catch (error) { if (error.code !== 'storage-not-found') { leftovers.push(generation); } continue; }
      // An unfinished copy, or one that never became the library, holds nothing of its own.
      if (discard.has(generation) || !state?.activatedAt) { await tryTo(() => removeGeneration(generation)); continue; }
      const since = state.leftoverSince ?? at(); if (!state.leftoverSince) await tryTo(() => generationState(factory, generation, { leftoverSince: since }));
      if (now() - Date.parse(since) > KEEP_DAYS * DAY) { await tryTo(() => removeGeneration(generation)); continue; }
      leftovers.push(generation);
    }
    if (leftovers.length) result.leftovers = leftovers.length;
    await tidy(); if (saved[FORGETTING]) await tryTo(forgetAccounts);
    const looked = (await read(INFO))[INFO], noted = kind === 'marker' && looked?.copy?.generation === value.generation && (looked.copy.until === null || now() < Date.parse(looked.copy.until));
    if (!noted) {
      const copy = (await read(PREVIOUS))[PREVIOUS]; let kept = copy ?? null;
      // The copy belongs to one activated library. Anywhere else it would keep what the person replaced or deleted.
      if (copy && (kind !== 'marker' || copy.generation !== (value.copyOf ?? value.generation) || now() - Date.parse(copy.savedAt) > KEEP_DAYS * DAY)) kept = await tryTo(() => area.remove([PREVIOUS])) ? null : undefined;
      // Noted only for a working library, and not when an unwanted copy could not be deleted. A new library is looked at again.
      if (kind === 'marker' && kept !== undefined && looked?.generation === value.generation) await tryTo(() => area.set({ [INFO]: { ...looked, copy: { generation: value.generation, until: kept ? new Date(Date.parse(kept.savedAt) + KEEP_DAYS * DAY).toISOString() : null } } }));
    }
    if (saved[RETURNED]?.cleanup?.length && known && !(await listLibraryGenerations(factory)).some(id => saved[RETURNED].cleanup.includes(id))) await tryTo(() => area.set({ [RETURNED]: { ...saved[RETURNED], cleanup: [] } }));
    return result;
  });

  /** When the browser has certainly saved everything, while that is still to come. */
  const waiting = note => (note?.cleanup?.length && Date.parse(note.wait) > now() ? { waitUntil: note.wait } : {});
  /** The state in words a page can show. Changes nothing. */
  async function state() {
    // Asked again and again while a move is shown. Reading the whole library each time would only take the memory that the move needs.
    if (busy === 'migrate' && moving) return { kind: 'library', status: 'old', items: moving.items, migration: null, progress, busy, previous: null, protected: null, leftovers: [] };
    const saved = await read(DATABASE_STORAGE_KEY, DOWNGRADE_STORAGE_KEY, ...Object.values(LIFECYCLE_KEYS)), value = saved[DATABASE_STORAGE_KEY], kind = libraryKind(value), copy = saved[PREVIOUS], info = saved[INFO], withheld = await withheldCopies(saved[FORGETTING], value);
    const out = { kind, progress, busy, previous: copy ? { savedAt: copy.savedAt, items: copy.items, bytes: copy.content.length, until: new Date(Date.parse(copy.savedAt) + KEEP_DAYS * DAY).toISOString(), ...(withheld(copyName(copy)) ? { withheld: true } : {}) } : null, protected: info?.persisted ?? null, leftovers: [] };
    if (saved[CLEARING]) return { ...out, status: 'clearing' };
    if (kind === 'marker') { const found = await probe(value.generation); Object.assign(out, { status: found.status, generation: value.generation, activatedAt: value.activatedAt, ...(found.message ? { message: found.message } : {}), ...(found.state ? { items: found.state.totals.items, revision: found.state.revision } : {}) }); if (found.status === 'active') out.lookup = await activeAdapter(value.generation).lookupState().catch(() => null); }
    else if (kind === 'library') Object.assign(out, saved[DOWNGRADE_STORAGE_KEY] ? { status: saved[RETURNED]?.cleanup?.length ? 'prepared-legacy-unfinished' : 'prepared-legacy', ...waiting(saved[RETURNED]) } : saved[RETURNED] ? { status: saved[RETURNED].cleanup?.length ? 'prepared-unfinished' : 'prepared', ...waiting(saved[RETURNED]), preparedAt: saved[RETURNED].preparedAt, version: saved[RETURNED].version ?? '1.3.0' } : { status: 'old' }, { items: Object.keys(value.providerItems ?? {}).length, migration: saved[MIGRATION] ? { failures: saved[MIGRATION].failures ?? 0, interruptions: saved[MIGRATION].interruptions ?? 0, paused: exhausted(saved[MIGRATION]), error: saved[MIGRATION].error ?? null } : null });
    else out.status = kind === 'none' ? 'empty' : kind;
    for (const generation of await listLibraryGenerations(factory) ?? []) if (generation !== out.generation && generation !== saved[MIGRATION]?.generation && !info?.cleanup?.includes(generation) && !saved[RETURNED]?.cleanup?.includes(generation)) try { const { state: other } = await otherState(generation); // Its time starts only when there is a working library again.
      if (other?.activatedAt) out.leftovers.push({ generation, items: other.totals.items, activatedAt: other.activatedAt, until: other.leftoverSince ? new Date(Date.parse(other.leftoverSince) + KEEP_DAYS * DAY).toISOString() : null, ...(withheld(generation) ? { withheld: true } : {}) }); } catch { /* reported at the next start */ }
    return out;
  }

  // --- Moving to the new storage -------------------------------------------------------------

  /** A start time in the future, after a change of the computer's clock, must not block for ever. */
  const isRecent = scan => Math.abs(now() - Date.parse(scan?.startedAt)) < ACTIVE_WORK_MS;
  function requireNoRecentScan(scans) {
    if (Object.values(scans ?? {}).some(isRecent)) stop('active-work', 'A library scan is still running. Your library is moved when it has finished.');
  }
  /** Finish or refuse work in progress with the existing code. A scan that stopped long ago is cancelled. */
  async function settle() {
    const scans = (await read(SCANS))[SCANS];
    requireNoRecentScan(scans);
    const job = (await read(GOOGLE_BOOKS_ENRICHMENT_JOB_STORAGE_KEY))[GOOGLE_BOOKS_ENRICHMENT_JOB_STORAGE_KEY];
    if (job?.runId && job.leaseUntil > now()) stop('active-work', 'Book details are still being updated. Your library is moved when this has finished.');
    for (const [provider, scan] of Object.entries(scans ?? {})) await tryTo(() => writer.execute('cancelProviderScan', [provider, scan?.attemptRef]));
  }
  const attempts = library => [...Object.values(library.providerProfiles).map(profile => profile.state), ...Object.values(library.providers)].filter(holder => holder?.syncHealth?.status === 'running');
  function cancelAttempts(library) {
    const cancelled = health => validateSyncHealth({ ...health, status: 'cancelled', finishedAt: at(), retryable: true });
    for (const holder of attempts(library)) holder.syncHealth = cancelled(holder.syncHealth);
    return library;
  }
  const emptyLayers = saved => LAYERS.every(key => !saved[key] || plain(saved[key]) && !Object.keys(saved[key]).length);
  /** The stored library in its exact content, without keeping it: a digest, or the kind when there is none. */
  const storedDigest = async (value, beat) => (libraryKind(value) === 'library' ? libraryDigest(value, beat) : libraryKind(value));
  /**
   * The library with everything that is still to be added to it, and `unchanged()`, which reads the source again and tells
   * whether it is exactly the same. The source itself is not kept: normally it is equal to the library that is in memory
   * anyway, otherwise its digest is compared.
   */
  async function settledLibrary({ step, beat }) {
    for (let round = 0; round < 4; round++) {
      const early = await step(() => read(...LAYERS));
      // A scan can start after settle() and before this snapshot is read.
      requireNoRecentScan(early[SCANS]);
      const simple = emptyLayers(early), before = simple ? null : await step(async () => storedDigest((await read(DATABASE_STORAGE_KEY))[DATABASE_STORAGE_KEY], beat));
      let library; try { library = await step(() => writer.execute('getDatabase')); await step(() => writer.execute('getDowngradeState')).then(found => { if (found.prepared) stop('prepared', 'Your library is prepared for an older version. Choose Keep using this version first.'); }); }
      catch (error) { if (error instanceof LifecycleError) throw error; stop('not-movable', `Your library cannot be moved yet and stays where it is. ${error.message}`, { cause: error }); }
      // Shown without details that could not be verified, or without an update that could not be saved. The existing
      // code refuses every change then, so that nothing unverified is taken over or lost. Moving would do just that.
      if (writer.libraryHealth?.()) stop('unverified', 'Your library was not moved, because a saved part of it could not be verified or updated first. The message at the top of this page says what to do.');
      const running = attempts(library).length > 0;
      const same = await step(async () => {
        const { [DATABASE_STORAGE_KEY]: value, ...layers } = await read(...SOURCE), kind = libraryKind(value); if (!equalStoredJson(layers, early)) return null;
        // Nothing to add, and equal: the library in memory is the source.
        if (simple && (kind === 'none' || kind === 'library' && equalStoredJson(value, library))) return kind === 'none' ? kind : running ? storedDigest(value, beat) : library;
        return !simple && await storedDigest(value, beat) === before ? before : null;
      });
      if (!same) continue;
      const unchanged = async () => { const { [DATABASE_STORAGE_KEY]: value, ...layers } = await read(...SOURCE); return equalStoredJson(layers, early) && (typeof same === 'string' ? await storedDigest(value, beat) === same : equalStoredJson(value, same)); };
      // The existing code keeps a copy of its own for the next request. Nothing asks for it while the library is being moved.
      await step(() => writer.runExclusive(async () => { writer.invalidateQuerySnapshot?.(null, 'library-moving'); }));
      // The existing code has validated what it returns. A second validation is needed only after a change.
      return { library: running ? validateDatabase(cancelAttempts(structuredClone(library))) : library, unchanged };
    }
    return stop('changed', 'Your library keeps changing. It stays where it is and can be moved later.');
  }
  async function requireSpace(bytes) {
    let estimate; try { estimate = await storageManager?.estimate?.(); } catch { return; }
    if (!Number.isFinite(estimate?.quota) || !Number.isFinite(estimate?.usage)) return;
    const free = estimate.quota - estimate.usage, needed = Math.ceil(bytes * SPACE_FACTOR);
    if (free < needed) stop('space', `There is not enough browser storage to move your library. About ${Math.ceil((needed - free) / 2 ** 20)} MB more is needed. Your library keeps working as before.`, { details: { needed, free } });
  }
  /** Ask the browser not to remove the database on its own. A refusal is noted and stops nothing. */
  async function askForProtection() {
    if (typeof storageManager?.persist !== 'function') return null;
    try { if (await storageManager.persisted?.()) return true; return await Promise.race([storageManager.persist(), new Promise(done => setTimeout(done, 3000, null))]); } catch { return null; }
  }
  /**
   * Move the library to a new database. The old library stays the current one, and fully usable,
   * until the marker is written. `automatic` moves respect earlier failures and the preparation for an older version.
   */
  const migrate = ({ automatic = false, backupToken = null } = {}) => alone('migrate', async () => {
    const saved = await read(DOWNGRADE_STORAGE_KEY, ...Object.values(LIFECYCLE_KEYS).filter(key => key !== PREVIOUS)), kindNow = async () => libraryKind((await read(DATABASE_STORAGE_KEY))[DATABASE_STORAGE_KEY]);
    if (saved[CLEARING]) stop('clearing', 'Clear library has not finished yet.');
    if (saved[INFO]?.generation && await kindNow() === 'marker') return { moved: false, reason: 'already-moved' };
    if (automatic && (saved[RETURNED] || saved[DOWNGRADE_STORAGE_KEY])) return { moved: false, reason: 'prepared' };
    // `record` is what is noted about the move once this attempt has ended with an answer.
    let record = await settleAttempt(saved[MIGRATION]); if (automatic && exhausted(record)) return { moved: false, reason: 'failed-before' };
    // Noted before the library is read for the first time, and on the disk: an attempt that takes the background, the browser
    // or the computer down with it is counted all the same. Without this note nothing is started.
    const attempt = { at: at(), written: await writtenOf(record?.generation) };
    try { await area.set({ [MIGRATION]: { format: 1, failures: 0, ...record, attempt } }); } catch (error) { stop('not-saved', 'Your browser could not save anything, so your library was not moved. It stays where it is.', { cause: error }); }
    unsaved = true; await tryTo(() => within(stallMs, secure)); moving = {}; let made = null, kept = false; // the copy of this attempt, and whether it was in use before
    const guard = watch('Your browser stopped answering while your library was being moved. Your library was not changed and keeps working as before.'), { step, beat, signal } = guard;
    const noted = () => (record && (record.generation || record.failures || record.interruptions || record.error) ? { [MIGRATION]: { format: 1, failures: 0, ...record } } : null);
    try { return await guard.run(() => move()); }
    catch (error) {
      if (error.code === 'unconfirmed') throw error;
      const known = error instanceof LifecycleError ? error : wrap(error);
      // An interrupted copy can continue later. A wrong, oversized or stuck one is given up, which also frees its space. What
      // still arrives for a stuck one meets a database that nothing names any more; the next attempt begins with a new one.
      if (GIVEN_UP.includes(known.code)) { if (made && !kept) await tryTo(() => removeGeneration(made, { draft: true })); if (made && !kept && record) delete record.generation; void tryTo(() => area.remove([PREVIOUS])); }
      if (!NOT_COUNTED.includes(known.code)) record = { ...record, failures: (record?.failures ?? 0) + 1, error: { code: known.code, message: known.message, at: at() } };
      // Shown until it changes, but not an attempt that says anything about the next one.
      else if (known.code === 'unverified') record = { ...record, error: { code: known.code, message: known.message, at: at() } };
      const note = noted(); await tryTo(() => within(2 * deletePatience, () => (note ? area.set(note) : area.remove([MIGRATION])))); throw known;
    } finally { guard.end(); moving = null; }

    async function move() {
      const kind = await step(kindNow); if (kind === 'marker') { record = null; await area.remove([MIGRATION]); return { moved: false, reason: 'already-moved' }; }
      if (kind !== 'library' && kind !== 'none') stop('not-movable', 'The saved library cannot be read by this version, so it was not moved.');
      report('preparing'); const timings = {}; let mark = performance.now(); const lap = name => { const time = performance.now(); timings[name] = Math.round(time - mark); mark = time; };
      await step(settle);
      const { library, unchanged } = await settledLibrary(guard), items = Object.keys(library.providerItems).length; moving = { items }; lap('read');
      const proof = backupToken ? sameAsBackup(library, backupToken) : false;
      // Where nothing was saved yet, there is nothing to keep. The copy is made first, because one pass gives the copy, the size and
      // the digest of the library; it is stored after the check.
      const packed = proof || kind === 'none' ? null : await step(() => packLibrary(library, {}, beat)); let size = packed?.size ?? 0;
      const digest = packed?.digest ?? await step(() => libraryDigest(library, block => { size += block.length; beat(); })); lap('compress');
      let resumed = 0, complete = false;
      const begun = record?.generation ? await step(() => otherState(record.generation).then(({ state: found }) => found, () => null)) : null;
      if (record?.source !== digest) {
        // One that was in use before the marker was lost may hold later changes. It is offered at the next start instead.
        if (record?.generation && !begun?.activatedAt) await step(() => tryTo(() => removeGeneration(record.generation, { draft: true })));
        record = { ...record, format: 1, generation: crypto.randomUUID(), source: digest, startedAt: at() };
      }
      // Made from exactly this library, compared and completed: only the marker is missing. It was either never
      // written or lost with the power. In the second case this database also holds the changes made since.
      else { record = { ...record, generation: record.generation ?? crypto.randomUUID() }; complete = Boolean(begun?.ready && !begun.discarded); kept = Boolean(begun?.activatedAt); }
      delete record.error; const { generation } = record; made = generation;
      await requireSpace(size);
      await step(() => area.set({ [MIGRATION]: { ...record, attempt: { ...attempt, written: 0 } } })); attempt.written = await step(() => writtenOf(generation)); if (attempt.written) await step(() => area.set({ [MIGRATION]: { ...record, attempt } }));
      return writer.runExclusive(() => guard.run(async () => {
        if (!await step(unchanged)) stop('changed', 'Your library changed while it was being moved. It stays where it is and is moved again later.');
        lap('compare');
        if (!complete) {
          const load = await step(() => loadLibraryGeneration(factory, generation, library, { source: digest, signal, onProgress: done => { beat(); report('copying', done, items); } })); resumed = load.resumedAt; lap('write');
          await step(() => verifyLibraryGeneration(factory, generation, library, { signal, onProgress: done => { beat(); report('checking', done, load.records); } })); lap('verify');
        }
        report('keeping');
        if (packed) {
          try { await step(() => area.set({ [PREVIOUS]: { ...packed, generation, savedAt: at(), schemaVersion: DATABASE_SCHEMA_VERSION } })); } catch (error) { if (signal.aborted) throw error; stop('space-copy', 'The copy of your previous library could not be saved, usually because there is not enough space. Your library was not moved. Free some space, or save a complete backup and continue without the copy.', { cause: error }); }
          // What was stored is read again in full. Its digest is compared with the one of the library itself.
          if (await step(async () => checkCopy((await read(PREVIOUS))[PREVIOUS], beat).catch(() => null)) !== digest) stop('verification', 'The copy of your previous library could not be confirmed, so your library was not moved.');
        }
        lap('copy');
        const persisted = await step(askForProtection);
        if (!complete) await step(() => sealLibraryGeneration(factory, generation, { signal }));
        if (!await step(unchanged)) stop('changed', 'Your library changed while it was being moved. It stays where it is and is moved again later.');
        report('activating'); const activatedAt = at(); guard.decide();
        await decide({ ...retired, [MIGRATION]: null, [RETURNED]: null, [INFO]: { format: 1, generation, activatedAt, persisted, cleanup: saved[INFO]?.cleanup ?? [], ...untilSettled() }, [DATABASE_STORAGE_KEY]: { schemaVersion: MARKER_VERSION, storage: 'indexeddb-v1', generation, activatedAt } },
          stored => stored?.generation === generation, 'The last step could not be saved. Your library was not moved and keeps working as before.');
        await afterDecision(generation, activatedAt); lap('activate');
        return { moved: true, generation, items, resumed: complete ? 'complete' : resumed, withoutCopy: proof, timings };
      }));
    }
  });
  const GIVEN_UP = ['verification', 'space', 'space-copy', 'changed', 'stalled'];
  const retired = { [OBSERVATION_KEY]: null, [OBSERVATION_HEAD_KEY]: null, [PROVIDER_CHECKS_KEY]: null, [SCANS]: {}, [FEED_UPLOAD_KEY]: {} };
  function wrap(error) {
    const reason = storageError(error);
    if (reason.code === 'storage-quota') return new LifecycleError('space', 'There is not enough browser storage. Your library was not changed and keeps working as before.', { cause: error });
    if (reason.code === 'storage-corrupt') return new LifecycleError('verification', 'The new copy did not match your library, so it was not used. Your library keeps working as before.', { cause: error });
    return new LifecycleError('interrupted', `The library operation was interrupted. Your library was not changed. ${reason.message}`, { cause: error });
  }
  /** After the marker: nothing here can undo the decision, and everything is repeated at the next start if needed. */
  async function afterDecision(generation, activatedAt) {
    if (adapter && adapter.generation !== generation) await dropAdapter(); writer.invalidateObservationSnapshot?.(); writer.invalidateQuerySnapshot?.(null, 'library-moved'); waitUntil(untilSettled());
    // The marker is on the disk before the database counts as used and before anything else is given up. The library is not
    // held up by a browser that does not answer here: everything below is repeated at the next start.
    try { await within(stallMs, secure); } catch (error) { if (error.code === 'stalled') return; }
    await tryTo(() => generationState(factory, generation, { activatedAt }));
    await tryTo(() => area.remove([OBSERVATION_KEY, OBSERVATION_HEAD_KEY, PROVIDER_CHECKS_KEY, MIGRATION, RETURNED]));
    await tryTo(tidy);
  }

  // --- Restore -------------------------------------------------------------------------------

  function beginRestore({ totalBytes }) {
    if (!Number.isInteger(totalBytes) || totalBytes <= 0 || totalBytes > MAX_BACKUP_BYTES) stop('invalid', 'Choose a Galactic Library backup of 200 MiB or less.');
    session = { token: crypto.randomUUID(), chunks: [], size: 0, totalBytes, expires: now() + SESSION_MS }; return { token: session.token, maxChunkBytes: BACKUP_RESTORE_CHUNK_BYTES };
  }
  const active = token => (session && session.token === token && session.expires > now() ? session : stop('expired', 'The selected backup is no longer available. Select it again.'));
  function appendRestore(token, index, chunk) {
    const open = active(token); if (!open.chunks || index !== open.chunks.length || typeof chunk !== 'string' || chunk.length > BACKUP_RESTORE_CHUNK_BYTES) stop('invalid', 'Backup chunk arrived out of order.');
    open.size += chunk.length; if (open.size > open.totalBytes) stop('invalid', 'Backup chunk exceeds its allowed size.');
    open.chunks.push(chunk); open.expires = now() + SESSION_MS;
  }
  /** Checks the whole file once. The result is used as it is, so nothing is validated twice. */
  function checkRestore(token) {
    const open = active(token);
    if (!open.valid) {
      let parsed; const text = open.chunks.join(''); open.chunks = null;
      try { parsed = JSON.parse(text); open.valid = { library: parseBackup(parsed), preferences: parseBackupPreferences(parsed), exportedAt: typeof parsed?.exportedAt === 'string' ? parsed.exportedAt : null, complete: parsed?.database?.schemaVersion === DATABASE_SCHEMA_VERSION && parsed.scope === undefined && parsed.legacyExport === undefined }; }
      catch (error) { session = null; stop('invalid', error.message, { cause: error }); }
    }
    const { library, exportedAt, complete } = open.valid; return { items: Object.keys(library.providerItems).length, exportedAt, complete };
  }
  function sameAsBackup(library, token) {
    checkRestore(token); const { valid } = active(token);
    if (!valid.complete || !equalStoredJson(valid.library, validateDatabase(structuredClone(createBackup(library).database)))) stop('backup-mismatch', 'This file is not a complete backup of your current library. Nothing was changed. Export a new backup and select it.');
    return true;
  }
  /** Identifies the library a person has reviewed, so that a confirmation never replaces a different one. */
  async function currentToken() {
    const { [DATABASE_STORAGE_KEY]: value } = await read(DATABASE_STORAGE_KEY);
    if (libraryKind(value) !== 'marker') return providerCheckDigest(value ?? {}).catch(() => 'unreadable');
    const { state: found } = await probe(value.generation); return `${value.generation}:${found?.revision ?? 'unavailable'}`;
  }
  async function installSecret() {
    const existing = (await read(INSTALL_SECRET_META_KEY))[INSTALL_SECRET_META_KEY]; if (isValidInstallSecretRecord(existing)) return existing;
    const created = generateInstallSecretRecord(); await area.set({ [INSTALL_SECRET_META_KEY]: created }); return created;
  }
  /** Everything outside the library that an explicit replacement resets, as in the existing restore. */
  async function replacementSettings(library, preferences) {
    const accounts = Object.fromEntries(['humble', 'fanatical'].map(provider => [provider, Object.values(library.providerProfiles).filter(row => row.provider === provider).map(row => row.profileId)]));
    let patch, disconnected = []; try { ({ patch, retired: disconnected } = await globalThis.GalacticPurchaseSync.restorationPatch(area, accounts)); } catch { patch = { [globalThis.GalacticPurchaseSync.KEY]: {} }; }
    const updates = { ...patch, ...retired, [PROFILE_HINTS]: null, [NOTIFICATIONS]: { enabled: false, lastNotifiedDay: '' }, [KINDLE_REFRESH_KEY]: null, [KINDLE_REFRESH_ARCHIVES_KEY]: {}, [GOOGLE_BOOKS_ENRICHMENT_JOB_STORAGE_KEY]: null, [DOWNGRADE_STORAGE_KEY]: null, [PREVIOUS]: null, [MIGRATION]: null, [RETURNED]: null };
    if (preferences !== undefined) { let kept = {}; try { kept = validateUiPreferences((await read(UI_PREFERENCES_KEY))[UI_PREFERENCES_KEY] ?? {}); } catch { /* unreadable display settings do not block a restore */ } updates[UI_PREFERENCES_KEY] = validateUiPreferences({ ...kept, ...preferences }); }
    return { updates, disconnected };
  }
  /**
   * Build, check and activate a new generation next to whatever is there now. The current library
   * is not read, so a damaged or unknown one cannot stand in the way.
   */
  async function replaceLibrary(library, { preferences, expected = null, aside = [], keepSettings = false, retire = [] } = {}) {
    const timings = {}; let mark = performance.now(); const lap = name => { const time = performance.now(); timings[name] = Math.round(time - mark); mark = time; };
    if (Object.values(library.providerProfiles).some(row => CONSOLE_BINDING_PROVIDERS.includes(row.provider) && typeof row.sourceAccountFingerprint === 'string')) await migrateConsoleFingerprints(library.providerProfiles, await installSecret());
    const generation = crypto.randomUUID(), items = Object.keys(library.providerItems).length; let frozen = null, jobs = {};
    lap('prepare');
    try {
      const load = await loadLibraryGeneration(factory, generation, library, { onProgress: done => report('copying', done, items) }); lap('write');
      await verifyLibraryGeneration(factory, generation, library, { onProgress: done => report('checking', done, load.records) }); lap('verify');
      if (aside.length) await setAsideInGeneration(factory, generation, aside, at());
      await sealLibraryGeneration(factory, generation); const persisted = await askForProtection();
      await exclusive(async () => {
        const { [DATABASE_STORAGE_KEY]: before, [INFO]: info } = await read(DATABASE_STORAGE_KEY, INFO), former = libraryKind(before) === 'marker' ? before.generation : null;
        // From here no page can save into the library that is about to be replaced.
        if (former && await tryTo(() => freeze(former, generation))) frozen = former;
        // A repair keeps the state of unfinished jobs. Unreadable ones are given up instead of returning to an old state.
        if (keepSettings) { jobs = { ...noJobs }; if (former) await tryTo(async () => { jobs = await jobsOf(former); }); }
        if (expected !== null && await currentToken() !== expected) stop('changed', 'Your library changed while the backup was being reviewed. Select the backup again to confirm.');
        const { updates: settings, disconnected } = keepSettings ? { updates: {}, disconnected: [] } : await replacementSettings(library, preferences), activatedAt = at(), copyOf = keepSettings && former ? { copyOf: before.copyOf ?? former } : {}; report('activating');
        try {
          await decideConnections(() => decide({ ...settings, ...jobs, [INFO]: { format: 1, generation, activatedAt, persisted, cleanup: [...new Set([...(info?.cleanup ?? []), ...(former ? [former] : []), ...retire])], ...untilSettled() }, [DATABASE_STORAGE_KEY]: { schemaVersion: MARKER_VERSION, storage: 'indexeddb-v1', generation, activatedAt, ...copyOf } },
            stored => stored?.generation === generation, 'The restored library could not be saved. Your library was not changed.'));
          frozen = null; await dropAdapter(); await tryTo(() => connectionsRenewed(Object.entries(settings[CONNECTIONS] ?? {}).filter(([, value]) => value?.recovery).map(([name]) => name))); await tryTo(() => area.remove(keepSettings ? [] : [PREVIOUS, DOWNGRADE_STORAGE_KEY])); await afterDecision(generation, activatedAt); lap('activate');
        } finally { await connectionsSettled(); }
        // Nobody waits for a companion that does not answer, least of all while the library is locked.
        if (disconnected.length) void Promise.resolve().then(() => onPurchaseSyncInvalidated(disconnected)).catch(() => { /* it notices at its next request */ });
      });
      return { restored: true, generation, items, timings };
    } catch (error) {
      if (error.code === 'unconfirmed') throw error;
      if (frozen) await tryTo(() => freeze(frozen, null));
      await tryTo(() => removeGeneration(generation, { draft: true })); throw error instanceof LifecycleError ? error : wrap(error);
    }
  }
  const confirmedOnly = (options, message) => { if (options?.confirmed !== true) stop('needs-confirmation', message); };
  const restore = (token, options = {}) => alone('restore', async () => {
    confirmedOnly(options, 'Confirm that this backup should replace your library.');
    checkRestore(token); const { library, preferences } = active(token).valid; session = null; report('preparing');
    return replaceLibrary(cancelAttempts(library), { preferences, expected: options.expected ?? null });
  });
  /** The same for a library that is already in memory instead of in a file. */
  const restoreLibrary = (library, preferences, options = {}) => alone('restore', async () => { confirmedOnly(options, 'Confirm that this backup should replace your library.'); report('preparing'); return replaceLibrary(cancelAttempts(validateDatabase(library)), { preferences, expected: options.expected ?? null }); });
  const abortRestore = token => { if (session?.token === token) session = null; return { aborted: true }; };

  // --- Clear ---------------------------------------------------------------------------------

  /** The note is written first and removed last. While it exists, clearing continues before anything is opened. */
  const clear = (options = {}) => alone('clear', async () => {
    confirmedOnly(options, 'Confirm that your library should be deleted.');
    const saved = await read(DATABASE_STORAGE_KEY, INFO, MIGRATION, RETURNED, CLEARING), value = saved[DATABASE_STORAGE_KEY];
    const generations = [...new Set([...(saved[CLEARING]?.generations ?? []), ...(libraryKind(value) === 'marker' ? [value.generation] : []), ...(saved[INFO]?.generation ? [saved[INFO].generation] : []), ...(saved[INFO]?.cleanup ?? []), ...(saved[MIGRATION]?.generation ? [saved[MIGRATION].generation] : []), ...(saved[RETURNED]?.cleanup ?? []), ...(await listLibraryGenerations(factory).catch(() => null) ?? [])])];
    const note = { format: 1, id: crypto.randomUUID(), startedAt: at(), generations }; await area.set({ [CLEARING]: note });
    // From here a power failure cannot take the Clear back. Firefox needs no second note: its extension storage is a database.
    if (typeof area.flush !== 'function') await tryTo(() => within(deletePatience, () => writeClearNote(factory, { id: note.id, at: note.startedAt })));
    return finishClear(note);
  });
  async function finishClear(note) {
    session = null; await dropAdapter();
    // Settings, connections and supporting records are removed by the existing code, which can do so without reading the library.
    // Data set aside by an earlier recovery may refuse to go. That is reported, but it keeps nothing else: the databases are
    // deleted all the same, and the note does not stay, because it would delete a library that is started meanwhile.
    let incomplete = null;
    if (!note.keepSettings) try { await writer.execute('clearDatabase'); } catch (error) { if ((await read(DATABASE_STORAGE_KEY))[DATABASE_STORAGE_KEY]) throw error; incomplete = error; }
    await area.remove([DATABASE_STORAGE_KEY, INFO, MIGRATION, PREVIOUS, RETURNED, FORGETTING].filter(key => !(note.keepSettings && key === INFO)));
    // If the power fails now, the note and the removed copy must not come back without the databases, or the reverse.
    // Without space even for this the person's wish comes first: everything is deleted.
    await tryTo(secure);
    const all = new Set([...note.generations, ...(await listLibraryGenerations(factory).catch(() => null) ?? [])]), left = [];
    await Promise.all([...all].map(async generation => { if (!await tryTo(() => removeGeneration(generation, { saved: true }))) left.push(generation); }));
    // The library is gone. What another open page still holds stays listed for deletion, so that a new library can be started meanwhile.
    await area.set({ [CLEARING]: null, [INFO]: left.length ? { format: 1, cleanup: left } : null, ...(note.id ? { [CLEARED]: { id: note.id } } : {}) });
    if (!left.length) await tryTo(() => area.remove([CLEARING, INFO])); unsaved = true;
    // The second note goes when the first place has certainly kept the end of this Clear, otherwise at a later start.
    if (await tryTo(secure) && proven && note.id) await tryTo(async () => { if (typeof area.flush !== 'function') await within(deletePatience, () => deleteClearNote(factory)); await area.remove([CLEARED]); }); if (incomplete) throw incomplete; return { cleared: true, remaining: left.length };
  }

  // --- The previous library, and databases left by an older version -----------------------------

  const previousLibrary = async () => { await forgetting; const copy = (await read(PREVIOUS))[PREVIOUS]; if (!copy) stop('missing', 'There is no saved copy of your previous library.'); const library = validateDatabase(await unpackLibrary(copy)); await refuseWithheld(copyName(copy)); return library; };
  const leftoverLibrary = async generation => {
    await forgetting;
    const { [DATABASE_STORAGE_KEY]: value } = await read(DATABASE_STORAGE_KEY); if (value?.generation === generation) stop('invalid', 'This is your current library.');
    // Asked before it is opened, because a database that waits for its deletion never answers, and again after it was read.
    await refuseWithheld(generation); await otherState(generation);
    const other = createIndexedDbStoreAdapter({ indexedDB: factory, generation, settingsArea: area }); try { const library = validateDatabase((await other.readLibrary()).library); await refuseWithheld(generation); return library; } finally { await other.close(); }
  };
  const exportPrevious = async () => createBackup(await previousLibrary());
  const deletePrevious = (options = {}) => alone('delete-previous', async () => { confirmedOnly(options, 'Confirm that the copy should be deleted.'); await area.remove([PREVIOUS]); await cleanCopies(); unsaved = true; await tryTo(secure); return { deleted: true }; });
  const restorePrevious = (options = {}) => alone('restore', async () => { confirmedOnly(options, 'Confirm that your library should return to the earlier copy. Later changes are lost.'); await cleanCopies(); return replaceLibrary(await previousLibrary(), { expected: options.expected ?? null }); });
  const exportLeftover = async generation => createBackup(await leftoverLibrary(generation));
  const restoreLeftover = (generation, options = {}) => alone('restore', async () => { confirmedOnly(options, 'Confirm that this library should replace your current one.'); await cleanCopies(); return replaceLibrary(await leftoverLibrary(generation), { expected: options.expected ?? null, retire: [generation] }); });
  const deleteLeftover = (generation, options = {}) => alone('delete-leftover', async () => {
    confirmedOnly(options, 'Confirm that this data should be deleted.'); const { [DATABASE_STORAGE_KEY]: value } = await read(DATABASE_STORAGE_KEY); if (value?.generation === generation) stop('invalid', 'This is your current library.');
    try { await removeGeneration(generation); } catch (error) { stop('blocked', error.message, { cause: error }); } await cleanCopies(); return { deleted: true };
  });

  // --- Repair --------------------------------------------------------------------------------

  /** Reads every record that can still be read. What a repair would leave out is listed before anything is changed. */
  async function readForRepair() {
    const { [DATABASE_STORAGE_KEY]: value } = await read(DATABASE_STORAGE_KEY); if (libraryKind(value) !== 'marker') stop('invalid', 'Only a library in the new storage can be repaired here.');
    let found; try { found = await salvageLibrary(factory, value.generation); } catch (error) { stop(error.code === 'storage-not-found' ? 'missing' : 'unavailable', error.code === 'storage-not-found' ? 'The library database is missing. Restore a backup instead.' : `The library database cannot be opened right now. Nothing was changed. ${error.message}`, { cause: error }); }
    return { ...found, generation: value.generation, expected: await currentToken() };
  }
  const previewRepair = async () => { const { library, damaged, expected } = await readForRepair(); return { items: Object.keys(library.providerItems).length, damaged: damaged.map(({ store, key, reason }) => ({ store, key, reason })), expected }; };
  const repair = (options = {}) => alone('repair', async () => {
    confirmedOnly(options, 'Confirm that the readable records should be used.'); report('preparing');
    const { library, damaged, quarantined, expected } = await readForRepair();
    if (options.expected !== expected) stop('changed', 'Your library changed after the check. Check it again.');
    return { ...await replaceLibrary(library, { expected, keepSettings: true, aside: [...quarantined, ...damaged] }), setAside: damaged.length };
  });

  // --- An older version ------------------------------------------------------------------------

  async function currentLibrary() {
    const { [DATABASE_STORAGE_KEY]: value } = await read(DATABASE_STORAGE_KEY);
    if (libraryKind(value) !== 'marker') stop('invalid', 'Your library is already in the place older versions use.');
    const { library, damaged } = await activeAdapter(value.generation).readLibrary();
    return { library, damaged, generation: value.generation };
  }
  /** A complete backup in the unchanged file format. Damaged records are left out and counted. */
  async function exportCurrent() { const { library, damaged } = await currentLibrary(), { [UI_PREFERENCES_KEY]: preferences } = await read(UI_PREFERENCES_KEY); return { backup: createBackup(library, preferences ?? undefined), leftOut: damaged.length }; }

  /**
   * Write the current library back to the place and format of 1.3.0, with every later change. Then the
   * database is deleted: 1.3.0 could neither see nor clear it, and it must not return later.
   */
  /** Everything that decides whether and how an older version can use the library. Changes nothing. */
  async function checkForOlderVersion(token, { version = '1.3.1' } = {}) {
    const { library, damaged } = await currentLibrary(); if (damaged.length) stop('damaged', `${damaged.length} damaged records cannot be written back. Repair your library first.`, { details: { damaged: damaged.length } });
    try { refuseUnsupportedLegacyProviders(library); refuseTooLargeForOlder(library, olderFormat(version)); } catch (error) { stop(error.code, error.message); }
    sameAsBackup(library, token); return { itemCount: Object.keys(library.providerItems).length, notIncluded: version === '1.2.0' ? describeLegacyLimits(projectLegacyDatabase(library).report) : [], digest: await currentToken() };
  }
  /** Version 1.2.0 and earlier need the existing conversion after this step, which 1.3.1 and 1.3.0 use as it is. */
  const olderFormat = version => (['1.3.0', '1.2.0'].includes(version) ? '1.3.0' : '1.3.1');
  const prepareForOlderVersion = (token, options = {}) => alone('prepare', async () => {
    confirmedOnly(options, 'Confirm that your library should be prepared for an older version.'); report('preparing');
    let frozen = null, generation, backup = null;
    try {
      if (options.expected !== undefined && options.expected !== await currentToken()) stop('changed', 'Your library changed after the backup was checked. Nothing was changed. Export and select a new backup.');
      const { [DATABASE_STORAGE_KEY]: before } = await read(DATABASE_STORAGE_KEY); if (libraryKind(before) !== 'marker') stop('invalid', 'Your library is already in the place older versions use.');
      ({ generation } = before);
      await (await operations())?.resume();
      await writer.runExclusive(async () => {
        const jobs = await jobsOf(generation); if (Object.values(jobs[SCANS] ?? {}).some(isRecent)) stop('active-work', 'A library scan is still running. Let it finish, then try again.');
        await freeze(generation, 'prepare'); frozen = generation;
        const { library, damaged } = await activeAdapter(generation).readLibrary();
        if (damaged.length) stop('damaged', `${damaged.length} damaged records cannot be written back. Repair your library first.`, { details: { damaged: damaged.length } });
        const checked = validateDatabase(structuredClone(library)); if (!equalStoredJson(checked, library)) stop('damaged', 'Your library did not pass the complete check. Repair it first.');
        const version = olderFormat(options.version); try { refuseUnsupportedLegacyProviders(checked); refuseTooLargeForOlder(checked, version); } catch (error) { stop(error.code, error.message); }
        sameAsBackup(library, token); if (options.version === '1.2.0') backup = { format: BACKUP_FORMAT, version: BACKUP_VERSION, database: active(token).valid.library };
        const { [INFO]: info } = await read(INFO), transaction = crypto.randomUUID(), cleanup = [...new Set([...(info?.cleanup ?? []), generation])]; report('activating');
        await decide({ ...jobs, [SCANS]: {}, [PREVIOUS]: null, [INFO]: null, [MIGRATION]: null, [RETURNED]: { format: 1, version, transaction, preparedBy: appVersion(), preparedAt: at(), cleanup, ...untilSettled() }, [DATABASE_STORAGE_KEY]: cancelAttempts(checked) },
          stored => libraryKind(stored) === 'library', 'Your library could not be prepared and was not changed. Free some browser storage, then try again.');
        // Until this has succeeded, the database is the only copy that is certainly on the disk. What the older
        // version will read is compared once more; if it differs, the database becomes the library again.
        waitUntil(untilSettled()); await tryTo(secure);
        if (!equalStoredJson((await read(DATABASE_STORAGE_KEY))[DATABASE_STORAGE_KEY], checked)) {
          await decide({ [RETURNED]: null, [INFO]: info, [DATABASE_STORAGE_KEY]: before }, stored => stored?.generation === generation, 'Your library could not be prepared. Restart your browser, then try again.');
          stop('verification', 'Your library could not be prepared, because the browser did not store it correctly. It was not changed. Restart your browser, then try again.');
        }
        frozen = null; session = null; writer.invalidateObservationSnapshot?.(); writer.invalidateQuerySnapshot?.(null, 'library-prepared');
      });
    } catch (error) { if (error.code !== 'unconfirmed' && frozen) await tryTo(() => freeze(frozen, null)); throw error instanceof LifecycleError ? error : wrap(error); }
    const complete = await finishPreparation(); return { prepared: true, complete, ...(backup ? { backup } : {}) };
  });
  /** Until this has succeeded, the page says that the older version should not be installed yet. */
  async function finishPreparation() {
    const { [RETURNED]: note } = await read(RETURNED), left = []; await tryTo(() => area.remove([PREVIOUS, INFO, MIGRATION]));
    for (const generation of note?.cleanup ?? []) if (!await tryTo(() => removeGeneration(generation))) left.push(generation);
    if (note) await tryTo(() => area.set({ [RETURNED]: { ...note, cleanup: left } })); unsaved = true; return !left.length;
  }
  /** Keep using this version: the library in the old place is current and complete, so it is simply moved again. */
  const cancelPreparation = () => alone('cancel-preparation', async () => { await endPreparation(); return { prepared: false }; });
  /** A database that could not be deleted yet stays listed, so that it is neither forgotten nor offered as an earlier library. */
  async function endPreparation() {
    const { [RETURNED]: note, [INFO]: info } = await read(RETURNED, INFO); if (note?.cleanup?.length) await area.set({ [RETURNED]: null, [INFO]: { format: 1, ...info, cleanup: [...new Set([...(info?.cleanup ?? []), ...note.cleanup])], ...(note.wait ? { wait: note.wait } : {}) } });
    await area.remove([RETURNED]);
  }
  /** An older version ran since the preparation, so its purpose is fulfilled. */
  const olderVersionRan = async () => { await tryTo(endPreparation); };

  /** The lookup keys are built after a move or restore. Changes that can regroup titles wait for them; everything else works meanwhile. */
  async function finishLookupKeys() {
    const { [DATABASE_STORAGE_KEY]: value } = await read(DATABASE_STORAGE_KEY); if (libraryKind(value) !== 'marker') return { built: 0 };
    // Browsing and matching gain most, so their blocks come first. A failure there holds nothing else up.
    const storage = activeAdapter(value.generation); return awake(async () => { await storage.finishBlocks().catch(() => {}); return storage.finishLookupKeys(); });
  }
  async function openLibrary() { const { [DATABASE_STORAGE_KEY]: value } = await read(DATABASE_STORAGE_KEY); return libraryKind(value) === 'marker' ? activeAdapter(value.generation) : null; }
  /**
   * Personal changes on the current library when it is in the new storage, otherwise `null`. Asked before
   * every change, so the small note beside the library is read first; the library key itself decides.
   */
  async function personalChanges() {
    const storage = await openNoted(); if (!storage) return null;
    if (adapter?.value === storage) return adapter.changes ??= createPersonalChanges({ storage, area }); return createPersonalChanges({ storage, area });
  }

  /** The current library when it is in the new storage, otherwise `null`. The small note is read first. */
  const currentStorage = openNoted;
  /** Whether the marker decides, also when its database is missing or damaged. */
  async function isMoved() { const { [INFO]: info } = await read(INFO); if (info?.generation && info.generation === notCurrent) return false; return libraryKind((await read(DATABASE_STORAGE_KEY))[DATABASE_STORAGE_KEY]) === 'marker'; }
  /** Matching, status and reminders from the current library when it is in the new storage, otherwise `null`. */
  async function matching() {
    const storage = await currentStorage(); if (!storage) return null;
    if (adapter?.value === storage) return adapter.matching ??= createLibraryMatching(storage); return createLibraryMatching(storage);
  }

  /** Scans, imports, accounts and jobs on the current library when it is in the new storage, otherwise `null`. */
  async function operations() {
    const storage = await currentStorage(); if (!storage) return null; const make = () => createLibraryOperations({ storage, area, importSessionArea, onPurchaseSyncInvalidated, onWork, forgetAccount, indexAgain: () => { void finishLookupKeys().catch(() => { /* continued at the next start */ }); } });
    if (adapter?.value === storage) return adapter.operations ??= make(); return make();
  }
  /** The state of unfinished jobs, in the form the existing storage keeps it. */
  const noJobs = { [SCANS]: {}, [FEED_UPLOAD_KEY]: {}, [KINDLE_REFRESH_KEY]: null, [KINDLE_REFRESH_ARCHIVES_KEY]: {}, [GOOGLE_BOOKS_ENRICHMENT_JOB_STORAGE_KEY]: null };
  async function jobsOf(generation) { const found = await readWork(activeAdapter(generation), area); return Object.fromEntries(WORK_KEYS.map(key => [key, found[key] ?? noJobs[key]])); }

  // --- An account that is removed also leaves the retained copies ----------------------------------

  /**
   * Noted before the account is removed, so that an interruption cannot leave its titles in a copy. The answer does
   * not wait for the copies: they are cleaned at once, and the note makes the next start finish what was interrupted.
   */
  async function forgetAccount(profileId, when) {
    if (when !== 'before') { removing.delete(profileId); forgetting = forgetting.then(() => awake(() => tryTo(forgetAccounts))); return; }
    removing.add(profileId); const noting = forgetting.then(() => noteForgetting(profileId)); forgetting = noting.catch(() => {}); await noting;
  }
  async function noteForgetting(profileId) {
    const { [FORGETTING]: noted } = await read(FORGETTING), entries = noted?.accounts ?? [];
    // An earlier removal of the same account may still be unfinished for some copies. Now it concerns all of them.
    await area.set({ [FORGETTING]: { format: 1, accounts: [...entries.filter(entry => entry.profileId !== profileId), { profileId, confirmed: entries.some(entry => entry.profileId === profileId && entry.confirmed) }] } });
    // The removal itself is on the disk at once. With a copy or another database, this note must not be lost with the power.
    const { [DATABASE_STORAGE_KEY]: value, [PREVIOUS]: copy } = await read(DATABASE_STORAGE_KEY, PREVIOUS); unsaved = true;
    if (copy || (await listLibraryGenerations(factory).catch(() => null) ?? []).some(generation => generation !== value?.generation)) await tryTo(secure);
  }
  /** Accounts whose removal has been noted but not yet answered in this background. */
  const removing = new Set(), copyName = copy => (copy ? `copy of ${copy.generation}` : null);
  /** The accounts in the current library, or null when it cannot tell. */
  async function accountsIn(value) {
    const kind = libraryKind(value); if (kind === 'none') return new Set(); if (kind === 'library') return new Set(Object.keys(value.providerProfiles ?? {})); if (kind !== 'marker') return null;
    return new Set((await activeAdapter(value.generation).readMany({ ids: (tx, answer) => answer(tx.objectStore('accounts').getAllKeys()) }, ['accounts'])).ids);
  }
  /**
   * Which copies still hold, or may still hold, an account that was removed. They are neither restored nor saved as a file.
   * `copies` names them; without it, no copy has been cleaned yet.
   */
  async function withheldCopies(note, value) {
    const entries = note?.accounts ?? []; if (!entries.length) return () => false;
    const accounts = entries.every(entry => entry.confirmed) ? null : await accountsIn(value).catch(() => null), gone = entries.filter(entry => entry.confirmed || !accounts?.has(entry.profileId));
    return name => name !== null && gone.some(entry => !entry.copies || entry.copies.includes(name));
  }
  async function refuseWithheld(name) {
    const saved = await read(FORGETTING, DATABASE_STORAGE_KEY); if ((await withheldCopies(saved[FORGETTING], saved[DATABASE_STORAGE_KEY]))(name)) stop('withheld', 'This copy still contains an account that you removed, so it cannot be used. It is being cleaned or deleted. Close other Galactic Library pages, then try again.');
  }
  /** Tries again what could not be cleaned before, before a kept copy is used or after one was deleted. */
  const cleanCopies = () => { forgetting = forgetting.then(async () => { await tryTo(forgetAccounts); }); return forgetting; };
  /**
   * Takes removed accounts out of every kept copy. The note ends only when no copy is left that holds one: a copy that could be
   * neither cleaned nor deleted stays named in it, is not offered meanwhile, and is tried again.
   */
  async function forgetAccounts() {
    const { [FORGETTING]: noted, [DATABASE_STORAGE_KEY]: value, [INFO]: info, [RETURNED]: returned, [MIGRATION]: move, [PREVIOUS]: copy } = await read(FORGETTING, DATABASE_STORAGE_KEY, INFO, RETURNED, MIGRATION, PREVIOUS), entries = noted?.accounts ?? []; if (!entries.length) return;
    // If the accounts cannot be read now, the note stays for the next start.
    const accounts = await accountsIn(value), current = libraryKind(value) === 'marker' ? value.generation : null; if (!accounts) return;
    // One that is still in the library was not removed after all, unless its removal is on its way. One whose removal was seen stays removed, also when it is added again.
    const open = entries.filter(entry => entry.confirmed || !accounts.has(entry.profileId)).map(entry => ({ ...entry, confirmed: true })), pending = entries.filter(entry => !open.some(({ profileId }) => profileId === entry.profileId) && removing.has(entry.profileId));
    const save = accounts => (accounts.length ? area.set({ [FORGETTING]: { format: 1, accounts } }) : area.remove([FORGETTING]));
    if (!open.length) { await save(pending); return; }
    await save([...pending, ...open]);
    const left = new Set(), concerned = name => open.filter(entry => !entry.copies || entry.copies.includes(name)), name = copyName(copy), holding = copy ? concerned(name).map(entry => entry.profileId) : [];
    if (holding.length) try {
      let library = await unpackLibrary(copy); const present = holding.filter(id => library.providerProfiles?.[id]);
      if (present.length) { for (const id of present) library = withoutAccount(library, id); await area.set({ [PREVIOUS]: await packLibrary(library, { generation: copy.generation, savedAt: copy.savedAt, schemaVersion: DATABASE_SCHEMA_VERSION }) }); }
    } catch { if (!await tryTo(() => area.remove([PREVIOUS]))) left.add(name); } // Better no copy than one with titles of a removed account.
    const known = await listLibraryGenerations(factory) ?? [], doomed = new Set([...(info?.cleanup ?? []), ...(returned?.cleanup ?? [])]);
    for (const generation of known) {
      const concerning = generation === current ? [] : concerned(generation); if (!concerning.length) continue;
      // The copy of a move that is running is judged by the move itself, which notices the changed library. It is looked at again.
      if (busy === 'migrate' && generation === move?.generation) { left.add(generation); continue; }
      let cleaned = false, later = false;
      if (!doomed.has(generation)) try {
        await otherState(generation); // A database that waits for its deletion never answers. Nobody waits for it.
        const other = createIndexedDbStoreAdapter({ indexedDB: factory, generation, settingsArea: area }); try { for (const { profileId } of concerning) await removeRetainedAccount(other, profileId); cleaned = true; } finally { await other.close(); }
      } catch (error) { later = Boolean(error?.retryable) && concerning.every(entry => !entry.tries); }
      // It may hold other accounts, so a passing fault gets a second chance. After that: better no copy.
      if (!cleaned && (later || !await tryTo(() => removeGeneration(generation)))) left.add(generation);
    }
    const unfinished = open.map(entry => ({ ...entry, tries: (entry.tries ?? 0) + 1, copies: [...left].filter(item => !entry.copies || entry.copies.includes(item)) })).filter(entry => entry.copies.length);
    // In the order in which they are saved here they also reach the disk: the note goes last. An account noted meanwhile stays.
    await area.set({ [PROFILE_HINTS]: null }); const latest = ((await read(FORGETTING))[FORGETTING]?.accounts ?? []).filter(entry => !open.some(({ profileId }) => profileId === entry.profileId) && (removing.has(entry.profileId) || entry.confirmed)); await save([...latest, ...unfinished]);
  }

  return Object.freeze({ awake, connections, operations, forgetAccount, matching, currentStorage, start, state, migrate, beginRestore, appendRestore, checkRestore, restore, currentToken, clear, exportPrevious, deletePrevious, restorePrevious, exportLeftover, restoreLeftover, deleteLeftover, previewRepair, repair, exportCurrent, checkForOlderVersion, prepareForOlderVersion, finishPreparation, cancelPreparation, olderVersionRan, isMoved, restoreLibrary, abortRestore, readForRepair, finishLookupKeys, openLibrary, personalChanges, settled: () => forgetting, close: dropAdapter, progress: () => progress });
}
