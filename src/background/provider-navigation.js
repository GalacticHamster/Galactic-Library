// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Bounded, tab-scoped, one-shot navigation continuation for optional-host
// providers whose generic entry URLs redirect through storefront or login pages
// (StoryBundle and Izneo). Never reads credentials, never persists account IDs
// or private capability URLs, and never interferes with ordinary browsing.

import { hasOptionalHostPermission } from '../lib/optional-provider-hosts.js';

export const STORYBUNDLE_ORIGIN = 'https://storybundle.com';
export const STORYBUNDLE_LOGIN_URL = 'https://storybundle.com/login';
export const STORYBUNDLE_LIBRARY_PATH = /^\/users\/\d+\/?$/u;
export const STORYBUNDLE_LOGIN_PATH = /^\/login\/?$/u;

export const IZNEO_ORIGIN = 'https://www.izneo.com';
export const IZNEO_LIBRARY_BY_LOCALE = Object.freeze({
  fr: '/fr/bibliotheque',
  en: '/en/library',
  de: '/de/library',
  nl: '/nl/library',
  it: '/it/library'
});
export const IZNEO_LIBRARY_PATH = /^\/(?:fr|en|de|nl|it)\/(?:bibliotheque|library|bibliothek|bibliotheek|libreria)(?:\/|$)/u;
export const IZNEO_LOGIN_PATH = /^\/(fr|en|de|nl|it)\/login(?:-ghost)?(?:\/|$)/u;
export const PROVIDER_NAV_TTL_MS = 10 * 60 * 1000;

const STORAGE_PREFIX = 'glProviderNav:';

export function izneoTargetForUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.origin !== IZNEO_ORIGIN || !IZNEO_LIBRARY_PATH.test(parsed.pathname)) return null;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

export function izneoPostLoginDestination(landedUrl, fallbackTargetUrl = `${IZNEO_ORIGIN}${IZNEO_LIBRARY_BY_LOCALE.fr}`) {
  try {
    const parsed = new URL(landedUrl);
    if (parsed.origin === IZNEO_ORIGIN) {
      const locale = /^\/(fr|en|de|nl|it)(?:\/|$)/u.exec(parsed.pathname)?.[1];
      if (locale && Object.hasOwn(IZNEO_LIBRARY_BY_LOCALE, locale)) {
        return `${IZNEO_ORIGIN}${IZNEO_LIBRARY_BY_LOCALE[locale]}`;
      }
    }
  } catch { /* Fall back to validated target URL. */ }
  return izneoTargetForUrl(fallbackTargetUrl) ?? `${IZNEO_ORIGIN}${IZNEO_LIBRARY_BY_LOCALE.fr}`;
}

export function resolveStoryBundleDestination(links) {
  if (!Array.isArray(links)) return null;
  let fallback = null;
  for (const entry of links) {
    const rawHref = typeof entry === 'string' ? entry : entry?.href;
    const label = typeof entry === 'object' && entry ? String(entry.text ?? '').trim() : '';
    if (typeof rawHref !== 'string' || !rawHref) continue;
    try {
      const parsed = new URL(rawHref, STORYBUNDLE_ORIGIN);
      if (parsed.origin !== STORYBUNDLE_ORIGIN || parsed.username || parsed.password || parsed.search || parsed.hash) continue;
      if (!STORYBUNDLE_LIBRARY_PATH.test(parsed.pathname)) continue;
      const normalized = `${STORYBUNDLE_ORIGIN}${parsed.pathname.replace(/\/+$/u, '')}`;
      if (/manage\s+book\s+bundles/iu.test(label)) return normalized;
      fallback ??= normalized;
    } catch { /* Ignore malformed hrefs. */ }
  }
  return fallback;
}

// Executed in an ISOLATED world on a single StoryBundle tab launched from GL.
// Reads only public navigation anchor hrefs/labels; never inspects cookies,
// forms, tokens, or download links.
function extractStoryBundleAccountLinks() {
  return [...document.querySelectorAll('a[href*="/users/"]')].slice(0, 50).map(anchor => ({
    href: anchor.getAttribute('href') ?? '',
    text: (anchor.textContent ?? '').trim().slice(0, 80)
  }));
}

