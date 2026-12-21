// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/providers/kobo-ownership.js';
import '../src/providers/kindle-ownership.js';
import '../src/providers/fandango-at-home.js';
import { DATABASE_SCHEMA_VERSION, DATABASE_STORAGE_KEY } from '../src/lib/constants.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { createBackup, parseBackup } from '../src/lib/storage.js';
import { effectiveOwnershipRecord, effectiveEntitlementSummary } from '../src/lib/ownership.js';
import {
  ENTITLEMENT_VERSION,
  deriveStoredEntitlement,
  resolveMultipleEntitlements,
  isBadgeOwned,
  entitlementToLegacyOwnership,
} from '../src/lib/entitlement.js';
import {
  INSTALL_SECRET_META_KEY,
  ensureInstallSecret,
  computeAccountHmac,
  evaluateAccountBinding,
  bindProfileAccount,
  clearProfileBinding,
  stripAccountBindingForBackup,
} from '../src/lib/account-binding.js';
import { StorageInterfaceError } from '../src/lib/storage-interface.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { createStorageWriter } from '../src/background/storage-writer.js';
import { handleExternalApiRequest } from '../src/lib/external-api.js';
import { completeProviderSnapshot, completedScope } from '../src/lib/provider-snapshot.js';
import { VALIDATION_ALGORITHM_VERSION } from '../src/lib/validation-certificate.js';

function createMemoryStorage(initial = {}) {
  const data = structuredClone(initial);
  let failNextDbSet = false;
  let failQuota = false;
  return {
    data,
    failNextDbWrite(quota = false) { failNextDbSet = true; failQuota = quota; },
    area: {
      async get(defaults) {
        if (defaults == null) return structuredClone(data);
        const keys = Array.isArray(defaults) ? defaults : Object.keys(defaults);
        const out = Array.isArray(defaults) ? {} : structuredClone(defaults);
        for (const k of keys) if (Object.hasOwn(data, k)) out[k] = structuredClone(data[k]);
        return out;
      },
      async set(updates) {
        if (failNextDbSet && Object.hasOwn(updates, DATABASE_STORAGE_KEY)) {
          failNextDbSet = false;
          throw new Error(failQuota ? 'QUOTA_BYTES quota exceeded' : 'Simulated write interruption');
        }
        for (const [k, v] of Object.entries(updates)) data[k] = structuredClone(v);
      },
      async remove(keys) {
        for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
      },
    },
  };
}

