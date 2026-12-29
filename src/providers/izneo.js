// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Izneo library importer. Uses Izneo's signed-in web library API
// (POST /{lang}/api/web/library-v2) corroborated by per-album entitlement
// metadata (GET /{lang}/api/web/album/{id}) and signed-in session checks
// (GET /{lang}/api/web/user). Never reads or stores credentials, tokens,
// emails, or payment data.
(function registerIzneo(global) {
  'use strict';

  const ORIGIN = 'https://www.izneo.com';
  const PAGE_SIZE = 30;
  const MAX_PAGES = 100;
  const DETAIL_CONCURRENCY = 2;
  const DETAIL_DELAY_MS = 80;
  const PAGE_DELAY_MS = 250;
  const LIBRARY_PATH = /^\/(fr|en|de|nl|it)\/(?:bibliotheque|library|bibliothek|bibliotheek|libreria)(?:\/|$)/u;

  const clean = (value, max = 500) => typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : '';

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

  function localePrefix(pathname = global.location?.pathname ?? '') {
    const match = LIBRARY_PATH.exec(String(pathname));
    return match ? match[1] : null;
  }

  function safeDetailUrl(path) {
    if (typeof path !== 'string' || !path.startsWith('/')) return '';
    try {
      const url = new URL(path, ORIGIN);
      if (url.origin !== ORIGIN || url.username || url.password) return '';
      // Prefer standard storefront path; never persist subscription-only /abo/ URLs as detailUrl.
      if (/^\/(?:fr|en|de|nl|it)\/abo\//u.test(url.pathname)) return '';
      return `${url.origin}${url.pathname}`;
    } catch {
      return '';
    }
  }

  // Classify per-album entitlement from Izneo's authoritative /api/web/album/{id}
  // response. Catalog-level flags (banner, urlAbo, inSubscription) never override
  // user-level ownership (userOwnsAlbum) or user-level subscription (inUserSubscription).
  function classifyEntitlement(detail) {
    if (!detail || typeof detail !== 'object') {
      return { ownership: 'unknown', basis: 'izneo-unconfirmed' };
    }
    if (detail.userOwnsAlbum === true) {
      return { ownership: 'owned', basis: 'izneo-owned-album' };
    }
    if (detail.inUserSubscription === true) {
      return { ownership: 'subscription', basis: 'izneo-subscription-access' };
    }
    if (detail.onlyRead === true) {
      return { ownership: 'unknown', basis: 'izneo-temporary-read' };
    }
    if (detail.isFree === true && detail.inUserLibrary === true) {
      return { ownership: 'owned', basis: 'izneo-free-library-claim' };
    }
    return { ownership: 'unknown', basis: 'izneo-unconfirmed' };
  }

  function parseLibraryPage(value) {
    if (!value || typeof value !== 'object' || !Array.isArray(value.albums) || value.albums.length > PAGE_SIZE
      || !Number.isSafeInteger(value.totalAlbums) || value.totalAlbums < 0) {
      throw Error('Izneo returned an unrecognized library page.');
    }
    const rows = [];
    let unresolved = 0;
    for (const row of value.albums) {
      const id = clean(String(row?.id ?? ''), 20);
      const title = clean(row?.title);
      if (!/^\d{1,12}$/u.test(id) || !title) { unresolved++; continue; }
      rows.push({
        id,
        title,
        ean: normalizeIsbn13(row.ean),
        serieName: clean(row.serieName, 300),
        volume: clean(row.volume === null || row.volume === undefined ? '' : String(row.volume), 40),
        chapter: clean(row.chapter === null || row.chapter === undefined ? '' : String(row.chapter), 40),
        url: safeDetailUrl(row.url)
      });
    }
    return { rows, total: value.totalAlbums, unresolved };
  }

  function buildRecord(summaryRow, detail) {
    if (!summaryRow || !/^\d{1,12}$/u.test(summaryRow.id) || !detail || typeof detail !== 'object') return null;
    const detailId = clean(String(detail.id ?? ''), 20);
    if (detailId && detailId !== summaryRow.id) return null;
    const title = clean(detail.title) || summaryRow.title;
    if (!title) return null;

    const entitlement = classifyEntitlement(detail);
    const isbn = normalizeIsbn13(detail.ean) || summaryRow.ean;
    const series = clean(detail.serieName, 300) || summaryRow.serieName;
    const volume = clean(detail.volume === null || detail.volume === undefined ? '' : String(detail.volume), 40) || summaryRow.volume;
    const chapter = clean(detail.chapter === null || detail.chapter === undefined ? '' : String(detail.chapter), 40) || summaryRow.chapter;
    const authors = Array.isArray(detail.authors)
      ? [...new Set(detail.authors.map(a => clean(typeof a === 'string' ? a : a?.name, 200)).filter(Boolean))].slice(0, 30)
      : [];
    const publisher = Array.isArray(detail.publishers)
      ? clean(typeof detail.publishers[0] === 'string' ? detail.publishers[0] : detail.publishers[0]?.name, 200)
      : clean(detail.publisher, 200);
    const language = clean(detail.language, 40).toLowerCase();
    const publicationDate = /^\d{4}-\d{2}-\d{2}$/u.test(detail.publicationDate ?? '') ? detail.publicationDate : '';
    const detailUrl = safeDetailUrl(detail.url) || summaryRow.url;

    return {
      provider: 'izneo',
      providerItemId: summaryRow.id,
      title,
      mediaType: 'book',
      ownership: entitlement.ownership,
      metadata: {
        source: 'izneo-library',
        ownershipBasis: entitlement.basis,
        ...(isbn ? { isbn } : {}),
        ...(series ? { series: [series] } : {}),
        ...(volume ? { volume, unitType: 'volume' } : chapter ? { issue: chapter, unitType: 'issue' } : {}),
        ...(authors.length ? { authors } : {}),
        ...(publisher ? { publisher } : {}),
        ...(language ? { language } : {}),
        ...(publicationDate ? { publicationDate } : {}),
        ...(detailUrl ? { detailUrl } : {})
      }
    };
  }

  async function readAccountId(lang) {
    await global.GalacticSync.checkSiteAccess('izneo');
    const response = await fetch(`${ORIGIN}/${lang}/api/web/user`, {
      credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json, text/plain, */*' },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      throw Error('Sign in to Izneo and open your library first.');
    }
    const user = await response.json();
    const id = clean(String(user?.id ?? ''), 40);
    if (!/^\d{1,20}$/u.test(id)) throw Error('Sign in to Izneo and open your library first.');
    return id;
  }

  async function readLibraryPage(lang, offset) {
    await global.GalacticSync.checkSiteAccess('izneo');
    const response = await fetch(`${ORIGIN}/${lang}/api/web/library-v2`, {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json;charset=UTF-8', Accept: 'application/json, text/plain, */*' },
      body: JSON.stringify({
        search: '',
        itemType: 'albums',
        order: 'order-date',
        offset,
        limit: PAGE_SIZE,
        collection: null,
        genre: null,
        shelf: null,
        'hide-marked-as-read': false,
        'show-removed': false
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      const error = Error('Izneo could not read a library page.');
      error.status = response.status;
      throw error;
    }
    return parseLibraryPage(await response.json());
  }

  async function readAlbumDetail(lang, albumId) {
    await global.GalacticSync.checkSiteAccess('izneo');
    const response = await fetch(`${ORIGIN}/${lang}/api/web/album/${encodeURIComponent(albumId)}`, {
      credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      headers: { Accept: 'application/json, text/plain, */*' },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      const error = Error(`Izneo could not read details for album ${albumId}.`);
      error.status = response.status;
      throw error;
    }
    return response.json();
  }

  async function acquire(progress, { maxPages = MAX_PAGES, mode = 'full', knownProviderItemIds = [] } = {}) {
    const lang = localePrefix(global.location?.pathname);
    if (!lang || global.location?.origin !== ORIGIN) {
      throw Error('Open your signed-in Izneo library first.');
    }
    const startAccountId = await readAccountId(lang);
    const first = await readLibraryPage(lang, 0);
    if (!first.total) throw Error('No Izneo albums were found in this library. Earlier records were kept.');

    const incremental = mode === 'incremental' && Array.isArray(knownProviderItemIds) && knownProviderItemIds.length > 0;
    const knownSet = incremental ? new Set(knownProviderItemIds.map(id => String(id))) : new Set();
    const totalPages = Math.ceil(first.total / PAGE_SIZE);
    const plannedPages = Math.min(totalPages, maxPages);
    const rowsById = new Map();
    const newRowsById = new Map();
    let unresolved = 0;
    let pagesFailed = false;
    let stoppedEarly = false;

    for (let pageIndex = 0; pageIndex < plannedPages; pageIndex++) {
      if (pageIndex > 0) await new Promise(resolve => setTimeout(resolve, PAGE_DELAY_MS));
      let page;
      try {
        page = pageIndex === 0 ? first : await readLibraryPage(lang, pageIndex * PAGE_SIZE);
      } catch (error) {
        if ([401, 403, 429].includes(error.status) || /site access/iu.test(error.message)) throw error;
        pagesFailed = true;
        break;
      }
      if (page.total !== first.total) { pagesFailed = true; break; }
      unresolved += page.unresolved;
      let pageNewCount = 0;
      for (const row of page.rows) {
        if (!rowsById.has(row.id)) rowsById.set(row.id, row);
        if (incremental && !knownSet.has(row.id) && !newRowsById.has(row.id)) {
          newRowsById.set(row.id, row);
          pageNewCount++;
        }
      }
      if (!page.rows.length) { pagesFailed = true; break; }
      // Because library-v2 sorts newest-first (order: 'order-date'), an all-known
      // page stops pagination once total album count is accounted for.
      if (incremental && page.unresolved === 0 && pageNewCount === 0 && knownSet.size + newRowsById.size >= first.total) {
        stoppedEarly = true;
        break;
      }
    }

    const discovered = incremental ? [...newRowsById.values()] : [...rowsById.values()];
    const items = [];
    let checked = 0;
    let cursor = 0;

    async function worker() {
      while (cursor < discovered.length) {
        const index = cursor++;
        const row = discovered[index];
        if (index > 0) await new Promise(resolve => setTimeout(resolve, DETAIL_DELAY_MS));
        try {
          const detail = await readAlbumDetail(lang, row.id);
          const record = buildRecord(row, detail);
          if (record) items.push(record);
          else unresolved++;
        } catch (error) {
          if ([401, 403, 429].includes(error.status) || /site access/iu.test(error.message)) throw error;
          unresolved++;
        }
        checked++;
        progress?.(checked, discovered.length);
      }
    }

    if (discovered.length) {
      await Promise.all(Array.from({ length: Math.min(DETAIL_CONCURRENCY, discovered.length) }, () => worker()));
    }

    const finalAccountId = await readAccountId(lang);
    if (!localePrefix(global.location?.pathname) || finalAccountId !== startAccountId) {
      throw Error('Your signed-in Izneo account or page changed during the import. Earlier records were kept.');
    }

    const incomplete = incremental
      ? (pagesFailed || (!stoppedEarly && plannedPages < totalPages) || unresolved > 0 || items.length !== discovered.length)
      : (pagesFailed || plannedPages < totalPages || unresolved > 0 || items.length !== first.total);
    return {
      items,
      checked,
      skipped: incremental ? Math.max(0, first.total - discovered.length) : 0,
      total: incremental ? discovered.length : first.total,
      listedTotal: first.total,
      unresolved,
      incomplete
    };
  }

  global.GalacticIzneo = {
    LIBRARY_PATH,
    isValidIsbn13,
    localePrefix,
    classifyEntitlement,
    parseLibraryPage,
    buildRecord,
    acquire
  };
}(globalThis));
