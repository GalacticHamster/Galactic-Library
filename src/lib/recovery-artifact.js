// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Allowlisted projection of stored data into a recovery artifact.
 *
 * The data may be damaged, so nothing about it is assumed: a property is copied
 * only when this file names it, at a place where it belongs, with a value of the
 * expected type. An unrecognized property is left out together with its name,
 * because a name can carry a sensitive value as easily as its content can. Only
 * the number of omitted properties is reported.
 *
 * Maps are different: their keys are data (record IDs, references). Each map
 * states what its keys look like. In the user's own library an entry under any
 * other key is kept under a neutral one (`unrecognized-key-1`), so the record is
 * not lost (a bare value is not a record); in supporting data it is left out.
 *
 * Exact known secrets are also redacted from every copied text and key
 * (recovery-projection.js), as a second layer.
 */
import { PROVIDERS, MEDIA_TYPES, DATABASE_STORAGE_KEY, EXTERNAL_CLIENT_IDS_STORAGE_KEY, GOOGLE_BOOKS_ENRICHMENT_JOB_STORAGE_KEY, SHOW_ENRICHMENT_ACTIONS_STORAGE_KEY } from './constants.js';
import { METADATA_FIELDS, ENRICHMENT_FIELDS } from './metadata-validation.js';
import { REMINDER_KINDS } from './reminders.js';
import { isExtensionId } from './extension-id.js';
import { SECRET_STORAGE_KEYS } from './recovery-projection.js';

const REMOVED_SECRET = Object.freeze({ removed: 'secret' });
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const words = text => text.split(/\s+/u).filter(Boolean);
const UUID = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}', uuid = new RegExp(`^${UUID}$`, 'iu');

// ---- Values: each returns the value to copy, or undefined to omit it. --------
const leaf = test => (value, context) => value === null || test(value, context) ? value : undefined;
const bool = leaf(value => typeof value === 'boolean');
const number = leaf(value => typeof value === 'number' && Number.isFinite(value));
const hash = leaf(value => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value));
const date = leaf(value => value === '' || typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T[\d:.]{5,18}(?:Z|[+-]\d{2}:\d{2}))?$/u.test(value));
const ref = leaf(value => typeof value === 'string' && uuid.test(value));
// A local profile reference: normally a UUID. A damaged one is kept only when it
// is too short to hold anything but a label, so associations stay visible.
const isLocalRef = value => typeof value === 'string' && (uuid.test(value) || /^[a-z0-9_-]{1,8}$/iu.test(value));
const localRef = leaf(isLocalRef);
const oneOf = (...choices) => leaf(value => choices.includes(value));
const text = (max = 500) => (value, { clean }) => value === null ? null : typeof value === 'string' && value.length <= max ? clean(value) : undefined;

// ---- Structures --------------------------------------------------------------
function object(fields) {
  return (value, context) => {
    if (value === null) return null;
    if (!isObject(value)) return undefined;
    const out = {};
    for (const key of Object.keys(value)) {
      const child = Object.hasOwn(fields, key) ? fields[key](value[key], context) : undefined;
      if (child === undefined) context.omitted++; else out[key] = child;
    }
    return out;
  };
}
const list = project => (value, context) => Array.isArray(value) ? value.map(entry => project(entry, context)).filter(entry => { if (entry === undefined) context.omitted++; return entry !== undefined; }) : value === null ? null : undefined;
function map(isKey, project, { keep = false } = {}) {
  return (value, context) => {
    if (value === null) return null;
    if (!isObject(value)) return undefined;
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      const known = key.length <= 100000 && isKey(key, entry) && !context.clean.leaks(key), child = known || keep && isObject(entry) ? project(entry, context, key) : undefined;
      if (child === undefined || !known && !Object.keys(child).length) { context.omitted++; continue; }
      if (known) out[key] = child; else { context.renamed++; out[`unrecognized-key-${context.renamed}`] = child; }
    }
    return out;
  };
}
/** Library content: recognized names at any depth, any plain value. */
function content(names, maps = {}) {
  const known = new Set(words(names));
  const project = (value, context, depth = 0) => {
    if (typeof value === 'string') return context.clean(value);
    if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
    if (depth > 24 || typeof value !== 'object') return undefined;
    if (Array.isArray(value)) return value.map(entry => project(entry, context, depth + 1) ?? null);
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      const child = Object.hasOwn(maps, key) ? maps[key](entry, context) : known.has(key) ? project(entry, context, depth + 1) : undefined;
      if (child === undefined) context.omitted++; else out[key] = child;
    }
    return out;
  };
  return (value, context) => project(value, context);
}

