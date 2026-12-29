// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Projection of a validated library into database format 13, read by Galactic
// Library 1.0.0 to 1.2.0. The result is exactly what those versions would store
// themselves: a field they do not know would be dropped on their first read, and
// an access state they do not accept would be rewritten. Nothing is invented: no
// account fingerprint is created and evidence the provider reported is kept.
import { effectiveOwnershipRecord } from './ownership.js';
import { createBackup } from './storage.js';

export const LEGACY_SCHEMA_VERSION = 13;
export const LEGACY_VERSIONS = '1.2.0 and earlier';
const CONSOLES = ['nintendo', 'playstation', 'xbox'];
const NAMES = { nintendo: 'Nintendo', playstation: 'PlayStation', xbox: 'Xbox' };
const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function refuseUnsupportedLegacyProviders(database) {
  const newProviders = ['libro-fm', 'storybundle', 'neon-ichiban', 'izneo'];
  const observed = new Set([
    ...Object.keys(database.providers ?? {}),
    ...Object.values(database.providerProfiles ?? {}).map(profile => profile.provider),
    ...Object.values(database.providerItems ?? {}).map(item => item.provider),
    ...Object.values(database.providerHistory ?? {}).map(entry => entry.item.provider)
  ]);
  if (newProviders.some(provider => observed.has(provider))) {
    const error = Error('Older versions cannot open this library because it includes a newer provider. Use Export backup to keep the complete library in this version.');
    error.code = 'unsupported-provider';
    throw error;
  }
}

/** The access state format 13 stores for this record's provider evidence. */
function legacyOwnership(item) {
  const { provider, metadata = {}, ownership } = item;
  if (provider === 'kobo' && !['returned', 'revoked', 'expired'].includes(ownership)) {
    const basis = metadata.ownershipBasis;
    if (basis === 'kobo-plus-subscription') return 'subscription';
    if (['borrowed', 'rental'].includes(basis)) return basis;
    return ['purchase-attribute', 'purchase-label', 'free-claim'].includes(basis) && ownership === 'owned' ? 'owned' : 'unknown';
  }
  // Format 13 records a key that can no longer be claimed as unconfirmed access.
  if (provider === 'humble' && metadata.entitlement === 'third-party-key' && ['expired', 'unavailable'].includes(metadata.keyStatus) && !['returned', 'revoked'].includes(ownership)) return 'unknown';
  return ownership;
}

function legacyRecord(item, report) {
  const { entitlement: _entitlement, entitlements, ...record } = item;
  record.metadata = { ...record.metadata };
  if (entitlements?.length) report.multipleAccessRecords++;
  if (record.metadata.epicNamespace !== undefined || record.metadata.steamAppIdVerified !== undefined) report.productIdentifiers++;
  delete record.metadata.epicNamespace; delete record.metadata.steamAppIdVerified;
  record.ownership = legacyOwnership(record);
  return record;
}

// Versions up to 1.3.0 saved more reading orders and reminder reviews than they could open again.
const OLDER_LIMITS = [
  ['reading orders', 1000, database => Object.keys(database.readingOrders ?? {}).length],
  ['titles in all reading orders together', 100000, database => Object.values(database.readingOrders ?? {}).reduce((sum, order) => sum + order.recordRefs.length, 0)],
  ['dismissed or snoozed reminders', 100000, database => Object.keys(database.reminderReviews ?? {}).length],
];
/** An older version must never receive a library it could not open. Nothing is left out silently instead. */
function refuseTooLarge(database) {
  for (const [name, most, count] of OLDER_LIMITS) if (count(database) > most) throw Error(`Galactic Library 1.3.0 and earlier can open a library with at most ${most.toLocaleString('en-US')} ${name}. Yours has ${count(database).toLocaleString('en-US')}. Nothing was changed. Keep using this version, or remove some of them first. Export backup saves everything for this version.`);
}

/**
 * Returns `{ database, report }`. `database` must be a validated current library;
 * it is not modified. `report` lists what format 13 cannot represent.
 */
