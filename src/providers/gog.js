/* GOG importer. It makes user-initiated requests from a tab where the user is
 * already signed in; no password, cookie copying, or OAuth token is handled. */
(function attachGogImporter(global) {
  'use strict';
  const MAX_PAGES = 500;
  const PRODUCTS_API_BATCH_SIZE = 50;

  function cleanTitle(value) {
    return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
  }

  function cleanSlug(value) {
    const slug = typeof value === 'string' ? value.trim() : '';
    return slug && slug.length <= 500 ? slug : '';
  }

  function gogPlatforms(compat) {
    if (!compat || typeof compat !== 'object') return [];
    const out = [];
    if (compat.windows) out.push('windows');
    if (compat.osx || compat.mac) out.push('mac');
    if (compat.linux) out.push('linux');
    return out;
  }

  function gogEntityNames(values) {
    if (!Array.isArray(values)) return [];
    const seen = new Set(), out = [];
    for (const entry of values) {
      const name = cleanTitle(typeof entry === 'string' ? entry : entry?.name);
      if (!name || name.length > 500 || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
      if (out.length >= 50) break;
    }
    return out;
  }

  function gogDetailUrl(value) {
    if (typeof value !== 'string' || !value.trim()) return '';
    try {
      const parsed = new URL(value.trim(), 'https://www.gog.com');
      if (parsed.protocol !== 'https:' || (parsed.hostname !== 'www.gog.com' && parsed.hostname !== 'gog.com')) return '';
      return `${parsed.origin}${parsed.pathname}`;
    } catch {
      return '';
    }
  }

  function gogParentIdFromV2(v2) {
    const reqs = Array.isArray(v2?._links?.requiresGames) ? v2._links.requiresGames : [];
    for (const entry of reqs) {
      const explicitId = String(entry?.id ?? '').trim();
      if (/^\d{1,32}$/u.test(explicitId)) return explicitId;
      const match = /\/games\/(\d+)(?:[/?#]|$)/u.exec(String(entry?.href ?? '').trim());
      if (match) return match[1];
    }
    return '';
  }

  function gogItemsFromProducts(value, { hidden = false } = {}) {
    const items = [];
    for (const product of value?.products ?? []) {
      const providerItemId = String(product?.id ?? '').trim();
      const title = cleanTitle(product?.title ?? '');
      // The games endpoint can also include atypical account entries. Do not
      // import movies or entries GOG does not identify as games.
      if (!/^\d+$/u.test(providerItemId) || !title || product?.isMovie || product?.isGame === false) continue;
      const platform = Object.entries(product?.worksOn ?? {})
        .filter(([, supported]) => Boolean(supported))
        .map(([name]) => name.toLowerCase());
      const detailUrl = gogDetailUrl(product?.url);
      const slug = cleanSlug(product?.slug);
      items.push({
        providerItemId,
        title,
        mediaType: 'game',
        ownership: 'owned',
        platform,
        metadata: {
          source: 'gog-account-library',
          ...(detailUrl ? { detailUrl } : {}),
          ...(slug ? { slug } : {}),
          ...(hidden ? { isHidden: true } : {})
        }
      });
    }
    return items;
  }

  function pageCount(value) {
    const parsed = Number(value?.totalPages);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 1;
  }

  function newGogItems(items, knownItemIds = []) {
    const known = new Set((Array.isArray(knownItemIds) ? knownItemIds : []).map((id) => String(id ?? '').trim()).filter(Boolean));
    return (Array.isArray(items) ? items : []).filter((item) => !known.has(String(item?.providerItemId ?? '').trim()));
  }

  // Retry parity (F-P2-03): identical in GOG, Epic and Kobo. Retries only
  // transport failures and transient HTTP statuses for read-only requests;
  // authentication and other client errors fail immediately.
  let gogRetries=0;
  const RETRY={maxRetries:3,baseBackoffMs:200,maxRetryAfterMs:30000,statuses:[429,500,502,503,504]};
  async function retryingFetch(request,{onRetry=()=>{}}={}){
    for(let attempt=0;;attempt++){
      let response,transport=false;
      try{response=await request();}catch(error){if(error?.name==='AbortError'&&!/timeout/iu.test(String(error?.message??'')))throw error;transport=true;if(attempt>=RETRY.maxRetries)throw error;}
      if(!transport&&(!RETRY.statuses.includes(response.status)||attempt>=RETRY.maxRetries))return response;
      const header=transport?null:response.headers?.get?.('retry-after');let delay=RETRY.baseBackoffMs*2**attempt;
      if(header){const seconds=Number(header),at=Date.parse(header),wait=Number.isFinite(seconds)?seconds*1000:Number.isFinite(at)?at-Date.now():NaN;if(Number.isFinite(wait)){if(wait>RETRY.maxRetryAfterMs)return response;delay=Math.max(delay,wait);}}
      try{response?.body?.cancel?.();}catch{}
      onRetry(attempt+1);
      await new Promise(resolve=>setTimeout(resolve,delay));
    }
  }
  async function fetchLibraryPage(hiddenFlag, page) {
    const parameters = new URLSearchParams({
      mediaType: '1',
      hiddenFlag: String(hiddenFlag),
      isUpdated: '0',
      page: String(page),
      sortBy: 'date_purchased'
    });
    let response;
    try{response=await retryingFetch(()=>fetch(`/account/getFilteredProducts?${parameters}`, { credentials: 'include', cache: 'no-store', signal: globalThis.AbortSignal?.timeout(20_000) }),{onRetry:()=>{gogRetries++;}});}
    catch{throw new Error('GL could not connect to GOG. Check your connection and retry.');}
    if (!response.ok) {
      const auth=response.status===401||response.status===403;
      throw Object.assign(new Error(auth?'GOG could not authorize the library request. Sign in to GOG or finish verifying your session, then retry.':`GOG returned ${response.status} while loading your library. Try again later.`),{fatal:auth});
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw Object.assign(new Error('GOG returned an unreadable library response. Reload your GOG library and retry; if it continues, try again later.'),{fatal:true});
    }
    if (!Array.isArray(payload?.products) || !Number.isSafeInteger(Number(payload.totalPages)) || Number(payload.totalPages) < 0) throw Object.assign(new Error('GOG returned an unreadable library response: GL does not recognize its structure. Retry later; if it continues, report the import failure.'),{fatal:true});
    return payload;
  }

  async function fetchOwnedProductIds() {
    let response;
    try {
      response = await retryingFetch(() => fetch('/user/data/games', { credentials: 'include', cache: 'no-store', signal: globalThis.AbortSignal?.timeout(20_000) }), { onRetry: () => { gogRetries++; } });
    } catch {
      return { ok: false, fatal: false, ids: [] };
    }
    if (!response.ok) {
      const auth = response.status === 401 || response.status === 403;
      if (auth) throw Object.assign(new Error('GOG could not authorize the library request. Sign in to GOG or finish verifying your session, then retry.'), { fatal: true });
      return { ok: false, fatal: false, ids: [] };
    }
    let payload;
    try { payload = await response.json(); } catch { return { ok: false, fatal: false, ids: [] }; }
    if (!Array.isArray(payload?.owned) || payload.owned.length > 50000) return { ok: false, fatal: false, ids: [] };
    const ids = [...new Set(payload.owned.map(id => String(id ?? '').trim()).filter(id => /^\d{1,32}$/u.test(id)))];
    return { ok: true, fatal: false, ids };
  }

  async function fetchPublicProductsBatch(batch) {
    let response;
    try {
      response = await retryingFetch(() => fetch(`https://api.gog.com/products?ids=${batch.join(',')}`, { credentials: 'omit', cache: 'no-store', signal: globalThis.AbortSignal?.timeout(20_000) }), { onRetry: () => { gogRetries++; } });
    } catch {
      return null;
    }
    if (!response.ok) return null;
    try {
      const payload = await response.json();
      return Array.isArray(payload) ? payload : null;
    } catch {
      return null;
    }
  }

  async function fetchPublicV2Game(id) {
    let response;
    try {
      response = await retryingFetch(() => fetch(`https://api.gog.com/v2/games/${id}`, { credentials: 'omit', cache: 'no-store', signal: globalThis.AbortSignal?.timeout(20_000) }), { onRetry: () => { gogRetries++; } });
    } catch {
      return null;
    }
    if (!response.ok) return null;
    try {
      const payload = await response.json();
      return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
    } catch {
      return null;
    }
  }

  async function fetchGogGames(reportProgress = () => {}, knownItemIds = null, recover = false, options = {}) {
    gogRetries=0;
    const { includeOwnedIndex = false, knownPackIds: priorKnownPackIds = [], unlistedOwnedIds: priorUnlistedOwnedIds = [], unresolvedOwnedIds: priorUnresolvedOwnedIds = [] } = options && typeof options === 'object' ? options : {};
    const itemsById = new Map(),allItems = new Map();
    let incomplete=false,failedItems=0;
    const incremental = Array.isArray(knownItemIds);
    let pagesRead = 0;
    let pagesExpected = 0;
    const scopes = [];
    const fetchPageSet = async (hiddenFlag) => {
      let page = 1;
      let totalPages = 1;
      let hasHiddenProducts = false;
      let expectedCount = null;
      let readCount = 0;
      const seenPages = new Set();
      try { do {
        reportProgress({ pagesRead, pagesExpected: Math.max(pagesExpected, pagesRead + 1), games: itemsById.size, hidden: Boolean(hiddenFlag) });
        const response = await fetchLibraryPage(hiddenFlag, page);
        pagesRead += 1;
        const reportedPages = Math.max(1, Number(response.totalPages));
        if (page > 1 && reportedPages !== totalPages) throw new Error('GOG changed its page count during the scan; no library changes were saved.');
        totalPages = reportedPages;
        if (!incremental && totalPages > MAX_PAGES) throw new Error(`GOG reported more than ${MAX_PAGES} pages; the full scan cannot be completed.`);
        const validProducts=response.products.filter(product=>{const valid=product&&typeof product==='object'&&((product.isMovie||product.isGame===false)||(/^\d+$/u.test(String(product.id??''))&&String(product.id).length<=500&&typeof product.title==='string'&&product.title.replace(/\s+/gu,' ').trim().length<=500&&product.title.trim()));if(!valid){failedItems++;incomplete=true;}return valid;});
        const pageItems = gogItemsFromProducts({products:validProducts},{hidden:Boolean(hiddenFlag)});
        for(const item of pageItems){if(allItems.has(item.providerItemId)){incomplete=true;}allItems.set(item.providerItemId,item);}
        const countValue = response.totalProducts;
        const count = countValue === undefined ? null : Number(countValue);
        if (count !== null && (!Number.isSafeInteger(count) || count < 0)) throw new Error('GOG returned an invalid product count.');
        if (page > 1 && count !== expectedCount) throw new Error('GOG changed its product count during the scan.');
        expectedCount = count;
        const signature = response.products.map((product) => product?.id).join('|');
        if (response.products.length && seenPages.has(signature)) throw new Error('GOG repeated a library page before finishing the scan.');
        seenPages.add(signature);
        if (!response.products.length && page < totalPages) throw new Error('GOG returned an empty page before the reported last page.');
        readCount += response.products.length;
        if (page === 1) {
          pagesExpected += totalPages;
          hasHiddenProducts = Boolean(response?.hasHiddenProducts);
        }
        const itemsToSave = incremental ? newGogItems(pageItems, knownItemIds) : pageItems;
        for (const item of itemsToSave) itemsById.set(item.providerItemId, item);
        reportProgress({ pagesRead, pagesExpected, games: itemsById.size, hidden: Boolean(hiddenFlag) });
        // GOG's purchase-date order is newest first. Once an entire
        // readable page is known, older pages cannot add a new entitlement.
        if (incremental && !recover && !incomplete && pageItems.length && !itemsToSave.length) break;
        page += 1;
        if (page > MAX_PAGES && page <= totalPages) throw new Error('GOG reached its pagination limit before completing the scan.');
      } while (page <= totalPages);
      if (!incremental) scopes.push(global.GalacticProviderSnapshot.completedScope(hiddenFlag ? 'hidden' : 'library', readCount, expectedCount, 'pagination-end', page - 1));
      if(!incremental&&expectedCount!==null&&expectedCount!==readCount)incomplete=true;
      }catch(error){if(error.fatal||!allItems.size)throw error;incomplete=true;}
      return { hasHiddenProducts };
    };

    // GOG's normal library response tells us whether a second hidden-products
    // pass is necessary. Keep it user-initiated and do not assume hidden games
    // should be omitted from an ownership library.
    const normalLibrary = await fetchPageSet(0);
    if (normalLibrary.hasHiddenProducts) await fetchPageSet(1);

    // Authoritative /user/data/games cross-check: recovers owned DLCs and any
    // unlisted owned games omitted from getFilteredProducts without duplicating
    // bundle/redemption pack wrappers. Affirmatively typed public packs are
    // tracked in knownPackIds separately from catalog-omitted unlistedOwnedIds
    // and transient-failure unresolvedOwnedIds.
    let ownedIndexCount = 0;
    let ownedIndexRequests = 0;
    const resolvedPackIds = new Set();
    const unlistedOwnedIds = new Set();
    const unresolvedOwnedIds = new Set();
    if (includeOwnedIndex) {
      reportProgress({ pagesRead, pagesExpected, games: itemsById.size, hidden: false, phase: 'owned-index' });
      ownedIndexRequests++;
      const ownedIndex = await fetchOwnedProductIds();
      if (!ownedIndex.ok) {
        incomplete = true;
        for (const id of priorKnownPackIds) if (/^\d{1,32}$/u.test(String(id ?? ''))) resolvedPackIds.add(String(id));
        for (const id of priorUnlistedOwnedIds) if (/^\d{1,32}$/u.test(String(id ?? ''))) unlistedOwnedIds.add(String(id));
        for (const id of priorUnresolvedOwnedIds) if (/^\d{1,32}$/u.test(String(id ?? ''))) unresolvedOwnedIds.add(String(id));
      } else {
        const ownedIds = ownedIndex.ids;
        ownedIndexCount = ownedIds.length;
        const ownedSet = new Set(ownedIds);
        const knownSet = new Set((incremental ? knownItemIds : []).map(id => String(id ?? '').trim()).filter(Boolean));
        const priorPackSet = new Set((incremental && !recover ? priorKnownPackIds : []).map(id => String(id ?? '').trim()).filter(id => /^\d{1,32}$/u.test(id)));
        const priorUnlistedSet = new Set((incremental && !recover ? priorUnlistedOwnedIds : []).map(id => String(id ?? '').trim()).filter(id => /^\d{1,32}$/u.test(id)));
        const priorUnresolvedSet = new Set((Array.isArray(priorUnresolvedOwnedIds) ? priorUnresolvedOwnedIds : []).map(id => String(id ?? '').trim()).filter(id => /^\d{1,32}$/u.test(id)));
        for (const id of priorPackSet) {
          if (ownedSet.has(id) && !allItems.has(id) && !priorUnresolvedSet.has(id)) resolvedPackIds.add(id);
        }
        for (const id of priorUnlistedSet) {
          if (ownedSet.has(id) && !allItems.has(id) && !priorUnresolvedSet.has(id) && !resolvedPackIds.has(id)) unlistedOwnedIds.add(id);
        }
        const candidates = ownedIds.filter(id => !allItems.has(id) && (priorUnresolvedSet.has(id) || (!knownSet.has(id) && !priorPackSet.has(id) && !priorUnlistedSet.has(id))));
        const dlcCandidates = [];
        for (let offset = 0; offset < candidates.length; offset += PRODUCTS_API_BATCH_SIZE) {
          const batch = candidates.slice(offset, offset + PRODUCTS_API_BATCH_SIZE);
          reportProgress({ pagesRead, pagesExpected, games: itemsById.size, hidden: false, phase: 'dlc-lookup', checked: offset, totalCandidates: candidates.length });
          ownedIndexRequests++;
          const batchProducts = await fetchPublicProductsBatch(batch);
          if (!batchProducts) {
            incomplete = true;
            failedItems += batch.length;
            for (const id of batch) unresolvedOwnedIds.add(id);
            continue;
          }
          const byId = new Map();
          for (const entry of batchProducts) {
            const eid = String(entry?.id ?? '').trim();
            if (/^\d{1,32}$/u.test(eid)) byId.set(eid, entry);
          }
          for (const id of batch) {
            const entry = byId.get(id);
            if (!entry) {
              // Omitted from HTTP 200 api.gog.com/products: no public catalog
              // metadata (for example secret redemption packs or delisted
              // catalog entries). Keep distinct from affirmatively typed packs
              // and re-evaluate fresh on Full Rescan.
              unlistedOwnedIds.add(id);
              continue;
            }
            const gameType = String(entry.game_type ?? '').toLowerCase();
            const title = cleanTitle(entry.title ?? '');
            if (gameType === 'dlc') {
              if (!title || title.length > 500) {
                failedItems++;
                incomplete = true;
                unresolvedOwnedIds.add(id);
              } else {
                dlcCandidates.push({ id, entry });
              }
            } else if (gameType === 'game') {
              if (!title || title.length > 500) {
                failedItems++;
                incomplete = true;
                unresolvedOwnedIds.add(id);
                continue;
              }
              const detailUrl = gogDetailUrl(entry.links?.product_card);
              const slug = cleanSlug(entry.slug);
              const item = {
                providerItemId: id,
                title,
                mediaType: 'game',
                ownership: 'owned',
                platform: gogPlatforms(entry.content_system_compatibility),
                metadata: {
                  source: 'gog-account-library',
                  gogDiscoverySource: 'owned-index',
                  ...(detailUrl ? { detailUrl } : {}),
                  ...(slug ? { slug } : {})
                }
              };
              allItems.set(id, item);
              itemsById.set(id, item);
            } else {
              // Affirmatively typed pack / bundle wrapper (e.g. game_type === 'pack')
              // whose constituent base games appear in getFilteredProducts.
              resolvedPackIds.add(id);
            }
          }
        }
        for (const { id, entry } of dlcCandidates) {
          ownedIndexRequests++;
          const v2 = await fetchPublicV2Game(id);
          const v2Title = cleanTitle(v2?._embedded?.product?.title ?? '');
          const title = v2Title && v2Title.length <= 500 ? v2Title : cleanTitle(entry.title ?? '');
          const parentProviderItemId = v2 ? gogParentIdFromV2(v2) : '';
          const developers = v2 ? gogEntityNames(v2?._embedded?.developers) : [];
          const publisher = v2 ? cleanTitle(v2?._embedded?.publisher?.name ?? '') : '';
          const detailUrl = gogDetailUrl(v2?._links?.store?.href) || gogDetailUrl(entry.links?.product_card);
          const slug = cleanSlug(entry.slug);
          const item = {
            providerItemId: id,
            title,
            mediaType: 'game-addon',
            ownership: 'owned',
            platform: gogPlatforms(entry.content_system_compatibility),
            metadata: {
              source: 'gog-account-library',
              gogDiscoverySource: 'owned-index',
              ...(parentProviderItemId ? { parentProviderItemId } : {}),
              ...(developers.length ? { developers } : {}),
              ...(publisher && publisher.length <= 500 ? { publisher } : {}),
              ...(detailUrl ? { detailUrl } : {}),
              ...(slug ? { slug } : {})
            }
          };
          allItems.set(id, item);
          itemsById.set(id, item);
          if (!v2) {
            incomplete = true;
            unresolvedOwnedIds.add(id);
          }
        }
        if (!incremental && !incomplete && ownedIds.length) {
          scopes.push(global.GalacticProviderSnapshot.completedScope('owned-index', ownedIds.length, ownedIds.length, 'index-complete', Math.max(1, ownedIndexRequests)));
        }
      }
    }

    if (!allItems.size && (incomplete||!incremental)) throw new Error('GOG returned no readable games. Confirm that this signed-in account has games in its library.');
    const items = [...(incomplete?allItems:itemsById).values()];
    const snapshot=incomplete?{version:1,provider:'gog',complete:false,itemCount:items.length,scopes:[{id:'library',readCount:items.length,expectedCount:null,end:'partial-acquisition',pagesRead:Math.max(1,pagesRead),complete:false,limitReached:false}],recovery:{failedItems}}:incremental?undefined:global.GalacticProviderSnapshot.completeProviderSnapshot('gog',items,scopes);
    const knownPackList = [...resolvedPackIds].filter(id => !allItems.has(id) && !unresolvedOwnedIds.has(id)).sort((a, b) => Number(a) - Number(b));
    const knownPackSetOut = new Set(knownPackList);
    const unlistedList = [...unlistedOwnedIds].filter(id => !allItems.has(id) && !unresolvedOwnedIds.has(id) && !knownPackSetOut.has(id)).sort((a, b) => Number(a) - Number(b));
    const unresolvedList = [...unresolvedOwnedIds].sort((a, b) => Number(a) - Number(b));
    const syncState = includeOwnedIndex ? { ...(knownPackList.length ? { knownPackIds: knownPackList } : {}), ...(unlistedList.length ? { unlistedOwnedIds: unlistedList } : {}), ...(unresolvedList.length ? { unresolvedOwnedIds: unresolvedList } : {}) } : undefined;
    return {items,snapshot,incomplete,failedItems,retries:gogRetries,...(includeOwnedIndex?{syncState,ownedIndexCount,ownedIndexRequests}:{})};
  }

  global.GalacticGog = { gogItemsFromProducts, newGogItems, pageCount, fetchGogGames };
}(globalThis));
