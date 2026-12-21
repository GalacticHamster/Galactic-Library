// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Hybrid Soft Account Binding (`installSecret` + HMAC-SHA-256) built on
 * `storageWriter.logicalStorage` (Phase 2C).
 *
 * Privacy & UX guarantees (Presumption of Account Continuity):
 * - `installSecret` lives in external `'meta'` storage (`galacticLibraryInstallSecret`)
 *   and is NEVER included in portable backups, exported diagnostics, or companion payloads.
 * - Raw provider account identifiers are NEVER stored or logged; only salted
 *   HMAC-SHA-256 digests (`64` hex chars) scoped to `(secretId, provider)` are stored.
 * - Presumption of Account Continuity: unless affirmative, reliable evidence identifies
 *   a different account, assume account continuity. Missing, unavailable, or inconclusive
 *   account identity evidence (including restored backups, missing/regenerated install
 *   secrets, or extension reinstalls) NEVER independently blocks ordinary single-account
 *   Quick or Full Updates.
 * - Overlapping purchases alone are NEVER sufficient to automatically rebind a profile.
 * - Affirmative different-account detection and ambiguous multi-account targets return
 *   user-resolvable decisions (switch profile, select destination, or confirm replacement)
 *   rather than unconditional prohibitions, while never silently overwriting another
 *   known profile.
 *
 * Monolith atomicity safety:
 * - Never relies on cross-key `storageArea.set` + `storageArea.remove` atomicity.
 * - Step 1: `ensureInstallSecret` commits `installSecret` to `'meta'` alone (idempotent).
 * - Step 2: Profile binding writes `{ hmac, secretId, status }` inside a single
 *   atomic `logicalStorage.runTransaction({ stores: ['accounts'], expectedRevision })`
 *   call (one `storageArea.set` of `DATABASE_STORAGE_KEY`).
 * - Secret loss/rotation is deterministically detected via `secretId` mismatch.
 */
import { PROVIDERS } from './constants.js';
import { object, text, date } from './validation.js';
import { StorageInterfaceError } from './storage-interface.js';

export const INSTALL_SECRET_META_KEY = 'galacticLibraryInstallSecret';
export const ACCOUNT_BINDING_VERSION = 1;
export const BINDING_STATUSES = Object.freeze(['verified', 'needs-reverify', 'unbound']);
export const BINDING_STRENGTHS = Object.freeze(['account-id', 'legacy-console', 'none']);

const HEX64 = /^[a-f0-9]{64}$/u;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;