export function projectLegacyDatabase(database) {
  refuseUnsupportedLegacyProviders(database);
  refuseTooLarge(database);
  const report = { consoleAccounts: [], accountLinks: 0, pendingRemovals: 0, multipleAccessRecords: 0, productIdentifiers: 0, shownUnconfirmed: 0, manning: false };
  const providerItems = Object.fromEntries(Object.entries(database.providerItems).map(([id, item]) => [id, legacyRecord(item, report)]));
  // A game delivered through a key that cannot be claimed is stored by older
  // versions as unconfirmed for the matching direct-download record as well.
  const purchase = item => JSON.stringify([item.profileId, item.metadata.purchaseId, item.normalizedTitle]);
  const unclaimable = new Set(Object.values(providerItems).filter(item => item.provider === 'humble' && item.metadata.entitlement === 'third-party-key' && ['expired', 'unavailable'].includes(item.metadata.keyStatus) && item.metadata.purchaseId).map(purchase));
  for (const item of Object.values(providerItems)) if (item.provider === 'humble' && item.mediaType === 'game' && item.metadata.entitlement === 'direct-download' && unclaimable.has(purchase(item))) item.ownership = 'unknown';
  for (const [id, item] of Object.entries(providerItems)) {
    if (item.ownership === 'unknown' && !database.ownershipReviews?.[item.recordRef] && effectiveOwnershipRecord(database.providerItems[id]).ownership === 'owned') report.shownUnconfirmed++;
  }
  const withoutCandidates = state => { const { missingCandidates, ...rest } = state; return rest; };
  const providerProfiles = Object.fromEntries(Object.entries(database.providerProfiles).map(([id, profile]) => {
    const { accountBinding, ...rest } = profile;
    // A fingerprint an older version saved, and this one has not yet replaced, is original data and stays valid there.
    if (CONSOLES.includes(profile.provider) ? typeof profile.sourceAccountFingerprint !== 'string' : false) report.consoleAccounts.push(`${NAMES[profile.provider]}${profile.nickname ? ` (${profile.nickname})` : ''}`);
    else if (accountBinding) report.accountLinks++;
    if (profile.provider === 'manning') report.manning = true;
    if (!isObject(rest.state)) return [id, rest];
    report.pendingRemovals += Object.keys(rest.state.missingCandidates ?? {}).length;
    return [id, { ...rest, state: withoutCandidates(rest.state) }];
  }));
  return {
    database: {
      ...database, schemaVersion: LEGACY_SCHEMA_VERSION, providerItems, providerProfiles,
      providers: Object.fromEntries(Object.entries(database.providers).map(([provider, state]) => [provider, withoutCandidates(state)])),
      providerHistory: Object.fromEntries(Object.entries(database.providerHistory ?? {}).map(([ref, entry]) => [ref, { ...entry, item: legacyRecord(entry.item, report) }])),
    },
    report,
  };
}

const plural = (count, one, many) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
/** Plain-language list of what an older version will not have. Never empty. */
export function describeLegacyLimits(report) {
  const lines = ['Detailed access records are reduced to the single access state older versions use. The evidence each store reported is kept.'];
  if (report.shownUnconfirmed) lines.push(`${plural(report.shownUnconfirmed, 'title', 'titles')} shown as Owned here will show as unconfirmed there, because older versions are stricter about the same evidence.`);
  if (report.consoleAccounts.length) lines.push(`Private account links for ${report.consoleAccounts.join(', ')} are not included. The items stay, but older versions cannot rescan ${report.consoleAccounts.length === 1 ? 'that saved account' : 'those saved accounts'}; a new scan there needs a new saved account.`);
  if (report.accountLinks) lines.push(`${plural(report.accountLinks, 'other private account link is', 'other private account links are')} not included.`);
  if (report.pendingRemovals) lines.push(`${plural(report.pendingRemovals, 'title', 'titles')} waiting for a second scan to confirm removal will count as present.`);
  if (report.productIdentifiers) lines.push(`Extra product identifiers on ${plural(report.productIdentifiers, 'record', 'records')} are left out until the next scan.`);
  if (report.manning) lines.push('Versions before 1.0.7 cannot open a library that contains Manning.');
  return lines;
}

/** A backup Galactic Library 1.2.0 and earlier can restore. Reads only. */
export function createLegacyBackup(database, preferences) {
  const backup = createBackup(database, preferences), { database: legacy, report } = projectLegacyDatabase(backup.database);
  // Older versions ignore this extra field; it lets a reader tell this file from a complete backup.
  return { ...backup, database: legacy, legacyExport: { targetSchema: LEGACY_SCHEMA_VERSION, sourceSchema: database.schemaVersion, notIncluded: describeLegacyLimits(report) } };
}
