// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Three-axis entitlement model (`access x status x method`) and
 * Presumption of Ownership derivation (Phase 2C).
 *
 * Design principles:
 * - Galactic Library exists primarily to prevent accidental duplicate purchases.
 * - Presence in a user's personal library establishes a rebuttable presumption
 *   of ownership; require affirmative evidence of non-ownership rather than
 *   requiring affirmative proof of purchase.
 * - Never invent acquisition methods, activation status, or provenance during
 *   v13 -> v14 migration. Preserve uncertainty internally without weakening
 *   legitimate ownership.
 * - Subscription availability never negates independent purchase evidence.
 * - A passed claim/redemption deadline must not automatically invalidate
 *   previously obtained or redeemed entitlements.
 * - Explicit user corrections and overrides retain precedence.
 */
import { normalizeOwnership } from './constants.js';
import { object, text, date } from './validation.js';

export const ENTITLEMENT_VERSION = 1;

export const ENTITLEMENT_ACCESS = Object.freeze([
  'permanent',
  'subscription',
  'borrowed',
  'rental',
  'trial',
  'gift',
  'unknown',
]);

export const ENTITLEMENT_STATUS = Object.freeze([
  'active',
  'unredeemed',
  'redeemed-unknown-activation',
  'expired',
  'returned',
  'revoked',
  'inactive',
  'conflicting',
  'unknown',
]);

export const ENTITLEMENT_METHOD = Object.freeze([
  'purchase',
  'bundle',
  'key',
  'free-claim',
  'promo',
  'locker',
  'catalog-presence',
  'manual-override',
  'unknown',
]);

export const ENTITLEMENT_CONFIDENCE = Object.freeze(['high', 'medium', 'low']);

export const SUBSCRIPTION_SERVICES = Object.freeze([
  'kobo-plus',
  'kindle-unlimited',
  'ea-play',
  'game-pass',
  'ps-plus',
  'steam-master-sub',
  'audible-plus',
  'prime-video',
  'none',
  'unknown',
]);

const ACCESS_SET = new Set(ENTITLEMENT_ACCESS);
const STATUS_SET = new Set(ENTITLEMENT_STATUS);
const METHOD_SET = new Set(ENTITLEMENT_METHOD);
const CONFIDENCE_SET = new Set(ENTITLEMENT_CONFIDENCE);
const SUB_SERVICE_SET = new Set(SUBSCRIPTION_SERVICES);

const ALLOWED_KEYS = new Set([
  'version',
  'access',
  'status',
  'method',
  'confidence',
  'basis',
  'subscriptionService',
  'expiresAt',
  'observedAt',
]);

export function validateEntitlement(value) {
  object(value, 'Entitlement');
  // Fast validation path for canonical objects (still checks every field strictly)
  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    if (!ALLOWED_KEYS.has(keys[i])) throw new Error(`Unsupported entitlement field: ${keys[i]}.`);
  }
  const version = value.version ?? ENTITLEMENT_VERSION;
  if (version !== ENTITLEMENT_VERSION) throw new Error(`Unsupported entitlement version: ${version}.`);
  const rawAccess = value.access ?? 'unknown';
  const access = typeof rawAccess === 'string' && ACCESS_SET.has(rawAccess) ? rawAccess : text(rawAccess, 40, 'Entitlement access').toLowerCase();
  const rawStatus = value.status ?? 'unknown';
  const status = typeof rawStatus === 'string' && STATUS_SET.has(rawStatus) ? rawStatus : text(rawStatus, 40, 'Entitlement status').toLowerCase();
  const rawMethod = value.method ?? 'unknown';
  const method = typeof rawMethod === 'string' && METHOD_SET.has(rawMethod) ? rawMethod : text(rawMethod, 40, 'Entitlement method').toLowerCase();
  const rawConfidence = value.confidence ?? 'low';
  const confidence = typeof rawConfidence === 'string' && CONFIDENCE_SET.has(rawConfidence) ? rawConfidence : text(rawConfidence, 20, 'Entitlement confidence').toLowerCase();
  const rawSub = value.subscriptionService ?? 'none';
  const subscriptionService = typeof rawSub === 'string' && SUB_SERVICE_SET.has(rawSub) ? rawSub : text(rawSub, 40, 'Subscription service').toLowerCase();
  const basis = value.basis === '' || value.basis === undefined ? '' : text(value.basis, 120, 'Entitlement basis');
  if (!ACCESS_SET.has(access)) throw new Error(`Unsupported entitlement access: ${access}.`);
  if (!STATUS_SET.has(status)) throw new Error(`Unsupported entitlement status: ${status}.`);
  if (!METHOD_SET.has(method)) throw new Error(`Unsupported entitlement method: ${method}.`);
  if (!CONFIDENCE_SET.has(confidence)) throw new Error(`Unsupported entitlement confidence: ${confidence}.`);
  if (!SUB_SERVICE_SET.has(subscriptionService)) throw new Error(`Unsupported subscription service: ${subscriptionService}.`);
  const expiresAt = value.expiresAt === undefined || value.expiresAt === null ? null : date(value.expiresAt, 'Entitlement expiry');
  const observedAt = value.observedAt === undefined || value.observedAt === null ? null : date(value.observedAt, 'Entitlement observation date');
  return {
    version: ENTITLEMENT_VERSION,
    access,
    status,
    method,
    confidence,
    basis,
    subscriptionService,
    expiresAt,
    observedAt,
  };
}