test('Phase 2C: Presumption of Ownership & 3-axis entitlement-to-badge matrix (all approved decisions + negative controls)', () => {
  const now = Date.parse('2026-12-20T00:00:00.000Z');
  const kobo = globalThis.GalacticKoboOwnership;
  const fandango = globalThis.GalacticFandangoAtHome;

  // 1. Personal Kobo library membership defaults to Owned without opt-in
  const koboLib = kobo.classify({});
  assert.equal(koboLib.ownership, 'owned');
  assert.equal(koboLib.ownershipBasis, 'library-presence-only');
  const koboLibItem = normalizeProviderItem({ provider: 'kobo', providerItemId: 'k1', title: 'Dune', mediaType: 'book', ownership: koboLib.ownership, metadata: { ownershipBasis: koboLib.ownershipBasis } });
  assert.equal(effectiveEntitlementSummary(koboLibItem, {}, now).badgeOwned, true);
  assert.equal(koboLibItem.entitlement.method, 'catalog-presence');

  // 2. Explicit Kobo Plus availability alone is NOT purchase evidence (even with legacy assumeUnconfirmedOwned)
  const koboPlusAvail = kobo.classify({ ownershipLabels: ['Kobo Plus'] });
  assert.equal(koboPlusAvail.ownership, 'unknown');
  assert.equal(koboPlusAvail.ownershipBasis, 'kobo-plus-availability');
  const koboPlusProfile = newProviderProfile('kobo', 'Main');
  koboPlusProfile.assumeUnconfirmedOwned = true;
  const koboPlusItem = normalizeProviderItem({ provider: 'kobo', profileId: koboPlusProfile.profileId, providerItemId: 'k2', title: 'Plus Book', mediaType: 'book', ownership: 'unknown', metadata: { ownershipBasis: 'kobo-plus-availability' } });
  assert.equal(effectiveOwnershipRecord(koboPlusItem, { providerProfiles: { [koboPlusProfile.profileId]: koboPlusProfile } }, now).ownership, 'unknown');
  assert.equal(effectiveEntitlementSummary(koboPlusItem, { providerProfiles: { [koboPlusProfile.profileId]: koboPlusProfile } }, now).badgeOwned, false);

  // 3. Kobo Plus subscription, rental, borrowed, not-purchased, conflicting -> NOT Owned
  assert.equal(kobo.classify({ isKoboPlus: true }).ownership, 'subscription');
  assert.equal(kobo.classify({ ownershipType: 'rental' }).ownership, 'rental');
  assert.equal(kobo.classify({ ownershipLabels: ['Borrowed until Friday'] }).ownership, 'borrowed');
  assert.equal(kobo.classify({ isPurchased: false }).ownership, 'unknown');
  assert.equal(kobo.classify({ isPurchased: true, isKoboPlus: true }).ownership, 'unknown');

  // 4. Purchased unredeemed key -> Owned (status: unredeemed)
  const unredeemedKey = normalizeProviderItem({
    provider: 'humble', providerItemId: 'h1', title: 'Hades', mediaType: 'game', ownership: 'owned',
    metadata: { entitlement: 'third-party-key', keyStatus: 'unrevealed', expiresAt: '2027-06-01T00:00:00.000Z' },
  });
  const unredeemedSummary = effectiveEntitlementSummary(unredeemedKey, {}, now);
  assert.equal(unredeemedSummary.badgeOwned, true);
  assert.equal(unredeemedSummary.legacyState, 'owned');
  assert.equal(unredeemedSummary.entitlement.status, 'unredeemed');
  assert.equal(unredeemedSummary.entitlement.method, 'key');

  // 5. Revealed key with unknown external activation AND passed expiresAt -> STILL Owned!
  const revealedPastDeadline = normalizeProviderItem({
    provider: 'humble', providerItemId: 'h2', title: 'Celeste', mediaType: 'game', ownership: 'owned',
    metadata: { entitlement: 'third-party-key', keyStatus: 'revealed', expiresAt: '2025-01-01T00:00:00.000Z' },
  });
  assert.equal(effectiveOwnershipRecord(revealedPastDeadline, {}, now).ownership, 'owned');
  const revealedSummary = effectiveEntitlementSummary(revealedPastDeadline, {}, now);
  assert.equal(revealedSummary.badgeOwned, true);
  assert.equal(revealedSummary.entitlement.status, 'redeemed-unknown-activation');

  // 6. Expired UNCLAIMED key (unrevealed + passed expiresAt, or keyStatus: expired/unavailable) -> Expired (NOT Owned)
  const expiredUnclaimed = normalizeProviderItem({
    provider: 'humble', providerItemId: 'h3', title: 'Dead Cells', mediaType: 'game', ownership: 'owned',
    metadata: { entitlement: 'third-party-key', keyStatus: 'unrevealed', expiresAt: '2025-01-01T00:00:00.000Z' },
  });
  assert.equal(effectiveOwnershipRecord(expiredUnclaimed, {}, now).ownership, 'expired');
  assert.equal(effectiveEntitlementSummary(expiredUnclaimed, {}, now).badgeOwned, false);
  const expiredStatusKey = normalizeProviderItem({
    provider: 'humble', providerItemId: 'h4', title: 'Hollow Knight', mediaType: 'game', ownership: 'owned',
    metadata: { entitlement: 'third-party-key', keyStatus: 'expired' },
  });
  assert.equal(effectiveOwnershipRecord(expiredStatusKey, {}, now).ownership, 'expired');
  assert.equal(effectiveEntitlementSummary(expiredStatusKey, {}, now).badgeOwned, false);

  // 7. Fandango: personal library collection -> Owned; general storefront card -> Unknown (Phase 0 preserved)
  const fandangoLib = fandango.fandangoItemFromCardData({ providerItemId: '12345', title: 'Arrival', typeText: 'movie', ownershipText: '' }, { collectionOwned: true });
  const fandangoStore = fandango.fandangoItemFromCardData({ providerItemId: '12346', title: 'Storefront Movie', typeText: 'movie', ownershipText: '' }, { collectionOwned: false });
  assert.equal(fandangoLib.ownership, 'owned');
  assert.equal(fandangoStore.ownership, 'unknown');

  // 8. Personal Kindle & Audible library entries without affirmative non-ownership -> Owned
  const kindleLib = normalizeProviderItem({ provider: 'kindle', providerItemId: 'B000000001', title: 'Kindle Book', mediaType: 'book', ownership: 'unknown', metadata: { source: 'amazon-kindle-content-library', originType: '' } });
  assert.equal(effectiveOwnershipRecord(kindleLib, {}, now).ownership, 'owned');
  const kindleSample = normalizeProviderItem({ provider: 'kindle', providerItemId: 'B000000002', title: 'Kindle Sample', mediaType: 'book', ownership: 'unknown', metadata: { source: 'amazon-kindle-content-library', originType: 'Sample' } });
  assert.equal(effectiveOwnershipRecord(kindleSample, {}, now).ownership, 'unknown');
  const audibleLib = normalizeProviderItem({ provider: 'audible', providerItemId: 'B000000003', title: 'Audible Book', mediaType: 'audiobook', ownership: 'unknown', metadata: { source: 'audible-library-page' } });
  assert.equal(effectiveOwnershipRecord(audibleLib, {}, now).ownership, 'owned');
  const audiblePlus = normalizeProviderItem({ provider: 'audible', providerItemId: 'B000000004', title: 'Plus Audio', mediaType: 'audiobook', ownership: 'subscription', metadata: { source: 'audible-library-page' } });
  assert.equal(effectiveOwnershipRecord(audiblePlus, {}, now).ownership, 'subscription');

  // 9. Explicit user correction overrides automatic derivation while preserving observed provenance
  const reviewDb = {
    ownershipReviews: {
      [koboLibItem.recordRef]: {
        reviewRef: '11111111-1111-4111-8111-111111111111',
        ownership: 'returned',
        source: 'user-correction',
        note: 'Refunded',
        evidenceDate: null,
        confirmedAt: '2026-12-19T00:00:00.000Z',
        sourceUrl: '',
        expiresAt: null,
      },
    },
  };
  const corrected = effectiveEntitlementSummary(koboLibItem, reviewDb, now);
  assert.equal(corrected.legacyState, 'returned');
  assert.equal(corrected.badgeOwned, false);
  assert.equal(corrected.entitlement.method, 'manual-override');
});

