/* Libro.fm importer. Reads audiobooks from an already signed-in Libro.fm
 * library tab (https://libro.fm/user/library). Never reads credentials,
 * cookies, tokens or private audio download URLs. */
(function attachLibroFmImporter(global) {
  'use strict';

  const MAX_PAGES = 200;
  const BETWEEN_PAGES_MS = 250;

  function compactText(value, max = 500) {
    return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, max);
  }

  function isValidIsbn13(raw) {
    const digits = String(raw ?? '').replace(/[-\s]/gu, '');
    if (!/^(?:978|979)\d{10}$/u.test(digits)) return false;
    let sum = 0;
    for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
    return ((10 - (sum % 10)) % 10) === Number(digits[12]);
  }

  function normalizeIsbn13(raw) {
    const digits = String(raw ?? '').replace(/[-\s]/gu, '');
    return isValidIsbn13(digits) ? digits : '';
  }

  function foldKey(value) {
    return String(value ?? '').normalize('NFKD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/gu, ' ').trim();
  }

  function csvImportKeyFor(title, authors = []) {
    const titlePart = foldKey(title).slice(0, 80);
    const authorPart = foldKey(Array.isArray(authors) ? authors[0] ?? '' : authors).slice(0, 40);
    const raw = authorPart ? `${titlePart}|${authorPart}` : titlePart;
    return raw ? `csv:${raw.replace(/\s+/gu, '-')}`.slice(0, 120) : '';
  }

  function parseLibroFmUrl(href, origin = global.location?.origin ?? 'https://libro.fm') {
    try {
      const url = new URL(href, origin);
      if (url.origin !== 'https://libro.fm' && url.origin !== 'https://www.libro.fm') return null;
      const match = /^\/audiobooks\/([^/?#]+)/u.exec(url.pathname);
      if (!match) return null;
      const slug = decodeURIComponent(match[1]).trim();
      const leadingDigits = /^(\d{13})(?:-|$)/u.exec(slug)?.[1] ?? '';
      const audiobookIsbn13 = normalizeIsbn13(leadingDigits);
      return {
        detailUrl: `${url.origin}${url.pathname}`,
        slug,
        audiobookIsbn13,
        providerItemId: audiobookIsbn13 || slug.toLowerCase().slice(0, 120)
      };
    } catch {
      return null;
    }
  }

  function namedTexts(container, selector) {
    return [...container.querySelectorAll(selector)]
      .map((el) => compactText(el.textContent, 200))
      .filter((value, index, list) => value.length > 1 && list.indexOf(value) === index)
      .slice(0, 30);
  }

  function libraryLinks(document) {
    const scoped = document.querySelector('main, #library, .library, [data-testid*="library" i]');
    const root = scoped ?? document;
    return [...root.querySelectorAll('a[href*="/audiobooks/"]')]
      .filter((link) => !link.closest('header, nav, footer, aside, [hidden], [aria-hidden="true"]'));
  }

  function libroFmItemsFromDocument(document, origin = global.location?.origin ?? 'https://libro.fm') {
    const byId = new Map();
    for (const link of libraryLinks(document)) {
      const parsed = parseLibroFmUrl(link.getAttribute('href'), origin);
      if (!parsed || !parsed.providerItemId) continue;
      const container = link.closest('article, li, [data-isbn], [data-audiobook-id], [class*="audiobook" i], [class*="book" i], [class*="card" i], [class*="item" i]') ?? link.parentElement ?? link;
      // Never borrow metadata from a wrapper containing multiple audiobooks.
      const distinctInContainer = new Set([...(container.querySelectorAll?.('a[href*="/audiobooks/"]') ?? [])].map((a) => parseLibroFmUrl(a.getAttribute('href'), origin)?.providerItemId).filter(Boolean));
      const scope = distinctInContainer.size > 1 ? link : container;

      const dataIsbn = normalizeIsbn13(scope.getAttribute?.('data-isbn') ?? link.getAttribute('data-isbn') ?? '');
      const audiobookIsbn13 = parsed.audiobookIsbn13 || dataIsbn;
      const providerItemId = audiobookIsbn13 || parsed.providerItemId;

      const titleCandidate = compactText(
        link.getAttribute('data-title')
        || scope.querySelector?.('h1, h2, h3, h4, [class*="title" i], [data-testid*="title" i]')?.textContent
        || link.textContent
        || scope.querySelector?.('img')?.getAttribute('alt')
      );
      if (!titleCandidate) continue;

      const authors = typeof scope.querySelectorAll === 'function' ? namedTexts(scope, 'a[href*="/search?q="], a[href*="/authors/"], [class*="author" i], [data-testid*="author" i]') : [];
      const narrators = typeof scope.querySelectorAll === 'function' ? namedTexts(scope, 'a[href*="/narrators/"], [class*="narrator" i], [data-testid*="narrator" i]') : [];
      const image = scope.querySelector?.('img');
      let imageUrl = '';
      try {
        const rawSrc = image?.currentSrc || image?.getAttribute('src') || '';
        if (rawSrc) {
          const imgUrl = new URL(rawSrc, origin);
          if (imgUrl.protocol === 'https:') imageUrl = `${imgUrl.origin}${imgUrl.pathname}`;
        }
      } catch { /* Ignore malformed cover URLs. */ }

      const csvImportKey = csvImportKeyFor(titleCandidate, authors);
      const existing = byId.get(providerItemId);
      if (existing) {
        if (!existing.metadata.authors.length && authors.length) existing.metadata.authors = authors;
        if (!existing.metadata.narrators.length && narrators.length) existing.metadata.narrators = narrators;
        if (!existing.metadata.imageUrl && imageUrl) existing.metadata.imageUrl = imageUrl;
        continue;
      }

      byId.set(providerItemId, {
        provider: 'libro-fm',
        providerItemId,
        title: titleCandidate,
        mediaType: 'audiobook',
        ownership: 'owned',
        acquiredAt: null,
        metadata: {
          ...(global.GalacticProviderMetadata?.extract({ title: titleCandidate, authors, narrators }) ?? {}),
          source: 'libro-fm-library',
          ...(csvImportKey ? { csvImportKey } : {}),
          ...(audiobookIsbn13 ? { audiobookIsbn13, isbn: audiobookIsbn13 } : {}),
          detailUrl: parsed.detailUrl,
          ...(imageUrl ? { imageUrl } : {}),
          authors,
          narrators,
          format: 'audiobook'
        }
      });
    }
    return [...byId.values()];
  }

  function nextPageUrl(document, currentUrl) {
    const base = new URL(currentUrl);
    const controls = [...document.querySelectorAll('a[rel="next"], .pagination a, nav[aria-label*="pagination" i] a, a[href*="page="]')];
    for (const control of controls) {
      if (control.hasAttribute('disabled') || control.getAttribute('aria-disabled') === 'true' || control.closest('.disabled, [aria-disabled="true"]')) continue;
      const isRelNext = /\bnext\b/iu.test(control.getAttribute('rel') ?? '');
      const text = compactText(`${control.textContent ?? ''} ${control.getAttribute('aria-label') ?? ''} ${control.className ?? ''}`);
      const isNextLabel = isRelNext || /\b(?:next|next_page|next-page)\b/iu.test(text);
      if (!isNextLabel) continue;
      try {
        const dest = new URL(control.getAttribute('href'), base);
        if (dest.origin === base.origin && dest.pathname === base.pathname && dest.href !== base.href) {
          return dest.href;
        }
      } catch { /* Ignore invalid hrefs. */ }
    }
    return null;
  }

  // Strictly privacy-safe structural diagnostic report for requesting users:
  // counts and fixed shape booleans only — ZERO titles, ISBNs, URLs, or tokens.
  function inspectLibraryPage(document, currentUrl = global.location?.href ?? 'https://libro.fm/user/library') {
    let pageOrigin = 'unknown', pagePath = 'unknown';
    try {
      const parsed = new URL(currentUrl);
      pageOrigin = parsed.origin === 'https://libro.fm' || parsed.origin === 'https://www.libro.fm' ? parsed.origin : 'other';
      pagePath = /^\/user\/library\/?$/u.test(parsed.pathname) ? '/user/library' : 'other';
    } catch { /* Keep unknown. */ }
    const links = libraryLinks(document);
    const items = libroFmItemsFromDocument(document, pageOrigin === 'other' || pageOrigin === 'unknown' ? 'https://libro.fm' : pageOrigin);
    let linksWithValidIsbn13 = 0, linksWithNumericPrefix = 0;
    for (const link of links) {
      const href = link.getAttribute('href') ?? '';
      const match = /\/audiobooks\/(\d{13})(?:-|$)/u.exec(href);
      if (match) {
        linksWithNumericPrefix++;
        if (isValidIsbn13(match[1])) linksWithValidIsbn13++;
      }
    }
    const next = pageOrigin !== 'unknown' && pageOrigin !== 'other' ? nextPageUrl(document, `${pageOrigin}/user/library`) : null;
    return {
      format: 1,
      provider: 'libro-fm',
      readOnly: true,
      pageOrigin,
      pagePath,
      audiobookLinks: links.length,
      parsedItems: items.length,
      linksWithNumericPrefix,
      linksWithValidIsbn13,
      itemsWithAuthors: items.filter((i) => i.metadata.authors.length > 0).length,
      itemsWithNarrators: items.filter((i) => i.metadata.narrators.length > 0).length,
      itemsWithCovers: items.filter((i) => Boolean(i.metadata.imageUrl)).length,
      itemsWithValidIsbn13: items.filter((i) => Boolean(i.metadata.audiobookIsbn13)).length,
      hasPaginationContainer: Boolean(document.querySelector('.pagination, nav[aria-label*="pagination" i], a[rel="next"]')),
      hasNextPageLink: Boolean(next),
      hasCsvExportLink: Boolean(document.querySelector('a[href*="/user/library/export.csv"]'))
    };
  }

  async function fetchLibroFmLibrary(reportProgress = () => {}, knownItemIds = null) {
    const incremental = Array.isArray(knownItemIds);
    const known = new Set((incremental ? knownItemIds : []).map((id) => String(id).trim().toLowerCase()));
    const origin = global.location?.origin === 'https://www.libro.fm' ? 'https://www.libro.fm' : 'https://libro.fm';
    const itemsById = new Map();
    const visitedUrls = new Set();
    let currentUrl = `${origin}/user/library`;
    let pagesRead = 0;
    let complete = false;

    for (let page = 1; page <= MAX_PAGES && currentUrl; page++) {
      if (visitedUrls.has(currentUrl)) break;
      visitedUrls.add(currentUrl);
      reportProgress({ pagesRead: page - 1, audiobooks: itemsById.size });

      let doc;
      if (page === 1 && global.document && /^\/user\/library\/?$/u.test(global.location?.pathname ?? '') && !new URLSearchParams(global.location?.search ?? '').get('page')) {
        doc = global.document;
      } else {
        const response = await fetch(currentUrl, { credentials: 'include', cache: 'no-store', signal: globalThis.AbortSignal?.timeout(20_000) });
        if (!response.ok) throw new Error(`Libro.fm returned ${response.status} while loading your library. Confirm that you are signed in.`);
        const returned = new URL(response.url || currentUrl);
        if (returned.origin !== origin || !/^\/user\/library\/?$/u.test(returned.pathname)) {
          throw new Error('Libro.fm redirected away from your library. Sign in again and retry.');
        }
        doc = new DOMParser().parseFromString(await response.text(), 'text/html');
      }

      if ([...doc.querySelectorAll('input[type="password"]')].some((el) => !el.closest('[hidden],[aria-hidden="true"]'))) {
        throw new Error('Libro.fm requires you to sign in again. Earlier saved records were kept.');
      }

      const pageItems = libroFmItemsFromDocument(doc, origin);
      pagesRead = page;
      let newOnPage = 0;
      for (const item of pageItems) {
        if (!itemsById.has(item.providerItemId)) {
          itemsById.set(item.providerItemId, item);
          if (!incremental || !known.has(item.providerItemId.toLowerCase())) newOnPage++;
        }
      }
      reportProgress({ pagesRead, audiobooks: itemsById.size });

      if (incremental && pageItems.length > 0 && newOnPage === 0) {
        complete = true;
        break;
      }
      const next = nextPageUrl(doc, currentUrl);
      if (!next) {
        complete = true;
        break;
      }
      currentUrl = next;
      await new Promise((resolve) => setTimeout(resolve, BETWEEN_PAGES_MS));
    }

    const items = [...itemsById.values()];
    const snapshot = !incremental && complete && global.GalacticProviderSnapshot
      ? global.GalacticProviderSnapshot.completeProviderSnapshot('libro-fm', items, [global.GalacticProviderSnapshot.completedScope('library', items.length, null, 'pagination-end', pagesRead)])
      : undefined;
    return { items, pagesRead, complete, snapshot };
  }

  global.GalacticLibroFm = {
    isValidIsbn13,
    normalizeIsbn13,
    parseLibroFmUrl,
    libroFmItemsFromDocument,
    nextPageUrl,
    inspectLibraryPage,
    fetchLibroFmLibrary
  };
}(globalThis));
