// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
import { createXboxNavigationHandler, currentXboxSender } from './xbox-navigation.js';
import { createProviderNavigationHandler } from './provider-navigation.js';
import { requireMetadataConsent } from '../lib/metadata-consent.js';
import { createEpicAuthDiagnostics } from './epic-auth-diagnostics.js';
import { purchaseAccounts } from './purchase-handoff.js';
import { createPurchaseHandoff } from './purchase-handoff.js';
import { allowedCompanionOperation } from '../lib/companion-identities.js';
import { createAppearanceService } from './appearance.js';
import '../lib/kindle-contents-scan.js';
import { reconcileReminderNotifications, REMINDER_ALARM } from './reminder-notifier.js';
import { readFanaticalOrdersInPage } from '../providers/fanatical-scan.js';
import '../providers/fanatical.js';
import { kindleItemStatuses } from '../lib/kindle-import.js';
import { audibleItemStatuses } from '../lib/audible-import.js';
import { koboItemStatuses } from '../lib/kobo-import.js';
import { koboRequiredScopes } from '../lib/kobo-observations.js';
import { matchItems } from '../lib/matcher.js';
import { steamTitleStatuses } from '../lib/provider-state.js';
import { handleExternalApiRequestAsync } from '../lib/external-api.js';
import { committedIdentityView } from '../lib/committed-identity.js';
import '../providers/metadata.js';
import { googleBooksCandidatesFromSearch, googleBooksSearchUrl } from '../lib/google-books.js';
import { openLibraryCandidatesFromSearch, openLibrarySearchUrl } from '../lib/open-library.js';
import { kindleContentsPlan } from '../lib/kindle-contents.js';
import { createStorageWriter } from './storage-writer.js';
import { answerFromRecords, connectionSteps, purchaseWriter, registerLibraryService, reminderSource, routeOperations } from './library-service.js';
import { createStorageMessageHandler } from './storage-messages.js';
import { completeProviderSnapshot, completedScope } from '../lib/provider-snapshot.js';
import { providerScanMode } from '../lib/provider-scan-mode.js';
import { restrictStorageAccess } from './storage-access.js';
import { validateFandangoState } from './import-state.js';
import {openLibraryEditionUrl,openLibraryEditionCandidate} from '../lib/open-library-edition.js';
import {validateKeyObservation,validatePurchaseOrigins,mergePurchaseOrigins} from '../lib/purchase-origins.js';
import {libraryStorageArea,PRIVATE_STORAGE_CHANGED} from './private-storage.js';
import {createQueryDiagnostics,diagnosticStorageKey} from '../lib/query-diagnostics.js';
import {committedSnapshotSequence} from '../lib/committed-snapshot.js';
import {OBSERVATION_KEY,OBSERVATION_HEAD_KEY} from '../lib/observation-overlays.js';
import {createWorkerLifecycleDiagnostics} from '../lib/worker-lifecycle-diagnostics.js';
import {PROVIDERS} from '../lib/constants.js';
import {createProviderImporterHandler} from './provider-importer.js';
import {effectiveOwnershipRecord} from '../lib/ownership.js';
import {VALIDATION_CERTIFICATE_KEY,createPersistentCertificateArea} from '../lib/validation-certificate.js';
import {INSTALL_SECRET_META_KEY} from '../lib/account-binding.js';
import {defaultYieldScheduler} from '../lib/cooperative-work.js';
import {getNormalizationCacheStats} from '../lib/normalization-cache.js';
import {createOptionalHostCoordinator, hasOptionalHostPermission, needsOptionalProviderSiteAccess, requireProviderSiteAccess} from '../lib/optional-provider-hosts.js';
import {fetchSteamCommunityFallback} from '../lib/steam-community.js';
import {isAudibleOrigin,resolveAudibleMarketplace} from '../lib/provider-i18n.js';
import {parseLibroFmCsv} from '../lib/libro-fm-csv.js';

let workerLifecycle, purchaseSync;
const queryDiagnostics = createQueryDiagnostics({ onActivity: (stage, details) => workerLifecycle?.observe(details.operation ?? stage) });

const privateArea = libraryStorageArea(chrome, globalThis.indexedDB, keys => {
  // Only key names cross this channel. Library records/API keys never do.
  const notifyKeys=keys.filter(key=>key!==VALIDATION_CERTIFICATE_KEY&&key!==INSTALL_SECRET_META_KEY);
  if(notifyKeys.length)chrome.runtime.sendMessage({type:PRIVATE_STORAGE_CHANGED,keys:notifyKeys}).catch(()=>{});
  if(keys.includes('galacticLibraryProviderDiagnostics'))notifyVideoDiagnostics();
  if(keys.includes('galacticLibraryDatabase')||keys.includes('galacticLibraryKindleContentsRefresh'))storageWriter.invalidateRefreshPreflight();
  if(keys.includes('galacticLibraryDatabase')){storageWriter.invalidateQuerySnapshot(undefined,'private-observer');observePurchaseSync().catch(()=>{});}
  if(keys.includes('galacticPurchaseSync'))resumeRestoredPurchaseSync().catch(()=>{});
  if(keys.includes(OBSERVATION_KEY)||keys.includes(OBSERVATION_HEAD_KEY))storageWriter.invalidateObservationSnapshot();
  if(keys.includes('galacticLibraryReminderNotifications'))reconcileReminders();
});
async function notifyVideoDiagnostics() {
  if (!chrome.tabs?.query || !chrome.tabs?.sendMessage) return;
  try {
    const tabs = await chrome.tabs.query({ url: 'https://www.amazon.com/gp/video/*' });
    await Promise.allSettled(tabs.map(tab => chrome.tabs.sendMessage(tab.id, { type: 'GL_VIDEO_DIAGNOSTICS_CHANGED' })));
  } catch {/* Closed provider pages do not make a saved preference fail. */ }
}
const storageReady = restrictStorageAccess(chrome.storage, chrome.runtime, privateArea);
// Operations report initialization errors through their normal response channel.
storageReady.catch(() => { });
const epicAuthDiagnostics = createEpicAuthDiagnostics({ area: privateArea, ready: storageReady, runtime: chrome.runtime });
chrome.runtime.onMessage.addListener(epicAuthDiagnostics.handle);
workerLifecycle = createWorkerLifecycleDiagnostics({ area: chrome.storage.session, ready: storageReady, worker: queryDiagnostics.worker, startedEpochMs: queryDiagnostics.startedEpochMs });
const observesPrivateChanges = chrome.runtime.getURL('').startsWith('moz-extension://') || typeof chrome.storage.onChanged?.addListener === 'function';
const certificateArea = createPersistentCertificateArea(globalThis.indexedDB) ?? chrome.storage.session;
const existingWriter = createStorageWriter(privateArea, storageReady, { onPurchaseSyncInvalidated: events => purchaseSync?.notifyInvalidated(events), cacheRefreshPreflight: observesPrivateChanges, cacheQuerySnapshots: observesPrivateChanges, observationCompletions: observesPrivateChanges, diagnostics: queryDiagnostics, certificateArea, importSessionArea: chrome.storage.session, appVersion: () => chrome.runtime.getManifest().version, downgradeSettleMs: 400 });
const storageWriter = routeOperations(existingWriter);
// One-time keyed migration of legacy unsalted console fingerprints, queued in
// the writer after an extension update and retried at browser startup until it
// records success (a small flag read afterwards).
const migrateConsoleBindings = () => storageReady.then(() => storageWriter.execute('migrateConsoleAccountBindings')).catch(() => { });
const appearanceService = createAppearanceService(privateArea, storageWriter, chrome.runtime, storageReady);
globalThis.GalacticHamsterTheme.register(appearanceService, chrome.runtime);
const purchaseHandoff = createPurchaseHandoff({ runtime: chrome.runtime, area: privateArea, writer: purchaseWriter(storageWriter) }); purchaseHandoff.register();
purchaseSync = chrome.alarms ? GalacticPurchaseSync.createCoordinator({ runtime: chrome.runtime, area: privateArea, alarms: chrome.alarms, service: purchaseHandoff, role: 'gl', serialize: connectionSteps(storageWriter), ensureAccount: provider => storageWriter.ensurePurchaseAccount(provider), catalog: async provider => (await purchaseAccounts(await storageWriter.purchaseLibrary(), provider)).map(a => ({ ...a, stableId: a.accountRef })), busy: async provider => Boolean((await storageWriter.runningScans())[provider]), onActive: async () => { purchaseSyncActive = true; await observePurchaseSync(undefined, true); } }) : null;
purchaseSync?.register();
let purchaseSignatures = {}, purchaseSyncActive = false;
async function resumeRestoredPurchaseSync() {
  if (!purchaseSync) return; const saved = (await privateArea.get({ galacticPurchaseSync: {} })).galacticPurchaseSync;
  for (const p of ['humble', 'fanatical']) if (saved[p]?.recovery && !saved[p].confirmed) await purchaseSync.discover(p, undefined, true);
}
async function observePurchaseSync(database, initialize = false) {
  if (!purchaseSync || !purchaseSyncActive) return; const db = committedIdentityView(database ?? await storageWriter.purchaseLibrary());
  for (const provider of ['humble', 'fanatical']) {
    const signature = GalacticPurchaseSync.stable(GalacticPurchaseSync.meaningful({ profiles: Object.values(db.providerProfiles).filter(p => p.provider === provider).map(p => ({ profileId: p.profileId, keySpace: p.keySpace })), items: Object.values(db.providerItems).filter(i => i.provider === provider) }));
    const previous = purchaseSignatures[provider]; purchaseSignatures[provider] = signature; if (!initialize && previous !== undefined && signature !== previous) await purchaseSync.mark(provider);
  }
}
const { getDatabase, getGoogleBooksApiKey, mergeProviderItems, replaceProviderItems, saveKindleComicContents } = storageWriter;
chrome.runtime.onMessage.addListener(createStorageMessageHandler(storageWriter, chrome.runtime));
chrome.runtime.onMessage.addListener(createXboxNavigationHandler(chrome));
chrome.runtime.onMessage.addListener(createProviderNavigationHandler(chrome));
chrome.runtime.onMessage.addListener(createProviderImporterHandler({ browser: chrome, allowed: () => storageWriter.getAllowedExternalClientIds(), isProviderPage: isProviderImportPage }));
const contentsPerformance = globalThis.GalacticContentsPerformance;
const contentsUiTimings = contentsPerformance.collector();
const companionTimings = contentsPerformance.collector();
const providerTimings = contentsPerformance.collector();
let providerDiagnosticSequence = 100;
function providerTiming(request) {
  if (request.provider !== 'kobo' && request.type !== 'GET_PROVIDER_PROFILE' && !contentsPerformance.validId(request.diagnosticLookupId)) return null;
  const sent = request.diagnosticSentEpochMs, entered = contentsPerformance.now(), hasSenderTime = Number.isFinite(sent) && sent <= entered && entered - sent <= 60000;
  const timing = contentsPerformance.trace(contentsPerformance.validId(request.diagnosticLookupId) ? request.diagnosticLookupId : `lookup-${companionDiagnosticPrefix}-${providerDiagnosticSequence++}`, 'provider', undefined, hasSenderTime ? sent : null);
  timing.providerPhase = request.type === 'GET_PROVIDER_PROFILE_HINT' ? 'hint' : request.type === 'GET_PROVIDER_PROFILE' ? 'profile' : request.beginScan ? 'start' : 'finish';
  timing.provider = request.provider;
  if (hasSenderTime) timing.events.push({ stage: 'handler_delay', attempt: 0, startMs: 0, durationMs: entered - sent });
  return timing;
}
// User-resolvable account outcomes carry only their code, options and saved
// profile references; never account identifiers or keyed values.
const ACCOUNT_RESOLUTION_CODES = new Set(['account-mismatch', 'matched-other-profile', 'ambiguous-multi-account', 'needs-reverify']);
function accountResolution(error) {
  if (error?.userResolvable !== true || !ACCOUNT_RESOLUTION_CODES.has(error.code)) return {};
  const options = (Array.isArray(error.resolutionOptions) ? error.resolutionOptions : []).filter(option => ['confirm-replace', 'switch-profile', 'create-profile', 'select-profile'].includes(option));
  return { resolution: { code: error.code, options, ...(typeof error.matchedProfileId === 'string' ? { matchedProfileId: error.matchedProfileId } : {}), ...(typeof error.profileLabel === 'string' ? { profileLabel: error.profileLabel.slice(0, 100) } : {}) } };
}
function providerResponse(timing, sendResponse, value) {
  if (timing) { providerTimings.add(timing.finish(value.ok ? 'prepared' : 'failed')); value = { ...value, performance: contentsPerformance.clean(timing) }; }
  sendResponse(value);
}
const companionCallbacks = new Map();
let contentsDiagnosticUntil = 0, companionDiagnosticSequence = 0;
const companionDiagnosticPrefix = crypto.randomUUID().replace(/-/gu, '').slice(0, 12);
const contentsProgressHub = globalThis.GalacticContentsScan.progressHub();
const broadcastContentsProgress = () => chrome.runtime.sendMessage({ type: 'GL_KINDLE_CONTENTS_PROGRESS', runs: contentsProgressHub.list() }).catch(() => { });
chrome.tabs?.onRemoved?.addListener(tabId => { storageWriter.interruptKindleContentsRefresh(tabId).catch(() => { }); if (contentsProgressHub.hasActive(tabId)) { contentsProgressHub.interrupt(tabId); broadcastContentsProgress(); } });
chrome.tabs?.onUpdated?.addListener((tabId, change) => { if (change.status === 'loading') { storageWriter.interruptKindleContentsRefresh(tabId).catch(() => { }); if (contentsProgressHub.hasActive(tabId)) { contentsProgressHub.interrupt(tabId); broadcastContentsProgress(); } } });
chrome.runtime.onStartup?.addListener(() => { workerLifecycle.platformEvent('onStartup'); storageWriter.interruptKindleContentsRefresh().catch(() => { }); migrateConsoleBindings(); });
function contentsTiming(request, kind) {
  const timing = contentsPerformance.trace(request?.diagnosticLookupId, kind);
  if (timing) contentsDiagnosticUntil = contentsPerformance.now() + 60000;
  if (timing) timing.onWrite = () => chrome.runtime.sendMessage({ type: 'GL_CONTENTS_TIMING_START', diagnosticLookupId: timing.id }).catch(() => { });
  return timing;
}
function timedContentsResponse(timing, sendResponse, value) {
  if (timing) { timing.finish(); value = { ...value, performance: contentsPerformance.clean(timing) }; }
  sendResponse(value);
}