test('Phase 2C: Multiple independent entitlements — subscription availability never negates purchase evidence', () => {
  const purchase = {
    version: ENTITLEMENT_VERSION,
    access: 'permanent',
    status: 'active',
    method: 'purchase',
    confidence: 'high',
    basis: 'purchase-attribute',
    subscriptionService: 'none',
    expiresAt: null,
    observedAt: null,
  };
  const sub = {
    version: ENTITLEMENT_VERSION,
    access: 'subscription',
    status: 'active',
    method: 'unknown',
    confidence: 'high',
    basis: 'kobo-plus-subscription',
    subscriptionService: 'kobo-plus',
    expiresAt: null,
    observedAt: null,
  };
  const combined1 = resolveMultipleEntitlements([sub, purchase]);
  assert.equal(isBadgeOwned(combined1), true);
  assert.equal(entitlementToLegacyOwnership(combined1), 'owned');

  // Item normalized with both subscription and purchase entitlements stays Owned
  const item = normalizeProviderItem({
    provider: 'steam',
    providerItemId: '620',
    title: 'Portal 2',
    mediaType: 'game',
    ownership: 'subscription',
    entitlements: [sub, purchase],
  });
  assert.equal(item.ownership, 'owned');
  assert.equal(item.entitlements.length, 2);
  assert.equal(isBadgeOwned(item.entitlement), true);
});

test('Phase 2C: Additive v13 -> v14 migration preserves refs, reviews, history, does not invent provenance, and is idempotent', () => {
  assert.equal(DATABASE_SCHEMA_VERSION, 14);
  assert.match(VALIDATION_ALGORITHM_VERSION, /phase2c-entitlements/u);

  const profile = newProviderProfile('steam', 'Main');
  const koboProfile = newProviderProfile('kobo', 'Books');
  const itemA = normalizeProviderItem({ provider: 'steam', profileId: profile.profileId, providerItemId: '620', title: 'Portal 2', mediaType: 'game', ownership: 'owned' }, '2026-10-01T00:00:00.000Z', { profileKeySpace: profile.keySpace });
  const itemK = normalizeProviderItem({ provider: 'kobo', profileId: koboProfile.profileId, providerItemId: 'k-1', title: 'Foundation', mediaType: 'book', ownership: 'unknown', metadata: { ownershipBasis: 'library-presence-only' } }, '2026-10-01T00:00:00.000Z', { profileKeySpace: koboProfile.keySpace });
  // Simulate a raw v13 database (no `entitlement` field, schemaVersion: 13, Kobo stored as 'unknown')
  const v13 = createEmptyDatabase();
  v13.schemaVersion = 13;
  v13.providerProfiles[profile.profileId] = profile;
  v13.providerProfiles[koboProfile.profileId] = koboProfile;
  const rawA = { ...itemA }; delete rawA.entitlement;
  const rawK = { ...itemK, ownership: 'unknown' }; delete rawK.entitlement;
  v13.providerItems[rawA.id] = rawA;
  v13.providerItems[rawK.id] = rawK;
  v13.ownershipReviews[rawA.recordRef] = {
    reviewRef: '22222222-2222-4222-8222-222222222222',
    ownership: 'owned',
    source: 'user-correction',
    note: 'Keep me',
    evidenceDate: null,
    confirmedAt: '2026-10-02T00:00:00.000Z',
    sourceUrl: '',
    expiresAt: null,
  };

  const migrated1 = validateDatabase(v13);
  assert.equal(migrated1.schemaVersion, 14);
  assert.equal(migrated1.providerItems[rawA.id].recordRef, rawA.recordRef);
  assert.equal(migrated1.providerItems[rawK.id].recordRef, rawK.recordRef);
  // Method is NOT invented as 'purchase' when Steam item had no explicit purchase method metadata
  assert.equal(migrated1.providerItems[rawA.id].entitlement.method, 'unknown');
  assert.equal(migrated1.providerItems[rawA.id].entitlement.access, 'permanent');
  // Kobo library-presence-only promoted to Owned while keeping catalog-presence provenance
  assert.equal(migrated1.providerItems[rawK.id].ownership, 'owned');
  assert.equal(migrated1.providerItems[rawK.id].entitlement.basis, 'library-presence-only');
  assert.equal(migrated1.ownershipReviews[rawA.recordRef].note, 'Keep me');

  // Repeated migration is strictly idempotent
  const migrated2 = validateDatabase(migrated1);
  assert.deepEqual(migrated2, migrated1);
});