function bytesToHex(bytes) {
  return [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[a-f0-9]+$/iu.test(hex)) {
    throw new Error('Invalid hex secret.');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function generateInstallSecretRecord(now = new Date().toISOString()) {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return {
    version: ACCOUNT_BINDING_VERSION,
    secretId: crypto.randomUUID(),
    secretHex: bytesToHex(bytes),
    createdAt: date(now, 'Install secret creation date'),
  };
}

export function isValidInstallSecretRecord(value) {
  return Boolean(
    value
    && typeof value === 'object'
    && !Array.isArray(value)
    && value.version === ACCOUNT_BINDING_VERSION
    && typeof value.secretId === 'string' && UUID.test(value.secretId)
    && typeof value.secretHex === 'string' && HEX64.test(value.secretHex)
  );
}

/**
 * Validate an additive `profile.accountBinding` record.
 */
export function validateAccountBinding(value) {
  if (value === undefined) return undefined;
  object(value, 'Account binding');
  const allowed = new Set(['version', 'hmac', 'secretId', 'status', 'strength', 'boundAt']);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new Error(`Unsupported account binding field: ${key}.`);
  }
  const version = value.version ?? ACCOUNT_BINDING_VERSION;
  if (version !== ACCOUNT_BINDING_VERSION) throw new Error(`Unsupported account binding version: ${version}.`);
  const status = text(value.status ?? 'unbound', 30, 'Account binding status').toLowerCase();
  const strength = text(value.strength ?? 'none', 30, 'Account binding strength').toLowerCase();
  if (!BINDING_STATUSES.includes(status)) throw new Error(`Invalid account binding status: ${status}.`);
  if (!BINDING_STRENGTHS.includes(strength)) throw new Error(`Invalid account binding strength: ${strength}.`);
  const hmac = value.hmac === undefined || value.hmac === null ? null : String(value.hmac).toLowerCase();
  const secretId = value.secretId === undefined || value.secretId === null ? null : String(value.secretId);
  if (hmac !== null && !HEX64.test(hmac)) throw new Error('Invalid account binding HMAC.');
  if (secretId !== null && !UUID.test(secretId)) throw new Error('Invalid account binding secret reference.');
  if (status === 'verified' && (!hmac || !secretId)) {
    throw new Error('Verified account binding requires both hmac and secretId.');
  }
  if (status !== 'verified' && (hmac !== null || secretId !== null)) {
    throw new Error('Non-verified account binding must not retain hmac or secretId.');
  }
  const boundAt = value.boundAt === undefined || value.boundAt === null ? null : date(value.boundAt, 'Account binding date');
  return { version: ACCOUNT_BINDING_VERSION, hmac, secretId, status, strength, boundAt };
}

/**
 * Strip installation-local HMAC and secretId before exporting a portable backup.
 * Restored ownership stays immediately visible; verified profiles become
 * `needs-reverify` with zero linkable identifiers in the backup file.
 */
export function stripAccountBindingForBackup(binding) {
  if (!binding) return undefined;
  const validated = validateAccountBinding(binding);
  if (validated.status === 'unbound') {
    return { version: ACCOUNT_BINDING_VERSION, hmac: null, secretId: null, status: 'unbound', strength: 'none', boundAt: null };
  }
  return {
    version: ACCOUNT_BINDING_VERSION,
    hmac: null,
    secretId: null,
    status: 'needs-reverify',
    strength: validated.strength,
    boundAt: validated.boundAt,
  };
}

/**
 * Compute HMAC-SHA-256 over `${provider}\0${rawAccountId}` using the local
 * 256-bit `installSecret`. Never stores or returns `rawAccountId`.
 */
export async function computeAccountHmac(secretHex, provider, rawAccountId) {
  if (!PROVIDERS.includes(provider)) throw new Error(`Unsupported provider: ${provider}.`);
  const normalized = String(rawAccountId ?? '').trim();
  if (!normalized) throw new Error('Account identifier is required to compute HMAC.');
  const key = await crypto.subtle.importKey(
    'raw',
    hexToBytes(secretHex),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const payload = new TextEncoder().encode(`${provider}\u0000${normalized}`);
  const sig = await crypto.subtle.sign('HMAC', key, payload);
  return bytesToHex(new Uint8Array(sig));
}

/**
 * Step 1 of the crash-safe binding protocol: ensure a valid local `installSecret`
 * exists in `logicalStorage`'s `'meta'` store (meta-only transaction; never
 * rewrites the monolith DB and never depends on cross-key atomicity).
 */
export async function ensureInstallSecret(logicalStorage) {
  const existing = await logicalStorage.getMeta(INSTALL_SECRET_META_KEY);
  if (isValidInstallSecretRecord(existing)) return existing;
  const { result } = await logicalStorage.runTransaction(
    { stores: ['meta'], reason: 'ensure-install-secret' },
    async tx => {
      const current = await tx.get('meta', INSTALL_SECRET_META_KEY);
      if (isValidInstallSecretRecord(current)) return current;
      const fresh = generateInstallSecretRecord();
      await tx.put('meta', { key: INSTALL_SECRET_META_KEY, value: fresh });
      return fresh;
    }
  );
  return result;
}

/**
 * Evaluate how an incoming scan relates to existing profiles for `provider`.
 *
 * Rules (Presumption of Account Continuity):
 * - Unless affirmative, reliable evidence indicates a different account, assume
 *   account continuity for ordinary single-account workflows.
 * - Missing/unavailable identity evidence, restored backups (`needs-reverify`),
 *   and lost/regenerated install secrets NEVER block ordinary single-account
 *   Quick or Full Updates.
 * - Overlapping purchases alone NEVER satisfy `reliableIdentityProof` or trigger
 *   automatic rebinding.
 * - Affirmative different-account detection (`account-mismatch`, `matched-other-profile`)
 *   is user-resolvable: intentional account replacement (`confirmAccountReplace`)
 *   rebinds the target profile without ever silently overwriting another known profile.
 * - Advanced multi-account configurations preserve profile isolation while allowing
 *   explicit user profile selection (`explicitProfileSelection`) to resolve ambiguity.
 */
export async function evaluateAccountBinding({
  provider,
  profiles = [],
  activeProfileId = null,
  rawAccountId = null,
  legacyConsoleFingerprint = null,
  reliableIdentityProof = false,
  purchaseOverlapCount = 0, // Explicitly ignored for identity proof; tracked for diagnostics only
  explicitProfileSelection = false,
  confirmAccountReplace = false,
  installSecret = null,
} = {}) {
  if (!PROVIDERS.includes(provider)) throw new Error(`Unsupported provider: ${provider}.`);
  const providerProfiles = profiles.filter(p => p?.provider === provider);
  const active = providerProfiles.find(p => p.profileId === activeProfileId) ?? providerProfiles[0] ?? null;
  const hasRawId = typeof rawAccountId === 'string' && rawAccountId.trim().length > 0;
  const computedHmac = hasRawId && isValidInstallSecretRecord(installSecret)
    ? await computeAccountHmac(installSecret.secretHex, provider, rawAccountId)
    : null;

  // Helper: is a profile verified under the CURRENT local installSecret?
  const isLocallyVerified = profile => Boolean(
    profile?.accountBinding?.status === 'verified'
    && isValidInstallSecretRecord(installSecret)
    && profile.accountBinding.secretId === installSecret.secretId
    && profile.accountBinding.hmac
  );

  // Helper: did the local secret change or was this profile restored from backup?
  const needsReverify = profile => Boolean(
    profile?.accountBinding?.status === 'needs-reverify'
    || (profile?.accountBinding?.status === 'verified'
      && (!isValidInstallSecretRecord(installSecret) || profile.accountBinding.secretId !== installSecret.secretId))
  );

  // 1. Direct HMAC match against any locally verified profile
  if (computedHmac) {
    const matched = providerProfiles.find(p => isLocallyVerified(p) && p.accountBinding.hmac === computedHmac);
    if (matched) {
      const switched = Boolean(active && matched.profileId !== active.profileId);
      return {
        decision: switched ? 'matched-other-profile' : 'verified-match',
        profileId: matched.profileId,
        ...(switched ? { targetProfileId: active.profileId } : {}),
        allowAdditive: !switched,
        allowReplace: !switched,
        needsBind: false,
        userResolvable: switched,
        ...(switched ? { resolutionOptions: ['switch-profile'] } : {}),
        reason: switched ? 'detected-different-saved-account' : 'hmac-verified',
        computedHmac,
        purchaseOverlapIgnored: purchaseOverlapCount > 0,
      };
    }
  }

  // 2. Active profile is verified under current secret, and incoming HMAC differs ->
  //    affirmative evidence of a different account (user-resolvable; intentional replacement allowed)
  if (computedHmac && active && isLocallyVerified(active) && active.accountBinding.hmac !== computedHmac) {
    if (confirmAccountReplace === true) {
      return {
        decision: 'confirmed-account-replace',
        profileId: active.profileId,
        allowAdditive: true,
        allowReplace: true,
        needsBind: true,
        userResolvable: false,
        reason: 'user-confirmed-account-replace',
        computedHmac,
        purchaseOverlapIgnored: purchaseOverlapCount > 0,
      };
    }
    return {
      decision: 'account-mismatch',
      profileId: active.profileId,
      allowAdditive: false,
      allowReplace: false,
      needsBind: false,
      userResolvable: true,
      resolutionOptions: ['confirm-replace', 'switch-profile', 'create-profile'],
      reason: 'affirmative-different-account-detected',
      computedHmac,
      purchaseOverlapIgnored: purchaseOverlapCount > 0,
    };
  }

  // 3. Restored backup (`needs-reverify`) or lost/regenerated installSecret (`secretId` mismatch)
  if (active && needsReverify(active)) {
    const legacyConsoleMatch = Boolean(
      legacyConsoleFingerprint
      && active.sourceAccountFingerprint
      && active.sourceAccountFingerprint === legacyConsoleFingerprint
    );
    // Overlapping purchases alone are NEVER sufficient for silent rebinding.
    const canSilentRebind = providerProfiles.length === 1
      && Boolean(computedHmac)
      && (reliableIdentityProof === true || legacyConsoleMatch);
    if (canSilentRebind) {
      return {
        decision: 'silent-rebind',
        profileId: active.profileId,
        allowAdditive: true,
        allowReplace: true,
        needsBind: true,
        userResolvable: false,
        reason: legacyConsoleMatch ? 'legacy-console-fingerprint-verified' : 'reliable-identity-verified',
        computedHmac,
        purchaseOverlapIgnored: purchaseOverlapCount > 0,
      };
    }
    if (providerProfiles.length === 1) {
      // Presumption of Account Continuity: restored or secret-regenerated single-account
      // profiles allow both Quick and Full Updates immediately without friction, while
      // refraining from automatic rebinding until reliable identity is observed.
      return {
        decision: 'continuity-assumed-reverify',
        profileId: active.profileId,
        allowAdditive: true,
        allowReplace: true,
        needsBind: false,
        userResolvable: false,
        reason: 'single-account-continuity-assumed',
        computedHmac,
        purchaseOverlapIgnored: purchaseOverlapCount > 0,
      };
    }
    if (explicitProfileSelection === true) {
      return {
        decision: 'explicit-profile-confirmed',
        profileId: active.profileId,
        allowAdditive: true,
        allowReplace: true,
        needsBind: Boolean(computedHmac && (reliableIdentityProof === true || legacyConsoleMatch)),
        userResolvable: false,
        reason: 'multi-account-user-selected-profile',
        computedHmac,
        purchaseOverlapIgnored: purchaseOverlapCount > 0,
      };
    }
    return {
      decision: 'needs-reverify',
      profileId: active.profileId,
      allowAdditive: false,
      allowReplace: false,
      needsBind: false,
      userResolvable: true,
      resolutionOptions: ['select-profile'],
      reason: 'multi-account-ambiguous-reverify',
      computedHmac,
      purchaseOverlapIgnored: purchaseOverlapCount > 0,
    };
  }

  // 4. First-time binding for an ordinary single-account unbound profile
  if (computedHmac && active && providerProfiles.length === 1) {
    return {
      decision: 'silent-initial-bind',
      profileId: active.profileId,
      allowAdditive: true,
      allowReplace: true,
      needsBind: true,
      userResolvable: false,
      reason: 'single-account-initial-bind',
      computedHmac,
      purchaseOverlapIgnored: purchaseOverlapCount > 0,
    };
  }

  // 5. No rawAccountId exposed by provider
  if (!hasRawId) {
    if (providerProfiles.length <= 1) {
      const wasVerified = Boolean(active && isLocallyVerified(active));
      // Presumption of Account Continuity: unavailable account identity never blocks
      // ordinary single-account Quick or Full Updates; existing binding is preserved.
      return {
        decision: wasVerified ? 'continuity-assumed-missing-identity' : 'single-account-unbound',
        profileId: active?.profileId ?? null,
        allowAdditive: true,
        allowReplace: true,
        needsBind: false,
        userResolvable: false,
        reason: wasVerified ? 'single-account-continuity-missing-identity' : 'single-account-routine-sync',
        computedHmac: null,
        purchaseOverlapIgnored: purchaseOverlapCount > 0,
      };
    }
    if (explicitProfileSelection === true && active) {
      return {
        decision: 'explicit-profile-confirmed',
        profileId: active.profileId,
        allowAdditive: true,
        allowReplace: true,
        needsBind: false,
        userResolvable: false,
        reason: 'multi-account-user-selected-profile',
        computedHmac: null,
        purchaseOverlapIgnored: purchaseOverlapCount > 0,
      };
    }
    // Multiple profiles and no account ID -> ambiguous until user selects destination
    return {
      decision: 'ambiguous-multi-account',
      profileId: active?.profileId ?? null,
      allowAdditive: false,
      allowReplace: false,
      needsBind: false,
      userResolvable: true,
      resolutionOptions: ['select-profile'],
      reason: 'multi-account-missing-identity',
      computedHmac: null,
      purchaseOverlapIgnored: purchaseOverlapCount > 0,
    };
  }

  // 6. Multiple profiles exist, active is unbound, and new HMAC didn't match any verified profile
  if (explicitProfileSelection === true && active) {
    return {
      decision: 'explicit-profile-confirmed',
      profileId: active.profileId,
      allowAdditive: true,
      allowReplace: true,
      needsBind: Boolean(computedHmac),
      userResolvable: false,
      reason: 'multi-account-user-selected-profile',
      computedHmac,
      purchaseOverlapIgnored: purchaseOverlapCount > 0,
    };
  }
  return {
    decision: 'ambiguous-multi-account',
    profileId: active?.profileId ?? null,
    allowAdditive: false,
    allowReplace: false,
    needsBind: false,
    userResolvable: true,
    resolutionOptions: ['select-profile', 'create-profile'],
    reason: 'multi-account-unbound-requires-choice',
    computedHmac,
    purchaseOverlapIgnored: purchaseOverlapCount > 0,
  };
}

/**
 * Bind or rebind a provider profile atomically via `storageWriter.logicalStorage`.
 *
 * Crash-safety:
 * 1. Ensures `installSecret` exists in `'meta'` first (idempotent single-key write).
 * 2. Computes HMAC in memory (never persists rawAccountId).
 * 3. Writes updated `profile.accountBinding` inside a single `'accounts'` transaction
 *    with `expectedRevision` optimistic concurrency guard.
 * 4. Rejects duplicate HMAC across two profiles of the same provider (`storage-conflict`).
 */
export async function bindProfileAccount(logicalStorage, {
  profileId,
  provider,
  rawAccountId,
  strength = 'account-id',
  expectedRevision = null,
  now = new Date().toISOString(),
} = {}) {
  if (!profileId || !PROVIDERS.includes(provider)) {
    throw new StorageInterfaceError('storage-validation', 'Valid profileId and provider are required to bind an account.');
  }
  const secret = await ensureInstallSecret(logicalStorage);
  const hmac = await computeAccountHmac(secret.secretHex, provider, rawAccountId);

  return logicalStorage.runTransaction(
    { stores: ['accounts'], expectedRevision, reason: 'bind-provider-account' },
    async tx => {
      const profile = await tx.get('accounts', profileId);
      if (!profile || profile.provider !== provider) {
        throw new StorageInterfaceError('storage-not-found', 'Provider profile not found for account binding.');
      }
      // Enforce uniqueness of (provider, hmac) across all profiles in the transaction snapshot
      const allAccounts = (await tx.getAll('accounts')).filter(other => other.provider === provider);
      const duplicate = allAccounts.find(
        other => other.profileId !== profileId
          && other.accountBinding?.status === 'verified'
          && other.accountBinding.secretId === secret.secretId
          && other.accountBinding.hmac === hmac
      );
      if (duplicate) {
        throw new StorageInterfaceError(
          'storage-conflict',
          'This provider account is already bound to another saved profile.',
          { retryable: false }
        );
      }
      const next = {
        ...profile,
        accountBinding: validateAccountBinding({
          version: ACCOUNT_BINDING_VERSION,
          hmac,
          secretId: secret.secretId,
          status: 'verified',
          strength,
          boundAt: date(now, 'Account binding date'),
        }),
      };
      await tx.put('accounts', next);
      return next;
    }
  );
}

/**
 * Mark a profile's binding as `unbound` without using cross-key `storageArea.remove`.
 */
export async function clearProfileBinding(logicalStorage, { profileId, expectedRevision = null } = {}) {
  return logicalStorage.runTransaction(
    { stores: ['accounts'], expectedRevision, reason: 'clear-provider-account-binding' },
    async tx => {
      const profile = await tx.get('accounts', profileId);
      if (!profile) {
        throw new StorageInterfaceError('storage-not-found', 'Provider profile not found.');
      }
      const next = {
        ...profile,
        accountBinding: {
          version: ACCOUNT_BINDING_VERSION,
          hmac: null,
          secretId: null,
          status: 'unbound',
          strength: 'none',
          boundAt: null,
        },
      };
      await tx.put('accounts', next);
      return next;
    }
  );
}

/**
 * Console account binding (Nintendo, PlayStation, Xbox).
 *
 * Console pages compute a deterministic SHA-256 account fingerprint in the page
 * context. Earlier releases stored that unsalted value on the profile as
 * `sourceAccountFingerprint`, which made backups linkable across installations.
 * The current model stores only a keyed value:
 *   accountBinding = { status: 'verified', strength: 'legacy-console',
 *                      hmac: HMAC(installSecret, provider, fingerprint), secretId }
 * The raw fingerprint stays transient (page message -> worker) and is never persisted.
 * Scan leases, observation completions and overlays carry the keyed value.
 */
export const CONSOLE_BINDING_PROVIDERS = Object.freeze(['nintendo', 'playstation', 'xbox']);

export function isConsoleFingerprint(value) {
  return typeof value === 'string' && HEX64.test(value);
}

/** The persisted value that scan leases and observation entries must match, or null. */
export function consoleBindingKey(profile) {
  const binding = profile?.accountBinding;
  if (binding?.status === 'verified' && binding.strength === 'legacy-console' && binding.hmac) return binding.hmac;
  return isConsoleFingerprint(profile?.sourceAccountFingerprint) ? profile.sourceAccountFingerprint : null;
}

export async function consoleAccountKey(secret, provider, fingerprint) {
  if (!CONSOLE_BINDING_PROVIDERS.includes(provider) || !isConsoleFingerprint(fingerprint) || !isValidInstallSecretRecord(secret)) {
    throw new Error('A valid console account fingerprint and install secret are required.');
  }
  return computeAccountHmac(secret.secretHex, provider, fingerprint);
}

/**
 * How a saved console profile relates to the signed-in account:
 * - 'match': affirmative evidence of the same account.
 * - 'different': affirmative evidence of another account.
 * - 'unknown': no usable evidence (never bound, restored from a backup, or
 *   bound under an install secret that no longer exists). Presumption of
 *   Account Continuity applies; unknown is never treated as different.
 */
export function consoleAccountRelation(profile, secret, fingerprint, key) {
  if (isConsoleFingerprint(profile?.sourceAccountFingerprint)) return profile.sourceAccountFingerprint === fingerprint ? 'match' : 'different';
  const binding = profile?.accountBinding;
  if (binding?.status === 'verified' && binding.strength === 'legacy-console' && isValidInstallSecretRecord(secret) && binding.secretId === secret.secretId) {
    return binding.hmac === key ? 'match' : 'different';
  }
  return 'unknown';
}

export function consoleVerifiedBinding(secret, key, now = new Date().toISOString()) {
  return validateAccountBinding({
    version: ACCOUNT_BINDING_VERSION,
    hmac: key,
    secretId: secret.secretId,
    status: 'verified',
    strength: 'legacy-console',
    boundAt: date(now, 'Account binding date'),
  });
}

/**
 * Replace stored legacy unsalted console fingerprints with keyed bindings.
 * Mutates `profiles` in place and returns the number of migrated profiles.
 * The caller persists the result in one database write after the install
 * secret has been persisted; an interrupted run leaves the legacy value, which
 * is migrated again on the next attempt with the same secret.
 */
export async function migrateConsoleFingerprints(profiles, secret, now = new Date().toISOString()) {
  let migrated = 0;
  for (const profile of Object.values(profiles ?? {})) {
    if (!CONSOLE_BINDING_PROVIDERS.includes(profile?.provider) || !isConsoleFingerprint(profile.sourceAccountFingerprint)) continue;
    const key = await consoleAccountKey(secret, profile.provider, profile.sourceAccountFingerprint);
    const boundAt = profile.accountBinding?.boundAt ?? now;
    profile.accountBinding = consoleVerifiedBinding(secret, key, boundAt);
    delete profile.sourceAccountFingerprint;
    migrated++;
  }
  return migrated;
}

/** Backup form of a console profile: no raw fingerprint, no keyed value. */
export function stripConsoleFingerprintForBackup(profile) {
  if (!isConsoleFingerprint(profile?.sourceAccountFingerprint)) return profile;
  const { sourceAccountFingerprint: _legacy, ...rest } = profile;
  return {
    ...rest,
    accountBinding: { version: ACCOUNT_BINDING_VERSION, hmac: null, secretId: null, status: 'needs-reverify', strength: 'legacy-console', boundAt: profile.accountBinding?.boundAt ?? null },
  };
}