export function validateEntitlements(list) {
  if (list === undefined) return undefined;
  if (!Array.isArray(list) || list.length > 20) {
    throw new Error('Entitlements must be an array of at most 20 entries.');
  }
  return list.map(validateEntitlement);
}

/**
 * Derive `badgeOwned` from a 3-axis entitlement.
 * Active permanent/gift entitlements, unredeemed keys, and revealed keys with
 * unknown external activation all count as Owned for duplicate-purchase prevention.
 */
export function isBadgeOwned(entitlement) {
  if (!entitlement) return false;
  if (['returned', 'revoked', 'expired', 'inactive', 'conflicting'].includes(entitlement.status)) return false;
  if (['permanent', 'gift'].includes(entitlement.access)) {
    return ['active', 'unredeemed', 'redeemed-unknown-activation'].includes(entitlement.status);
  }
  return false;
}

/**
 * Derive the backward-compatible `legacyState` (`OWNERSHIP_STATES`) from a
 * 3-axis entitlement.
 */
export function entitlementToLegacyOwnership(entitlement) {
  if (!entitlement) return 'unknown';
  if (entitlement.status === 'returned') return 'returned';
  if (entitlement.status === 'revoked') return 'revoked';
  if (entitlement.status === 'expired') return 'expired';
  if (['inactive', 'conflicting'].includes(entitlement.status)) return 'unknown';
  if (entitlement.access === 'subscription') return 'subscription';
  if (entitlement.access === 'borrowed') return 'borrowed';
  if (entitlement.access === 'rental') return 'rental';
  if (entitlement.access === 'trial') return 'unknown';
  if (['permanent', 'gift'].includes(entitlement.access)) {
    return ['active', 'unredeemed', 'redeemed-unknown-activation'].includes(entitlement.status) ? 'owned' : 'unknown';
  }
  return 'unknown';
}

function isKeyItem(item) {
  return item?.metadata?.entitlement === 'third-party-key'
    || (item?.provider === 'fanatical' && ['game', 'software'].includes(item?.mediaType));
}

function isExpiredUnclaimedKey(item, now = Date.now()) {
  if (!isKeyItem(item)) return false;
  const keyStatus = item?.metadata?.keyStatus ?? '';
  // Only affirmative evidence of permanent expiration overrides ownership.
  // Temporary `unavailable` (inventory shortage, transient error, regional hold)
  // must NOT erase purchased ownership.
  if (keyStatus === 'expired') return true;
  if (keyStatus === 'revealed' || keyStatus === 'unavailable') return false;
  if (item?.metadata?.expiresAt) {
    const parsed = Date.parse(item.metadata.expiresAt);
    if (Number.isFinite(parsed) && parsed <= now) {
      return keyStatus === 'unrevealed' || !keyStatus || keyStatus === 'unknown';
    }
  }
  return false;
}