test('Phase 2C: Hybrid HMAC account binding via logicalStorage — single-account, multi-account, overlap rejection, backup restore, secret loss, failures', async () => {
  const mem = createMemoryStorage();
  const profileA = newProviderProfile('steam', 'Main');
  const db = createEmptyDatabase();
  db.providerProfiles[profileA.profileId] = profileA;
  db.providers.steam = { activeProfileId: profileA.profileId, profileLabel: 'Main', connected: true };
  const item = normalizeProviderItem({ provider: 'steam', profileId: profileA.profileId, providerItemId: '620', title: 'Portal 2', mediaType: 'game', ownership: 'owned' }, '2026-12-20T00:00:00.000Z', { profileKeySpace: profileA.keySpace });
  db.providerItems[item.id] = item;
  mem.data[DATABASE_STORAGE_KEY] = validateDatabase(db);

  const writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });

  // 1. Ordinary single-account initial bind: silent automatic bind
  const secret = await writer.accountBinding.ensureInstallSecret();
  assert.ok(mem.data[INSTALL_SECRET_META_KEY]);
  const eval1 = await writer.accountBinding.evaluate({ provider: 'steam', rawAccountId: 'steam-user-A' });
  assert.equal(eval1.decision, 'silent-initial-bind');
  assert.equal(eval1.allowReplace, true);
  assert.equal(eval1.needsBind, true);

  const rev0 = await writer.logicalStorage.getRevision();
  const bound = await writer.accountBinding.bind({ profileId: profileA.profileId, provider: 'steam', rawAccountId: 'steam-user-A', expectedRevision: rev0 });
  assert.equal(bound.result.accountBinding.status, 'verified');
  assert.equal(bound.result.accountBinding.secretId, secret.secretId);
  // Raw account ID is never stored anywhere in DB or meta
  assert.equal(JSON.stringify(mem.data).includes('steam-user-A'), false);

  // 2. Routine verified sync: automatic silent match
  const eval2 = await writer.accountBinding.evaluate({ provider: 'steam', rawAccountId: 'steam-user-A' });
  assert.equal(eval2.decision, 'verified-match');
  assert.equal(eval2.allowReplace, true);
  assert.equal(eval2.allowAdditive, true);

  // 3. Accidental account switch with substantial purchase overlap (500 shared items): BLOCKED!
  const evalMismatch = await writer.accountBinding.evaluate({
    provider: 'steam',
    rawAccountId: 'steam-user-B',
    purchaseOverlapCount: 500,
  });
  assert.equal(evalMismatch.decision, 'account-mismatch');
  assert.equal(evalMismatch.allowReplace, false);
  assert.equal(evalMismatch.allowAdditive, false);
  assert.equal(evalMismatch.purchaseOverlapIgnored, true);

  // 4. Portable backup excludes installSecret, strips hmac/secretId, and sets status: 'needs-reverify'
  const currentDb = await writer.getDatabase();
  const backup = createBackup(currentDb);
  const backupJson = JSON.stringify(backup);
  assert.equal(backupJson.includes(secret.secretHex), false, 'installSecret must never appear in backup');
  assert.equal(backupJson.includes(bound.result.accountBinding.hmac), false, 'HMAC must never appear in backup');
  assert.equal(backup.database.providerProfiles[profileA.profileId].accountBinding.status, 'needs-reverify');
  assert.equal(backup.database.providerProfiles[profileA.profileId].accountBinding.hmac, null);
  assert.equal(backup.database.providerProfiles[profileA.profileId].accountBinding.secretId, null);

  // 5. Restored backup on a fresh installation: ownership immediately visible; overlap alone insufficient to rebind!
  const restoredMem = createMemoryStorage({ [DATABASE_STORAGE_KEY]: parseBackup(backup) });
  const restoredWriter = createStorageWriter(restoredMem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  const restoredItem = await restoredWriter.logicalStorage.getItem(item.recordRef);
  assert.equal(restoredItem.title, 'Portal 2', 'Restored ownership must be immediately visible before reverification');
  assert.equal(restoredItem.ownership, 'owned');

  await restoredWriter.accountBinding.ensureInstallSecret();
  const evalOverlapOnly = await restoredWriter.accountBinding.evaluate({
    provider: 'steam',
    rawAccountId: 'steam-user-A',
    purchaseOverlapCount: 250,
    reliableIdentityProof: false,
  });
  assert.equal(evalOverlapOnly.decision, 'continuity-assumed-reverify');
  assert.equal(evalOverlapOnly.allowAdditive, true);
  assert.equal(evalOverlapOnly.allowReplace, true, 'Presumption of Account Continuity allows restored single-account Full Update');
  assert.equal(evalOverlapOnly.needsBind, false, 'Overlapping purchases alone must never trigger automatic rebinding');

  // With reliable independent identity proof, single-account silently rebinds
  const evalReliable = await restoredWriter.accountBinding.evaluate({
    provider: 'steam',
    rawAccountId: 'steam-user-A',
    reliableIdentityProof: true,
  });
  assert.equal(evalReliable.decision, 'silent-rebind');
  assert.equal(evalReliable.allowReplace, true);
  assert.equal(evalReliable.needsBind, true);
  await restoredWriter.accountBinding.bind({ profileId: profileA.profileId, provider: 'steam', rawAccountId: 'steam-user-A' });

  // 6. Secret loss / regeneration allows single-account continuity without auto-rebinding on overlap alone
  delete restoredMem.data[INSTALL_SECRET_META_KEY];
  const newSecret = await restoredWriter.accountBinding.ensureInstallSecret();
  assert.notEqual(newSecret.secretId, secret.secretId);
  const evalAfterLoss = await restoredWriter.accountBinding.evaluate({ provider: 'steam', rawAccountId: 'steam-user-A', purchaseOverlapCount: 100 });
  assert.equal(evalAfterLoss.decision, 'continuity-assumed-reverify');
  assert.equal(evalAfterLoss.allowReplace, true);
  assert.equal(evalAfterLoss.needsBind, false);

  // 7. Interrupted / quota-failed write & stale revision cannot associate wrong account
  const staleRev = await writer.logicalStorage.getRevision();
  const profileB = newProviderProfile('steam', 'Alt');
  await writer.logicalStorage.runTransaction({ stores: ['accounts'] }, async tx => {
    await tx.put('accounts', profileB);
  });
  await assert.rejects(
    writer.accountBinding.bind({ profileId: profileB.profileId, provider: 'steam', rawAccountId: 'steam-user-B', expectedRevision: staleRev }),
    err => err instanceof StorageInterfaceError && err.code === 'storage-conflict'
  );
  // Duplicate HMAC across two profiles rejected
  await assert.rejects(
    writer.accountBinding.bind({ profileId: profileB.profileId, provider: 'steam', rawAccountId: 'steam-user-A' }),
    err => err instanceof StorageInterfaceError && err.code === 'storage-conflict'
  );
  // Quota failure during bind leaves profileB unbound
  mem.failNextDbWrite(true);
  await assert.rejects(
    writer.accountBinding.bind({ profileId: profileB.profileId, provider: 'steam', rawAccountId: 'steam-user-B' }),
    err => err instanceof StorageInterfaceError && err.code === 'storage-quota'
  );
  assert.equal((await writer.logicalStorage.getAccount(profileB.profileId)).accountBinding, undefined);

  // Successful bind of profileB, then switching to profileB detected cleanly
  await writer.accountBinding.bind({ profileId: profileB.profileId, provider: 'steam', rawAccountId: 'steam-user-B' });
  const evalOther = await writer.accountBinding.evaluate({ provider: 'steam', rawAccountId: 'steam-user-B' });
  assert.equal(evalOther.decision, 'matched-other-profile');
  assert.equal(evalOther.profileId, profileB.profileId);
  assert.equal(evalOther.allowReplace, false);

  // Clearing binding uses single-key atomic accounts transaction (no cross-key remove)
  const cleared = await clearProfileBinding(writer.logicalStorage, { profileId: profileB.profileId });
  assert.equal(cleared.result.accountBinding.status, 'unbound');
  assert.equal(cleared.result.accountBinding.hmac, null);

  // HMAC is deterministic for same secret & distinct across different secrets/providers
  const h1 = await computeAccountHmac(secret.secretHex, 'steam', 'user-1');
  const h2 = await computeAccountHmac(secret.secretHex, 'gog', 'user-1');
  assert.notEqual(h1, h2);
  assert.equal(stripAccountBindingForBackup(bound.result.accountBinding).hmac, null);
});

