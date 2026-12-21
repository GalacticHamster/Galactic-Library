// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Recovery export when the library cannot be opened: the saved data exactly as
// stored, so nothing is lost while a problem is investigated. It reads storage
// directly (no validation, no repair, no write). Account values are removed as in
// ordinary backups; the installation secret is never read.
import { DATABASE_STORAGE_KEY } from '../lib/constants.js';
import { OBSERVATION_KEY, OBSERVATION_HEAD_KEY } from '../lib/observation-overlays.js';

export const RAW_EXPORT_FORMAT = 'galactic-library-raw-export';
export function rawLibraryExport(stored, exportedAt = new Date().toISOString()) {
  const database = structuredClone(stored[DATABASE_STORAGE_KEY] ?? null);
  for (const profile of Object.values(database?.providerProfiles ?? {})) {
    if (!profile || typeof profile !== 'object') continue;
    delete profile.sourceAccountFingerprint;
    if (profile.accountBinding && typeof profile.accountBinding === 'object') profile.accountBinding = { ...profile.accountBinding, hmac: null, secretId: null };
  }
  return {
    format: RAW_EXPORT_FORMAT, version: 1, exportedAt,
    note: 'Saved Galactic Library data exactly as stored, exported because the library could not be opened. Keep it private. It is not an ordinary backup and is intended for recovery.',
    database,
    observations: stored[OBSERVATION_KEY] ?? null,
    observationHead: stored[OBSERVATION_HEAD_KEY] ?? null,
  };
}
export async function exportRawLibraryData(area, download = defaultDownload) {
  const stored = await area.get({ [DATABASE_STORAGE_KEY]: null, [OBSERVATION_KEY]: null, [OBSERVATION_HEAD_KEY]: null });
  const payload = rawLibraryExport(stored);
  download(new Blob([JSON.stringify(payload)], { type: 'application/json' }), 'galactic-library-saved-data.json');
  return payload;
}
function defaultDownload(blob, name) {
  const url = URL.createObjectURL(blob), link = Object.assign(document.createElement('a'), { href: url, download: name });
  link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
