// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Shared privacy projection for data copied out of storage without the ordinary
// validated backup path (recovery artifacts and committed-catalog backups).
// Secrets and provider-account identifiers are removed by field name at any depth,
// and their exact values are redacted wherever else they appear, including unknown
// fields and object keys.
import { GOOGLE_BOOKS_API_KEY_STORAGE_KEY } from './constants.js';

export const INSTALL_SECRET_STORAGE_KEY = 'galacticLibraryInstallSecret';
export const SECRET_STORAGE_KEYS = Object.freeze(new Set([INSTALL_SECRET_STORAGE_KEY, GOOGLE_BOOKS_API_KEY_STORAGE_KEY]));
const SECRET_FIELDS = new Set([INSTALL_SECRET_STORAGE_KEY, GOOGLE_BOOKS_API_KEY_STORAGE_KEY, 'secretHex', 'secret', 'apiKey', 'csrfToken', 'password', 'cookie', 'cookies', 'authorization', 'accessToken', 'refreshToken']);
const ACCOUNT_FIELDS = new Set(['sourceAccountFingerprint', 'legacyConsoleFingerprint', 'accountFingerprint', 'fingerprint', 'hmac', 'secretId', 'rawAccountId']);
export const REMOVED = '[removed]';
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

// Exact values that must never be copied out, from known secret and account
// locations (including journaled rollback values) anywhere in `sources`.
export function sensitiveValues(...sources) {
  const values = new Set();
  const add = value => { if (typeof value === 'string' && value.length >= 8) values.add(value); };
  const visit = (value, depth = 0) => {
    if (depth > 64 || !value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (SECRET_FIELDS.has(key) || ACCOUNT_FIELDS.has(key)) {
        if (typeof child === 'string') add(child);
        else if (isObject(child)) { add(child.secretHex); add(child.secretId); add(child.hmac); add(child.value); if (isObject(child.value)) { add(child.value.secretHex); add(child.value.secretId); } }
      }
      visit(child, depth + 1);
    }
  };
  for (const source of sources) visit(source);
  return [...values];
}

export function privacySanitizer(secrets) {
  const needles = secrets.map(secret => secret.toLowerCase());
  const leaks = value => { if (!needles.length) return false; const text = value.toLowerCase(); return needles.some(secret => text.includes(secret)); };
  const clean = (value, depth = 0) => {
    if (typeof value === 'string') return leaks(value) ? REMOVED : value;
    if (!value || typeof value !== 'object') return value;
    if (depth > 64) return REMOVED;
    if (Array.isArray(value)) return value.map(child => clean(child, depth + 1));
    const out = {};
    for (const [key, child] of Object.entries(value)) {
      if (SECRET_FIELDS.has(key) || ACCOUNT_FIELDS.has(key) || leaks(key)) continue;
      out[key] = clean(child, depth + 1);
    }
    return out;
  };
  clean.leaks = leaks;
  return clean;
}

// Profiles keep their binding status and strength, never the keyed value.
export function neutralizeBindings(database) {
  for (const profile of Object.values(isObject(database?.providerProfiles) ? database.providerProfiles : {})) {
    if (isObject(profile?.accountBinding)) profile.accountBinding = { ...profile.accountBinding, hmac: null, secretId: null };
  }
  return database;
}
