// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * The ordinary backup in the unchanged format, prepared in short steps, so that a page or the
 * background stays responsive meanwhile, and what a page may see of a library.
 * Not part of the packaged extension until the new storage is activated.
 */
import { stripAccountBindingForBackup } from './account-binding.js';
import { finishWorkAsync } from './cooperative-work.js';
import { createEmptyDatabase, validateDatabaseAsync } from './models.js';
import { createBackup } from './storage.js';

/** Account fingerprints stay in the storage. Pages only learn that an account has one. */
export const profileForPages = profile => (profile?.accountBinding && (profile.accountBinding.hmac !== null || profile.accountBinding.secretId !== null) ? { ...profile, accountBinding: stripAccountBindingForBackup(profile.accountBinding) } : profile);
export const libraryForPages = library => ({ ...library, providerProfiles: Object.fromEntries(Object.entries(library.providerProfiles ?? {}).map(([id, profile]) => [id, profileForPages(profile)])) });

const STEP = 200;
function* textSteps(name, value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { yield `${JSON.stringify(name)}:${JSON.stringify(value)}`; return; }
  yield `${JSON.stringify(name)}:{`; const entries = Object.entries(value);
  for (let at = 0; at < entries.length; at += STEP) yield (at ? ',' : '') + entries.slice(at, at + STEP).map(([key, entry]) => `${JSON.stringify(key)}:${JSON.stringify(entry)}`).join(','); yield '}';
}
/** The pieces of the backup file, in order. Their content equals `JSON.stringify(createBackup(library, preferences))`. */
export async function backupPieces(library, preferences, options) {
  const complete = await validateDatabaseAsync(library, options), { providerProfiles } = complete, { database: { providerProfiles: profiles }, ...head } = createBackup({ ...createEmptyDatabase(), providerProfiles }, preferences), pieces = [];
  await finishWorkAsync((function* () {
    pieces.push('{'); let first = true;
    for (const [name, value] of Object.entries({ format: head.format, version: head.version, exportedAt: head.exportedAt, database: null, ...head })) {
      if (!first) pieces.push(','); first = false; if (name !== 'database') { pieces.push(`${JSON.stringify(name)}:${JSON.stringify(value)}`); continue; }
      pieces.push('"database":{'); let part = 0; for (const [key, content] of Object.entries({ ...complete, providerProfiles: profiles })) { if (content === undefined) continue; if (part++) pieces.push(','); for (const text of textSteps(key, content)) { pieces.push(text); yield; } } pieces.push('}');
    }
    pieces.push('}');
  })(), options); return pieces;
}