function subscriptionServiceFor(item) {
  const provider = item?.provider;
  const meta = item?.metadata ?? {};
  if (provider === 'kobo' && ['kobo-plus-subscription', 'kobo-plus-availability'].includes(meta.ownershipBasis)) return 'kobo-plus';
  if (provider === 'steam' && meta.ownershipBasis === 'master-subscription') return 'steam-master-sub';
  if (provider === 'kindle' && /kindleunlimited|comicsunlimited|comixologyunlimited/iu.test(String(meta.originType ?? ''))) return 'kindle-unlimited';
  if (provider === 'audible' && item?.ownership === 'subscription') return 'audible-plus';
  if (provider === 'amazon-video' && item?.ownership === 'subscription') return 'prime-video';
  if (provider === 'playstation' && (meta.accessBasis === 'subscription-membership' || meta.subscriptionService)) return 'ps-plus';
  if (provider === 'xbox' && item?.ownership === 'subscription') return 'game-pass';
  return item?.ownership === 'subscription' ? 'unknown' : 'none';
}

/**
 * Derive an additive stored 3-axis entitlement from an item's observed fields
 * during normalization or v13 -> v14 migration. Never invents acquisition
 * methods, activation status, or provenance.
 */
export function deriveStoredEntitlement(item, { now = Date.now() } = {}) {
  const ownership = normalizeOwnership(item?.ownership ?? 'unknown');
  const provider = item?.provider ?? '';
  const meta = item?.metadata ?? {};
  // Keep entitlement-specific observedAt null unless independently recorded;
  // item.observedAt already tracks scan observation timestamps without causing
  // unchanged rescans to appear mutated.
  const observedAt = item?.entitlement?.observedAt ?? null;
  const expiresAt = meta.expiresAt ?? meta.lendingExpiresAt ?? null;
  const subService = subscriptionServiceFor(item);

  // Explicit terminal states
  if (ownership === 'returned') {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'permanent',
      status: 'returned',
      method: 'unknown',
      confidence: 'high',
      basis: meta.ownershipBasis || meta.audibleOwnershipBasis || 'returned-access',
      subscriptionService: 'none',
      expiresAt,
      observedAt,
    });
  }
  if (ownership === 'revoked') {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'permanent',
      status: 'revoked',
      method: 'unknown',
      confidence: 'high',
      basis: meta.ownershipBasis || 'revoked-access',
      subscriptionService: 'none',
      expiresAt,
      observedAt,
    });
  }
  if (ownership === 'expired' || isExpiredUnclaimedKey(item, now)) {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: isKeyItem(item) ? 'permanent' : (subService !== 'none' ? 'subscription' : 'unknown'),
      status: 'expired',
      method: isKeyItem(item) ? 'key' : 'unknown',
      confidence: 'high',
      basis: isKeyItem(item) ? (meta.keyStatus === 'unavailable' ? 'key-unavailable' : 'key-expired') : (meta.ownershipBasis || meta.audibleOwnershipBasis || 'expired-access'),
      subscriptionService: subService,
      expiresAt,
      observedAt,
    });
  }

  // Confirmed non-ownership temporary/subscription/trial/conflicting states
  if (ownership === 'subscription') {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'subscription',
      status: 'active',
      method: 'unknown',
      confidence: 'high',
      basis: meta.ownershipBasis || meta.accessBasis || 'subscription',
      subscriptionService: subService === 'none' ? 'unknown' : subService,
      expiresAt,
      observedAt,
    });
  }
  if (ownership === 'rental') {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'rental',
      status: 'active',
      method: 'unknown',
      confidence: 'high',
      basis: meta.ownershipBasis || 'rental',
      subscriptionService: 'none',
      expiresAt,
      observedAt,
    });
  }
  if (ownership === 'borrowed') {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'borrowed',
      status: 'active',
      method: 'unknown',
      confidence: 'high',
      basis: meta.ownershipBasis || meta.accessBasis || 'borrowed',
      subscriptionService: 'none',
      expiresAt,
      observedAt,
    });
  }
  if (provider === 'playstation' && meta.accessBasis === 'trial') {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'trial',
      status: 'active',
      method: 'promo',
      confidence: 'high',
      basis: 'trial',
      subscriptionService: 'none',
      expiresAt,
      observedAt,
    });
  }
  if (provider === 'kindle' && String(meta.originType ?? '').toLowerCase() === 'sample') {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'trial',
      status: 'active',
      method: 'promo',
      confidence: 'high',
      basis: 'sample',
      subscriptionService: 'none',
      expiresAt,
      observedAt,
    });
  }
  if (['conflicting-evidence', 'conflicting-access-evidence'].includes(meta.ownershipBasis)) {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'unknown',
      status: 'conflicting',
      method: 'unknown',
      confidence: 'low',
      basis: meta.ownershipBasis,
      subscriptionService: subService,
      expiresAt,
      observedAt,
    });
  }
  if (meta.ownershipBasis === 'inactive-access' || meta.accessBasis === 'inactive-library-entry') {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'unknown',
      status: 'inactive',
      method: 'unknown',
      confidence: 'medium',
      basis: meta.ownershipBasis || meta.accessBasis,
      subscriptionService: 'none',
      expiresAt,
      observedAt,
    });
  }
  if (provider === 'kobo' && meta.ownershipBasis === 'kobo-plus-availability') {
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'unknown',
      status: 'unknown',
      method: 'catalog-presence',
      confidence: 'low',
      basis: 'kobo-plus-availability',
      subscriptionService: 'kobo-plus',
      expiresAt,
      observedAt,
    });
  }

  // Third-party keys (Humble / Fanatical): unredeemed, temporarily unavailable,
  // or revealed with unknown external activation all count as Owned.
  if (isKeyItem(item) && ownership === 'owned') {
    const keyStatus = meta.keyStatus ?? 'unknown';
    const unavailable = keyStatus === 'unavailable';
    const status = (keyStatus === 'unrevealed' || unavailable) ? 'unredeemed' : 'redeemed-unknown-activation';
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'permanent',
      status,
      method: 'key',
      confidence: unavailable ? 'medium' : 'high',
      basis: unavailable ? 'key-temporarily-unavailable' : (meta.entitlement === 'third-party-key' ? 'third-party-key' : 'reseller-key'),
      subscriptionService: 'none',
      expiresAt,
      observedAt,
    });
  }

  // Owned records (direct purchase, free claim, locker, or personal library presence)
  if (ownership === 'owned') {
    let method = 'unknown';
    let confidence = 'high';
    let basis = meta.ownershipBasis || meta.accessBasis || meta.audibleOwnershipBasis || '';
    if (meta.acquisitionMethod === 'permanent-claim' || meta.ownershipBasis === 'free-claim') {
      method = 'free-claim';
      basis ||= 'free-claim';
    } else if (meta.sourceBundle) {
      method = 'bundle';
      basis ||= 'bundle-purchase';
    } else if (provider === 'fandango-at-home') {
      method = 'locker';
      confidence = 'medium';
      basis ||= 'collection-owned';
    } else if (meta.ownershipBasis === 'library-presence-only') {
      method = 'catalog-presence';
      confidence = 'medium';
    } else if (['purchase-attribute', 'purchase-label', 'owned-app-index', 'active-purchased-library-non-subscription', 'account-owned-card', 'personal-owned-web-catalog', 'comixology-migrated-purchase'].includes(basis)
      || String(meta.originType ?? '').toLowerCase() === 'purchase'
      || meta.audiblePurchaseEvidence) {
      method = 'purchase';
      basis ||= 'purchase';
    } else if (['steam', 'gog', 'epic', 'manning', 'humble', 'fanatical'].includes(provider)) {
      // Do not invent purchase vs bundle vs free-claim when unknown; keep method 'unknown' if unspecified.
      basis ||= 'personal-library';
    } else {
      basis ||= 'personal-library';
      confidence = 'medium';
    }
    return validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access: 'permanent',
      status: 'active',
      method,
      confidence,
      basis,
      subscriptionService: 'none',
      expiresAt,
      observedAt,
    });
  }

  // Remaining unknown records (ambiguous storefront cards, auto-grant, not-purchased, etc.)
  return validateEntitlement({
    version: ENTITLEMENT_VERSION,
    access: 'unknown',
    status: 'unknown',
    method: 'unknown',
    confidence: 'low',
    basis: meta.ownershipBasis || meta.accessBasis || 'unconfirmed',
    subscriptionService: subService,
    expiresAt,
    observedAt,
  });
}