const optionalHosts = createOptionalHostCoordinator(chrome);
const reconcileOptionalHosts = () => optionalHosts.reconcile().catch(() => { });
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!['GET_OPTIONAL_PROVIDER_HOSTS', 'SYNC_OPTIONAL_PROVIDER_HOST', 'IMPORT_LIBRO_FM_CSV'].includes(request?.type)) return undefined;
  if (!isOwnExtensionPage(sender?.url)) {
    sendResponse({ ok: false, error: 'This operation is available only from Galactic Library pages.' });
    return undefined;
  }
  if (request.type === 'IMPORT_LIBRO_FM_CSV') {
    if (typeof request.csvText !== 'string' || !request.csvText.trim()) {
      sendResponse({ ok: false, error: 'Choose a Libro.fm CSV export file first.' });
      return undefined;
    }
    let parsed;
    try { parsed = parseLibroFmCsv(request.csvText); }
    catch (error) { sendResponse({ ok: false, error: error.message }); return undefined; }
    if (!parsed.items.length) {
      sendResponse({ ok: false, error: 'No readable audiobooks were found in this Libro.fm CSV file.' });
      return undefined;
    }
    const now = new Date().toISOString();
    mergeProviderItems('libro-fm', parsed.items, { source: 'libro-fm-library', syncMode: 'incremental', quickSyncAt: now })
      .then((database) => sendResponse({
        ok: true,
        importedCount: parsed.items.length,
        totalRows: parsed.totalRows,
        skippedRows: parsed.skippedRows,
        duplicateRows: parsed.duplicateRows,
        audiobookCount: database.providers['libro-fm']?.audiobookCount ?? parsed.items.length
      }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (request.type === 'GET_OPTIONAL_PROVIDER_HOSTS') {
    const provider = typeof request.provider === 'string' && request.provider.trim() ? request.provider.trim() : null;
    optionalHosts.status(provider)
      .then((targets) => sendResponse({ ok: true, targets }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  const targetId = typeof request.targetId === 'string' ? request.targetId : '';
  optionalHosts.syncTarget(targetId, { injectOpenTabs: request.injectOpenTabs === true })
    .then((result) => sendResponse(result))
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});

const reconcileReminders = (notify = false) => reconcileReminderNotifications(reminderSource(storageWriter), chrome, notify).catch(() => { });
let reminderAlarmRegistered = false, reminderClickRegistered = false;
function registerReminderEvents() {
  if (chrome.alarms?.onAlarm && !reminderAlarmRegistered) { chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === REMINDER_ALARM) reconcileReminders(true); }); reminderAlarmRegistered = true; }
  if (chrome.notifications?.onClicked && !reminderClickRegistered) { chrome.notifications.onClicked.addListener(id => { if (id === 'galactic-library-reminder') chrome.runtime.openOptionsPage().catch(() => { }); }); reminderClickRegistered = true; }
}
registerReminderEvents();
function notifyOptionalAccessChange(change) {
  if (!change?.origins?.length) return;
  // Revocation can remove visibility of the tab URL. Panels recheck their own access.
  Promise.resolve(chrome.tabs?.query?.({})).then(tabs => {
    for (const tab of tabs ?? []) if (Number.isInteger(tab.id)) {
      Promise.resolve(chrome.tabs.sendMessage(tab.id, { type: 'GL_PROVIDER_SITE_ACCESS_CHANGED' })).catch(() => {});
    }
  }).catch(() => {});
}
chrome.permissions?.onAdded?.addListener(change => { registerReminderEvents(); reconcileReminders(); reconcileOptionalHosts(); notifyOptionalAccessChange(change); });
chrome.permissions?.onRemoved?.addListener(change => { reconcileReminders(); reconcileOptionalHosts(); notifyOptionalAccessChange(change); });
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes.galacticPurchaseSync) resumeRestoredPurchaseSync().catch(() => { });
  if (area === 'local' && Object.hasOwn(changes, 'galacticLibraryProviderDiagnostics')) notifyVideoDiagnostics();
  if (area === 'local' && (Object.hasOwn(changes, OBSERVATION_KEY) || Object.hasOwn(changes, OBSERVATION_HEAD_KEY))) storageWriter.invalidateObservationSnapshot();
  if (area === 'local') for (const key of Object.keys(changes).slice(0, 16)) queryDiagnostics.event('storage_change', { key: diagnosticStorageKey(key), source: 'observer' });
  if (area === 'local' && (changes.galacticLibraryDatabase || changes.galacticLibraryKindleContentsRefresh)) storageWriter.invalidateRefreshPreflight();
  if (area === 'local' && changes.galacticLibraryDatabase) { storageWriter.invalidateQuerySnapshot(changes.galacticLibraryDatabase.newValue); observePurchaseSync(changes.galacticLibraryDatabase.newValue?.providerItems ? changes.galacticLibraryDatabase.newValue : undefined).catch(() => { }); }
  if (area === 'local' && changes.galacticLibraryReminderNotifications && changes.galacticLibraryReminderNotifications.oldValue?.enabled !== changes.galacticLibraryReminderNotifications.newValue?.enabled) reconcileReminders();
});
chrome.runtime.onStartup?.addListener(() => { reconcileReminders(); reconcileOptionalHosts(); });
if (chrome.permissions) { reconcileReminders(); reconcileOptionalHosts(); }
chrome.runtime.onInstalled.addListener((details) => {
  workerLifecycle.platformEvent('onInstalled', details?.reason);
  reconcileOptionalHosts();
  if (details?.reason === 'update') { storageWriter.reportOlderVersion(details.previousVersion); migrateConsoleBindings(); }
  if (details?.reason === 'install') chrome.runtime.openOptionsPage().catch(() => { });
});

function isProviderImportPage(provider, url) {
  try {
    const page = new URL(url);
    return (provider === 'steam' && page.origin === 'https://store.steampowered.com')
      || (provider === 'gog' && page.origin === 'https://www.gog.com')
      || (provider === 'epic' && page.origin === 'https://store.epicgames.com')
      || (provider === 'amazon-games' && ((page.origin === 'https://gaming.amazon.com' && page.pathname.startsWith('/my-collection')) || (page.origin === 'https://luna.amazon.com' && page.pathname.startsWith('/claims/my-collection'))))
      || (provider === 'audible' && isAudibleOrigin(page.origin))
      || (provider === 'libro-fm' && page.origin === 'https://libro.fm' && /^\/user\/library\/?$/u.test(page.pathname))
      || (provider === 'storybundle' && page.origin === 'https://storybundle.com' && /^\/users\/\d+\/?$/u.test(page.pathname))
      || (provider === 'neon-ichiban' && page.origin === 'https://neonichiban.com' && page.pathname === '/mycollection')
      || (provider === 'izneo' && page.origin === 'https://www.izneo.com' && /^\/(?:fr|en|de|nl|it)\/(?:bibliotheque|library|bibliothek|bibliotheek|libreria)(?:\/|$)/u.test(page.pathname))
      || (provider === 'kindle' && page.origin === 'https://www.amazon.com')
      || (provider === 'amazon-video' && page.origin === 'https://www.amazon.com' && page.pathname.includes('/gp/video/'))
      || (provider === 'fandango-at-home' && page.origin === 'https://athome.fandango.com')
      || (provider === 'kobo' && page.origin === 'https://www.kobo.com' && page.pathname.includes('/library'))
      || (provider === 'manning' && page.origin === 'https://www.manning.com' && /^\/dashboard(?:\/index)?\/?$/u.test(page.pathname))
      || (provider === 'xbox' && page.origin === 'https://play.xbox.com' && /^\/library(?:\/|$)/u.test(page.pathname))
      || (provider === 'playstation' && page.origin === 'https://library.playstation.com')
      || (provider === 'nintendo' && page.origin === 'https://accounts.nintendo.com' && /^\/portal\/vgcs(?:\/|$)/u.test(page.pathname))
      || (provider === 'fanatical' && page.origin === 'https://www.fanatical.com' && /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?orders\/?$/iu.test(page.pathname))
      || (provider === 'humble' && page.origin === 'https://www.humblebundle.com' && page.pathname.startsWith('/home/purchases'));
  } catch {
    return false;
  }
}

