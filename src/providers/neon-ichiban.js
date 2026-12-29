// SPDX-License-Identifier: GPL-3.0-or-later
(function registerNeonIchiban(global) {
  'use strict';
  const origin = 'https://neonichiban.com', pageSize = 18;
  const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu;
  const clean = (v, max = 500) => typeof v === 'string' && v.trim().length <= max ? v.trim() : '';
  function coverUrl(value) {
    try {
      const url = new URL(value);
      if (url.origin === 'https://assets.neonichiban.com' && !url.username && !url.password && !url.search && !url.hash) return url.href;
    } catch { /* No usable public cover. */ }
    return null;
  }
  function parseBook(row) {
    const title = clean(row?.full_title) || clean(row?.title);
    if (!uuid.test(row?.uuid ?? '') || !title || !Number.isSafeInteger(row?.owned_editions_count) || row.owned_editions_count <= 0) return null;
    const issue = /(?:^|\s)#(\d+[A-Za-z]?)$/u.exec(title)?.[1];
    const volume = /\bVol(?:ume)?\.?\s+(\d+[A-Za-z]?)(?=$|[\s:),])/iu.exec(title)?.[1];
    const series = clean(row.series_run?.title);
    const creators = Array.isArray(row.creators) ? row.creators.slice(0, 50).flatMap(entry => {
      const name = clean(entry?.creator?.display_name), role = clean(entry?.creator_role, 80);
      return name && role ? [{ name, role }] : [];
    }) : [];
    const authors = [...new Set(creators.filter(entry => /^(?:writer|author|script)$/iu.test(entry.role)).map(entry => entry.name))];
    const imageUrl = coverUrl(row.cover?.medium_url);
    const variant = clean(row.variant_identifier, 100);
    const publicationDate = /^\d{4}-\d{2}-\d{2}$/u.test(row.release_date ?? '') ? row.release_date : '';
    return {
      provider: 'neon-ichiban', providerItemId: row.uuid.toLowerCase(), title, mediaType: 'book', ownership: 'owned',
      metadata: { source: 'neon-ichiban-collection', ...(series ? { series:[series] } : {}), ...(issue ? { issue, unitType:'issue' } : volume ? { volume, unitType:'volume' } : {}),
        ...(creators.length ? { contributors:creators } : {}), ...(authors.length ? { authors } : {}), ...(imageUrl ? { imageUrl } : {}),
        ...(variant ? { neonVariant:variant } : {}), ...(typeof row.has_remarqued_editions === 'boolean' ? { neonRemarqued:row.has_remarqued_editions } : {}),
        ...(publicationDate ? { publicationDate } : {}) }
    };
  }
  function parsePage(value) {
    if (!Array.isArray(value?.books) || value.books.length > pageSize || !Number.isSafeInteger(value.pages_count) || value.pages_count < 0
      || !Number.isSafeInteger(value.total_count) || value.total_count < 0 || value.pages_count !== Math.ceil(value.total_count / pageSize)) throw Error('Neon Ichiban returned an unrecognized collection page.');
    const items = value.books.map(parseBook).filter(Boolean);
    return { items, pages: value.pages_count, total: value.total_count, unresolved: value.books.length - items.length };
  }
  async function readPage(page) {
    await global.GalacticSync.checkSiteAccess('neon-ichiban');
    const url = new URL('/api/ni/collection/library/books', origin);
    url.search = new URLSearchParams({ page: String(page), per_page: String(pageSize), order_by: 'cms_public.books.full_title', direction:'asc' });
    const response = await fetch(url, { credentials:'same-origin', redirect:'error', cache:'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      const error = Error('Neon Ichiban could not read an owned collection page.');
      error.status = response.status; throw error;
    }
    return parsePage(await response.json());
  }
  async function acquire(progress, { limit = 100, mode = 'full', knownProviderItemIds = [] } = {}) {
    const first = await readPage(1), records = new Map(), repeats = new Set();
    if (!first.total) throw Error('No owned Neon Ichiban books were found. Earlier records were kept.');
    let checked = 0, unresolved = 0, failed = false;
    for (let number = 1; number <= Math.min(first.pages, limit); number++) {
      if (number > 1) await new Promise(resolve => setTimeout(resolve, 900));
      progress?.(checked, Math.min(first.pages, limit));
      let page;
      try { page = number === 1 ? first : await readPage(number); }
      catch (error) {
        if ([401, 403, 429].includes(error.status) || /site access/iu.test(error.message)) throw error;
        failed = true; break;
      }
      if (page.total !== first.total || page.pages !== first.pages) { failed = true; break; }
      checked++;
      unresolved += page.unresolved;
      for (const item of page.items) {
        const prior = records.get(item.providerItemId);
        if (prior) {
          unresolved++;
          if (prior.title !== item.title || prior.metadata.neonVariant !== item.metadata.neonVariant) repeats.add(item.providerItemId);
        } else records.set(item.providerItemId, item);
      }
      if (!page.items.length) { failed = true; break; }
    }
    await new Promise(resolve => setTimeout(resolve, 900));
    const final = await readPage(1);
    const identity = page => JSON.stringify(page.items.map(item => item.providerItemId).sort());
    if (global.location.pathname !== '/mycollection' || final.total !== first.total || identity(first) !== identity(final)) throw Error('The Neon Ichiban collection changed during this check. Earlier records were kept.');
    const allItems = [...records].filter(([id]) => !repeats.has(id)).map(([, item]) => item);
    const incremental = mode === 'incremental' && Array.isArray(knownProviderItemIds) && knownProviderItemIds.length > 0;
    const knownSet = incremental ? new Set(knownProviderItemIds.map(id => String(id).toLowerCase())) : new Set();
    const items = incremental ? allItems.filter(item => !knownSet.has(item.providerItemId)) : allItems;
    return {
      items,
      checked,
      skipped: incremental ? allItems.length - items.length : 0,
      unresolved,
      total: first.pages,
      incomplete: failed || unresolved > 0 || checked !== first.pages || allItems.length !== first.total
    };
  }
  global.GalacticNeonIchiban = { parseBook, parsePage, acquire };
}(globalThis));