/**
 * Resolve multiple independent entitlements on the same item.
 * Rule:
 * - Subscription availability never negates independent purchase/permanent evidence.
 * - Any active/unredeemed/redeemed permanent or gift entitlement wins over
 *   subscription, rental, borrowed, trial, or unknown entries.
 * - Among non-owned entries, explicit terminal states (returned/revoked/expired)
 *   take precedence over unknown, while active subscription/rental/borrowed
 *   take precedence over generic unknown.
 */
export function resolveMultipleEntitlements(entitlements) {
  const valid = (Array.isArray(entitlements) ? entitlements : []).filter(Boolean);
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];

  // 1. Active / unredeemed / redeemed permanent or gift entitlement wins over subscription/temp/unknown
  const owned = valid.find(e => isBadgeOwned(e));
  if (owned) return owned;

  // 2. Explicit active non-permanent access (subscription / rental / borrowed / trial)
  const activeTemp = valid.find(e => ['subscription', 'rental', 'borrowed', 'trial'].includes(e.access) && e.status === 'active');
  if (activeTemp) return activeTemp;

  // 3. Explicit terminal state (returned / revoked / expired)
  const terminal = valid.find(e => ['returned', 'revoked', 'expired'].includes(e.status));
  if (terminal) return terminal;

  // 4. Conflicting / inactive / fallback first
  const conflicting = valid.find(e => e.status === 'conflicting');
  return conflicting ?? valid[0];
}