function isFandangoPage(url) {
  try {
    return new URL(url).origin === 'https://athome.fandango.com';
  } catch {
    return false;
  }
}

function fandangoImportKey(sender) {
  return sender.tab?.id === undefined ? '' : `fandango-import-${sender.tab.id}`;
}

function isOwnExtensionPage(url) {
  return typeof url === 'string' && url.startsWith(chrome.runtime.getURL(''));
}

function isKnownProvider(provider) {
  return PROVIDERS.includes(provider);
}

function humbleSyncState(value) {
  const knownPurchaseIds = [...new Set((Array.isArray(value?.knownPurchaseIds) ? value.knownPurchaseIds : [])
    .map((id) => String(id ?? '').trim())
    .filter((id) => id.length > 0 && id.length <= 256))].slice(0, 50000);
  const failedPurchaseIds = [...new Set((Array.isArray(value?.failedPurchaseIds) ? value.failedPurchaseIds : []).filter(id => typeof id === 'string' && id.trim() === id && id.length > 0 && id.length <= 256))].slice(0, 50000);
  return { knownPurchaseIds, ...(failedPurchaseIds.length ? { failedPurchaseIds } : {}) };
}

function storyBundleSyncState(value) {
  const cleanList = list => [...new Set((Array.isArray(list) ? list : [])
    .filter(entry => typeof entry === 'string' && entry.length > 0 && entry.length <= 560 && !/https?:\/\/|\/downloads\//iu.test(entry))
    .map(entry => {
      const parts = entry.split('\u0000');
      if (parts.length !== 2) return '';
      const title = parts[0].replace(/\s+/gu, ' ').trim();
      const acquiredAt = parts[1] ? (Number.isFinite(Date.parse(parts[1])) ? new Date(parts[1]).toISOString() : null) : '';
      return title && title.length <= 500 && acquiredAt !== null ? `${title}\u0000${acquiredAt}` : '';
    })
    .filter(Boolean))].slice(0, 50000);
  const completedPurchaseKeys = cleanList(value?.completedPurchaseKeys);
  const unresolvedPurchaseKeys = cleanList(value?.unresolvedPurchaseKeys);
  const unresolvedSet = new Set(unresolvedPurchaseKeys);
  return {
    completedPurchaseKeys: completedPurchaseKeys.filter(key => !unresolvedSet.has(key)),
    ...(unresolvedPurchaseKeys.length ? { unresolvedPurchaseKeys } : {})
  };
}

function gogSyncState(value) {
  const cleanIds = list => [...new Set((Array.isArray(list) ? list : [])
    .map(id => String(id ?? '').trim())
    .filter(id => /^\d{1,32}$/u.test(id)))].sort((a, b) => Number(a) - Number(b)).slice(0, 50000);
  const knownPackIds = cleanIds(value?.knownPackIds);
  const unlistedOwnedIds = cleanIds(value?.unlistedOwnedIds);
  const unresolvedOwnedIds = cleanIds(value?.unresolvedOwnedIds);
  return {
    ...(knownPackIds.length ? { knownPackIds } : {}),
    ...(unlistedOwnedIds.length ? { unlistedOwnedIds } : {}),
    ...(unresolvedOwnedIds.length ? { unresolvedOwnedIds } : {})
  };
}

function fanaticalSyncState(value) {
  const knownOrderFingerprints = [...new Set((Array.isArray(value?.knownOrderFingerprints) ? value.knownOrderFingerprints : [])
    .map((fingerprint) => String(fingerprint ?? '').toLocaleLowerCase())
    .filter((fingerprint) => /^[a-f0-9]{64}$/u.test(fingerprint)))].slice(0, 50000);
  const failedOrderFingerprints = [...new Set((Array.isArray(value?.failedOrderFingerprints) ? value.failedOrderFingerprints : []).filter(id => typeof id === 'string' && /^[a-f0-9]{64}$/u.test(id)))].slice(0, 50000);
  // Recovery scopes are validated in full by the provider-state validator on save.
  const componentScopes = Array.isArray(value?.componentScopes) ? value.componentScopes.slice(0, 50000) : [];
  return { knownOrderFingerprints, ...(failedOrderFingerprints.length ? { failedOrderFingerprints } : {}), ...(value?.listingIncomplete === true ? { listingIncomplete: true } : {}), ...(componentScopes.length ? { componentScopes } : {}) };
}

// This function is serialized into Fanatical's MAIN world. It is the only
// code allowed to read the signed-in page's session token, and returns a
// strict ownership projection rather than a token or raw order response.
function sanitizeFanaticalProjection(value, { fullScan = false, knownOrderFingerprints: known = [] } = {}) {
  const input = value && typeof value === 'object' ? value : {};
  const coverage = input.coverage; const count = value => Number.isSafeInteger(value) && value >= 0;
  const partial = input.acquisitionComplete === false, recovery = input.recovery;
  if (partial && (!recovery || !Array.isArray(recovery.failedOrderFingerprints) || recovery.failedOrderFingerprints.length > 50000
    || recovery.failedOrderFingerprints.some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/u.test(id)) || new Set(recovery.failedOrderFingerprints).size !== recovery.failedOrderFingerprints.length
    || recovery.failedOrders !== recovery.failedOrderFingerprints.length || typeof recovery.listingIncomplete !== 'boolean' || !count(recovery.ordersSkipped)
    || !recovery.failedOrders && !recovery.listingIncomplete
    || recovery.partialOrderFingerprints !== undefined && (!Array.isArray(recovery.partialOrderFingerprints) || !recovery.partialOrderFingerprints.length || new Set(recovery.partialOrderFingerprints).size !== recovery.partialOrderFingerprints.length || recovery.partialOrderFingerprints.some(id => !recovery.failedOrderFingerprints.includes(id))))) throw Error('Invalid Fanatical partial recovery evidence.');
  if (input.schemaVersion !== 1 || !Array.isArray(input.items) || input.items.length > 50000 || !partial && input.acquisitionComplete !== true
    || typeof coverage?.complete !== 'boolean' || (partial ? coverage.complete !== false : coverage.complete !== true)
    || !count(input.ordersScanned) || !count(input.ordersAvailable) || !count(coverage.listedOrders) || coverage.listedOrders > 100000
    || coverage.listedOrders < input.ordersAvailable || coverage.validatedOrders !== input.ordersScanned
    || coverage.emptyAccount !== (coverage.listedOrders === 0) || !count(coverage.pagesFetched) || coverage.pagesFetched < 1 || coverage.pagesFetched > 1000
    || !count(coverage.retries) || coverage.concurrency !== 3 || !['array-only', 'link', 'count', 'range'].includes(coverage.paginationEvidence)
    || coverage.expectedTotal !== null && (!count(coverage.expectedTotal) || !partial && coverage.expectedTotal !== coverage.listedOrders)
    || ['count', 'range'].includes(coverage.paginationEvidence) !== (coverage.expectedTotal !== null)
    || !partial && (coverage.paginationEvidence === 'array-only' && coverage.pagesFetched !== 1 || coverage.paginationEvidence === 'link' && coverage.pagesFetched < 2)) throw new Error('Fanatical did not return a complete validated order projection.');
  const knownOrderFingerprints = fanaticalSyncState({ knownOrderFingerprints: input.orderFingerprints }).knownOrderFingerprints;
  const partialOrders = partial ? recovery.partialOrderFingerprints ?? [] : [];
  // Each partly resolved order carries its remaining recovery scope.
  const scopes = partial ? recovery.componentScopes ?? [] : [], bounded = n => Number.isSafeInteger(n) && n >= 0 && n <= 100000;
  if (!Array.isArray(scopes) || scopes.length !== partialOrders.length || new Set(scopes.map(s => s?.order)).size !== scopes.length || scopes.some(s => !s || typeof s !== 'object' || !partialOrders.includes(s.order) || !bounded(s.unresolved) || s.unresolved < 1 || !Array.isArray(s.bundles) || s.bundles.length > 1000 || s.bundles.some(b => !b || typeof b.bundle !== 'string' || !/^[a-zA-Z0-9_-]{6,128}$/u.test(b.bundle) || !bounded(b.admitted) || !bounded(b.unresolved) || b.unresolved < 1))) throw Error('Invalid Fanatical partial recovery evidence.');
  const cleanRecovery = partial ? { failedOrderFingerprints: [...recovery.failedOrderFingerprints], failedOrders: recovery.failedOrders, listingIncomplete: recovery.listingIncomplete, ordersSkipped: recovery.ordersSkipped, ...(partialOrders.length ? { partialOrderFingerprints: [...partialOrders], componentScopes: scopes.map(s => ({ order: s.order, unresolved: s.unresolved, bundles: s.bundles.map(b => ({ bundle: b.bundle, admitted: b.admitted, unresolved: b.unresolved })) })) } : {}) } : null;
  const expectedFingerprints = input.ordersAvailable - (partial ? recovery.failedOrders : 0);
  if (!Array.isArray(input.orderFingerprints) || input.orderFingerprints.length !== expectedFingerprints
    || knownOrderFingerprints.length !== expectedFingerprints
    || input.ordersScanned !== (fullScan ? expectedFingerprints : knownOrderFingerprints.filter(id => !known.includes(id)).length)
    || partial && (knownOrderFingerprints.length !== input.ordersScanned + recovery.ordersSkipped || fullScan && recovery.ordersSkipped !== 0 || recovery.failedOrderFingerprints.some(id => knownOrderFingerprints.includes(id)))) throw new Error('Fanatical returned inconsistent order coverage.');
  const items = [];
  for (const candidate of Array.isArray(input.items) ? input.items : []) {
    const sourceItemId = String(candidate?.sourceItemId ?? '').trim();
    const title = String(candidate?.title ?? '').trim().slice(0, 500);
    const mediaType = ['game', 'book', 'audiobook', 'software'].includes(candidate?.mediaType) ? candidate.mediaType : '';
    if (!/^[a-zA-Z0-9_-]{6,128}$/u.test(sourceItemId) || !title) throw new Error('Fanatical returned an unreadable projected product.');
    if (!mediaType) continue;
    const safeList = (entries) => [...new Set((Array.isArray(entries) ? entries : []).map((entry) => String(entry ?? '').trim().slice(0, 40)).filter(Boolean))].slice(0, 30);
    const safeText = (entry, max = 300) => String(entry ?? '').trim().slice(0, max);
    const steamAppId = /^\d{1,16}$/u.test(String(candidate?.externalIds?.steamAppId ?? '')) ? String(candidate.externalIds.steamAppId) : '';
    const isbn = /^[0-9X]{10,17}$/iu.test(String(candidate?.externalIds?.isbn ?? '')) ? String(candidate.externalIds.isbn).toUpperCase() : '';
    items.push({
      sourceItemId, title, mediaType, ...validateKeyObservation(candidate), slug: safeText(candidate?.slug),
      externalIds: { ...(steamAppId ? { steamAppId } : {}), ...(isbn ? { isbn } : {}) },
      bibliographic: globalThis.GalacticProviderMetadata.extract(candidate),
      drm: safeList(candidate?.drm), platforms: safeList(candidate?.platforms), formats: safeList(candidate?.formats),
      bundle: { sourceItemId: /^[a-zA-Z0-9_-]{6,128}$/u.test(String(candidate?.bundle?.sourceItemId ?? '')) ? String(candidate.bundle.sourceItemId) : '', title: safeText(candidate?.bundle?.title, 500), slug: safeText(candidate?.bundle?.slug) },
      purchaseDate: typeof candidate?.purchaseDate === 'string' && !Number.isNaN(Date.parse(candidate.purchaseDate)) ? candidate.purchaseDate : null
      , ...(candidate?.purchaseOrigins !== undefined ? { purchaseOrigins: validatePurchaseOrigins(candidate.purchaseOrigins) } : {})
    });
  }
  // A partially resolved order contributes only its independently verified
  // components; it remains failed, so it is retried and never checkpointed.
  if (partial && items.some(item => !item.purchaseOrigins?.length || item.purchaseOrigins.some(origin => !knownOrderFingerprints.includes(origin.orderRef) && !partialOrders.includes(origin.orderRef)))) throw Error('Fanatical partial items do not belong to validated orders.');
  return {
    ordersScanned: Math.max(0, Math.floor(Number(input.ordersScanned) || 0)),
    ordersAvailable: Math.max(0, Math.floor(Number(input.ordersAvailable) || 0)),
    orderFingerprints: knownOrderFingerprints,
    acquisitionComplete: !partial,
    ...(partial ? { recovery: cleanRecovery } : {}),
    coverage: { complete: coverage.complete, listedOrders: coverage.listedOrders, pagesFetched: coverage.pagesFetched, expectedTotal: coverage.expectedTotal, paginationEvidence: coverage.paginationEvidence, retries: coverage.retries, concurrency: 3 },
    items: [...items.reduce((map, item) => { const prior = map.get(item.sourceItemId); map.set(item.sourceItemId, { ...item, ...(item.purchaseOrigins || prior?.purchaseOrigins ? { purchaseOrigins: mergePurchaseOrigins(prior?.purchaseOrigins ?? [], item.purchaseOrigins ?? []) } : {}) }); return map; }, new Map()).values()],
    snapshot: (!coverage.complete || coverage.paginationEvidence === 'array-only') ? {
      version: 1, provider: 'fanatical', complete: false, itemCount: new Set(items.map(item => item.sourceItemId)).size,
      ...(partial ? { recovery: { ...cleanRecovery, orderFingerprints: knownOrderFingerprints, ordersAvailable: input.ordersAvailable } } : {}),
      scopes: [{ id: 'orders', readCount: input.ordersScanned, expectedCount: null, end: partial ? 'partial-acquisition' : 'acquisition-end', pagesRead: partial ? coverage.pagesFetched : 1, complete: false, limitReached: false }]
    }
      : fullScan ? completeProviderSnapshot('fanatical', items.map((item) => ({ providerItemId: item.sourceItemId })), [completedScope('orders', input.ordersScanned, input.ordersAvailable, 'index-complete', coverage.pagesFetched)]) : undefined
  };
}

