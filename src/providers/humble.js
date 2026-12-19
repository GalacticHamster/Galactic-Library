/* Legacy Humble purchase importer. Humble retired the /api/v1/user/order and
 * /api/v1/order/<key> endpoints in November 2026, so humble-content.js no longer
 * issues live /api/v1 requests. Pure parsing, redaction, and injectable fetch
 * helpers remain here for regression coverage and legacy compatibility.
 * Redemption values are removed from response text before parsing. */
(function attachHumbleImporter(global) {
  'use strict';

  const BETWEEN_PURCHASES_MS = 175;
  const REDACTED_REDEMPTION_VALUE = '__GALACTIC_REDACTED_REDEMPTION_VALUE__';

  function compactText(value) {
    return String(value ?? '').replace(/\s+/gu, ' ').trim();
  }

  function orderKey(order) {
    return compactText(order?.gamekey ?? order?.key ?? order?.order_key);
  }

  function purchaseIdsForSync(orders, knownPurchaseIds = []) {
    const known = new Set((Array.isArray(knownPurchaseIds) ? knownPurchaseIds : []).map(compactText).filter(Boolean));
    const purchaseIds = [...new Set((Array.isArray(orders) ? orders : []).map(orderKey).filter(Boolean))];
    return {
      purchaseIds,
      newPurchaseIds: purchaseIds.filter((purchaseId) => !known.has(purchaseId)),
      knownPurchaseIds: known
    };
  }

  function redactRedemptionValues(serialized) {
    return String(serialized ?? '').replace(/("(?:redeemed_)?key(?:_val|_value)?"\s*:\s*)"((?:[^"\\]|\\.)*)"/giu, (match, prefix, encodedValue) => `${prefix}${encodedValue.length ? `"${REDACTED_REDEMPTION_VALUE}"` : '""'}`);
  }

  async function readHumble(path, decode) {
    for (let attempt = 0; ; attempt++) {
      const signal = global.AbortSignal?.timeout(20_000);
      let response;
      try {
        response = await fetch(path, {
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal
        });
        if (response.ok) return await decode(response);
      } catch (error) {
        if (attempt >= 2 || !signal?.aborted) throw error;
        await wait(500 * 2 ** attempt);
        continue;
      }
      const status = response.status;
      if (status === 401 || status === 403) {
        throw Object.assign(new Error('Your Humble login has expired. Sign in and try again.'), { code: 'HUMBLE_AUTH_REQUIRED' });
      }
      const retryAfter = response.headers?.get('Retry-After')?.trim();
      const advertised = !retryAfter ? 0 : /^\d+$/u.test(retryAfter)
        ? Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now()) || 0;
      if ((status === 408 || status === 429 || status >= 500 && status <= 599) && attempt < 2 && advertised <= 20_000) {
        await wait(Math.max(advertised, (status === 429 ? 1000 : 500) * 2 ** attempt));
        continue;
      }
      if (status === 429 || advertised > 20_000 && status === 503) {
        throw Object.assign(new Error('Humble asked to slow down. Wait before retrying.'), { code: 'HUMBLE_RATE_LIMITED' });
      }
      throw new Error(`Humble returned ${status}.`);
    }
  }

  async function fetchOrderDetail(purchaseId) {
    // Redact before parsing because order details can include redemption values.
    const detail = await readHumble(`/api/v1/order/${encodeURIComponent(purchaseId)}?all_tpkds=true`,
      async (response) => JSON.parse(redactRedemptionValues(await response.text())));
    if(Object.hasOwn(detail??{},'gamekey')&&detail.gamekey!==purchaseId)throw new Error('Humble returned a different purchase identity.');
    if (!detail || typeof detail !== 'object' || Array.isArray(detail) || !Array.isArray(detail.subproducts ?? detail.products)) throw new Error('Humble returned a malformed purchase detail.');
    if ((detail.subproducts ?? detail.products).some((product) => !product || typeof product !== 'object' || Array.isArray(product)
      || !compactText(product.human_name ?? product.product_name ?? product.title ?? product.name) && !emptyNonContentProduct(product))) throw new Error('Humble returned an unreadable purchase product.');
    for (const value of [detail?.tpkd_dict?.all_tpks, detail?.tpkd_dict?.all_tpkds, detail?.all_tpks, detail?.all_tpkds]) {
      if (value !== undefined && (!Array.isArray(value) || value.some((record) => !record || !compactText(record.human_name ?? record.product_name ?? record.name)))) throw new Error('Humble returned malformed third-party entitlements.');
    }
    return detail;
  }

  function normalizeDate(value) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      const milliseconds = value < 100000000000 ? value * 1000 : value;
      const date = new Date(milliseconds);
      return Number.isNaN(date.valueOf()) ? null : date.toISOString();
    }
    if (typeof value !== 'string' || !value.trim()) return null;
    if (/^\d{10,13}$/u.test(value.trim())) return normalizeDate(Number(value));
    return Number.isNaN(Date.parse(value)) ? null : value.trim();
  }

  function purchasedAtFrom(order, detail) {
    const records = [order, order?.order, order?.purchase, order?.metadata, detail, detail?.order, detail?.purchase, detail?.metadata];
    const keys = ['purchased_at', 'purchase_date', 'order_date', 'created_at', 'created', 'date', 'timestamp'];
    for (const record of records) {
      if (!record || typeof record !== 'object') continue;
      for (const key of keys) {
        const date = normalizeDate(record[key]);
        if (date) return date;
      }
    }
    return null;
  }

  function bundleNameFrom(order, detail) {
    return compactText(order?.product?.human_name ?? order?.product ?? detail?.product?.human_name ?? detail?.product ?? order?.name);
  }

  function productKind(product) {
    const serialized = JSON.stringify(product);
    if(['category','content_type','item_content_type','product_type'].some(key=>String(product?.[key]??'').toLowerCase()==='software'))return 'software';
    if (/"(?:category|content_type|item_content_type|product_type)"\s*:\s*"(?:game|software|dlc)"/iu.test(serialized)
      || /"(?:platform|platform_name|key_type|storefront)"\s*:\s*"[^"\\]*(?:steam|gog|epic|origin|uplay|ubisoft|ea(?:\s+app)?|itch(?:\.io)?|windows|mac|linux|android|ios)[^"\\]*"/iu.test(serialized)
      || /"(?:platforms|platforms_and_oses)"\s*:\s*(?:\[[^\]]*"(?:steam|gog|epic|windows|mac|linux|android|ios)|\{)/iu.test(serialized)
      || /\.(?:exe|dmg|apk|appimage|x86_64)(?:["?\\]|$)/iu.test(serialized)) return 'game';
    // Audio-book bundles occasionally include a PDF booklet too, so check
    // their audio delivery before the generic ebook/comic formats below.
    if (/\.(?:mp3|m4a|m4b|aac|flac|ogg|opus|wav)(?:["?\\]|$)/iu.test(serialized)
      || /"(?:category|content_type|item_content_type|product_type|format|filetype|extension|platform|platform_name)"\s*:\s*"(?:audio|audiobook|audio[ _-]?book|mp3|m4a|m4b|aac|flac|ogg|opus|wav)"/iu.test(serialized)) return 'audiobook';
    if (/\.(?:pdf|epub|cbz|cbr|mobi)(?:["?\\]|$)/iu.test(serialized)
      || /"(?:format|filetype|extension)"\s*:\s*"(?:pdf|epub|cbz|cbr|mobi)"/iu.test(serialized)) return 'book';
    return null;
  }

  function emptyNonContentProduct(product) {
    // Live orders can include a nameless, non-deliverable placeholder beside
    // named key entitlements. It cannot create an item. Keep rejecting missing
    // titles when any supported media/delivery evidence exists or this explicit
    // empty-download shape is absent.
    return typeof product.machine_name === 'string' && Boolean(compactText(product.machine_name))
      && Array.isArray(product.downloads) && product.downloads.length === 0 && productKind(product) === null;
  }

  function directProductIdentity(product, index) {
    const nativeId = compactText(product?.machine_name ?? product?.product_key ?? product?.product_id ?? product?.id ?? product?.uuid);
    // Humble does not always expose a product-level ID. The position is a
    // non-title fallback scoped to the immutable purchase identifier.
    return nativeId || `position-${index}`;
  }

  function thirdPartyKeyRecords(detail) {
    const containers = [detail?.tpkd_dict?.all_tpks, detail?.tpkd_dict?.all_tpkds, detail?.all_tpks, detail?.all_tpkds];
    return containers.flatMap((records) => Array.isArray(records) ? records.filter((record) => record && typeof record === 'object') : []);
  }

  function humbleItemsFromOrder(detail, order, purchaseId) {
    const sourceBundle = bundleNameFrom(order, detail);
    const acquiredAt = purchasedAtFrom(order, detail);
    const baseMetadata = { source: 'humble-purchase-library', sourceBundle, purchaseId };
    const products = Array.isArray(detail?.subproducts) ? detail.subproducts : Array.isArray(detail?.products) ? detail.products : [];
    const directItems = (products.length ? products : [detail]).flatMap((product, index) => {
      const title = compactText(product?.human_name ?? product?.product_name ?? product?.title ?? product?.name);
      const mediaType = productKind(product);
      if (!title || !mediaType) return [];
      return [{
        providerItemId: `${purchaseId}:product:${directProductIdentity(product, index)}`,
        title,
        mediaType,
        ownership: 'owned',
        acquiredAt,
        metadata: { ...baseMetadata, ...(global.GalacticProviderMetadata?.extract(product) ?? {}), entitlement: 'direct-download' }
      }];
    });
    const thirdPartyItems = thirdPartyKeyRecords(detail).flatMap((record, index) => {
      const title = compactText(record?.human_name ?? record?.product_name ?? record?.name);
      if (!title) return [];
      const machineName = compactText(record?.machine_name) || `position-${index}`;
      const keyIndex = Number.isInteger(record?.keyindex) ? record.keyindex : 0;
      return [{
        providerItemId: `${purchaseId}:entitlement:${machineName}:${keyIndex}`,
        title,
        mediaType: productKind(record)==='software'||/\bsoftware\s+bundle\b/iu.test(baseMetadata.sourceBundle)?'software':'game',
        ownership: 'owned',
        acquiredAt,
        metadata: { ...baseMetadata, entitlement: 'third-party-key', keyType: compactText(record?.key_type_human_name ?? record?.key_type), ...keyEvidence(record) }
      }];
    });
    const keyedTitles=new Set(thirdPartyItems.map(item=>item.title.toLowerCase()));
    return [...directItems.filter(item=>!['game','software'].includes(item.mediaType)||!keyedTitles.has(item.title.toLowerCase())), ...thirdPartyItems];
  }

  function keyEvidence(record) {
    const status=record.is_expired===true?'expired':record.is_available===false||record.key_status==='unavailable'?'unavailable':
      ['redeemed_key_val','redeemed_key_value','key_val','key_value','key'].some(field=>record[field]===REDACTED_REDEMPTION_VALUE)?'revealed':
      !Object.hasOwn(record,'redeemed_key_val')?'unrevealed':'unknown';
    const raw=record.expiration_date??record.expiry_date;
    const timestamp=typeof raw==='number'?raw*(raw<1e12?1000:1):typeof raw==='string'&&raw.trim()?Date.parse(raw):NaN;
    return {keyStatus:status,expiresAt:Number.isFinite(timestamp)&&Math.abs(timestamp)<8.64e15?new Date(timestamp).toISOString():null};
  }

  function wait(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  async function fetchHumblePurchases(reportProgress = () => {}, knownPurchaseIds = null, refreshPurchaseIds = []) {
    reportProgress({ purchasesRead: 0, purchasesTotal: 0, items: 0 });
    const response = await readHumble('/api/v1/user/order?all=true', (response) => response.json());
    const orders = Array.isArray(response) ? response : response?.data ?? response?.orders;
    if (!Array.isArray(orders)) throw new Error('Humble returned an unexpected purchase list. Please report this page format.');
    const keyedOrders = orders.map((order) => ({ order, purchaseId: orderKey(order) })).filter(({ purchaseId }) => purchaseId);
    if (keyedOrders.length !== orders.length) throw new Error('Humble returned purchases without readable IDs. No library changes were saved.');
    const sync = purchaseIdsForSync(orders, knownPurchaseIds ?? []);
    const incremental = Array.isArray(knownPurchaseIds);
    const selectedPurchaseIds = incremental ? new Set([...sync.newPurchaseIds,...refreshPurchaseIds]) : new Set(sync.purchaseIds);
    const selectedOrders = keyedOrders.filter(({ purchaseId }) => selectedPurchaseIds.has(purchaseId));
    const itemsById = new Map();
    const failures = [];
    const completedPurchaseIds = new Set(incremental ? sync.knownPurchaseIds : []);
    const successfulPurchaseIds=[];
    let purchasesRead = 0;
    for (let index = 0; index < selectedOrders.length; index += 1) {
      const { order, purchaseId } = selectedOrders[index];
      reportProgress({ purchasesRead: index, purchasesTotal: selectedOrders.length, items: itemsById.size, skippedKnown: keyedOrders.length - selectedOrders.length });
      try {
        purchasesRead++;
        const detail = await fetchOrderDetail(purchaseId);
        for (const item of humbleItemsFromOrder(detail, order, purchaseId)) itemsById.set(item.providerItemId, item);
        completedPurchaseIds.add(purchaseId);
        successfulPurchaseIds.push(purchaseId);
      } catch (error) {
        if(error?.code==='HUMBLE_AUTH_REQUIRED')throw error;
        completedPurchaseIds.delete(purchaseId);
        failures.push(purchaseId);
        if (error?.code === 'HUMBLE_RATE_LIMITED') {
          for (const remaining of selectedOrders.slice(index + 1)) {
            completedPurchaseIds.delete(remaining.purchaseId);
            failures.push(remaining.purchaseId);
          }
          if (!successfulPurchaseIds.length) throw error;
          break;
        }
      }
      reportProgress({ purchasesRead: index + 1, purchasesTotal: selectedOrders.length, items: itemsById.size, skippedKnown: keyedOrders.length - selectedOrders.length });
      if (index + 1 < selectedOrders.length) await wait(BETWEEN_PURCHASES_MS);
    }
    if (failures.length && !successfulPurchaseIds.length && !incremental) throw new Error(`${failures.length} Humble purchase${failures.length === 1 ? '' : 's'} could not be read; no library changes were saved. Please try again.`);
    if (!itemsById.size && !incremental && keyedOrders.length && !failures.length) throw new Error('Humble purchases contained no supported game, audiobook, or book entitlements.');
    return {
      items: [...itemsById.values()],
      purchasesRead,
      skippedKnown: keyedOrders.length - selectedOrders.length,
      failures,
      successfulPurchaseIds,
      knownPurchaseIds: [...completedPurchaseIds],
      snapshot: incremental ? undefined : failures.length ? {
        version:1,provider:'humble',complete:false,itemCount:itemsById.size,successfulPurchaseIds,failedPurchaseIds:failures,
        scopes:[{id:'purchases',complete:false,limitReached:false,end:'partial-acquisition',readCount:successfulPurchaseIds.length,expectedCount:sync.purchaseIds.length,pagesRead:Math.max(1,purchasesRead)}]
      } : global.GalacticProviderSnapshot.completeProviderSnapshot('humble', [...itemsById.values()], [global.GalacticProviderSnapshot.completedScope('purchases', completedPurchaseIds.size, sync.purchaseIds.length, 'index-complete', Math.max(1, selectedOrders.length))])
    };
  }

  global.GalacticHumble = { redactRedemptionValues, humbleItemsFromOrder, purchaseIdsForSync, fetchHumblePurchases };
}(globalThis));