/**
 * Compute the effective 3-axis entitlement + derived `legacyState` + `badgeOwned`
 * for an item, accounting for multiple independent entitlements and explicit
 * user corrections in `database.ownershipReviews`.
 */
export function resolveEffectiveEntitlement(item, { database = {}, now = Date.now(), ignoreOverride = false } = {}) {
  const candidates = [];
  if (Array.isArray(item?.entitlements) && item.entitlements.length) {
    candidates.push(...item.entitlements);
  }
  if (item?.entitlement) {
    candidates.push(item.entitlement);
  }
  const base = candidates.length
    ? resolveMultipleEntitlements(candidates)
    : deriveStoredEntitlement(item, { now });

  const review = database?.ownershipReviews?.[item?.recordRef];
  if (!ignoreOverride && review) {
    const expiredReview = review.expiresAt && Date.parse(review.expiresAt) <= now;
    const revOwnership = expiredReview ? 'unknown' : normalizeOwnership(review.ownership);
    const access = revOwnership === 'owned' ? 'permanent'
      : ['subscription', 'borrowed', 'rental'].includes(revOwnership) ? revOwnership
      : ['returned', 'revoked', 'expired'].includes(revOwnership) ? 'permanent'
      : 'unknown';
    const status = ['returned', 'revoked', 'expired'].includes(revOwnership) ? revOwnership
      : revOwnership === 'unknown' ? 'unknown'
      : 'active';
    const overridden = validateEntitlement({
      version: ENTITLEMENT_VERSION,
      access,
      status,
      method: 'manual-override',
      confidence: 'high',
      basis: review.source || 'user-correction',
      subscriptionService: 'none',
      expiresAt: review.expiresAt ?? null,
      observedAt: review.confirmedAt ?? base.observedAt,
    });
    return {
      entitlement: overridden,
      observedEntitlement: base,
      legacyState: entitlementToLegacyOwnership(overridden),
      badgeOwned: isBadgeOwned(overridden),
    };
  }

  const resolved = base.observedAt === null && item?.observedAt
    ? { ...base, observedAt: item.observedAt }
    : base;
  return {
    entitlement: resolved,
    observedEntitlement: resolved,
    legacyState: entitlementToLegacyOwnership(resolved),
    badgeOwned: isBadgeOwned(resolved),
  };
}
