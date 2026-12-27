import {validateComicCoverageMerges} from './comic-series-merges.js';
import {validateComicCoverageNames} from './comic-series-names.js';
import { BACKUP_FORMAT, BACKUP_VERSION, DATABASE_SCHEMA_VERSION } from './constants.js';
import { validateDatabase } from './models.js';
import { stripAccountBindingForBackup, stripConsoleFingerprintForBackup } from './account-binding.js';
import { sensitiveValues, privacySanitizer, neutralizeBindings } from './recovery-projection.js';
import { STORAGE_MESSAGE_TYPE, STORAGE_OPERATIONS, BACKUP_RESTORE_CHUNK_BYTES } from './storage-protocol.js';
import {validateComicCoverageStarts,validateComicCoverageTransitions} from './ui-preferences.js';

export { BACKUP_RESTORE_CHUNK_BYTES };

/** Each extension page sends operations to the one service-worker writer. */
export function createStorageClient(sendMessage, { responseMode = null } = {}) {
  return Object.freeze(Object.fromEntries(STORAGE_OPERATIONS.map((operation) => [
    operation,
    async (...args) => {
      const message = responseMode
        ? { type: STORAGE_MESSAGE_TYPE, operation, args, responseMode }
        : { type: STORAGE_MESSAGE_TYPE, operation, args };
      const response = await sendMessage(message);
      if (!response?.ok) throw new Error(response?.error ?? 'The library operation did not complete.');
      return response.result;
    }
  ])));
}

const sendRuntimeMessage = (message) => chrome.runtime.sendMessage(message);
const client = createStorageClient(sendRuntimeMessage);
export const compactStorage = createStorageClient(sendRuntimeMessage, { responseMode: 'delta' });
export const {
  getDatabase, getLibraryRevisionDigest,
  beginChunkedRead, readChunkedSlice, closeChunkedRead,
  beginBackupRestore, appendBackupRestoreChunk, validateBackupRestore, commitBackupRestore, abortBackupRestore, getRecoveryReplacementState, commitRecoveryReplacement,
  getDowngradeState, checkDowngradeBackup, prepareLibraryForDowngrade, cancelDowngradePreparation,
  restoreDatabase, replaceProviderItems, mergeProviderItems, clearDatabase, saveOwnershipPolicy,
  getProviderDiagnosticsEnabled,saveProviderDiagnosticsEnabled,
  saveReadingState,removeReadingState,saveReadingOrder,removeReadingOrder,
  removeCompanionFeed,
  getProviderProfiles,previewProviderProfileRemoval,removeProviderProfile,resetProviderProfileBaseline,selectProviderProfile,renameProviderProfile,cancelProviderScan,saveReminderReview,getReminderNotificationSettings,saveReminderNotificationSettings,
  getGoogleBooksApiKey, saveGoogleBooksApiKey, getGoogleBooksEnrichmentJob,
  saveGoogleBooksEnrichmentJob, clearGoogleBooksEnrichmentJob, startGoogleBooksEnrichmentJob,
  acquireEnrichmentRun, commitEnrichmentBatch, finishEnrichmentRun,
  getAllowedExternalClientIds, saveAllowedExternalClientIds, addAllowedExternalClientId,
  saveManualMatchDecision, savePreferredDisplayTitle, removeManualMatchDecision, saveOpenLibraryEnrichment,
  saveEnrichmentReview, dismissEnrichmentReview, undoEnrichmentSelection,
  applyReviewedEnrichments, dismissEnrichmentReviews, undoEnrichmentSelections,
  separateEdition, undoEditionSeparation, saveTitleAliases,
  saveOwnershipReview,removeOwnershipReview,saveOwnershipCorrections,importPurchaseEvidence,refreshPurchaseEvidence,applyPurchaseEvidence,dismissPurchaseEvidence,
  saveGoogleBooksEnrichments, saveGoogleBooksGenreHints, saveKindleComicContents, reparseKindleContents,
  saveContentReview, confirmContentsSuggestions, removeContentReview,saveCoverageResolutions,saveCoverageReferenceDecision,
  getUiPreferences, saveUiPreferences, saveComicCoverageMerge, removeComicCoverageMerge, getShowEnrichmentActions, saveShowEnrichmentActions
} = client;

/** Parts of one reading belong together. When the library moved or the background restarted in between, everything is read again. */
async function collectChunkedRead(api, kind, arg = null) {
  try { return await collectParts(api, kind, arg); } catch (error) { if (!error.partial) throw error; return collectParts(api, kind, arg); }
}
async function collectParts(api, kind, arg) {
  const started = await api.beginChunkedRead(kind, arg);
  if (started.inline) return { inline: true, payload: started.payload, summary: started.summary };
  const chunks = [];
  let finished = false;
  try {
    for (let index = 0; index < started.chunkCount; index++) {
      const slice = await api.readChunkedSlice(started.readToken, index).catch(error => { throw Object.assign(Error(error.message, { cause: error }), { partial: true }); });
      chunks.push(slice.chunk);
      if (slice.done) { finished = true; break; }
    }
    return { inline: false, chunks, summary: started.summary };
  } finally {
    if (!finished) api.closeChunkedRead(started.readToken).catch(() => {});
  }
}