// ---- Keys --------------------------------------------------------------------
const isUuid = key => uuid.test(key), isProvider = key => PROVIDERS.includes(key);
const itemKey = new RegExp(`^(?:${PROVIDERS.join('|')})(?:@${UUID})?:[^\\u0000]{1,560}$`, 'iu');
const isItemKey = key => itemKey.test(key);
// A record key is derived from its own fields, so a key that disagrees is not one.
const isRecordKey = (key, item) => isItemKey(key) && isObject(item) && (item.id === undefined || item.id === key) && (item.providerItemId === undefined || key.endsWith(`:${item.providerItemId}`));
const canonicalKey = new RegExp(`^(?:edition|work|${MEDIA_TYPES.join('|')}):[^\\u0000]{1,590}$`, 'u');
const isCanonicalKey = (key, entry) => canonicalKey.test(key) && (entry?.id === undefined || entry.id === key);
const isRelationshipKey = key => key.split('\u0000').every(isItemKey);
const isReminderKey = key => { const [id, kind, ...extra] = key.split(':'); return uuid.test(id) && REMINDER_KINDS.includes(kind) && !extra.length; };
const isFeedKey = key => { const [client, profile, ...extra] = key.split(':'); return isExtensionId(client) && (profile === undefined || uuid.test(profile)) && !extra.length; };
const isSeriesScope = key => { try { const scope = JSON.parse(key); return Array.isArray(scope) && scope.length > 0 && scope.every(part => typeof part === 'string') && (scope.length === 4 && ['issue', 'annual', 'special'].includes(scope[2]) || scope.every(part => part !== key && isSeriesScope(part))); } catch { return false; } };

// ---- The library -------------------------------------------------------------
const own = { keep: true };
const ENTITLEMENT = 'entitlement entitlements version access status method confidence basis subscriptionService expiresAt observedAt';
const CONTENTS = 'series run unitType number language completeness statement sourceUrl source';
const EVIDENCE = `manifest title blocks selector text candidates block start end raw parserInput binding contextStart contextEnd manifestRange structural position truncated whole quality qualityReason
  rank outcome entries unresolved selected secondary interpretationVersion descriptionMayBeIncomplete productDetailsEvidence version asin sourceUrl capturedAt observations field label value status url categoryPaths nodes nodeId ${CONTENTS}`;
const ENRICHMENT = `${Object.values(ENRICHMENT_FIELDS).flat().join(' ')} selectionRef name role ${EVIDENCE}`;
const ITEM = `id profileId recordRef provider providerItemId title normalizedTitle baseTitle edition mediaType ownership platform metadata acquiredAt updatedAt ${ENTITLEMENT} ${METADATA_FIELDS.join(' ')}
  ${Object.keys(ENRICHMENT_FIELDS).join(' ')} ${ENRICHMENT} occurrenceRef orderRef purchasedAt keyStatus keyCheckedAt keyReview action until date method name role`;
const item = content(ITEM);
const missingCandidates = map(isUuid, content('since attemptRef')), dates = map(isUuid, date);
const HEALTH = `syncHealth attemptRef status mode attemptedProfileLabel startedAt finishedAt failureCode retryable failedRequestCount failedPages retries coverageLimit differences added missing ownershipChanged observed
  updated unchanged gamesAdded gamesUpdated addOnsAdded addOnsUpdated`;
