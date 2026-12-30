// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Reusable optional host-permission and dynamic content-script infrastructure
// for upcoming providers and international marketplaces.

import { AUDIBLE_MARKETPLACES } from './provider-i18n.js';

export const OPTIONAL_SCRIPT_PREFIX = 'gl-opt-';

const AUDIBLE_OPTIONAL_SCRIPTS = Object.freeze([
  'shared/theme.js',
  'src/providers/floating-panel.js',
  'src/providers/provider-snapshot.js',
  'src/providers/metadata.js',
  'src/providers/audible.js',
  'src/providers/audible-content.js'
]);
const AUDIBLE_OPTIONAL_CSS = Object.freeze(['shared/theme.css']);
const LIBRO_FM_OPTIONAL_SCRIPTS = Object.freeze([
  'shared/theme.js',
  'src/providers/floating-panel.js',
  'src/providers/provider-snapshot.js',
  'src/providers/metadata.js',
  'src/providers/libro-fm.js',
  'src/providers/libro-fm-content.js'
]);

function freezeTarget(entry) {
  return Object.freeze({
    ...entry,
    origins: Object.freeze([...entry.origins]),
    matches: Object.freeze([...entry.matches]),
    js: Object.freeze([...entry.js]),
    css: Object.freeze([...(entry.css ?? [])])
  });
}

function audibleOptionalTarget(code, host, label) {
  const origin = `https://${host}`;
  return freezeTarget({
    id: `${OPTIONAL_SCRIPT_PREFIX}audible-${code}`,
    provider: 'audible',
    marketplace: code,
    label,
    origin,
    origins: [`${origin}/*`],
    matches: [`${origin}/*`],
    js: AUDIBLE_OPTIONAL_SCRIPTS,
    css: AUDIBLE_OPTIONAL_CSS,
    runAt: 'document_idle',
    world: 'ISOLATED',
    validationLevel: AUDIBLE_MARKETPLACES.find(marketplace => marketplace.code === code).validationLevel
  });
}

// Declarative registry of optional provider/marketplace targets.
// Existing 15 default providers remain static in manifest.json and are never
// listed here so upgrades from 1.4.0 introduce zero mandatory permission prompts.
export const OPTIONAL_PROVIDER_TARGETS = Object.freeze([
  audibleOptionalTarget('fr', 'www.audible.fr', 'Audible France (audible.fr)'),
  audibleOptionalTarget('uk', 'www.audible.co.uk', 'Audible UK (audible.co.uk)'),
  audibleOptionalTarget('de', 'www.audible.de', 'Audible Germany (audible.de)'),
  audibleOptionalTarget('ca', 'www.audible.ca', 'Audible Canada (audible.ca)'),
  audibleOptionalTarget('au', 'www.audible.com.au', 'Audible Australia (audible.com.au)'),
  audibleOptionalTarget('jp', 'www.audible.co.jp', 'Audible Japan (audible.co.jp)'),
  audibleOptionalTarget('it', 'www.audible.it', 'Audible Italy (audible.it)'),
  audibleOptionalTarget('es', 'www.audible.es', 'Audible Spain (audible.es)'),
  audibleOptionalTarget('in', 'www.audible.in', 'Audible India (audible.in)'),
  audibleOptionalTarget('br', 'www.audible.com.br', 'Audible Brazil (audible.com.br)'),
  freezeTarget({
    id: `${OPTIONAL_SCRIPT_PREFIX}libro-fm`,
    provider: 'libro-fm',
    marketplace: null,
    label: 'Libro.fm (libro.fm)',
    origin: 'https://libro.fm',
    origins: ['https://libro.fm/*'],
    matches: ['https://libro.fm/user/library*'],
    js: LIBRO_FM_OPTIONAL_SCRIPTS,
    css: AUDIBLE_OPTIONAL_CSS,
    runAt: 'document_idle',
    world: 'ISOLATED',
    validationLevel: 'infrastructure-only'
  }),
  freezeTarget({
    id: 'gl-opt-storybundle', provider: 'storybundle', marketplace: null,
    label: 'StoryBundle (storybundle.com)', origin: 'https://storybundle.com',
    origins: ['https://storybundle.com/*'], matches: ['https://storybundle.com/users/*'],
    js: ['shared/theme.js','src/providers/floating-panel.js','src/providers/storybundle.js','src/providers/purchased-books-content.js'],
    css: ['shared/theme.css'], runAt: 'document_idle', world: 'ISOLATED', validationLevel: 'live-account-validated'
  }),
  freezeTarget({
    id: 'gl-opt-neon-ichiban', provider: 'neon-ichiban', marketplace: null,
    label: 'Neon Ichiban (neonichiban.com)', origin: 'https://neonichiban.com',
    origins: ['https://neonichiban.com/*'], matches: ['https://neonichiban.com/mycollection*'],
    js: ['shared/theme.js','src/providers/floating-panel.js','src/providers/neon-ichiban.js','src/providers/purchased-books-content.js'],
    css: ['shared/theme.css'], runAt: 'document_idle', world: 'ISOLATED', validationLevel: 'live-account-validated'
  }),
  freezeTarget({
    id: 'gl-opt-izneo', provider: 'izneo', marketplace: null,
    label: 'Izneo (izneo.com)', origin: 'https://www.izneo.com',
    origins: ['https://www.izneo.com/*'], matches: ['https://www.izneo.com/fr/bibliotheque*','https://www.izneo.com/en/library*','https://www.izneo.com/de/library*','https://www.izneo.com/de/bibliothek*','https://www.izneo.com/nl/library*','https://www.izneo.com/nl/bibliotheek*','https://www.izneo.com/it/library*','https://www.izneo.com/it/libreria*'],
    js: ['shared/theme.js','src/providers/floating-panel.js','src/providers/izneo.js','src/providers/purchased-books-content.js'],
    css: ['shared/theme.css'], runAt: 'document_idle', world: 'ISOLATED', validationLevel: 'live-account-validated'
  }),
  freezeTarget({
    id: 'gl-opt-steam-community', provider: 'steam', marketplace: null,
    label: 'Steam Community (steamcommunity.com)', origin: 'https://steamcommunity.com',
    origins: ['https://steamcommunity.com/*'], matches: [],
    js: [], css: [], runAt: 'document_idle', world: 'ISOLATED', validationLevel: 'live-account-validated'
  })
]);