async function searchOpenLibrary(query) {
  const title = String(query?.title ?? '').trim();
  if (!title) throw new Error('Choose a book with a title before searching Open Library.');
  return openLibraryCandidatesFromSearch(await enrichmentJson(openLibrarySearchUrl({ title, authors: query?.authors, isbn: query?.isbn }), 'Open Library'));
}

let enrichmentRequests = Promise.resolve(); let lastEnrichmentRequest = 0;
function enrichmentJson(url, label) {
  const result = enrichmentRequests.then(async () => {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 1200 - (Date.now() - lastEnrichmentRequest)))); lastEnrichmentRequest = Date.now();
    await requireMetadataConsent(label);
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 20000);
    try { const response = await fetch(url, { cache: 'no-store', signal: controller.signal }); if (!response.ok) throw new Error(`${label} returned ${response.status}.`); return await response.json(); }
    catch (error) { if (controller.signal.aborted) throw new Error(`${label} lookup timed out. Try again later.`); throw error; }
    finally { clearTimeout(timer); }
  }); enrichmentRequests = result.catch(() => { }); return result;
}

async function searchGoogleBooks(query) {
  const title = String(query?.title ?? '').trim();
  const apiKey = await getGoogleBooksApiKey();
  if (!title) throw new Error('Choose a book with a title before searching Google Books.');
  if (!apiKey) throw new Error('Save your Google Books API key before starting enrichment.');
  const body = await enrichmentJson(googleBooksSearchUrl({ ...query, title, apiKey }), 'Google Books');
  return googleBooksCandidatesFromSearch(body);
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request?.provider === 'xbox') sender = currentXboxSender(sender);
  if (sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: 'Library operations are accepted only from Galactic Library.' });
    return undefined;
  }
  if (request?.type === 'KINDLE_CONTENTS_SCAN_PROGRESS') {
    if (!isProviderImportPage('kindle', sender.url)) { sendResponse({ ok: false }); return undefined; }
    try { const runs = contentsProgressHub.accept(sender.tab?.id, request.progress); chrome.runtime.sendMessage({ type: 'GL_KINDLE_CONTENTS_PROGRESS', runs }).catch(() => { }); sendResponse({ ok: true }); }
    catch (error) { sendResponse({ ok: false, error: error.message }); } return undefined;
  }
  if (request?.type === 'GET_KINDLE_CONTENTS_SCAN_PROGRESS') {
    if (!isOwnExtensionPage(sender.url)) { sendResponse({ ok: false }); return undefined; }
    sendResponse({ ok: true, runs: contentsProgressHub.list() }); return undefined;
  }
  if (request?.type === 'GL_CONTENTS_UI_TIMING') {
    if (isOwnExtensionPage(sender.url)) { const clean = contentsPerformance.clean(request.timing); if (clean?.kind === 'options') { contentsUiTimings.add(clean); workerLifecycle.observe('options_timing_received'); } }
    sendResponse({ ok: true }); return undefined;
  }
  if (request?.type === 'GET_KINDLE_CONTENTS_UI_TIMINGS') {
    if (!isProviderImportPage('kindle', sender.url) && !isOwnExtensionPage(sender.url)) { sendResponse({ ok: false }); return undefined; }
    workerLifecycle.observe('diagnostics_export');
    workerLifecycle.report().then(lifecycle => {
      const localCounters = { yieldScheduler: defaultYieldScheduler, normalizationCache: getNormalizationCacheStats(), ...(typeof storageWriter.getLocalAggregateCounters === 'function' ? { library: storageWriter.getLocalAggregateCounters() } : {}) };
      sendResponse({ ok: true, records: contentsUiTimings.report().records.map(contentsPerformance.clean), companions: companionTimings.report().records.map(contentsPerformance.clean), providers: providerTimings.report().records.map(contentsPerformance.clean), activity: queryDiagnostics.report(), lifecycle, counters: localCounters });
    }); return true;
  }
  if (request?.type === 'SEARCH_GOOGLE_BOOKS') {
    if (!isOwnExtensionPage(sender.url)) {
      sendResponse({ ok: false, error: 'Google Books searches are accepted only from Galactic Library.' });
      return undefined;
    }
    searchGoogleBooks(request.query)
      .then((candidates) => sendResponse({ ok: true, candidates }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (request?.type === 'SEARCH_OPEN_LIBRARY') {
    if (!isOwnExtensionPage(sender.url)) {
      sendResponse({ ok: false, error: 'Open Library searches are accepted only from Galactic Library.' });
      return undefined;
    }
    searchOpenLibrary(request.query)
      .then((candidates) => sendResponse({ ok: true, candidates }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (request?.type === 'SEARCH_OPEN_LIBRARY_EDITION') {
    if (!isOwnExtensionPage(sender.url)) { sendResponse({ ok: false, error: 'Edition lookup is available only from Galactic Library.' }); return undefined; }
    (async () => {
      const edition = await enrichmentJson(openLibraryEditionUrl(request.isbn), 'Open Library'); const authors = [];
      for (const author of (Array.isArray(edition.authors) ? edition.authors : []).slice(0, 6)) {
        const key = author?.key ?? author?.author?.key; if (!/^\/authors\/OL\d+A$/u.test(key ?? '')) continue;
        const entry = await enrichmentJson(`https://openlibrary.org${key}.json`, 'Open Library'); if (typeof entry.name === 'string') authors.push(entry.name);
      }
      return openLibraryEditionCandidate(edition, authors);
    })().then(candidate => sendResponse({ ok: true, candidate })).catch(error => sendResponse({ ok: false, error: error.message })); return true;
  }

  if (request?.type === 'VALIDATE_STEAM_TITLES') {
    if (!isProviderImportPage('steam', sender.url) || !sender.tab?.id) { sendResponse({ ok: false, error: 'Steam title validation is available only from the Steam Store tab.' }); return undefined; }
    try { sendResponse({ ok: true, statuses: steamTitleStatuses(request.titles) }); } catch (error) { sendResponse({ ok: false, error: error.message }); }
    return undefined;
  }
  if (request?.type === 'FETCH_STEAM_COMMUNITY_FALLBACK') {
    if (!isProviderImportPage('steam', sender.url) || !sender.tab?.id) { sendResponse({ ok: false, error: 'Steam Community lookup is available only from the Steam Store tab.' }); return undefined; }
    (async () => {
      const perm = await hasOptionalHostPermission('gl-opt-steam-community', chrome);
      if (!perm.granted) return { ok: true, status: 'permission-not-granted', matched: [], auxiliary: [] };
      const result = await fetchSteamCommunityFallback({ expectedSteamId: request.expectedSteamId, appIds: request.appIds });
      if (!(await hasOptionalHostPermission('gl-opt-steam-community', chrome)).granted) return { ok: true, status: 'permission-not-granted', matched: [], auxiliary: [] };
      return { ok: true, ...result };
    })()
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: true, status: 'network', matched: [], auxiliary: [] }));
    return true;
  }
  if (request?.type === 'VALIDATE_KINDLE_ITEMS') {
    if (!isProviderImportPage('kindle', sender.url) || !sender.tab?.id) { sendResponse({ ok: false, error: 'Kindle validation is available only from the Kindle library tab.' }); return undefined; }
    try { sendResponse({ ok: true, statuses: kindleItemStatuses(request.items) }); } catch { sendResponse({ ok: false, error: 'Kindle page validation was unavailable. Reload the library page and retry.' }); }
    return undefined;
  }
  if (request?.type === 'VALIDATE_KOBO_ITEMS') {
    if (!isProviderImportPage('kobo', sender.url) || !sender.tab?.id) { sendResponse({ ok: false, error: 'Kobo validation is available only from the Kobo library tab.' }); return undefined; }
    try { sendResponse({ ok: true, statuses: koboItemStatuses(request.items) }); } catch { sendResponse({ ok: false, error: 'Kobo entries could not be validated. Reload My Books and retry.' }); }
    return undefined;
  }
  if (request?.type === 'VALIDATE_AUDIBLE_ITEMS') {
    if (!isProviderImportPage('audible', sender.url) || !sender.tab?.id) { sendResponse({ ok: false, error: 'Audible validation is available only from the Audible library tab.' }); return undefined; }
    try { sendResponse({ ok: true, statuses: audibleItemStatuses(request.items) }); } catch { sendResponse({ ok: false, error: 'Audible entries could not be validated. Reload the library page and retry.' }); }
    return undefined;
  }
  if (request?.type === 'CHECK_PROVIDER_SITE_ACCESS') {
    if (sender.id !== chrome.runtime.id || !isProviderImportPage(request.provider, sender.url)) {
      sendResponse({ ok: false, error: 'This check is available only from the matching provider tab.' }); return undefined;
    }
    requireProviderSiteAccess(request.provider, sender.url, chrome).then(() => sendResponse({ ok: true }))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (request?.type === 'FETCH_FANATICAL_ORDERS') {
    if (!isProviderImportPage('fanatical', sender.url) || !sender.tab?.id) {
      sendResponse({ ok: false, error: 'Fanatical orders can be read only from a signed-in Fanatical tab.' });
      return undefined;
    }
    chrome.scripting.executeScript({
      target: { tabId: sender.tab.id },
      world: 'MAIN',
      func: readFanaticalOrdersInPage,
      args: [{ diagnostics: true, progressId: /^[a-f0-9]{32}$/u.test(request.progressId ?? '') ? request.progressId : '', fullScan: request.fullScan === true, knownOrderFingerprints: fanaticalSyncState({ knownOrderFingerprints: request.knownOrderFingerprints }).knownOrderFingerprints }]
    })
      .then((results) => {
        const tools = globalThis.GalacticFanatical, value = results?.length === 1 ? results[0]?.result : null;
        const fail = diagnostic => sendResponse({ ok: false, error: tools.failureMessage(diagnostic.category), diagnostic });
        if (!value) return fail(tools.failureReport());
        if (value.fanaticalFailure !== undefined) return fail(value.fanaticalFailure === 1 && tools.scanReport(value.diagnostic) && value.diagnostic.category !== 'none' && !value.diagnostic.acquisitionFinished ? tools.scanReport(value.diagnostic) : tools.failureReport('validation', 'validation'));
        try {
          const result = sanitizeFanaticalProjection(value, { fullScan: request.fullScan === true, knownOrderFingerprints: fanaticalSyncState({ knownOrderFingerprints: request.knownOrderFingerprints }).knownOrderFingerprints });
          return sendResponse({ ok: true, result, diagnostic: tools.scanReport(value.diagnostic) });
        } catch { return fail(tools.failureReport('validation', 'validation')); }
      })
      .catch(() => { const tools = globalThis.GalacticFanatical, diagnostic = tools.failureReport(); sendResponse({ ok: false, error: tools.failureMessage(diagnostic.category), diagnostic }); });
    return true;
  }

  if (['GET_KINDLE_CONTENTS_REFRESH', 'CHECK_KINDLE_CONTENTS_REFRESH_ITEM', 'FINISH_KINDLE_CONTENTS_REFRESH'].includes(request?.type)) {
    if (!isProviderImportPage('kindle', sender.url) || !sender.url.includes('/hz/mycd/') || !Number.isInteger(sender.tab?.id)) {
      sendResponse({ ok: false, error: 'Refresh is available only from the Kindle library tab.' }); return undefined;
    }
    const timing = request.type === 'GET_KINDLE_CONTENTS_REFRESH' ? null : contentsTiming(request, request.type === 'FINISH_KINDLE_CONTENTS_REFRESH' ? 'checkpoint' : 'network'), workerEnd = timing?.begin('worker_total');
    const task = request.type === 'GET_KINDLE_CONTENTS_REFRESH' ? storageWriter.getKindleContentsRefresh() : request.type === 'CHECK_KINDLE_CONTENTS_REFRESH_ITEM'
      ? storageWriter.execute('checkKindleContentsRefreshItem', [request.runRef, request.leaseRef, sender.tab.id, request.position], timing)
      : storageWriter.execute('finishKindleContentsRefresh', [request.runRef, request.leaseRef, sender.tab.id, request.status], timing);
    task.then(result => { workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: true, ...(request.type === 'FINISH_KINDLE_CONTENTS_REFRESH' ? { refresh: result } : result) }); }).catch(error => { workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: false, error: error.message }); }); return true;
  }

  if (request?.type === 'GET_KINDLE_COMIC_CONTENT_CANDIDATES') {
    if (!isProviderImportPage('kindle', sender.url)) {
      sendResponse({ ok: false, error: 'Kindle contents discovery is available only from the signed-in Kindle library page.' });
      return undefined;
    }
    const timing = contentsTiming(request, 'prepare'); const workerEnd = timing?.begin('worker_total');
    if (request.mode === 'rescan') {
      if (!sender.url.includes('/hz/mycd/') || !Number.isInteger(sender.tab?.id)) { sendResponse({ ok: false, error: 'Refresh requires the Kindle library tab.' }); return undefined; }
      (async () => {
        const info = await storageWriter.getKindleContentsRefresh(); let otherOwnerOpen = true, closedOwnerTabId = null;
        if (info.checkpoint?.status === 'running' && info.checkpoint.tabId !== sender.tab.id) {
          otherOwnerOpen = true;
          if (chrome.tabs?.get) try { await chrome.tabs.get(info.checkpoint.tabId); } catch { otherOwnerOpen = false; closedOwnerTabId = info.checkpoint.tabId; }
        }
        return storageWriter.execute('beginKindleContentsRefresh', [request.refreshAction ?? 'start', sender.tab.id, otherOwnerOpen, closedOwnerTabId], timing);
      })().then(plan => { workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: true, ...plan }); })
        .catch(error => { workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: false, error: error.message }); }); return true;
    }
    storageWriter.providerLibrary('kindle')
      .then((database) => {
        const selectionEnd = timing?.begin('candidate_selection'); let plan;
        try { plan = kindleContentsPlan(database, request.mode ?? 'scan'); } finally { selectionEnd?.(); }
        workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: true, ...plan });
      })
      .catch((error) => { workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: false, error: error.message }); });
    return true;
  }

  if (request?.type === 'REPARSE_KINDLE_CONTENTS') {
    if (!isProviderImportPage('kindle', sender.url)) {
      sendResponse({ ok: false, error: 'Saved Kindle statements can be reprocessed only from the signed-in Kindle library page.' }); return undefined;
    }
    const timing = contentsTiming(request, 'reparse'); const workerEnd = timing?.begin('worker_total');
    storageWriter.execute('reparseKindleContents', [request.entries], timing).then(() => { workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: true }); })
      .catch(error => { workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: false, error: error.message }); }); return true;
  }

  if (request?.type === 'SAVE_KINDLE_COMIC_CONTENTS') {
    if (!isProviderImportPage('kindle', sender.url) || request.refresh && (!sender.url.includes('/hz/mycd/') || !Number.isInteger(sender.tab?.id))) {
      sendResponse({ ok: false, error: 'Kindle contents can be saved only from the signed-in Kindle library page.' });
      return undefined;
    }
    const timing = contentsTiming(request, 'network'); const workerEnd = timing?.begin('worker_total');
    const operation = request.refresh ? 'commitKindleContentsRefresh' : 'saveKindleComicContents';
    const args = request.refresh ? [request.entries, request.refresh.runRef, request.refresh.leaseRef, sender.tab?.id] : [request.entries];
    storageWriter.execute(operation, args, timing)
      .then(result => { workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: true, ...(request.refresh ? { refresh: result } : {}) }); })
      .catch(error => { workerEnd?.(); timedContentsResponse(timing, sendResponse, { ok: false, error: error.message }); });
    return true;
  }

  if (request?.type === 'FANDANGO_IMPORT_STATE') {
    const key = fandangoImportKey(sender);
    if (!key || !isFandangoPage(sender.url)) {
      sendResponse({ ok: false, error: 'Fandango import state is available only in the signed-in Fandango tab.' });
      return undefined;
    }
    if (request.action === 'get') {
      storageReady.then(() => chrome.storage.session.get(key))
        .then((values) => sendResponse({ ok: true, state: values[key] ?? null }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (request.action === 'set' && request.state && typeof request.state === 'object') {
      storageReady.then(() => chrome.storage.session.set({ [key]: validateFandangoState(request.state) }))
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    if (request.action === 'clear') {
      storageReady.then(() => chrome.storage.session.remove(key))
        .then(() => sendResponse({ ok: true }))
        .catch((error) => sendResponse({ ok: false, error: error.message }));
      return true;
    }
    sendResponse({ ok: false, error: 'Invalid Fandango import-state request.' });
    return undefined;
  }

  if (request?.type === 'MATCH_ITEMS') {
    const end = queryDiagnostics.begin('internal_query'), respond = sendResponse;
    sendResponse = value => { try { respond(value); } finally { end(); } };
    if (!isOwnExtensionPage(sender.url)) {
      sendResponse({ ok: false, error: 'Library comparisons are accepted only from Galactic Library pages.' });
      return undefined;
    }
    answerFromRecords({ ...request, apiVersion: request.apiVersion ?? 1 }).then(found => found ?? storageWriter.getQueryDatabase()
      .then(database => handleExternalApiRequestAsync(database, { ...request, apiVersion: request.apiVersion ?? 1 }, { cacheImmutableRecords: true, cacheCommittedProjection: true }))).then(sendResponse)
      .catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (request?.type === 'GL_PROVIDER_UI_TIMING') {
    if (isKnownProvider(request.provider) && isProviderImportPage(request.provider, sender.url) && contentsPerformance.clean(request.timing)?.kind === 'provider') providerTimings.add(request.timing);
    sendResponse({ ok: true }); return undefined;
  }
  if (request?.type === 'GET_PROVIDER_PROFILE_HINT') {
    if (request.provider !== 'kobo' || !isProviderImportPage('kobo', sender.url)) { sendResponse({ ok: false }); return undefined; }
    const timing = providerTiming(request);
    storageWriter.getProviderProfileHint('kobo', timing).then(hint => providerResponse(timing, sendResponse, { ok: true, hint })).catch(() => providerResponse(timing, sendResponse, { ok: false })); return true;
  }
  // Provider panel preferences: minimized and help disclosure, one pair per provider. Provider pages cannot read
  // library storage, so they ask here, for the provider whose page asks.
  if (request?.type === 'GET_PROVIDER_PANEL_STATE' || request?.type === 'SET_PROVIDER_PANEL_STATE') {
    if (sender.id !== chrome.runtime.id || !isKnownProvider(request.provider) || !isProviderImportPage(request.provider, sender.url)) { sendResponse({ ok: false }); return undefined; }
    const keys = { minimized: 'galacticLibraryPanelState:' + request.provider, helpOpen: 'galacticLibraryPanelHelp:' + request.provider };
    if (request.type === 'GET_PROVIDER_PANEL_STATE') {
      chrome.storage.local.get(Object.values(keys)).then(saved => sendResponse({ ok: true, minimized: saved[keys.minimized] === true, helpOpen: saved[keys.helpOpen] === true })).catch(() => sendResponse({ ok: false }));
      return true;
    }
    const fields = Object.fromEntries(Object.keys(keys).filter(field => typeof request[field] === 'boolean').map(field => [field, request[field]]));
    if (!Object.keys(fields).length) { sendResponse({ ok: false }); return undefined; }
    chrome.storage.local.set(Object.fromEntries(Object.entries(fields).map(([field, value]) => [keys[field], value]))).then(() => {
      sendResponse({ ok: true });
      // Other open pages show the change too; only this provider's panels act on it.
      Promise.resolve(chrome.tabs?.query?.({})).then(tabs => {
        for (const tab of tabs ?? []) if (Number.isInteger(tab.id) && tab.id !== sender.tab?.id)
          Promise.resolve(chrome.tabs.sendMessage(tab.id, { type: 'GL_PROVIDER_PANEL_STATE_CHANGED', provider: request.provider, ...fields })).catch(() => { });
      }).catch(() => { });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }
  if (request?.type === 'GET_PROVIDER_DIAGNOSTICS_SETTING') {
    if (sender.id !== chrome.runtime.id || !isKnownProvider(request.provider) || !isProviderImportPage(request.provider, sender.url)) { sendResponse({ ok: false }); return undefined; }
    storageWriter.getProviderDiagnosticsEnabled().then(enabled => sendResponse({ ok: true, enabled })).catch(() => sendResponse({ ok: false })); return true;
  }
  if (['GET_PROVIDER_SYNC_STATE', 'GET_PROVIDER_PROFILE'].includes(request?.type)) {
    if (!isKnownProvider(request.provider) || !isProviderImportPage(request.provider, sender.url)) {
      sendResponse({ ok: false, error: 'Sync state is available only from the matching signed-in provider site.' });
      return undefined;
    }
    const timing = providerTiming(request), end = timing?.begin(request.type === 'GET_PROVIDER_PROFILE' ? 'provider_profile' : 'provider_start');
    const reply = value => { end?.(); providerResponse(timing, sendResponse, value); };
    const startRead = () => request.beginScan === true
      ? ((request.confirmed === true || request.rememberedProfile === true) && Number.isInteger(sender.tab?.id)
        ? storageWriter.execute('beginProviderScan', [request.provider, request.profileLabel, request.mode, request.switchProfile, sender.tab.id, request.profileId, request.confirmed !== true && request.rememberedProfile === true, request.sourceAccountFingerprint, request.confirmed === true && request.confirmAccountReplace === true], timing)
        : Promise.reject(new Error('Confirm that the signed-in account matches the profile label.')))
      : (request.type === 'GET_PROVIDER_PROFILE' || request.provider === 'kobo' ? storageWriter.getProviderDatabase(request.provider, { beginSpan: stage => timing?.begin(stage) }) : storageWriter.providerLibrary(request.provider)).then(database => ({ database }));
    const read = needsOptionalProviderSiteAccess(request.provider, sender.url)
      ? requireProviderSiteAccess(request.provider, sender.url, chrome).then(startRead)
      : startRead();
    read.then(({ database, scanToken, forceFull, scanReason, profileLabel, profileId }) => {
      const activeId = profileId ?? database.providers?.[request.provider]?.activeProfileId;
      const state = database.providerProfiles?.[activeId]?.state ?? {};
      if (request.type === 'GET_PROVIDER_PROFILE') {
        const profile = database.providerProfiles?.[activeId], profiles = Object.values(database.providerProfiles ?? {}).filter(p => p.provider === request.provider);
        if (request.provider === 'kobo') storageWriter.rememberProviderProfileHints(database).catch(() => { });
        reply({
          ok: true, profileLabel: profile?.nickname ?? '', profileId: activeId,
          reuseAllowed: profiles.length === 1 && profile?.state.connected === true && Boolean(profile.state.lastSync),
          profiles: profiles.map(p => ({ profileId: p.profileId, nickname: p.nickname }))
        }); return;
      }
      const steamApplications = request.provider === 'steam' ? state.syncState?.applications : null;
      const pendingSteamIds = new Set((steamApplications?.issues ?? []).map(issue => issue.appId));
      const communityCheckedIds = new Set(steamApplications?.communityCheckedAppIds ?? []);
      const knownCommunityAuxiliary = (steamApplications?.issues ?? []).filter(issue => issue.kind === 'unsupported' && communityCheckedIds.has(issue.appId));
      const knownProviderItemIds = Object.values(database.providerItems)
        .filter((item) => item.provider === request.provider && item.profileId === activeId)
        .map((item) => item.providerItemId)
        .filter(id => Boolean(id) && !pendingSteamIds.has(id))
        .slice(0, 50000);
      // Only the explicit Audible purchase preview needs saved title labels.
      // Normal sync/diagnostic reads retain their existing minimal response.
      let knownItemTitles;
      if (request.provider === 'audible' && request.includePurchaseTitles === true && /^\/account\/purchase-history\/?$/u.test(new URL(sender.url).pathname)) {
        const titles = new Map(), conflicts = new Set();
        for (const item of Object.values(database.providerItems)) {
          if (item.provider !== 'audible' || item.profileId !== activeId || item.mediaType !== 'audiobook' || !/^[A-Z0-9]{10}$/u.test(item.providerItemId) || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 500) continue;
          if (titles.has(item.providerItemId) && titles.get(item.providerItemId) !== item.title) conflicts.add(item.providerItemId);
          titles.set(item.providerItemId, item.title);
        }
        knownItemTitles = Object.fromEntries([...titles].filter(([id]) => !conflicts.has(id)).slice(0, 50000));
      }
      let completedPurchaseKeys = null, unresolvedPurchaseKeys = null;
      if (request.provider === 'storybundle') {
        if (Array.isArray(state.syncState?.completedPurchaseKeys)) {
          completedPurchaseKeys = storyBundleSyncState(state.syncState).completedPurchaseKeys;
          unresolvedPurchaseKeys = storyBundleSyncState(state.syncState).unresolvedPurchaseKeys ?? [];
        } else if (Boolean(state.fullSyncAt)) {
          // Clean pre-checkpoint library: fullSyncAt proves every saved purchase
          // completed with 0 unresolved items, so storyBundleOrigins is safe
          // provenance without requiring a redundant Full Rescan.
          completedPurchaseKeys = [...new Set(Object.values(database.providerItems)
            .filter(item => item.provider === 'storybundle' && item.profileId === activeId)
            .flatMap(item => (Array.isArray(item.metadata?.storyBundleOrigins) ? item.metadata.storyBundleOrigins : [])
              .filter(origin => typeof origin?.title === 'string' && origin.title.trim())
              .map(origin => `${origin.title.replace(/\s+/gu, ' ').trim()}\u0000${origin.acquiredAt ?? ''}`)))].slice(0, 50000);
          unresolvedPurchaseKeys = [];
        } else {
          completedPurchaseKeys = [];
          unresolvedPurchaseKeys = [];
        }
      }
      reply({
        ok: true,
        scanToken, forceFull: forceFull === true, scanReason, profileLabel, profileId: activeId,
        hasFullBaseline: Boolean(state.fullSyncAt) && !forceFull,
        ...(['fanatical', 'humble', 'gog', 'kindle', 'storybundle'].includes(request.provider) ? { hasAcquisitionBaseline: !forceFull && !providerScanMode(request.provider, state, 'incremental').forceFull } : {}),
        lastSuccessfulSyncAt: String(state.quickSyncAt ?? state.fullSyncAt ?? ''),
        syncState: forceFull && request.provider !== 'kobo' ? {} : request.provider === 'humble'
          ? {
            ...humbleSyncState(state.syncState), refreshPurchaseIds: [...new Set([...(state.syncState?.failedPurchaseIds ?? []), ...Object.values(database.providerItems)
              .filter(item => item.provider === 'humble' && item.profileId === activeId && item.metadata?.entitlement === 'third-party-key'
                && (item.metadata.keyStatus !== 'revealed' || item.metadata.expiresAt && Date.parse(item.metadata.expiresAt) <= Date.now()))
              .map(item => item.metadata.purchaseId).filter(Boolean)])].slice(0, 50000)
          }
          : request.provider === 'fanatical'
            ? fanaticalSyncState(state.syncState)
            : { knownProviderItemIds, ...(request.provider === 'steam' ? { knownPackageIds: state.syncState?.applications?.packageIds ?? [], knownPackageAppIds: state.syncState?.applications?.packageAppIds ?? [], knownCommunityCheckedAppIds: [...communityCheckedIds], knownCommunityAuxiliary } : {}), ...(completedPurchaseKeys ? { completedPurchaseKeys, knownBundleKeys: completedPurchaseKeys, unresolvedPurchaseKeys } : {}), ...(['gog', 'amazon-video', 'amazon-games', 'kindle', 'fandango-at-home', 'audible', 'kobo'].includes(request.provider) ? { listingIncomplete: state.syncState?.listingIncomplete === true, ...(request.provider === 'gog' ? { knownPackIds: state.syncState?.knownPackIds ?? [], unlistedOwnedIds: state.syncState?.unlistedOwnedIds ?? [], unresolvedOwnedIds: state.syncState?.unresolvedOwnedIds ?? [] } : {}), ...(request.provider === 'kobo' ? { pendingKoboScopes: state.syncState?.pendingKoboScopes ?? [], requiredKoboScopes: koboRequiredScopes(database, activeId) } : {}) } : {}), ...(request.provider === 'amazon-games' ? { pendingWindows: state.syncState?.pendingWindows ?? [] } : {}), ...(request.provider === 'audible' && state.syncState?.audibleHistory ? { audibleHistory: state.syncState.audibleHistory } : {}), ...(knownItemTitles ? { knownItemTitles } : {}) }
      });
    })
      .catch((error) => reply({ ok: false, error: error.message, ...accountResolution(error) }));
    return true;
  }

  if (request?.type === 'REPORT_PROVIDER_SCAN_FAILURE') {
    if (!isKnownProvider(request.provider) || !isProviderImportPage(request.provider, sender.url) || !sender.tab?.id) { sendResponse({ ok: false, error: 'Scan failures are accepted only from the matching provider tab.' }); return undefined; }
    const reportFail = () => storageWriter.failProviderScan(request.provider, request.scanToken, sender.tab.id, request.failure);
    (needsOptionalProviderSiteAccess(request.provider, sender.url) ? requireProviderSiteAccess(request.provider, sender.url, chrome).then(reportFail) : reportFail())
      .then(recorded => sendResponse({ ok: true, recorded })).catch(error => sendResponse({ ok: false, error: error.message })); return true;
  }
  if (!['IMPORT_PROVIDER_ITEMS', 'COMMIT_PROVIDER_SCAN'].includes(request?.type)) return undefined;
  if (!isKnownProvider(request.provider) || !isProviderImportPage(request.provider, sender.url)) {
    sendResponse({ ok: false, error: 'Imports are accepted only from the matching signed-in provider site.' });
    return undefined;
  }
  if (['nintendo', 'playstation', 'xbox'].includes(request.provider) && request.type !== 'COMMIT_PROVIDER_SCAN') {
    sendResponse({ ok: false, error: 'Console imports require a confirmed account-bound scan.' }); return undefined;
  }
  if (request.provider === 'manning' && (request.type !== 'COMMIT_PROVIDER_SCAN' || request.mode !== 'full')) {
    sendResponse({ ok: false, error: 'Start a confirmed ebook import from the Manning dashboard.' }); return undefined;
  }
  if (request.provider === 'storybundle' && (request.type !== 'COMMIT_PROVIDER_SCAN' || !['full', 'incremental'].includes(request.mode)
    || !Array.isArray(request.items) || (request.mode === 'full' && !request.items.length) || request.items.some(item =>
      item?.provider !== 'storybundle' || item.mediaType !== 'book' || item.ownership !== 'owned' ||
      !/^\d{1,15}$/u.test(item.providerItemId ?? '') || !Array.isArray(item.metadata?.storyBundleOrigins) || !item.metadata.storyBundleOrigins.length))) {
    sendResponse({ ok: false, error: 'Start a confirmed import from the signed-in StoryBundle account and check its purchase pages.' }); return undefined;
  }
  if (request.provider === 'neon-ichiban' && (request.type !== 'COMMIT_PROVIDER_SCAN' || !['full', 'incremental'].includes(request.mode)
    || !Array.isArray(request.items) || (request.mode === 'full' && !request.items.length) || request.items.some(item =>
      item?.provider !== 'neon-ichiban' || item.mediaType !== 'book' || item.ownership !== 'owned' ||
      !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u.test(item.providerItemId ?? '')))) {
    sendResponse({ ok: false, error: 'Start a confirmed import from the signed-in Neon Ichiban My Collection page.' }); return undefined;
  }
  if (request.provider === 'izneo' && (request.type !== 'COMMIT_PROVIDER_SCAN' || !['full', 'incremental'].includes(request.mode)
    || !Array.isArray(request.items) || (request.mode === 'full' && !request.items.length) || request.items.some(item =>
      item?.provider !== 'izneo' || item.mediaType !== 'book' || !['owned', 'subscription', 'unknown'].includes(item.ownership) ||
      !/^\d{1,12}$/u.test(item.providerItemId ?? '') || item.metadata?.source !== 'izneo-library'))) {
    sendResponse({ ok: false, error: 'Start a confirmed import from the signed-in Izneo library page.' }); return undefined;
  }
  const incrementalProvider = request.mode === 'incremental' && ['humble', 'fanatical', 'steam', 'gog', 'kindle', 'amazon-games', 'audible', 'libro-fm', 'storybundle', 'neon-ichiban', 'izneo', 'kobo', 'amazon-video', 'fandango-at-home', 'playstation', 'xbox', 'nintendo'].includes(request.provider);
  if (!Array.isArray(request.items) || request.items.length > 50000) {
    sendResponse({ ok: false, error: 'The provider did not provide a valid game list.' });
    return undefined;
  }
  if (request.provider === 'manning' && (!request.items.length || request.items.some(item =>
    item?.provider !== 'manning' || item.mediaType !== 'book' || item.ownership !== 'owned'
    || !/^[a-z0-9-]{1,200}$/u.test(item.providerItemId ?? '')
    || item.metadata?.source !== 'manning-dashboard'
    || item.metadata.detailUrl !== 'https://www.manning.com/books/' + item.providerItemId
    || !Array.isArray(item.metadata.formats) || !item.metadata.formats.length
    || item.metadata.formats.some(format => format !== 'epub' && format !== 'pdf')))) {
    sendResponse({ ok: false, error: 'Manning did not provide valid downloadable ebook records.' }); return undefined;
  }
  const source = request.provider === 'izneo' ? 'izneo-library' : request.provider === 'neon-ichiban' ? 'neon-ichiban-collection' : request.provider === 'storybundle' ? 'storybundle-library' : request.provider === 'manning' ? 'manning-dashboard' : request.provider === 'xbox' ? 'xbox-web-library' : request.provider === 'playstation' ? 'playstation-web-purchased-library' : request.provider === 'nintendo' ? 'nintendo-virtual-game-cards' : request.provider === 'steam'
    ? 'steam-store-browse-items'
    : request.provider === 'gog'
      ? 'gog-account-library'
      : request.provider === 'epic'
        ? 'epic-store-library'
        : request.provider === 'amazon-games'
          ? 'amazon-games-collection'
          : request.provider === 'audible'
            ? 'audible-library-page'
            : request.provider === 'libro-fm'
              ? 'libro-fm-library'
              : request.provider === 'kindle'
              ? 'amazon-kindle-content-library'
              : request.provider === 'amazon-video'
                ? 'amazon-prime-video-purchases-library'
                : request.provider === 'fandango-at-home'
                  ? 'fandango-at-home-library'
                  : request.provider === 'kobo'
                    ? 'kobo-my-books-library'
                    : request.provider === 'fanatical'
                      ? 'fanatical-order-history'
                      : 'humble-purchase-library';
  const now = new Date().toISOString();
  const syncDetails = request.provider === 'humble'
    ? {
      source,
      syncMode: incrementalProvider ? 'incremental' : 'full',
      ...(incrementalProvider ? { quickSyncAt: now } : { fullSyncAt: now }),
      syncState: humbleSyncState(request.syncState)
    }
    : request.provider === 'fanatical'
      ? {
        source,
        syncMode: incrementalProvider ? 'incremental' : 'full',
        ...(incrementalProvider ? { quickSyncAt: now } : { fullSyncAt: now }),
        syncState: fanaticalSyncState(request.syncState)
      }
      : {
        source,
        syncMode: incrementalProvider ? 'incremental' : 'full',
        ...(incrementalProvider ? { quickSyncAt: now } : { fullSyncAt: now })
      };
  if (request.provider === 'steam' && request.syncState !== undefined) syncDetails.syncState = request.syncState;
  if (request.provider === 'gog' && request.syncState !== undefined) syncDetails.syncState = gogSyncState(request.syncState);
  if (request.provider === 'storybundle' && request.syncState !== undefined) syncDetails.syncState = storyBundleSyncState(request.syncState);
  if (request.provider === 'audible' && request.audibleHistory !== undefined) syncDetails.audibleHistory = request.audibleHistory;
  if (request.provider === 'audible') syncDetails.marketplace = resolveAudibleMarketplace(sender?.url)?.code ?? (typeof request.marketplace === 'string' ? request.marketplace : 'us');
  if (request.scanDiagnostics !== undefined) {
    const raw = request.scanDiagnostics;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.incomplete !== undefined && typeof raw.incomplete !== 'boolean' || ['failedRequestCount', 'retries'].some(key => raw[key] !== undefined && (!Number.isSafeInteger(raw[key]) || raw[key] < 0 || raw[key] > 100000))) { sendResponse({ ok: false, error: 'Invalid sync diagnostics.' }); return undefined; }
    syncDetails.scanDiagnostics = { failedRequestCount: raw.failedRequestCount ?? 0, incomplete: raw.incomplete === true, ...(raw.retries !== undefined ? { retries: raw.retries } : {}), coverageLimit: raw.arrayOnly === true ? 'array-only-index-without-total' : '' };
  }
  const timing = providerTiming(request), end = timing?.begin('provider_finish');
  const reply = value => { end?.(); providerResponse(timing, sendResponse, value); };
  const runImport = () => request.type === 'COMMIT_PROVIDER_SCAN'
    ? storageWriter.execute('commitProviderScan', [request.provider, request.items, syncDetails, request.snapshot, request.scanToken, sender.tab?.id, ['kobo', 'nintendo'].includes(request.provider), request.sourceAccountFingerprint], timing)
    : storageWriter.importUnscopedProviderItems(request.provider, request.items, syncDetails, request.snapshot);
  (needsOptionalProviderSiteAccess(request.provider, sender.url)
    ? requireProviderSiteAccess(request.provider, sender.url, chrome).then(runImport)
    : runImport())
    .then(async (result) => {
      const database = result.database ?? result;
      if (request.provider === 'epic') await epicAuthDiagnostics.committed(request, sender, syncDetails.syncMode).catch(() => { });
      reply({
        ok: true,
        gameCount: database.providers[request.provider].itemCount,
        addOnCount: database.providers[request.provider].addOnCount ?? 0,
        audiobookCount: database.providers[request.provider].audiobookCount ?? 0,
        ...(request.provider === 'audible' ? { ownership: Object.values(database.providerItems).filter(i => i.provider === 'audible' && i.profileId === database.providers.audible.activeProfileId).reduce((counts, i) => { const state = effectiveOwnershipRecord(i, database).ownership; counts[state] = (counts[state] ?? 0) + 1; return counts; }, {}) } : {}),
        softwareCount: database.providers[request.provider].softwareCount ?? 0,
        bookCount: database.providers[request.provider].bookCount ?? 0,
        movieCount: database.providers[request.provider].movieCount ?? 0,
        tvCount: database.providers[request.provider].tvCount ?? 0,
        ...(request.provider === 'amazon-video' ? { savedCount: database.providers[request.provider].syncHealth?.differences?.observed } : {}),
        ...(request.provider === 'fanatical' ? { purchaseOriginLimit: database.providers.fanatical.syncHealth?.coverageLimit === 'fanatical-purchase-origin-limit', savedCount: database.providers.fanatical.syncHealth?.differences?.observed } : {}),
        ...(request.provider === 'amazon-games' ? { savedCount: database.providers[request.provider].syncHealth?.differences?.observed, listingIncomplete: database.providers[request.provider].syncState?.listingIncomplete === true } : {}),
        linkedAddOnCount: database.providers[request.provider].linkedAddOnCount ?? 0,
        ...(request.provider === 'kobo' ? { changes: result.scanResult?.changes ?? database.providers.kobo.syncHealth?.differences, ownership: result.scanResult?.ownership, checkedAt: result.scanResult?.checkedAt } : {}),
        ...(request.provider === 'nintendo' ? { persistence: result.scanResult?.metadataOnly ? 'metadata-only' : 'catalog-saved' } : {}),
        ...(['steam', 'epic', 'playstation', 'xbox', 'audible', 'nintendo', 'kindle'].includes(request.provider) ? { changes: database.providers[request.provider].syncHealth?.differences } : {}),
        syncedAt: database.providers[request.provider].lastSync
      });
    })
    .catch((error) => reply({ ok: false, error: error.message, ...accountResolution(error) }));
  return true;
});

chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
  if (request?.type?.startsWith('GH_PURCHASE_')) return false;
  if (['MATCH_ITEMS_DIAGNOSTIC_CALLBACK', 'MATCH_ITEMS_DIAGNOSTIC_RENDER'].includes(request?.type)) {
    const observed = contentsPerformance.now(), callback = request.diagnosticCallbackEpochMs, id = request.diagnosticLookupId;
    storageWriter.getQueryAllowedExternalClientIds().then(allowed => {
      const original = companionCallbacks.get(id);
      if (request.apiVersion !== 1 || !sender.id || !allowed.includes(sender.id) || !original || original.sender !== sender.id || !Number.isFinite(callback) || callback < original.start || callback > observed + 1000 || observed - original.responded > 60000) { sendResponse({ ok: false }); return; }
      workerLifecycle.observe(request.type === 'MATCH_ITEMS_DIAGNOSTIC_RENDER' ? 'companion_diagnostic_render' : 'companion_diagnostic_callback');
      if (request.type === 'MATCH_ITEMS_DIAGNOSTIC_RENDER') {
        if (original.rendered) { sendResponse({ ok: false }); return; } original.rendered = true;
        companionTimings.annotate(id, [], request.diagnosticHb); sendResponse({ ok: true, apiVersion: 1 }); return;
      }
      if (original.callback) { sendResponse({ ok: false }); return; } original.callback = callback;
      companionTimings.annotate(id, [{ stage: 'client_round_trip', attempt: 0, startMs: 0, durationMs: callback - original.start }, { stage: 'response_transport', attempt: 0, startMs: original.responded - original.start, durationMs: Math.max(0, callback - original.responded) }]);
      sendResponse({ ok: true, apiVersion: 1 });
    }).catch(() => sendResponse({ ok: false })); return true;
  }
  const entered = contentsPerformance.now(), sent = request?.diagnosticSentEpochMs;
  let authorizedCompanion = false, completedCompanion = false;
  const deliver = sendResponse;
  sendResponse = value => { try { deliver(value); } finally { if (authorizedCompanion && !completedCompanion) { completedCompanion = true; workerLifecycle.completed(request?.type); } } };
  const explicit = contentsPerformance.validId(request?.diagnosticLookupId);
  const diagnosticId = explicit ? request.diagnosticLookupId : request?.type === 'MATCH_ITEMS' && entered < contentsDiagnosticUntil ? 'lookup-' + companionDiagnosticPrefix + '-' + String(++companionDiagnosticSequence).padStart(3, '0') : null;
  const timing = contentsPerformance.trace(diagnosticId, 'companion', undefined, explicit && Number.isFinite(sent) && sent <= entered && entered - sent <= 60000 ? sent : null);
  if (timing) { timing.worker = queryDiagnostics.worker; timing.workerStartedEpochMs = queryDiagnostics.startedEpochMs; timing.client = request.diagnosticHb; timing.work = Object.fromEntries(['snapshot', 'index', 'execution'].map(phase => [phase, { cpuMs: 0, waitMs: 0, maxWaitMs: 0, yields: 0 }])); }
  if (timing && Array.isArray(request.items) && request.items.length <= 500) { timing.requestItemCount = request.items.length; timing.requestContentsCount = Math.min(20000, request.items.reduce((total, item) => total + (Array.isArray(item?.contents) ? item.contents.length : 0), 0)); }
  let workPhase = 'index', longWaitCount = 0;
  const endActivity = request?.type === 'MATCH_ITEMS' ? queryDiagnostics.begin('query') : () => { };
  if (timing) timing.scheduling = { yields: 0, maxSliceMs: 0, cpuMs: 0, waitMs: 0, maxWaitMs: 0 };
  if (timing && timing.start < entered) timing.events.push({ stage: 'handler_delay', attempt: 0, startMs: 0, durationMs: entered - timing.start });
  let endStage = timing?.begin('query_authorization');
  const respond = value => {
    endStage?.(); endStage = null;
    const end = timing?.begin('response_dispatch');
    if (explicit && timing) { companionCallbacks.set(timing.id, { sender: sender.id, start: timing.start, responded: contentsPerformance.now() }); if (companionCallbacks.size > 50) companionCallbacks.delete(companionCallbacks.keys().next().value); }
    try { sendResponse(explicit && timing ? { ...value, performance: contentsPerformance.clean(timing.finish()) } : value); }
    finally { end?.(); endActivity(); if (timing) companionTimings.add(timing.finish()); }
  };
  storageWriter.getQueryAllowedExternalClientIds()
    .then((allowedIds) => {
      endStage?.(); endStage = null;
      if (!sender.id || !allowedIds.includes(sender.id)) {
        respond({ ok: false, error: 'This extension is not allowed to use the Galactic Library API.' });
        return null;
      }
      if (!allowedCompanionOperation(sender.id, request?.type)) { respond({ ok: false, error: 'Unsupported or unauthorized Galactic Library API operation.' }); return null; }
      authorizedCompanion = true; workerLifecycle.observe('external_started:' + request?.type);
      if (request?.type === 'GET_APPEARANCE') {
        if (request.apiVersion !== 1) { respond({ ok: false, apiVersion: 1, error: 'Unsupported Galactic Library API version.' }); return null; }
        return appearanceService.get().then(value => { respond({ ok: true, apiVersion: 1, appearance: { mode: value.appearance.mode } }); return null; });
      }
      if (request?.type === 'OPEN_REVIEW') {
        if (request.apiVersion !== 1) { sendResponse({ ok: false, apiVersion: 1, error: 'Unsupported Galactic Library API version.' }); return null; }
        return chrome.runtime.openOptionsPage().then(() => sendResponse({ ok: true, apiVersion: 1 }), () => sendResponse({ ok: false, apiVersion: 1, error: 'Could not open Galactic Library options.' }));
      }
      if (['BEGIN_ENTITLEMENT_FEED', 'APPEND_ENTITLEMENT_FEED', 'COMMIT_ENTITLEMENT_FEED', 'REMOVE_ENTITLEMENT_FEED'].includes(request?.type)) {
        if (request.apiVersion !== 1) { sendResponse({ ok: false, error: 'Unsupported Galactic Library API version.' }); return null; }
        const operation = request.type === 'BEGIN_ENTITLEMENT_FEED' ? storageWriter.beginCompanionFeed(sender.id, request, true) : request.type === 'APPEND_ENTITLEMENT_FEED' ? storageWriter.appendCompanionFeed(sender.id, request.uploadToken, request.offset, request.entries, true) : request.type === 'COMMIT_ENTITLEMENT_FEED' ? storageWriter.commitCompanionFeed(sender.id, request.uploadToken, true) : storageWriter.removeCompanionFeed(sender.id, true);
        return operation.then(result => sendResponse({ ok: true, apiVersion: 1, ...result }), () => sendResponse({ ok: false, apiVersion: 1, error: 'Reminder transfer did not complete. Check the active Humble profile, batch order and storage; prior reminders were retained.' }));
      }
      endStage = timing?.begin('query_snapshot');
      const beginSpan = stage => timing?.begin(stage);
      return answerFromRecords(request).then(found => { if (found) { respond(found); return null; } return storageWriter.getQueryDatabase({ beginSpan, onValidationSlice: (duration, yielded) => { if (timing) { timing.work.snapshot.cpuMs += duration; timing.work.snapshot.yields += Number(yielded); } }, onValidationWait: duration => { if (timing) { timing.work.snapshot.waitMs += duration; timing.work.snapshot.maxWaitMs = Math.max(timing.work.snapshot.maxWaitMs, duration); if (duration >= 50 && longWaitCount++ < 16) timing.events.push({ stage: 'validation_yield_wait', attempt: 0, startMs: Math.max(0, contentsPerformance.now() - timing.start - duration), durationMs: duration }); } } }).then(async database => {
        if (timing) timing.snapshotSequence = committedSnapshotSequence(database);
        endStage?.(); endStage = null;
        const result = await handleExternalApiRequestAsync(database, request, { cacheImmutableRecords: true, cacheCommittedProjection: true, beginSpan, onStage: stage => { if (stage === 'matching_execution') workPhase = 'execution'; endStage?.(); endStage = timing?.begin(stage); }, onSlice: (duration, yielded) => { if (timing) { timing.scheduling.yields += Number(yielded); timing.scheduling.maxSliceMs = Math.max(timing.scheduling.maxSliceMs, duration); timing.scheduling.cpuMs += duration; timing.work[workPhase].cpuMs += duration; timing.work[workPhase].yields += Number(yielded); } }, onWait: duration => { if (timing) { timing.scheduling.waitMs += duration; timing.scheduling.maxWaitMs = Math.max(timing.scheduling.maxWaitMs, duration); timing.work[workPhase].waitMs += duration; timing.work[workPhase].maxWaitMs = Math.max(timing.work[workPhase].maxWaitMs, duration); if (duration >= 50 && longWaitCount++ < 16) timing.events.push({ stage: 'matching_yield_wait', attempt: 0, startMs: Math.max(0, contentsPerformance.now() - timing.start - duration), durationMs: duration }); } } });
        respond(result);
      }); });
    })
    .catch(() => respond({ ok: false, error: 'The Galactic Library API is unavailable. Open Galactic Library to check its storage.' }));
  return true;
});

registerLibraryService({ writer: existingWriter, area: privateArea, ready: storageReady, onPurchaseSyncInvalidated: events => purchaseSync?.notifyInvalidated(events), onPurchases: () => observePurchaseSync() });