const STATE = `activeProfileId connected itemCount addOnCount audiobookCount softwareCount bookCount movieCount tvCount linkedAddOnCount recordCount lastSync lastError source syncMode quickSyncAt fullSyncAt accountLabel profileLabel ${HEALTH}
  syncState listingIncomplete pendingWindows pendingKoboScopes acquisitionCheckedAt applications version complete appIds issues appId kind reportedType title access basis previouslyObservedAppIds
  audibleHistory scope giftsComplete giftYears giftPagesRead failures view year reason limited pagesRead rows unboundRows conflictingGroups multipleIdentities uncertainRefunds ordersComplete refundsComplete refundPurchaseYearsChecked
  years checkedAt fullCheckedAt knownPurchaseIds failedPurchaseIds failedOrderFingerprints knownOrderFingerprints componentScopes order unresolved bundles bundle admitted
  snapshotValidation provider validatedAt scopes id readCount expectedCount end limitReached duplicateCount`;
const state = content(STATE, { missingCandidates });
// Bindings keep their status and strength; the keyed account value never leaves.
const accountBinding = (value, context) => isObject(value) ? { ...object({ version: number, status: text(40), strength: text(40), boundAt: date })(Object.fromEntries(Object.entries(value).filter(([key]) => !['hmac', 'secretId'].includes(key))), context), hmac: null, secretId: null } : undefined;
const profile = content('profileId provider nickname keySpace lastSelectedAt provenance assumeUnconfirmedOwned', { state, legacyArchive: dates, accountBinding });
const contentReview = content(`${CONTENTS} status entries verifiedAt sourceBaseline version kind text referenceOnly referenceDecisions key fragment reason decidedAt coverageResolutions entry referenceKey coverageResolutionBaseline`);
const decision = content('decision itemIds updatedAt'), separation = content('itemId otherItemIds updatedAt');
const proposal = content('profileId evidence provider mediaType title asin isbn providerItemId acquiredAt sourceLabel recordRefs profileLabel importedAt');
const FEED_ENTRY = { itemRef: ref, title: text(), mediaType: text(40), keyStatus: text(40), expiresAt: date, checkedAt: date, purchaseEvidence: text(40), activationStatus: text(40) };
const feed = object({ profileId: localRef, profileLabel: text(), coverage: text(40), revisionRef: ref, sentAt: date, receivedAt: date, entries: list(object({ ...FEED_ENTRY, localRef: ref })) });
const profileDependent = { contentReviews: map(isItemKey, contentReview, own), manualMatchDecisions: map(isRelationshipKey, decision, own), editionSeparations: map(key => isUuid(key) || isItemKey(key), separation, own), ownershipProposals: map(key => isUuid(key) || /^[a-f0-9]{64}$/u.test(key), proposal, own), companionFeeds: map(isFeedKey, feed, own) };
export const CATALOG_SECTIONS = Object.freeze({
  schemaVersion: number,
  providers: map(isProvider, state), providerProfiles: map(isLocalRef, profile, own), legacyProfileNamespaces: map(isProvider, localRef),
  ownershipPolicy: object({ allOwned: bool, providers: map(isProvider, bool) }),
  providerItems: map(isRecordKey, item, own),
  providerHistory: map(isUuid, content(`profileLabel missingSince reason duplicateOf`, { item }), own),
  canonicalItems: map(isCanonicalKey, content('id mediaType title normalizedTitle baseTitle edition providerItemIds providerCount', { displayTitlePreferences: map(isUuid, content('title updatedAt'), own) }), own),
  ...profileDependent, unresolvedProfileState: object(profileDependent),
  enrichmentHistory: map(isUuid, content(`recordRef kind previous changedAt ${ENRICHMENT}`), own),
  enrichmentReviews: map(isUuid, content(`recordRefs reason ${ENRICHMENT}`), own),
  titleAliases: map(isUuid, content('titles note updatedAt'), own),
  ownershipReviews: map(isUuid, content('reviewRef ownership source note evidenceDate confirmedAt sourceUrl expiresAt'), own),
  reminderReviews: map(isReminderKey, content('action basis until updatedAt'), own),
  readingStates: map(isUuid, content('revisionRef status progress downloaded access accessCheckedAt updatedAt'), own),
  readingOrders: map(isUuid, content('title revisionRef recordRefs updatedAt'), own),
  kindleContentsObservations: map(isUuid, content(`providerItemId baseline latestAttempt undoRef titleContext seriesContext evidence ${ENRICHMENT}`), own),
});
const catalog = object(CATALOG_SECTIONS);