export async function readCommittedLibraryView(api, diagnosticLookupId = null) {
  const result = await collectChunkedRead(api, 'committedView', diagnosticLookupId);
  return result.inline ? result.payload : JSON.parse(result.chunks.join(''));
}

export async function exportBackupBlobFromClient(api) {
  const result = await collectChunkedRead(api, 'backupExport');
  return result.inline
    ? new Blob([JSON.stringify(result.payload, null, 2)], { type: 'application/json' })
    : new Blob(result.chunks, { type: 'application/json' });
}

/** A backup older versions can restore, with the list of what it leaves out. */
export async function exportLegacyBackupFromClient(api) {
  const result = await collectChunkedRead(api, 'legacyBackupExport');
  return {
    blob: result.inline ? new Blob([JSON.stringify(result.payload, null, 2)], { type: 'application/json' }) : new Blob(result.chunks, { type: 'application/json' }),
    notIncluded: result.summary?.notIncluded ?? [],
  };
}

export function getCommittedLibraryView(diagnosticLookupId = null) {
  return readCommittedLibraryView(client, diagnosticLookupId);
}

export function exportBackupBlob() {
  return exportBackupBlobFromClient(client);
}

export function exportLegacyBackup() {
  return exportLegacyBackupFromClient(client);
}

const backupProfiles = profiles => Object.fromEntries(
    Object.entries(profiles ?? {}).map(([id, stored]) => {
      // Never export a legacy unsalted console fingerprint or a keyed binding.
      const profile = stripConsoleFingerprintForBackup(stored);
      return [id, profile.accountBinding
        ? { ...profile, accountBinding: stripAccountBindingForBackup(profile.accountBinding) }
        : profile];
    })
  );
const backupPreferences = preferences => preferences ? {comicCoverageStarts:validateComicCoverageStarts(preferences.comicCoverageStarts??{}),comicCoverageTransitions:validateComicCoverageTransitions(preferences.comicCoverageTransitions??{}),comicCoverageMerges:validateComicCoverageMerges(preferences.comicCoverageMerges??{}),comicCoverageNames:validateComicCoverageNames(preferences.comicCoverageNames??{})} : {};
export function createBackup(database, preferences) {
  const validated = validateDatabase(database);
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    database: { ...validated, providerProfiles: backupProfiles(validated.providerProfiles) },
    ...backupPreferences(preferences)
  };
}
// Ordinary, restorable backup of the last committed catalog exactly as stored,
// used while a one-time repair has not been committed. Validating here would
// mint identities that were never saved; Restore backup validates and repairs it
// on commit instead. Fields outside the validated schema are projected through
// the recovery privacy filter, so no secret or account identifier is exported.
export function createCommittedCatalogBackup(storedCatalog, preferences, excluded = []) {
  validateDatabase(structuredClone(storedCatalog)); // restorable: Restore backup accepts it
  const clean = privacySanitizer(sensitiveValues(storedCatalog));
  const profiles = backupProfiles(structuredClone(storedCatalog.providerProfiles));
  const database = neutralizeBindings(clean({ ...structuredClone(storedCatalog), providerProfiles: profiles }));
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    scope: 'committed-catalog',
    ...(excluded.length ? { excluded: [...excluded] } : {}),
    database,
    ...backupPreferences(preferences)
  };
}
export function parseBackup(value) {
  if (value?.format === 'galactic-library-raw-export') throw new Error('This file is recovery data exported as it was stored, not a backup. It cannot be restored; choose a Galactic Library backup.');
  if (!value || typeof value !== 'object' || value.format !== BACKUP_FORMAT || value.version !== BACKUP_VERSION) {
    throw new Error('This is not a Galactic Library backup version 1.');
  }
  if (Number.isSafeInteger(value.database?.schemaVersion) && value.database.schemaVersion > DATABASE_SCHEMA_VERSION) throw new Error('This backup was made by a newer version of Galactic Library and cannot be read by this one. Your library was not changed. Update Galactic Library, or use Export for an older version in the newer one.');
  parseBackupPreferences(value);
  return validateDatabase(value.database);
}

// Optional display preferences live outside the library schema. Older backups
// omit these fields and leave the browser's current coverage preferences untouched.
export function parseBackupPreferences(value) {
  const preferences={};
  if(Object.hasOwn(value,'comicCoverageStarts'))preferences.comicCoverageStarts=validateComicCoverageStarts(value.comicCoverageStarts);
  if(Object.hasOwn(value,'comicCoverageTransitions'))preferences.comicCoverageTransitions=validateComicCoverageTransitions(value.comicCoverageTransitions);
  if(Object.hasOwn(value,'comicCoverageMerges'))preferences.comicCoverageMerges=validateComicCoverageMerges(value.comicCoverageMerges);
  if(Object.hasOwn(value,'comicCoverageNames'))preferences.comicCoverageNames=validateComicCoverageNames(value.comicCoverageNames);
  return Object.keys(preferences).length?preferences:undefined;
}