test('Phase 2C: MATCH_ITEMS v1 preserves compatibility while reflecting Presumption of Ownership', () => {
  const koboProfile = newProviderProfile('kobo', 'Books');
  const humbleProfile = newProviderProfile('humble', 'Games');
  const db = createEmptyDatabase();
  db.providerProfiles[koboProfile.profileId] = koboProfile;
  db.providerProfiles[humbleProfile.profileId] = humbleProfile;

  const koboLib = normalizeProviderItem({
    provider: 'kobo', profileId: koboProfile.profileId, providerItemId: 'k-lib',
    title: 'Hyperion', mediaType: 'book', ownership: 'unknown',
    metadata: { ownershipBasis: 'library-presence-only', authors: ['Dan Simmons'] },
  }, '2026-12-20T00:00:00.000Z', { profileKeySpace: koboProfile.keySpace });
  const koboPlus = normalizeProviderItem({
    provider: 'kobo', profileId: koboProfile.profileId, providerItemId: 'k-plus',
    title: 'Subscription Catalog Novel', mediaType: 'book', ownership: 'unknown',
    metadata: { ownershipBasis: 'kobo-plus-availability', authors: ['Some Author'] },
  }, '2026-12-20T00:00:00.000Z', { profileKeySpace: koboProfile.keySpace });
  const revealedKey = normalizeProviderItem({
    provider: 'humble', profileId: humbleProfile.profileId, providerItemId: 'h-rev',
    title: 'Slay the Spire', mediaType: 'game', ownership: 'owned',
    metadata: { entitlement: 'third-party-key', keyStatus: 'revealed', expiresAt: '2024-01-01T00:00:00.000Z' },
  }, '2026-12-20T00:00:00.000Z', { profileKeySpace: humbleProfile.keySpace });
  const expiredUnclaimed = normalizeProviderItem({
    provider: 'humble', profileId: humbleProfile.profileId, providerItemId: 'h-exp',
    title: 'Expired Key Game', mediaType: 'game', ownership: 'owned',
    metadata: { entitlement: 'third-party-key', keyStatus: 'unrevealed', expiresAt: '2024-01-01T00:00:00.000Z' },
  }, '2026-12-20T00:00:00.000Z', { profileKeySpace: humbleProfile.keySpace });

  for (const item of [koboLib, koboPlus, revealedKey, expiredUnclaimed]) db.providerItems[item.id] = item;
  const validated = validateDatabase(db);

  const response = handleExternalApiRequest(validated, {
    type: 'MATCH_ITEMS',
    apiVersion: 1,
    items: [
      { title: 'Hyperion', mediaType: 'book', authors: ['Dan Simmons'] },
      { title: 'Subscription Catalog Novel', mediaType: 'book', authors: ['Some Author'] },
      { title: 'Slay the Spire', mediaType: 'game' },
      { title: 'Expired Key Game', mediaType: 'game' },
    ],
  });
  assert.equal(response.ok, true);
  assert.equal(response.apiVersion, 1);
  assert.equal(response.results[0].owned, true, 'Kobo personal library book must match as Owned via v1');
  assert.equal(response.results[1].owned, false, 'Kobo Plus availability alone must NOT match as Owned');
  assert.equal(response.results[2].owned, true, 'Revealed key past expiresAt must remain Owned via v1');
  assert.equal(response.results[3].owned, false, 'Expired unclaimed key must NOT match as Owned');
});

