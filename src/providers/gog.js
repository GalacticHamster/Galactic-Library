/* GOG importer. It makes user-initiated requests from a tab where the user is
 * already signed in; no password, cookie copying, or OAuth token is handled. */
(function attachGogImporter(global) {
  'use strict';
  const MAX_PAGES = 500;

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

  function gogItemsFromProducts(value) {
    const items = [];
    for (const product of value?.products ?? []) {
      const providerItemId = String(product?.id ?? '').trim();
      const title = String(product?.title ?? '').replace(/\s+/gu, ' ').trim();
      // The games endpoint can also include atypical account entries. Do not
      // import movies or entries GOG does not identify as games.
      if (!/^\d+$/u.test(providerItemId) || !title || product?.isMovie || product?.isGame === false) continue;
      const platform = Object.entries(product?.worksOn ?? {})
        .filter(([, supported]) => Boolean(supported))
        .map(([name]) => name.toLowerCase());
      const detailUrl = gogDetailUrl(product?.url);
      items.push({
        providerItemId,
        title,
        mediaType: 'game',
        ownership: 'owned',
        platform,
        metadata: {
          source: 'gog-account-library',
          ...(detailUrl ? { detailUrl } : {})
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

  async function fetchGogGames(reportProgress = () => {}, knownItemIds = null, recover = false) {
    gogRetries=0;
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
        const pageItems = gogItemsFromProducts({products:validProducts});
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
    if (!allItems.size && (incomplete||!incremental)) throw new Error('GOG returned no readable games. Confirm that this signed-in account has games in its library.');
    const items = [...(incomplete?allItems:itemsById).values()];
    const snapshot=incomplete?{version:1,provider:'gog',complete:false,itemCount:items.length,scopes:[{id:'library',readCount:items.length,expectedCount:null,end:'partial-acquisition',pagesRead,complete:false,limitReached:false}],recovery:{failedItems}}:incremental?undefined:global.GalacticProviderSnapshot.completeProviderSnapshot('gog',items,scopes);
    return {items,snapshot,incomplete,failedItems,retries:gogRetries};
  }

  global.GalacticGog = { gogItemsFromProducts, newGogItems, pageCount, fetchGogGames };
}(globalThis));