export function createProviderNavigationHandler(browser = globalThis.chrome, now = () => Date.now()) {
  const memoryFallback = new Map();
  const inFlight = new Map();
  const key = tabId => `${STORAGE_PREFIX}${tabId}`;
  const isOwnExtensionPage = url => typeof url === 'string' && typeof browser?.runtime?.getURL === 'function' && url.startsWith(browser.runtime.getURL(''));

  const readIntent = async tabId => {
    const storageKey = key(tabId);
    if (browser?.storage?.session?.get) {
      const values = await browser.storage.session.get(storageKey);
      return values?.[storageKey] ?? null;
    }
    return memoryFallback.get(storageKey) ?? null;
  };

  const writeIntent = async (tabId, intent) => {
    const storageKey = key(tabId);
    if (browser?.storage?.session?.set) {
      await browser.storage.session.set({ [storageKey]: intent });
    } else {
      memoryFallback.set(storageKey, intent);
    }
  };

  const clearIntent = async tabId => {
    const storageKey = key(tabId);
    if (browser?.storage?.session?.remove) {
      await browser.storage.session.remove(storageKey).catch(() => {});
    }
    memoryFallback.delete(storageKey);
  };

  const serialize = (tabId, work) => {
    const prior = inFlight.get(tabId) ?? Promise.resolve();
    const next = prior.catch(() => {}).then(work);
    inFlight.set(tabId, next);
    next.finally(() => { if (inFlight.get(tabId) === next) inFlight.delete(tabId); });
    return next;
  };

  async function open(provider, rawUrl) {
    if (provider !== 'storybundle' && provider !== 'izneo') {
      throw Error('Unsupported provider navigation request.');
    }
    const launchUrl = provider === 'storybundle'
      ? STORYBUNDLE_LOGIN_URL
      : (izneoTargetForUrl(rawUrl) ?? `${IZNEO_ORIGIN}${IZNEO_LIBRARY_BY_LOCALE.fr}`);
    const tab = await browser.tabs.create({ url: 'about:blank' });
    if (!Number.isInteger(tab?.id)) throw Error('Could not open the provider tab.');
    await writeIntent(tab.id, {
      provider,
      targetUrl: provider === 'izneo' ? launchUrl : null,
      createdAt: now(),
      sawLogin: false
    });
    await browser.tabs.update(tab.id, { url: launchUrl });
    return { ok: true, tabId: tab.id, url: launchUrl };
  }

  async function processTabUpdate(tabId, changeInfo, tab) {
    const intent = await readIntent(tabId);
    if (!intent) return;
    if (!Number.isFinite(intent.createdAt) || now() - intent.createdAt > PROVIDER_NAV_TTL_MS) {
      await clearIntent(tabId);
      return;
    }
    const rawUrl = typeof changeInfo?.url === 'string' && changeInfo.url ? changeInfo.url : (typeof tab?.url === 'string' ? tab.url : '');
    if (!rawUrl.startsWith('https://')) return;
    let parsed;
    try { parsed = new URL(rawUrl); } catch { return; }

    if (intent.provider === 'storybundle') {
      if (parsed.origin !== STORYBUNDLE_ORIGIN) {
        await clearIntent(tabId);
        return;
      }
      if (STORYBUNDLE_LIBRARY_PATH.test(parsed.pathname)) {
        await clearIntent(tabId);
        return;
      }
      if (STORYBUNDLE_LOGIN_PATH.test(parsed.pathname)) {
        if (!intent.sawLogin) await writeIntent(tabId, { ...intent, sawLogin: true });
        return;
      }
      if (changeInfo?.status !== 'complete') return;
      const perm = await hasOptionalHostPermission('gl-opt-storybundle', browser);
      if (!perm.granted) {
        await clearIntent(tabId);
        return;
      }
      // Consume before executing/navigating so this continuation is strictly one-shot.
      await clearIntent(tabId);
      if (typeof browser?.scripting?.executeScript !== 'function') return;
      let links = [];
      try {
        const results = await browser.scripting.executeScript({
          target: { tabId },
          func: extractStoryBundleAccountLinks
        });
        links = Array.isArray(results?.[0]?.result) ? results[0].result : [];
      } catch {
        return;
      }
      const destination = resolveStoryBundleDestination(links);
      if (destination) {
        await browser.tabs.update(tabId, { url: destination }).catch(() => {});
      }
      return;
    }

    if (intent.provider === 'izneo') {
      if (parsed.origin !== IZNEO_ORIGIN) {
        // Keep the bounded intent while returning from an external SSO login flow;
        // clear immediately if the user left Izneo before ever reaching login.
        if (!intent.sawLogin) await clearIntent(tabId);
        return;
      }
      if (IZNEO_LIBRARY_PATH.test(parsed.pathname)) {
        // Only clear once the library route finishes loading so an initial
        // unauthenticated 302 redirect from /fr/bibliotheque to /fr/login does
        // not discard the intent prematurely.
        if (changeInfo?.status === 'complete') await clearIntent(tabId);
        return;
      }
      if (IZNEO_LOGIN_PATH.test(parsed.pathname)) {
        if (!intent.sawLogin) await writeIntent(tabId, { ...intent, sawLogin: true });
        return;
      }
      if (!intent.sawLogin) {
        if (changeInfo?.status === 'complete') await clearIntent(tabId);
        return;
      }
      const perm = await hasOptionalHostPermission('gl-opt-izneo', browser);
      await clearIntent(tabId);
      if (!perm.granted) return;
      const destination = izneoPostLoginDestination(parsed.href, intent.targetUrl);
      await browser.tabs.update(tabId, { url: destination }).catch(() => {});
    }
  }

  browser?.tabs?.onUpdated?.addListener?.((tabId, changeInfo, tab) => {
    if (!Number.isInteger(tabId)) return;
    serialize(tabId, () => processTabUpdate(tabId, changeInfo, tab)).catch(() => {});
  });
  browser?.tabs?.onRemoved?.addListener?.(tabId => {
    if (!Number.isInteger(tabId)) return;
    serialize(tabId, () => clearIntent(tabId)).catch(() => {});
  });

  return function handleProviderNavigationMessage(request, sender, sendResponse) {
    if (request?.type !== 'OPEN_PROVIDER_NAVIGATION') return undefined;
    if (sender?.id !== browser?.runtime?.id || !isOwnExtensionPage(sender?.url)) {
      sendResponse({ ok: false, error: 'Provider navigation is available only from Galactic Library.' });
      return undefined;
    }
    open(request.provider, request.url)
      .then(result => sendResponse(result))
      .catch(error => sendResponse({ ok: false, error: error.message }));
    return true;
  };
}
