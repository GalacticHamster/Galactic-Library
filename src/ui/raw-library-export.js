// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Recovery data export, used when the library cannot be opened or its supporting
// data cannot be verified. It is a recovery artifact, not a backup: Restore backup
// does not accept it. It reads storage directly (no validation, repair or write) and
// keeps recoverable user data and local profile associations, through one explicit
// projection of every stored structure it includes:
//   catalog, observation envelope or interrupted-save journal (its updates and
//   rollback values), scan receipts, observation packets, leases, a quarantined
//   recovery record and any nested or unknown fields.
// Secrets (installation secret, API keys) and provider-account identifiers (account
// fingerprints, keyed bindings) are removed by name at any depth, and their exact
// values are redacted wherever else they appear, including unknown fields and keys.
import { DATABASE_STORAGE_KEY, GOOGLE_BOOKS_API_KEY_STORAGE_KEY } from '../lib/constants.js';
import { INSTALL_SECRET_STORAGE_KEY as INSTALL_SECRET_KEY, SECRET_STORAGE_KEYS, sensitiveValues, privacySanitizer, neutralizeBindings } from '../lib/recovery-projection.js';
import { OBSERVATION_KEY, OBSERVATION_HEAD_KEY } from '../lib/observation-overlays.js';

export const RAW_EXPORT_FORMAT = 'galactic-library-raw-export';
export const RAW_EXPORT_VERSION = 2;
export const RECOVERY_QUARANTINE_KEY = 'galacticLibraryRecoveryReplacement';
const PROVIDER_CHECKS_KEY = 'galacticLibraryProviderChecks';
const SCANS_KEY = 'galacticLibraryProviderScans';
const REMOVED_SECRET = Object.freeze({ removed: 'secret' });
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function rawLibraryExport(stored, exportedAt = new Date().toISOString()) {
  const clean = privacySanitizer(sensitiveValues(stored));
  // Journaled storage values: secrets are replaced by a marker that records only
  // that a value existed; every other value goes through the sanitizer.
  const metadata = map => isObject(map) ? Object.fromEntries(Object.entries(map).filter(([key]) => !clean.leaks(key)).map(([key, value]) => [key, SECRET_STORAGE_KEYS.has(key) ? REMOVED_SECRET : clean(value)])) : clean(map);
  const rollback = map => isObject(map) ? Object.fromEntries(Object.entries(map).map(([key, entry]) => [key, SECRET_STORAGE_KEYS.has(key) && isObject(entry) ? { present: entry.present === true, ...(Object.hasOwn(entry, 'value') ? { value: REMOVED_SECRET } : {}) } : clean(entry)])) : clean(map);
  const envelope = value => isObject(value) ? { ...clean(value), packet: clean(value.packet ?? null), completions: clean(value.completions ?? null) } : clean(value);
  const observations = value => {
    if (!isObject(value) || value.format !== 2) return clean(value ?? null);
    if (value.kind === 'saving') return { ...clean(value), before: envelope(value.before), completion: clean(value.completion ?? null), updates: metadata(value.updates), removals: clean(value.removals ?? null), previous: rollback(value.previous) };
    return envelope(value);
  };
  const database = neutralizeBindings(clean(stored[DATABASE_STORAGE_KEY] ?? null));
  const quarantine = stored[RECOVERY_QUARANTINE_KEY];
  return {
    format: RAW_EXPORT_FORMAT, version: RAW_EXPORT_VERSION, kind: 'recovery-artifact', restorable: false, exportedAt,
    note: 'Galactic Library recovery data, exported as it is stored. This is not a backup and Restore backup cannot use it. Keep it private. API keys, the installation secret and account identifiers were removed.',
    database,
    observations: observations(stored[OBSERVATION_KEY]),
    observationHead: clean(stored[OBSERVATION_HEAD_KEY] ?? null),
    providerChecks: clean(stored[PROVIDER_CHECKS_KEY] ?? null),
    providerScans: clean(stored[SCANS_KEY] ?? null),
    ...(quarantine ? { recoveryQuarantine: isObject(quarantine) ? { ...clean(quarantine), observations: observations(quarantine.observations), observationHead: clean(quarantine.observationHead ?? null), providerChecks: clean(quarantine.providerChecks ?? null) } : clean(quarantine) } : {}),
  };
}
export const RAW_EXPORT_STORAGE_KEYS = Object.freeze([DATABASE_STORAGE_KEY, OBSERVATION_KEY, OBSERVATION_HEAD_KEY, PROVIDER_CHECKS_KEY, SCANS_KEY, RECOVERY_QUARANTINE_KEY, INSTALL_SECRET_KEY, GOOGLE_BOOKS_API_KEY_STORAGE_KEY]);
export async function exportRawLibraryData(area, download = defaultDownload) {
  // The secret and API key are read only so their values can be redacted.
  const stored = await area.get(Object.fromEntries(RAW_EXPORT_STORAGE_KEYS.map(key => [key, null])));
  const payload = rawLibraryExport(stored);
  download(new Blob([JSON.stringify(payload)], { type: 'application/json' }), 'galactic-library-recovery-data-not-a-backup.json');
  return payload;
}
function defaultDownload(blob, name) {
  const url = URL.createObjectURL(blob), link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