// ---- Supporting data ---------------------------------------------------------
const mode = oneOf('full', 'incremental');
// Scan and upload tokens, tab numbers and account fingerprints are omitted.
const lease = object({ attemptRef: ref, profileId: localRef, activeAtStartId: localRef, profileLabel: text(100), mode, startedAt: date, confirmAccountReplace: bool, readOnlyStart: bool, fullStartDigest: hash });
const leases = map(isProvider, lease);
const checkPatch = object({ lastSync: date, quickSyncAt: date, lastError: text(600), source: text(), syncMode: mode, syncHealth: content(HEALTH) });
const checks = object({ format: number, baseDigest: hash, checks: map(isProvider, object({ profileId: localRef, patch: checkPatch, baseline: checkPatch })) });
const completion = object({ provider: oneOf(...PROVIDERS), profileId: localRef, attemptRef: ref, mode });
const observed = { observedAt: date, updatedAt: date };
const packet = object({
  format: number, baseDigest: hash, generation: ref, revision: number, validationVersion: text(100), entries: list(object({
    provider: oneOf(...PROVIDERS), profileId: localRef, attemptRef: ref, mode, scope: text(), supersededStatusAttempts: list(ref), state,
    observations: object({ kind: oneOf('all', 'records'), observedAt: date, updatedAt: leaf(value => ['advance', 'preserve'].includes(value) || date(value) !== undefined), items: list(object({ recordRef: ref, ...observed, origins: list(object({ occurrenceRef: hash, observedAt: date })) })) }),
  })),
});
const head = object({ format: number, registered: bool, baseDigest: hash, generation: ref, revision: number, status: text(40) });
const CLIENT = leaf(value => isExtensionId(value));
const KINDLE = { version: number, extractorVersion: number, parserVersion: number, filterVersion: number, manifestVersion: number, runRef: ref, status: text(40), blockedBy: text(40), profileId: localRef, profileLabel: text(100), cursor: number,
  counts: object({ found: number, empty: number, unavailable: number, failures: number, skipped: number }), startedAt: date, updatedAt: date, queue: list(object({ id: leaf(value => isItemKey(value)), recordRef: ref, detailUrl: text(2048), title: text() })) };