test('Phase 2C acceptance: keyStatus unavailable preserves purchased ownership; post-migration transitions reconcile entitlement; purchase survives rental/subscription', () => {
  const now = Date.parse('2026-12-20T00:00:00.000Z');
  // 1. keyStatus: 'unavailable' (temporary key shortage / regional hold) MUST stay Owned
  const unavailableKey = normalizeProviderItem({
    provider: 'humble', providerItemId: 'h-unavail', title: 'Temporarily Exhausted Key Game',
    mediaType: 'game', ownership: 'owned',
    metadata: { entitlement: 'third-party-key', keyStatus: 'unavailable' },
  });
  assert.equal(unavailableKey.ownership, 'owned');
  assert.equal(unavailableKey.entitlement.status, 'unredeemed');
  assert.equal(unavailableKey.entitlement.basis, 'key-temporarily-unavailable');
  assert.equal(effectiveOwnershipRecord(unavailableKey, {}, now).ownership, 'owned');
  assert.equal(effectiveEntitlementSummary(unavailableKey, {}, now).badgeOwned, true);
  const v1Resp = handleExternalApiRequest(
    validateDatabase({ ...createEmptyDatabase(), providerItems: { [unavailableKey.id]: unavailableKey } }),
    { type: 'MATCH_ITEMS', apiVersion: 1, items: [{ title: 'Temporarily Exhausted Key Game', mediaType: 'game' }] }
  );
  assert.equal(v1Resp.results[0].owned, true);

  // 2. Post-migration entitlement transitions reconcile persisted entitlement
  const initial = normalizeProviderItem({
    provider: 'humble', providerItemId: 'h-trans', title: 'Transition Game',
    mediaType: 'game', ownership: 'owned',
    metadata: { entitlement: 'third-party-key', keyStatus: 'unrevealed' },
  });
  assert.equal(initial.entitlement.status, 'unredeemed');
  const revealed = normalizeProviderItem({ ...initial, metadata: { ...initial.metadata, keyStatus: 'revealed' } });
  assert.equal(revealed.entitlement.status, 'redeemed-unknown-activation');
  const returned = normalizeProviderItem({ ...revealed, ownership: 'returned' });
  assert.equal(returned.ownership, 'returned');
  assert.equal(returned.entitlement.status, 'returned');
  assert.equal(isBadgeOwned(returned.entitlement), false);
  const subbed = normalizeProviderItem({ ...initial, ownership: 'subscription', metadata: {} });
  assert.equal(subbed.entitlement.access, 'subscription');
  assert.equal(isBadgeOwned(subbed.entitlement), false);

  // 3. Independent purchase survives conflicting rental AND subscription observations
  const purchaseEnt = { version: ENTITLEMENT_VERSION, access: 'permanent', status: 'active', method: 'purchase', confidence: 'high', basis: 'purchase-attribute', subscriptionService: 'none', expiresAt: null, observedAt: null };
  const rentalEnt = { version: ENTITLEMENT_VERSION, access: 'rental', status: 'active', method: 'unknown', confidence: 'high', basis: 'rental', subscriptionService: 'none', expiresAt: null, observedAt: null };
  const multiRental = normalizeProviderItem({
    provider: 'fandango-at-home', providerItemId: 'f-1', title: 'Dune Part Two',
    mediaType: 'movie', ownership: 'rental', entitlements: [rentalEnt, purchaseEnt],
  });
  assert.equal(multiRental.ownership, 'owned');
  assert.equal(isBadgeOwned(multiRental.entitlement), true);
});