const TARGET_BY_ID = new Map(OPTIONAL_PROVIDER_TARGETS.map((target) => [target.id, target]));
const TARGET_BY_ORIGIN = new Map(OPTIONAL_PROVIDER_TARGETS.map((target) => [target.origin, target]));

export function isOptionalHostPattern(pattern) {
  return typeof pattern === 'string' && /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+\/\*$/u.test(pattern);
}

export function getOptionalTarget(targetId, targets = OPTIONAL_PROVIDER_TARGETS) {
  if (typeof targetId !== 'string' || !targetId) return null;
  if (targets === OPTIONAL_PROVIDER_TARGETS) return TARGET_BY_ID.get(targetId) ?? null;
  return targets.find((entry) => entry.id === targetId) ?? null;
}

export function getOptionalTargetByOrigin(urlOrOrigin, targets = OPTIONAL_PROVIDER_TARGETS) {
  if (typeof urlOrOrigin !== 'string' || !urlOrOrigin) return null;
  let origin;
  try {
    origin = new URL(urlOrOrigin).origin;
  } catch {
    return null;
  }
  if (targets === OPTIONAL_PROVIDER_TARGETS) return TARGET_BY_ORIGIN.get(origin) ?? null;
  return targets.find((entry) => entry.origin === origin) ?? null;
}

export function listOptionalTargets({ provider = null, targets = OPTIONAL_PROVIDER_TARGETS } = {}) {
  return targets.filter((entry) => !provider || entry.provider === provider);
}

export function declaredOptionalOrigins(manifest) {
  if (!manifest || typeof manifest !== 'object') return [];
  const hostPatterns = Array.isArray(manifest.optional_host_permissions) ? manifest.optional_host_permissions : [];
  const legacyPatterns = Array.isArray(manifest.optional_permissions)
    ? manifest.optional_permissions.filter((entry) => typeof entry === 'string' && entry.includes('://'))
    : [];
  return [...new Set([...hostPatterns, ...legacyPatterns])];
}

export function isTargetDeclaredInManifest(target, manifest) {
  if (!target?.origins?.length) return false;
  const declared = new Set(declaredOptionalOrigins(manifest));
  return target.origins.every((origin) => isOptionalHostPattern(origin) && declared.has(origin));
}

export function contentScriptDefinition(target) {
  const definition = {
    id: target.id,
    matches: [...target.matches],
    js: [...target.js],
    runAt: target.runAt ?? 'document_idle',
    persistAcrossSessions: true
  };
  if (target.css?.length) definition.css = [...target.css];
  if (target.world && target.world !== 'ISOLATED') definition.world = target.world;
  return definition;
}