const filters = object(Object.fromEntries(words('search provider mediaType genre ownership dlc account reading series information acquisitions sort anchor status').map(key => [key, text()]).concat([['page', number]])));
const series = project => map(isSeriesScope, project, own);
const preferences = object({
  workspace: text(40), appearance: text(40), pageSize: number, libraryLayout: text(40), browse: filters, library: filters, contents: filters, books: filters,
  comicCoverageStarts: series(number), comicCoverageTransitions: series(list(list(number))), comicCoverageNames: series(text(300)), comicCoverageMerges: series(object({ members: list(text(2000)), title: text(), continuity: bool })),
});
const count = number, enrichmentJob = object({
  queue: list(text(600)), jobId: ref, runId: ref, leaseUntil: number, cursor: count, processed: count, matched: count, genreHints: count, noMatch: count, zeroResults: count, titleVariant: count, authorVariant: count, skipped: count, errors: count,
  lastError: text(600), lastErrorAt: date, startedAt: date, updatedAt: date, samples: list(content('title reason candidateTitle')), targets: map(key => isCanonicalKey(key) || isItemKey(key) || isUuid(key), list(ref)),
});
/** The metadata a save may journal, and how each value is projected. */
export const JOURNALED_VALUES = Object.freeze({
  galacticLibraryProviderProfileHints: map(isProvider, object({ profileId: localRef, nickname: text(100), count })),
  galacticLibraryProviderScans: leases, galacticLibraryProviderChecks: checks,
  galacticPurchaseSync: map(key => ['humble', 'fanatical'].includes(key), object({ confirmed: bool, remoteConfirmed: bool, previouslyConfirmed: bool, recovery: bool, pending: bool, localId: localRef, status: text(40), epoch: number, skipped: number })),
  galacticLibraryReminderNotifications: object({ enabled: bool, lastNotifiedDay: leaf(value => value === '' || /^\d{4}-\d{2}-\d{2}$/u.test(value)) }),
  galacticLibraryCompanionFeedUploads: map(isFeedKey, object({ profileId: localRef, profileLabel: text(100), count, coverage: text(40), sentAt: date, expiresAt: leaf(value => typeof value === 'number' || date(value) !== undefined), entries: list(object(FEED_ENTRY)) })),
  galacticLibraryUiPreferences: preferences,
  galacticLibraryKindleContentsRefresh: object(KINDLE), galacticLibraryKindleContentsRefreshArchives: map(isLocalRef, object(KINDLE)),
  [GOOGLE_BOOKS_ENRICHMENT_JOB_STORAGE_KEY]: enrichmentJob,
  [SHOW_ENRICHMENT_ACTIONS_STORAGE_KEY]: bool, galacticLibraryProviderDiagnostics: bool, [EXTERNAL_CLIENT_IDS_STORAGE_KEY]: list(CLIENT),
  // Secrets: record only that a value existed.
  ...Object.fromEntries([...SECRET_STORAGE_KEYS].map(key => [key, () => REMOVED_SECRET])),
});
const journaled = Object.fromEntries(Object.entries(JOURNALED_VALUES).map(([key, project]) => [key, object({ present: bool, value: project })]));
const envelope = { format: number, kind: oneOf('active', 'saving'), epoch: ref, baseDigest: hash, packet, completions: list(completion) };
// One specification for the active envelope, the journal of an interrupted save
// and the earlier bare packet, so a damaged `kind` cannot select a looser one.
const observations = object({
  ...envelope, before: object(envelope), afterDigest: hash, afterEpoch: ref, reset: bool, completion,
  updates: object(JOURNALED_VALUES), previous: object(journaled), removals: list(leaf(value => Object.hasOwn(JOURNALED_VALUES, value) || value === DATABASE_STORAGE_KEY)),
  generation: ref, revision: number, validationVersion: text(100), entries: (value, context) => packet({ entries: value }, context)?.entries,
});
const quarantine = object({
  format: number, transactionId: ref, phase: oneOf('staged', 'pending', 'complete'), createdAt: date, completedAt: date, sourceDigest: hash, previousDatabaseDigest: hash, targetDigest: hash,
  observations, observationHead: head, providerChecks: checks, providerScans: leases,
});
const commit = object({ transactionId: ref, committedAt: date });

const PARTS = { catalog, observations, observationHead: head, providerChecks: checks, providerScans: leases, quarantine, commit };
/** `project(part, value)` copies one stored structure; `summary()` counts what was left out. */
export function createRecoveryProjection(clean) {
  const context = { clean, omitted: 0, renamed: 0 };
  return {
    project(part, value) { const out = PARTS[part](value ?? null, context); if (out === undefined) { context.omitted++; return null; } return out; },
    summary: () => ({ omittedFields: context.omitted, renamedKeys: context.renamed }),
  };
}