test('Phase 2C acceptance: production replaceProviderItems & mergeProviderItems enforce account binding and strip secrets from views/backups/APIs', async () => {
  const mem = createMemoryStorage();
  const writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  const gogSnap = items => completeProviderSnapshot('gog', items, [completedScope('games', items.length, items.length, 'reported-count')]);

  // 1. Ordinary single-account initial scan binds automatically via replaceProviderItems
  const itemA = { providerItemId: 'g-1', title: 'Witcher 3', mediaType: 'game', ownership: 'owned' };
  let db = await writer.replaceProviderItems('gog', [itemA], { profileLabel: 'Main', accountIdentity: 'gog-acct-A' }, gogSnap([itemA]));
  const profileId = db.providers.gog.activeProfileId;
  const boundHmac = db.providerProfiles[profileId].accountBinding.hmac;
  const boundSecretId = db.providerProfiles[profileId].accountBinding.secretId;
  assert.equal(db.providerProfiles[profileId].accountBinding.status, 'verified');
  assert.ok(boundHmac && boundSecretId);
  assert.equal(JSON.stringify(mem.data).includes('gog-acct-A'), false, 'raw accountIdentity must never be stored');

  // 2. Matching account identity succeeds silently on routine merge and replace
  const itemA2 = { providerItemId: 'g-2', title: 'Cyberpunk 2077', mediaType: 'game', ownership: 'owned' };
  db = await writer.mergeProviderItems('gog', [itemA2], { profileLabel: 'Main', accountIdentity: 'gog-acct-A' });
  assert.equal(Object.keys(db.providerItems).length, 2);

  // 3. Accidental account switch (even with 500 overlapping items) returns user-resolvable mismatch on both replace & merge
  const itemB = { providerItemId: 'g-99', title: 'Other Account Game', mediaType: 'game', ownership: 'owned' };
  await assert.rejects(
    writer.replaceProviderItems('gog', [itemB], { profileLabel: 'Main', accountIdentity: 'gog-acct-B', purchaseOverlapCount: 500 }, gogSnap([itemB])),
    err => err.code === 'account-mismatch' && err.userResolvable === true && err.resolutionOptions.includes('confirm-replace')
  );
  await assert.rejects(
    writer.mergeProviderItems('gog', [itemB], { profileLabel: 'Main', accountIdentity: 'gog-acct-B', purchaseOverlapCount: 500 }),
    err => err.code === 'account-mismatch' && err.userResolvable === true
  );
  assert.equal(Object.keys((await writer.getDatabase()).providerItems).length, 2, 'Unconfirmed account switch must leave original records intact');

  // 4. Privacy audit: getCommittedLibraryView, createBackup, MATCH_ITEMS v1, GET_REMINDERS v1 expose ZERO secrets/HMACs
  const view = await writer.getCommittedLibraryView();
  const viewJson = JSON.stringify(view);
  assert.equal(viewJson.includes(boundHmac), false, 'Committed library view must never expose HMAC');
  assert.equal(viewJson.includes(boundSecretId), false, 'Committed library view must never expose secretId');
  assert.equal(viewJson.includes(mem.data[INSTALL_SECRET_META_KEY].secretHex), false, 'Committed library view must never expose installSecret');
  assert.equal(view.database.providerProfiles[profileId].accountBinding.status, 'verified');

  const backup = createBackup(await writer.getDatabase());
  const backupJson = JSON.stringify(backup);
  assert.equal(backupJson.includes(boundHmac), false);
  assert.equal(backupJson.includes(boundSecretId), false);
  assert.equal(backupJson.includes(mem.data[INSTALL_SECRET_META_KEY].secretHex), false);

  const matchRes = handleExternalApiRequest(await writer.getDatabase(), { type: 'MATCH_ITEMS', apiVersion: 1, items: [{ title: 'Witcher 3', mediaType: 'game' }] });
  const remRes = handleExternalApiRequest(await writer.getDatabase(), { type: 'GET_REMINDERS', apiVersion: 1 });
  assert.equal(JSON.stringify(matchRes).includes(boundHmac), false);
  assert.equal(JSON.stringify(remRes).includes(boundHmac), false);

  // 5. Restored backup on fresh install: ownership immediately visible, BOTH Quick and Full Updates succeed without friction, overlap alone never auto-rebinds
  const freshMem = createMemoryStorage({ [DATABASE_STORAGE_KEY]: parseBackup(backup) });
  const freshWriter = createStorageWriter(freshMem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  assert.equal(Object.keys((await freshWriter.getCommittedLibraryView()).database.providerItems).length, 2);
  const fullAfterRestore = await freshWriter.replaceProviderItems('gog', [itemA, itemA2], { profileLabel: 'Main', accountIdentity: 'gog-acct-A', purchaseOverlapCount: 200 }, gogSnap([itemA, itemA2]));
  assert.equal(Object.keys(fullAfterRestore.providerItems).length, 2);
  assert.equal(fullAfterRestore.providerProfiles[profileId].accountBinding.status, 'needs-reverify', 'Overlap alone must never auto-rebind');
  const merged = await freshWriter.mergeProviderItems('gog', [itemA], { profileLabel: 'Main', accountIdentity: 'gog-acct-A' });
  assert.equal(Object.keys(merged.providerItems).length, 2);
  // Reliable identity proof enables silent rebind
  const rebound = await freshWriter.replaceProviderItems('gog', [itemA, itemA2], { profileLabel: 'Main', accountIdentity: 'gog-acct-A', reliableIdentityProof: true }, gogSnap([itemA, itemA2]));
  assert.equal(rebound.providerProfiles[profileId].accountBinding.status, 'verified');

  // 6. Secret loss / regeneration still allows single-account Full & Quick Updates immediately (and silent rebind on reliable proof)
  delete freshMem.data[INSTALL_SECRET_META_KEY];
  const fullAfterSecretLoss = await freshWriter.replaceProviderItems('gog', [itemA, itemA2], { profileLabel: 'Main', accountIdentity: 'gog-acct-A' }, gogSnap([itemA, itemA2]));
  assert.equal(Object.keys(fullAfterSecretLoss.providerItems).length, 2);
  const reboundAfterLoss = await freshWriter.replaceProviderItems('gog', [itemA, itemA2], { profileLabel: 'Main', accountIdentity: 'gog-acct-A', reliableIdentityProof: true }, gogSnap([itemA, itemA2]));
  assert.equal(reboundAfterLoss.providerProfiles[profileId].accountBinding.secretId, freshMem.data[INSTALL_SECRET_META_KEY].secretId);
});

test('Phase 2C account continuity policy: zero-friction single-account sync, intentional replace, multi-account isolation, and scan-safety separation', async () => {
  const mem = createMemoryStorage();
  const writer = createStorageWriter(mem.area, Promise.resolve(), { cacheQuerySnapshots: true });
  const gogSnap = items => completeProviderSnapshot('gog', items, [completedScope('games', items.length, items.length, 'reported-count')]);
  const item1 = { providerItemId: 'g-1', title: 'Baldur Gate 3', mediaType: 'game', ownership: 'owned' };
  const item2 = { providerItemId: 'g-2', title: 'Disco Elysium', mediaType: 'game', ownership: 'owned' };
  const item3 = { providerItemId: 'g-3', title: 'Hollow Knight', mediaType: 'game', ownership: 'owned' };

  // 1. Normal Quick and Full Updates without any account identity evidence
  let db = await writer.mergeProviderItems('gog', [item1], { profileLabel: 'Main' });
  db = await writer.replaceProviderItems('gog', [item1, item2], { profileLabel: 'Main' }, gogSnap([item1, item2]));
  const mainProfileId = db.providers.gog.activeProfileId;
  assert.equal(Object.keys(db.providerItems).length, 2);

  // Add a manual ownership correction to verify user state preservation across continuity syncs
  const record1 = Object.values(db.providerItems).find(i => i.providerItemId === 'g-1');
  await writer.saveOwnershipCorrections([{ recordRef: record1.recordRef, provider: 'gog', profileId: mainProfileId, expectedReviewRef: null }], { ownership: 'owned', note: 'Verified purchase' });

  // 2. Bind profile, then provider stops returning account identity -> Quick & Full Updates STILL succeed; binding & user state preserved
  db = await writer.replaceProviderItems('gog', [item1, item2], { profileLabel: 'Main', accountIdentity: 'acct-1' }, gogSnap([item1, item2]));
  const originalHmac = db.providerProfiles[mainProfileId].accountBinding.hmac;
  assert.equal(db.providerProfiles[mainProfileId].accountBinding.status, 'verified');

  db = await writer.mergeProviderItems('gog', [item3], { profileLabel: 'Main' });
  assert.equal(Object.keys(db.providerItems).length, 3);
  db = await writer.replaceProviderItems('gog', [item1, item2, item3], { profileLabel: 'Main' }, gogSnap([item1, item2, item3]));
  assert.equal(Object.keys(db.providerItems).length, 3);
  assert.equal(db.providerProfiles[mainProfileId].accountBinding.hmac, originalHmac, 'Missing identity must preserve existing binding');
  assert.equal(Object.keys(db.ownershipReviews).length, 1, 'Existing user corrections must survive continuity sync');

  // 3. Scan safety remains strictly separate from account identity:
  //    verified accountIdentity NEVER bypasses incomplete-snapshot rejection
  const incompleteSnap = { provider: 'gog', version: 1, complete: false, scopes: [completedScope('games', 1, 3, 'reported-count')] };
  await assert.rejects(
    writer.replaceProviderItems('gog', [item1], { profileLabel: 'Main', accountIdentity: 'acct-1' }, incompleteSnap),
    /incomplete|snapshot|complete/iu
  );
  assert.equal(Object.keys((await writer.getDatabase()).providerItems).length, 3, 'Failed incomplete scan must preserve all 3 records');

  // 4. Positively identified different account -> user-resolvable warning; intentional confirmAccountReplace succeeds and rebinds
  const otherItem = { providerItemId: 'g-other', title: 'Replacement Account Game', mediaType: 'game', ownership: 'owned' };
  await assert.rejects(
    writer.replaceProviderItems('gog', [otherItem], { profileLabel: 'Main', accountIdentity: 'acct-2' }, gogSnap([otherItem])),
    err => err.code === 'account-mismatch' && err.userResolvable === true
  );
  db = await writer.replaceProviderItems('gog', [otherItem], { profileLabel: 'Main', accountIdentity: 'acct-2', confirmAccountReplace: true }, gogSnap([otherItem]));
  assert.equal(db.providerProfiles[mainProfileId].accountBinding.status, 'verified');
  assert.notEqual(db.providerProfiles[mainProfileId].accountBinding.hmac, originalHmac, 'Intentional account replace must rebind to new account');
  assert.equal(JSON.stringify(db).includes('confirmAccountReplace'), false, 'Transient confirmation flag must not persist');

  // 5. Advanced multi-account: create a second bound profile, verify isolation & user-resolvable selection
  const altItem = { providerItemId: 'g-alt', title: 'Alt Account Game', mediaType: 'game', ownership: 'owned' };
  const altProfile = newProviderProfile('gog', 'Alt');
  await writer.logicalStorage.runTransaction({ stores: ['accounts'] }, async tx => {
    await tx.put('accounts', altProfile);
  });
  // Unconfirmed multi-account sync without identity is blocked as ambiguous (user-resolvable)
  await assert.rejects(
    writer.mergeProviderItems('gog', [altItem], { profileId: altProfile.profileId }),
    err => err.code === 'ambiguous-multi-account' && err.userResolvable === true && err.resolutionOptions.includes('select-profile')
  );
  // Explicit user profile selection resolves ambiguity and binds Alt to acct-3
  db = await writer.replaceProviderItems(
    'gog',
    [altItem],
    { profileId: altProfile.profileId, accountIdentity: 'acct-3', confirmedProfileSelection: true },
    gogSnap([altItem])
  );
  assert.equal(db.providerProfiles[altProfile.profileId].accountBinding.status, 'verified');

  // Trying to sync acct-3 into Main (even with confirmAccountReplace) MUST NOT silently overwrite or duplicate another known profile
  await assert.rejects(
    writer.replaceProviderItems('gog', [altItem], { profileId: mainProfileId, accountIdentity: 'acct-3', confirmAccountReplace: true }, gogSnap([altItem])),
    err => err.code === 'matched-other-profile' && err.userResolvable === true && err.matchedProfileId === altProfile.profileId
  );
  // Main profile retains its own items untouched. Items saved before the intentional
  // replacement stay active until two complete scans miss them (Phase 2F, F-P2-03).
  const mainItems = Object.values((await writer.getDatabase()).providerItems).filter(i => i.profileId === mainProfileId);
  assert.deepEqual(mainItems.map(i => i.providerItemId).sort(), ['g-1', 'g-2', 'g-3', 'g-other']);
  assert.equal(Object.values((await writer.getDatabase()).providerItems).some(i => i.profileId === mainProfileId && i.providerItemId === 'g-alt'), false);
});
