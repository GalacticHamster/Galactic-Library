// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Recovery data export, used when the library cannot be opened or its supporting
// data cannot be verified. It is a recovery artifact, not a backup: Restore backup
// does not accept it. It reads storage directly (no validation, repair or write) and
// copies only what the allowlisted projection in recovery-artifact.js recognizes:
// the catalog, the observation envelope or interrupted-save journal, scan checks and
// leases, and the quarantined data of a completed or unfinished recovery. Fields it
// does not recognize are left out with their names. Known secrets and account
// identifiers are additionally redacted wherever their exact values appear.
import { DATABASE_STORAGE_KEY, GOOGLE_BOOKS_API_KEY_STORAGE_KEY } from '../lib/constants.js';
import { INSTALL_SECRET_STORAGE_KEY as INSTALL_SECRET_KEY, sensitiveValues, privacySanitizer } from '../lib/recovery-projection.js';
import { createRecoveryProjection } from '../lib/recovery-artifact.js';
import { OBSERVATION_KEY, OBSERVATION_HEAD_KEY } from '../lib/observation-overlays.js';

export const RAW_EXPORT_FORMAT = 'galactic-library-raw-export';
export const RAW_EXPORT_VERSION = 3;
export const RECOVERY_QUARANTINE_KEY = 'galacticLibraryRecoveryReplacement', RECOVERY_PENDING_KEY = 'galacticLibraryRecoveryPending', RECOVERY_COMMIT_KEY = 'galacticLibraryRecoveryCommit';
const PROVIDER_CHECKS_KEY = 'galacticLibraryProviderChecks';
const SCANS_KEY = 'galacticLibraryProviderScans';

export function rawLibraryExport(stored, exportedAt = new Date().toISOString()) {
  const { project, summary } = createRecoveryProjection(privacySanitizer(sensitiveValues(stored)));
  const optional = (name, part, key) => stored[key] ? { [name]: project(part, stored[key]) } : {};
  const parts = {
    database: project('catalog', stored[DATABASE_STORAGE_KEY]),
    observations: project('observations', stored[OBSERVATION_KEY]),
    observationHead: project('observationHead', stored[OBSERVATION_HEAD_KEY]),
    providerChecks: project('providerChecks', stored[PROVIDER_CHECKS_KEY]),
    providerScans: project('providerScans', stored[SCANS_KEY]),
    ...optional('recoveryQuarantine', 'quarantine', RECOVERY_QUARANTINE_KEY),
    ...optional('recoveryPending', 'quarantine', RECOVERY_PENDING_KEY),
    ...optional('recoveryCommit', 'commit', RECOVERY_COMMIT_KEY),
  };
  return {
    format: RAW_EXPORT_FORMAT, version: RAW_EXPORT_VERSION, kind: 'recovery-artifact', restorable: false, exportedAt,
    note: 'Galactic Library recovery data: the recognized parts of what is stored, without validation or repair. This is not a backup and Restore backup cannot use it. Keep it private. API keys, the installation secret, account identifiers and unrecognized fields were left out.',
    ...parts, projection: summary(),
  };
}
export const RAW_EXPORT_STORAGE_KEYS = Object.freeze([DATABASE_STORAGE_KEY, OBSERVATION_KEY, OBSERVATION_HEAD_KEY, PROVIDER_CHECKS_KEY, SCANS_KEY, RECOVERY_QUARANTINE_KEY, RECOVERY_PENDING_KEY, RECOVERY_COMMIT_KEY, INSTALL_SECRET_KEY, GOOGLE_BOOKS_API_KEY_STORAGE_KEY]);
/** `readLibrary(value)`: the readable records when `value` only names the database that holds the library. */
export async function exportRawLibraryData(area, download = defaultDownload, readLibrary = null) {
  // The secret and API key are read only so their values can be redacted.
  const stored = await area.get(Object.fromEntries(RAW_EXPORT_STORAGE_KEYS.map(key => [key, null])));
  if (readLibrary) stored[DATABASE_STORAGE_KEY] = await readLibrary(stored[DATABASE_STORAGE_KEY]);
  const payload = rawLibraryExport(stored);
  (download ?? defaultDownload)(new Blob([JSON.stringify(payload)], { type: 'application/json' }), 'galactic-library-recovery-data-not-a-backup.json');
  return payload;
}
function defaultDownload(blob, name) {
  const url = URL.createObjectURL(blob), link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