function sameStringList(left, right) {
  const a = Array.isArray(left) ? left : [];
  const b = Array.isArray(right) ? right : [];
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function registrationMatchesTarget(existing, target) {
  if (!existing || existing.id !== target.id) return false;
  const expected = contentScriptDefinition(target);
  const existingWorld = existing.world ?? 'ISOLATED';
  const expectedWorld = expected.world ?? 'ISOLATED';
  return sameStringList(existing.matches, expected.matches)
    && sameStringList(existing.js, expected.js)
    && sameStringList(existing.css ?? [], expected.css ?? [])
    && (existing.runAt ?? 'document_idle') === expected.runAt
    && existingWorld === expectedWorld
    && existing.persistAcrossSessions !== false;
}

export async function hasOptionalHostPermission(targetId, browser = globalThis.chrome, { targets = OPTIONAL_PROVIDER_TARGETS } = {}) {
  const target = getOptionalTarget(targetId, targets);
  if (!target) return { granted: false, target: null, reason: 'unknown-target' };
  if (typeof browser?.permissions?.contains !== 'function') {
    return { granted: false, target, reason: 'permissions-api-unavailable' };
  }
  try {
    const granted = Boolean(await browser.permissions.contains({ origins: [...target.origins] }));
    return { granted, target, reason: granted ? null : 'not-granted' };
  } catch (error) {
    return { granted: false, target, reason: 'permissions-check-failed', error: String(error?.message ?? error) };
  }
}

// Must be invoked directly from a user gesture (click/submit) in an extension
// page or popup. Never call from a background service worker.
export async function requestOptionalHostPermission(targetId, browser = globalThis.chrome, { targets = OPTIONAL_PROVIDER_TARGETS } = {}) {
  const target = getOptionalTarget(targetId, targets);
  if (!target) return { granted: false, denied: false, target: null, reason: 'unknown-target' };
  if (typeof browser?.permissions?.request !== 'function') {
    return { granted: false, denied: false, target, reason: 'permissions-api-unavailable' };
  }
  const manifest = typeof browser?.runtime?.getManifest === 'function' ? browser.runtime.getManifest() : null;
  if (manifest && !isTargetDeclaredInManifest(target, manifest)) {
    return { granted: false, denied: false, target, reason: 'origin-not-declared' };
  }
  try {
    const granted = Boolean(await browser.permissions.request({ origins: [...target.origins] }));
    return { granted, denied: !granted, target, reason: granted ? null : 'permission-denied' };
  } catch (error) {
    return { granted: false, denied: false, target, reason: 'permission-request-failed', error: String(error?.message ?? error) };
  }
}

export async function revokeOptionalHostPermission(targetId, browser = globalThis.chrome, { targets = OPTIONAL_PROVIDER_TARGETS } = {}) {
  const target = getOptionalTarget(targetId, targets);
  if (!target) return { removed: false, target: null, reason: 'unknown-target' };
  if (typeof browser?.permissions?.remove !== 'function') {
    return { removed: false, unregistered: false, target, reason: 'permissions-api-unavailable' };
  }
  let removed;
  try {
    removed = Boolean(await browser.permissions.remove({ origins: [...target.origins] }));
  } catch (error) {
    return { removed: false, unregistered: false, target, reason: 'permission-remove-failed', error: String(error?.message ?? error) };
  }
  const effective = await hasOptionalHostPermission(targetId, browser, { targets });
  if (effective.reason !== 'not-granted') {
    return { removed: false, unregistered: false, target, reason: effective.granted ? 'access-still-granted' : effective.reason };
  }
  let unregistered = false;
  if (target.js.length && typeof browser?.scripting?.unregisterContentScripts === 'function') {
    try {
      await browser.scripting.unregisterContentScripts({ ids: [target.id] });
      unregistered = true;
    } catch {
      // The worker may already have removed the registration.
    }
  }
  return { removed, unregistered, target, reason: removed ? null : 'permission-not-removed' };
}

export async function reconcileOptionalContentScripts(browser = globalThis.chrome, { targets = OPTIONAL_PROVIDER_TARGETS } = {}) {
  const summary = { registered: [], updated: [], unregistered: [], kept: [], errors: [] };
  const scripting = browser?.scripting;
  const permissions = browser?.permissions;
  if (typeof permissions?.contains !== 'function' || typeof scripting?.getRegisteredContentScripts !== 'function'
    || typeof scripting?.registerContentScripts !== 'function' || typeof scripting?.unregisterContentScripts !== 'function') {
    return { ...summary, supported: false };
  }

  let existingScripts = [];
  try {
    const all = await scripting.getRegisteredContentScripts();
    existingScripts = (Array.isArray(all) ? all : []).filter((entry) => typeof entry?.id === 'string' && entry.id.startsWith(OPTIONAL_SCRIPT_PREFIX));
  } catch (error) {
    summary.errors.push({ targetId: null, phase: 'list', message: String(error?.message ?? error) });
    return { ...summary, supported: true };
  }

  const existingById = new Map(existingScripts.map((entry) => [entry.id, entry]));
  const knownIds = new Set(targets.map((target) => target.id));
  const manifest = typeof browser?.runtime?.getManifest === 'function' ? browser.runtime.getManifest() : null;

  const toRegister = [];
  const toUpdate = [];
  const toUnregister = [];

  for (const existing of existingScripts) {
    if (!knownIds.has(existing.id)) toUnregister.push(existing.id);
  }

  for (const target of targets) {
    const declared = !manifest || isTargetDeclaredInManifest(target, manifest);
    let granted = false;
    if (declared) {
      try {
        granted = Boolean(await permissions.contains({ origins: [...target.origins] }));
      } catch (error) {
        summary.errors.push({ targetId: target.id, phase: 'contains', message: String(error?.message ?? error) });
      }
    }
    const existing = existingById.get(target.id);
    const hasContentScript = Boolean(target.js?.length && target.matches?.length);
    if (granted && hasContentScript) {
      if (!existing) toRegister.push(contentScriptDefinition(target));
      else if (!registrationMatchesTarget(existing, target)) toUpdate.push(contentScriptDefinition(target));
      else summary.kept.push(target.id);
    } else if (existing) {
      toUnregister.push(target.id);
    }
  }

  if (toUnregister.length) {
    try {
      await scripting.unregisterContentScripts({ ids: toUnregister });
      summary.unregistered.push(...toUnregister);
    } catch (error) {
      summary.errors.push({ targetId: toUnregister.join(','), phase: 'unregister', message: String(error?.message ?? error) });
    }
  }

  for (const definition of toUpdate) {
    try {
      if (typeof scripting.updateContentScripts === 'function') {
        await scripting.updateContentScripts([definition]);
      } else {
        await scripting.unregisterContentScripts({ ids: [definition.id] });
        await scripting.registerContentScripts([definition]);
      }
      summary.updated.push(definition.id);
    } catch (error) {
      summary.errors.push({ targetId: definition.id, phase: 'update', message: String(error?.message ?? error) });
    }
  }

  for (const definition of toRegister) {
    try {
      await scripting.registerContentScripts([definition]);
      summary.registered.push(definition.id);
    } catch (error) {
      // Handle rare race where another context registered the same ID between
      // getRegisteredContentScripts and registerContentScripts.
      if (/duplicate/iu.test(String(error?.message ?? '')) && typeof scripting.updateContentScripts === 'function') {
        try {
          await scripting.updateContentScripts([definition]);
          summary.updated.push(definition.id);
          continue;
        } catch (updateError) {
          summary.errors.push({ targetId: definition.id, phase: 'update-after-duplicate', message: String(updateError?.message ?? updateError) });
          continue;
        }
      }
      summary.errors.push({ targetId: definition.id, phase: 'register', message: String(error?.message ?? error) });
    }
  }

  return { ...summary, supported: true };
}

export async function injectIntoOpenTabs(targetId, browser = globalThis.chrome, { targets = OPTIONAL_PROVIDER_TARGETS } = {}) {
  const result = { targetId, matchedTabs: 0, injectedTabs: [], skippedTabs: [], failedTabs: [], reason: null };
  const target = getOptionalTarget(targetId, targets);
  if (!target) return { ...result, reason: 'unknown-target' };
  if (!target.js?.length || !target.matches?.length) return { ...result, reason: 'no-content-script' };
  const status = await hasOptionalHostPermission(targetId, browser, { targets });
  if (!status.granted) return { ...result, reason: status.reason ?? 'not-granted' };
  if (typeof browser?.tabs?.query !== 'function' || typeof browser?.scripting?.executeScript !== 'function') {
    return { ...result, reason: 'tab-injection-unavailable' };
  }

  let tabs = [];
  try {
    tabs = await browser.tabs.query({ url: [...target.matches] });
  } catch (error) {
    return { ...result, reason: 'tab-query-failed', error: String(error?.message ?? error) };
  }

  const validTabs = Array.isArray(tabs) ? tabs : [];
  result.matchedTabs = validTabs.length;
  for (const tab of validTabs) {
    if (!Number.isInteger(tab?.id) || tab.id < 0 || tab.discarded === true) {
      result.skippedTabs.push(tab?.id ?? null);
      continue;
    }
    try {
      if (target.css?.length && typeof browser.scripting.insertCSS === 'function') {
        await browser.scripting.insertCSS({ target: { tabId: tab.id }, files: [...target.css] });
      }
      const options = { target: { tabId: tab.id }, files: [...target.js] };
      if (target.world && target.world !== 'ISOLATED') options.world = target.world;
      await browser.scripting.executeScript(options);
      result.injectedTabs.push(tab.id);
    } catch (error) {
      result.failedTabs.push({ tabId: tab.id, message: String(error?.message ?? error) });
    }
  }
  return result;
}

export async function getOptionalTargetsStatus(browser = globalThis.chrome, { provider = null, targets = OPTIONAL_PROVIDER_TARGETS } = {}) {
  const selected = listOptionalTargets({ provider, targets });
  const manifest = typeof browser?.runtime?.getManifest === 'function' ? browser.runtime.getManifest() : null;
  let registeredIds = new Set();
  if (typeof browser?.scripting?.getRegisteredContentScripts === 'function') {
    try {
      const existing = await browser.scripting.getRegisteredContentScripts();
      registeredIds = new Set((Array.isArray(existing) ? existing : []).map((entry) => entry?.id).filter(Boolean));
    } catch {
      // Leave registeredIds empty when scripting inspection is unavailable.
    }
  }
  const results = [];
  for (const target of selected) {
    const declared = !manifest || isTargetDeclaredInManifest(target, manifest);
    const permission = declared
      ? await hasOptionalHostPermission(target.id, browser, { targets })
      : { granted: false, reason: 'origin-not-declared' };
    results.push({
      id: target.id,
      provider: target.provider,
      marketplace: target.marketplace,
      label: target.label,
      origin: target.origin,
      origins: [...target.origins],
      validationLevel: target.validationLevel,
      declared,
      granted: permission.granted,
      registered: registeredIds.has(target.id)
    });
  }
  return results;
}

export async function isGrantedOptionalProviderOrigin(provider, url, browser = globalThis.chrome, { targets = OPTIONAL_PROVIDER_TARGETS } = {}) {
  const target = getOptionalTargetByOrigin(url, targets);
  if (!target || target.provider !== provider) return false;
  const status = await hasOptionalHostPermission(target.id, browser, { targets });
  return status.granted;
}

const OPTIONAL_ONLY_PROVIDERS = new Set(['libro-fm', 'storybundle', 'neon-ichiban', 'izneo']);

export function needsOptionalProviderSiteAccess(provider, url) {
  return OPTIONAL_ONLY_PROVIDERS.has(provider) || getOptionalTargetByOrigin(url)?.provider === provider;
}

export async function requireProviderSiteAccess(provider, url, browser = globalThis.chrome) {
  if (!needsOptionalProviderSiteAccess(provider, url)) return;
  if (!await isGrantedOptionalProviderOrigin(provider, url, browser)) {
    throw Error('Site access is disabled. Enable it again in Galactic Library → Providers before checking this library.');
  }
}

// Serializes reconciliation calls inside the background service worker so
// concurrent onStartup / onInstalled / permissions.onAdded events cannot race.
export function createOptionalHostCoordinator(browser = globalThis.chrome, { targets = OPTIONAL_PROVIDER_TARGETS } = {}) {
  let inflight = null;
  let rerunRequested = false;

  async function reconcile() {
    if (inflight) {
      rerunRequested = true;
      return inflight;
    }
    inflight = (async () => {
      let latest;
      do {
        rerunRequested = false;
        latest = await reconcileOptionalContentScripts(browser, { targets });
      } while (rerunRequested);
      return latest;
    })();
    try {
      return await inflight;
    } finally {
      inflight = null;
    }
  }

  async function syncTarget(targetId, { injectOpenTabs = false } = {}) {
    const target = getOptionalTarget(targetId, targets);
    if (!target) return { ok: false, error: 'Unknown optional provider target.' };
    const reconciliation = await reconcile();
    const permission = await hasOptionalHostPermission(targetId, browser, { targets });
    const tabs = permission.granted && injectOpenTabs
      ? await injectIntoOpenTabs(targetId, browser, { targets })
      : null;
    return { ok: true, targetId, granted: permission.granted, reconciliation, tabs };
  }

  function status(provider = null) {
    return getOptionalTargetsStatus(browser, { provider, targets });
  }

  return { reconcile, syncTarget, status };
}
