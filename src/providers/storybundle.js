// SPDX-License-Identifier: GPL-3.0-or-later
(function registerStoryBundle(global) {
  'use strict';
  const origin = 'https://storybundle.com', accountPath = /^\/users\/\d+\/?$/u;
  const indexPath = /^\/downloads\/[A-Za-z0-9_-]{8,256}\/?$/u;
  const bookPath = /^\/books\/(\d{1,15})\/download\/[A-Za-z0-9_-]{8,256}\/?$/u;
  const coverPath = /^\/system\/book_covers\/\d+\/(?:profile|featured)\/[^/]+\.(?:jpg|jpeg|png|webp)$/iu;
  const months = 'January February March April May June July August September October November December'.split(' ');
  const text = element => (element?.textContent ?? '').replace(/\s+/gu, ' ').trim();
  const local = raw => {
    try { const url = new URL(raw, origin); return url.origin === origin && !url.username && !url.password ? url : null; } catch { return null; }
  };
  function purchaseDate(value) {
    const match = /^Purchased on ([A-Za-z]+) (\d{1,2}), (\d{4})$/u.exec(value);
    if (!match) return null;
    const [, month, day, year] = match, index = months.findIndex(name => name === month || name.slice(0, 3) === month);
    if (index < 0) return null;
    const date = new Date(Date.UTC(Number(year), index, Number(day)));
    return date.getUTCMonth() === index && date.getUTCDate() === Number(day) ? date.toISOString() : null;
  }
  function readIndex(doc, url) {
    if (!accountPath.test(local(url)?.pathname ?? '') || ![...doc.querySelectorAll('a[href]')].some(a => /^log\s*out$/iu.test(text(a)))) throw Error('Sign in to StoryBundle and open your account purchases.');
    const purchases = [];
    for (const row of doc.querySelectorAll('table tbody tr')) {
      const title = text(row.querySelector('td label'));
      const links = [...row.querySelectorAll('a[href]')].map(a => local(a.getAttribute('href'))).filter(href => href && indexPath.test(href.pathname) && !href.search && !href.hash);
      if (links.length === 1 && title && title.length <= 500) purchases.push({ title, acquiredAt: purchaseDate(text(row.querySelector('td em'))), page: links[0].href });
    }
    if (!purchases.length) throw Error('No supported purchases were found in the signed-in StoryBundle account.');
    return purchases;
  }
  function bonusSingleBookTitle(section, rows) {
    if (rows.length !== 1) return '';
    const row = rows[0];
    if (!row.querySelector?.('.title input.download_button')) return '';
    const heading = text(section.querySelector?.('h5'));
    const match = /Here's a free copy of\s+(.+?)\s+for you to enjoy\.?$/iu.exec(heading);
    const candidate = match ? match[1].replace(/\s+/gu, ' ').trim() : '';
    return candidate && candidate.length <= 500 ? candidate : '';
  }
  function readBundle(doc, purchase) {
    const section = [...doc.querySelectorAll('.section_container')].find(node => text(node.querySelector('h4')) === purchase.title);
    if (!section) throw Error('StoryBundle returned a different or unreadable purchase page.');
    const candidateRows = [];
    for (const row of section.querySelectorAll('li')) {
      const anchor = [...row.querySelectorAll('a[href]')].find(link => link.closest('li') === row && bookPath.test(local(link.getAttribute('href'))?.pathname ?? ''));
      if (!anchor && !row.classList.contains('book')) continue;
      candidateRows.push({ row, anchor });
    }
    const singleBonusTitle = bonusSingleBookTitle(section, candidateRows.map(entry => entry.row));
    const items = [];
    let unresolved = 0;
    for (const { row, anchor } of candidateRows) {
      const url = local(anchor?.getAttribute('href'));
      const id = bookPath.exec(url?.pathname ?? '')?.[1];
      const title = text(anchor?.querySelector('.title label') ?? anchor?.querySelector('.title')) || singleBonusTitle;
      if (!id || !title || title.length > 500) { unresolved++; continue; }
      const artwork = local(row.querySelector('img[src]')?.getAttribute('src'));
      const cover = artwork && coverPath.test(artwork.pathname) && (!artwork.search || /^\?\d+$/u.test(artwork.search)) ? artwork.origin + artwork.pathname : null;
      items.push({
        provider: 'storybundle', providerItemId: id, title, mediaType: 'book', ownership: 'owned', acquiredAt: purchase.acquiredAt,
        metadata: { source: 'storybundle-library', storyBundleOrigins: [{ title: purchase.title, acquiredAt: purchase.acquiredAt }], ...(cover ? { imageUrl: cover } : {}) }
      });
    }
    if (!items.length) throw Error('No readable purchased books were found in this StoryBundle.');
    return { items, unresolved };
  }
  async function loadPage(url) {
    await global.GalacticSync.checkSiteAccess('storybundle');
    const response = await fetch(url, { credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok || !/^text\/html\b/iu.test(response.headers.get('content-type') ?? '') || response.headers.has('content-disposition')) {
      const error = Error('StoryBundle could not read a purchase page.');
      error.status = response.status; throw error;
    }
    const html = await response.text();
    if (html.length > 1_500_000) throw Error('A StoryBundle purchase page exceeded the size limit.');
    return new DOMParser().parseFromString(html, 'text/html');
  }
  function bundleKey(title, acquiredAt) {
    const cleanTitle = String(title ?? '').replace(/\s+/gu, ' ').trim();
    const cleanDate = acquiredAt ? (Number.isFinite(Date.parse(acquiredAt)) ? new Date(acquiredAt).toISOString() : '') : '';
    return `${cleanTitle}\u0000${cleanDate}`;
  }
  async function acquire(progress, { limit = 60, mode = 'full', completedPurchaseKeys = null, knownBundleKeys = [] } = {}) {
    const account = local(global.location.href);
    if (!account || !accountPath.test(account.pathname)) throw Error('Open your signed-in StoryBundle account first.');
    const index = readIndex(global.document, account), records = new Map(), conflicts = new Set();
    const work = [...index].sort((a,b)=>(b.acquiredAt ?? '').localeCompare(a.acquiredAt ?? ''));
    const completedInput = Array.isArray(completedPurchaseKeys) ? completedPurchaseKeys : knownBundleKeys;
    const incremental = mode === 'incremental' && Array.isArray(completedInput) && completedInput.length > 0;
    const completedSet = incremental ? new Set(completedInput.map(entry => {
      const parts = String(entry ?? '').split('\u0000');
      return parts.length === 2 ? bundleKey(parts[0], parts[1]) : '';
    }).filter(Boolean)) : new Set();
    const keyCounts = new Map();
    for (const purchase of work) {
      const key = bundleKey(purchase.title, purchase.acquiredAt);
      keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
    }
    // Skip only unambiguous purchases explicitly verified as previously completed
    // (0 unresolved items); never skip partially imported, unresolved, or
    // duplicate-key purchases, and never store or compare capability URLs.
    const skippedCompletedKeys = [];
    const pending = incremental
      ? work.filter(purchase => {
        const key = bundleKey(purchase.title, purchase.acquiredAt);
        if (completedSet.has(key) && keyCounts.get(key) === 1) {
          skippedCompletedKeys.push(key);
          return false;
        }
        return true;
      })
      : work;
    const skipped = work.length - pending.length;
    const planned = pending.slice(0, limit);
    const completedKeys = [];
    const unresolvedKeys = [];
    let checked = 0, unresolved = 0;
    const deadline = Date.now() + 180_000;
    progress?.(0, planned.length, { examined: index.length, skipped, fetched: 0, totalToFetch: planned.length, newBooks: 0, unresolved: 0 });
    for (const purchase of planned) {
      if (Date.now() >= deadline) break;
      if (checked) await new Promise(resolve => setTimeout(resolve, 900));
      const key = bundleKey(purchase.title, purchase.acquiredAt);
      let purchaseConflict = false;
      try {
        const { items, unresolved: rejected } = readBundle(await loadPage(purchase.page), purchase);
        unresolved += rejected;
        for (const item of items) {
          const id = item.providerItemId, prior = records.get(id);
          if (prior && prior.title !== item.title) { conflicts.add(id); purchaseConflict = true; continue; }
          if (prior) {
            prior.metadata.storyBundleOrigins.push(...item.metadata.storyBundleOrigins);
            prior.acquiredAt = [prior.acquiredAt, item.acquiredAt].filter(Boolean).sort()[0] ?? null;
            prior.metadata.imageUrl ??= item.metadata.imageUrl;
          } else records.set(id, item);
        }
        if (rejected === 0 && !purchaseConflict && keyCounts.get(key) === 1) completedKeys.push(key);
        else unresolvedKeys.push(key);
      } catch (error) {
        if ([401, 403, 429].includes(error.status) || /site access/iu.test(error.message)) throw error;
        unresolved++;
        unresolvedKeys.push(key);
      }
      checked++;
      progress?.(checked, planned.length, { examined: index.length, skipped, fetched: checked, totalToFetch: planned.length, newBooks: records.size, unresolved: unresolved + conflicts.size });
    }
    for (const remaining of pending.slice(checked)) {
      unresolvedKeys.push(bundleKey(remaining.title, remaining.acquiredAt));
    }
    const final = readIndex(await loadPage(account.href), account);
    const startPages = new Set(index.map(purchase => purchase.page));
    if (global.location.pathname !== account.pathname || final.length !== index.length || final.some(purchase => !startPages.has(purchase.page))) throw Error('Your StoryBundle account or purchase list changed during the import. Run it again.');
    const totalUnresolved = unresolved + conflicts.size;
    return {
      items: [...records].filter(([id]) => !conflicts.has(id)).map(([, item]) => item),
      checked,
      examined: index.length,
      skipped,
      unresolved: totalUnresolved,
      total: pending.length,
      listedTotal: index.length,
      completedPurchaseKeys: [...new Set([...skippedCompletedKeys, ...completedKeys])],
      unresolvedPurchaseKeys: [...new Set(unresolvedKeys)],
      requests: { indexRequests: 1, purchaseRequests: checked },
      incomplete: checked < pending.length || totalUnresolved > 0
    };
  }
  global.GalacticStoryBundle = { bundleKey, readIndex, readBundle, acquire };
}(globalThis));
