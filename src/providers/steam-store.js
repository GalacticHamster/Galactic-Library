/* Steam Store importer. It makes user-initiated authenticated requests from a
 * tab where Steam is already signed in; no password, cookie copying, or API
 * key is involved. */
(function attachSteamStoreImporter(global) {
  'use strict';

  const STORE_ITEMS_BATCH_SIZE = 100;
  const BETWEEN_BATCHES_MS = 500;
  const OUTCOMES=['games','dlc','software','movies','unsupported','unavailable','absent','missingTitle','invalidTitle','invalidType','conflictingDuplicate','http','authentication','malformed','classification','network','other'];
  const ADMITTED_OUTCOMES=new Set(['games','dlc','software','movies']);
  const SAMPLE_LIMIT=20;
  let sampling=false,sampleGeneration=0,lastSample=null;
  const appId=value=>{
    if(typeof value!=='number'&&typeof value!=='string')return null;
    const text=String(value).trim();if(!/^\d+$/u.test(text))return null;
    const number=Number(text);return Number.isSafeInteger(number)&&number>0&&number<=0xffffffff?String(number):null;
  };
  const titleText=value=>typeof value==='string'?value.replace(/\s+/gu,' ').trim():'';
  const licenseKey=value=>titleText(value).replace(/[\u2122\u2120\u00ae\u00a9]/gu,' ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  function readStoreSteamId() {
    try {
      const raw = global.document?.getElementById?.('application_config')?.getAttribute?.('data-userinfo');
      if (typeof raw !== 'string' || !raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed?.logged_in === false) return null;
      const id = typeof parsed?.steamid === 'string' ? parsed.steamid.trim() : '';
      return /^\d{17}$/u.test(id) ? id : null;
    } catch {
      return null;
    }
  }
  function setDiagnosticSampling(enabled){sampling=enabled===true;sampleGeneration++;lastSample=null;return {enabled:sampling,notice:'Sampled App IDs may reveal part of your Steam library. They stay in this page and are never included in timing exports.'};}
  function getDiagnosticSample(){return sampling&&lastSample?JSON.parse(JSON.stringify(lastSample)):null;}
  function sampleOutcome(sample,id,outcome,item,returnedEntry){
    if(!sample||ADMITTED_OUTCOMES.has(outcome))return;
    const type=appType(item?.type),row={appId:id,outcome,...(typeof returnedEntry==='boolean'?{returnedEntry}:{}),...(returnedEntry&&item?{hasUsableName:outcome!=='invalidTitle'&&Boolean(titleText(item.name)),...(type!==null?{returnedType:type}:{})}:{})};
    if(outcome==='unavailable')Object.assign(row,{resultCode:item.success,...(typeof item.visible==='boolean'?{visible:item.visible}:{})});
    const rows=sample.groups[outcome]??=[];const existing=rows.findIndex(row=>row.appId===id);if(existing>=0)rows.splice(existing,1);
    rows.push(row);rows.sort((a,b)=>Number(a.appId)-Number(b.appId));if(rows.length>SAMPLE_LIMIT)rows.pop();
  }

  function ownedAppIdsFromDynamicStore(value) {
    const values = Array.isArray(value?.rgOwnedApps) ? value.rgOwnedApps : [];
    return [...new Set(values.map(appId).filter(Boolean))];
  }

  function ownedPackageIdsFromDynamicStore(value) {
    const values = Array.isArray(value?.rgOwnedPackages) ? value.rgOwnedPackages : [];
    return [...new Set(values.map(appId).filter(Boolean))];
  }

  function newOwnedAppIds(appIds, knownAppIds = []) {
    const known = new Set((Array.isArray(knownAppIds) ? knownAppIds : []).map(appId).filter(Boolean));
    return [...new Set((Array.isArray(appIds)?appIds:[]).map(appId).filter(Boolean))].filter(id=>!known.has(id));
  }

  function classifySteamAppType(type, parentAppId) {
    if (type === 0) return { mediaType: 'game', outcome: 'games', steamAppType: null };
    if (type === 4) return { mediaType: 'game-addon', outcome: 'dlc', steamAppType: null, linkParent: true };
    if (type === 6) return { mediaType: 'software', outcome: 'software', steamAppType: 'software' };
    if (type === 7) return { mediaType: 'movie', outcome: 'movies', steamAppType: 'movie' };
    if (type === 11) return { mediaType: 'game-addon', outcome: 'dlc', steamAppType: 'music', linkParent: true };
    if (type === 14 && parentAppId) return { mediaType: 'game-addon', outcome: 'dlc', steamAppType: 'expansion', linkParent: true };
    return null;
  }

  const STEAM_MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
  function parseSteamLicenseDate(raw) {
    const text = titleText(raw);
    const m = /^([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4})$/u.exec(text) || /^(\d{1,2})\s+([A-Za-z]{3}),\s*(\d{4})$/u.exec(text);
    if (!m) return null;
    const isDayFirst = /^\d/u.test(m[1]);
    const monthIdx = STEAM_MONTHS[(isDayFirst ? m[2] : m[1]).toLowerCase()];
    const day = Number(isDayFirst ? m[1] : m[2]);
    const year = Number(m[3]);
    if (monthIdx === undefined || day < 1 || day > 31 || year < 2000 || year > 2100) return null;
    const d = new Date(Date.UTC(year, monthIdx, day));
    return Number.isFinite(d.getTime()) && d.getUTCMonth() === monthIdx && d.getUTCDate() === day ? d.toISOString() : null;
  }

  function normalizeSteamAcquisitionMethod(raw) {
    const text = titleText(raw).toLowerCase();
    if (!text) return null;
    if (text === 'retail') return 'retail';
    if (text === 'steam store') return 'steam-store';
    if (text === 'complimentary') return 'complimentary';
    if (text.includes('gift') || text.includes('guest pass')) return 'gift';
    return null;
  }

  function parseSteamLicensesHtml(html) {
    if (typeof html !== 'string' || !html) return [];
    const rows = [];
    const decodeEntities = value => value
      .replace(/&amp;/gu, '&').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"').replace(/&#39;/gu, "'")
      .replace(/&#(\d+);/gu, (_, n) => { const c = Number(n); return Number.isFinite(c) && c > 0 && c <= 0x10ffff ? String.fromCodePoint(c) : ''; });
    const tableMatch = /<table[^>]*class="[^"]*\baccount_table\b[^"]*"[^>]*>([\s\S]*?)<\/table>/iu.exec(html);
    if (!tableMatch) return [];
    const rowRe = /<tr[^>]*>([\s\S]*?)<\/tr>/giu;
    let rm;
    while ((rm = rowRe.exec(tableMatch[1])) !== null) {
      const cells = [];
      const cellRe = /<td[^>]*>([\s\S]*?)<\/td>/giu;
      let cm;
      while ((cm = cellRe.exec(rm[1])) !== null) cells.push(cm[1]);
      if (cells.length < 3) continue;
      const dateIso = parseSteamLicenseDate(decodeEntities(cells[0].replace(/<[^>]+>/gu, ' ')));
      if (!dateIso) continue;
      const cleanedTitleHtml = cells[1].replace(/<div[^>]*class="[^"]*free_license_remove_link[^"]*"[^>]*>[\s\S]*?<\/div>/giu, '');
      const title = titleText(decodeEntities(cleanedTitleHtml.replace(/<[^>]+>/gu, ' ')));
      if (!title || title.length > 500) continue;
      const method = normalizeSteamAcquisitionMethod(decodeEntities(cells[2].replace(/<[^>]+>/gu, ' ')));
      rows.push({ acquiredAt: dateIso, title, ...(method ? { method } : {}) });
    }
    return rows;
  }

  function entityNames(values) {
    if (!Array.isArray(values)) return [];
    const seen = new Set(), out = [];
    for (const entry of values) {
      const name = titleText(typeof entry === 'string' ? entry : entry?.name);
      if (!name || name.length > 500 || seen.has(name)) continue;
      seen.add(name); out.push(name);
      if (out.length >= 50) break;
    }
    return out;
  }

  function libraryItemsFromStoreItems(value, allowedIds) {
    const libraryItems = [];
    const allowed=new Set([...allowedIds].map(appId).filter(Boolean));
    for (const item of value?.response?.store_items ?? []) {
      const providerItemId = appId(item?.appid);
      const title = titleText(item?.name);
      const type = appType(item?.type);
      const parentAppId = appId(item?.related_items?.parent_appid);
      const classification = classifySteamAppType(type, parentAppId);
      if (!providerItemId || !allowed.has(providerItemId) || !title || !classification) continue;
      const developers = entityNames(item?.basic_info?.developers);
      const publishers = entityNames(item?.basic_info?.publishers);
      libraryItems.push({
        providerItemId,
        title,
        mediaType: classification.mediaType,
        ownership: 'owned',
        metadata: {
          source: 'steam-store-browse-items',
          ...(classification.linkParent && parentAppId ? { parentProviderItemId: parentAppId } : {}),
          ...(classification.steamAppType ? { steamAppType: classification.steamAppType } : {}),
          ...(developers.length ? { developers } : {}),
          ...(publishers.length ? { publisher: publishers[0] } : {})
        }
      });
    }
    return libraryItems;
  }

  const appType=value=>(typeof value==='number'||typeof value==='string'&&/^-?\d+$/u.test(value))&&Number.isSafeInteger(Number(value))?Number(value):null;
  const failure=(kind,status)=>Object.assign(new Error(kind==='http'||kind==='authentication'?'Steam title service returned '+(status?'HTTP '+status:'an HTTP error')+'.':kind==='malformed'?'Steam returned a malformed title-service response.':'Steam title-service request failed.'),{steamFailure:kind,...(Number.isInteger(status)&&status>=100&&status<=599?{httpStatus:status}:{})});
  function failureLabel(value){
    if(['http','authentication'].includes(value.kind)&&value.httpStatus)return 'Steam title lookup returned HTTP '+value.httpStatus+'.';
    return {malformed:'Steam returned an unreadable title response.',classification:'Some Steam catalog entries could not be interpreted.',unavailable:'Steam reported some catalog entries unavailable; this does not change ownership.',absent:'Some requested App IDs had no identifiable row in the title response.',missingTitle:'Some returned Steam entries have no title.',invalidTitle:'Some returned Steam entries have invalid title data.',invalidType:'Some returned Steam entries have no valid application type.',conflictingDuplicate:'Steam returned conflicting entries for some App IDs.',network:'Steam title lookup could not connect.'}[value.kind]??'Some Steam titles could not be resolved.';
  }

  function wait(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  async function requestStoreItems(batch, idField = 'appid') {
    const input = {
      ids: batch.map((id) => ({ [idField]: Number(id) })),
      context: { language: 'english', country_code: 'US', steam_realm: 1 },
      data_request: { include_basic_info: true }
    };
    let response;
    try{response=await fetch(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`, { cache: 'no-store', signal: globalThis.AbortSignal?.timeout(20_000) });}
    catch{throw failure('network');}
    if (!response.ok) throw failure([401,403].includes(response.status)?'authentication':'http',response.status);
    let body;try{body=await response.json();}catch{throw failure('malformed',response.status);}
    if(!Array.isArray(body?.response?.store_items))throw failure('malformed',response.status);
    return {body,status:response.status};
  }

  async function fetchStoreItems(batch,onRetry,idField='appid'){
    for(let attempt=0;;attempt++){
      try{return await requestStoreItems(batch,idField);}
      catch(error){
        if(attempt||!(error.steamFailure==='network'||error.steamFailure==='http'&&(error.httpStatus===429||error.httpStatus>=500)))throw error;
        onRetry(error);await wait(500);
      }
    }
  }

  async function fetchOwnedSteamGames(reportProgress = () => {}, knownAppIds = null,{diagnostics=false,knownPackageIds=null,knownPackageAppIds=null,includeLicenses=false,includeCommunityFallback=false,knownCommunityCheckedAppIds=null,knownCommunityAuxiliary=null,storeSteamId=null}={}) {
    const generation=++sampleGeneration,sample=sampling?{groups:{}}:null;lastSample=null;
    try{return await acquireOwnedSteamGames(reportProgress,knownAppIds,{diagnostics,knownPackageIds,knownPackageAppIds,includeLicenses,includeCommunityFallback,knownCommunityCheckedAppIds,knownCommunityAuxiliary,storeSteamId},sample);}
    finally{if(sample&&sampling&&generation===sampleGeneration)lastSample={format:2,outcomeVersion:3,provider:'steam',sampleLimitPerOutcome:SAMPLE_LIMIT,notice:'These App IDs may reveal part of your Steam library. No titles, accounts or credentials are included.',groups:Object.fromEntries(OUTCOMES.filter(kind=>sample.groups[kind]?.length).map(kind=>[kind,sample.groups[kind]]))};}
  }
  async function acquireOwnedSteamGames(reportProgress,knownAppIds,{diagnostics,knownPackageIds,knownPackageAppIds,includeLicenses,includeCommunityFallback,knownCommunityCheckedAppIds,knownCommunityAuxiliary,storeSteamId},sample){
    let account,ownedStatus;
    try{
      let ownedResponse;try{ownedResponse=await fetch('/dynamicstore/userdata/', { credentials: 'same-origin', cache: 'no-store', signal: globalThis.AbortSignal?.timeout(20_000) });}catch{throw failure('network');}
      ownedStatus=ownedResponse.status;
      if(!ownedResponse.ok)throw failure([401,403].includes(ownedStatus)?'authentication':'http',ownedStatus);
      try{account=await ownedResponse.json();}catch{throw failure('malformed',ownedStatus);}
      if(!Array.isArray(account?.rgOwnedApps)||account.rgOwnedApps.length>50000||account.rgOwnedApps.some(id=>!appId(id))
        ||account.success===false||account.bLoggedIn===false||account.complete===false||account.has_more===true)throw failure('malformed',ownedStatus);
      for(const key of ['rgMasterSubApps','rgAutoGrantApps'])if(account[key]!==undefined&&(!Array.isArray(account[key])||account[key].length>50000||account[key].some(id=>!appId(id))))throw failure('malformed',ownedStatus);
      // Real Steam accounts include package ID 0 (Steam's built-in base package)
      // in rgOwnedPackages. Allow 0 during validation and skip it when querying.
      const validPackageEntry=id=>id===0||id==='0'||Boolean(appId(id));
      if(account.rgOwnedPackages!==undefined&&(!Array.isArray(account.rgOwnedPackages)||account.rgOwnedPackages.length>50000||account.rgOwnedPackages.some(id=>!validPackageEntry(id))))throw failure('malformed',ownedStatus);
    }catch(error){
      error.message=error.steamFailure==='malformed'?'Steam returned a malformed owned-App-ID list. No library changes were saved.':error.httpStatus?'Steam owned-App-ID list returned HTTP '+error.httpStatus+'. No library changes were saved.':'Steam owned-App-ID list could not be read. No library changes were saved.';
      if(diagnostics)error.steamDiagnostics={outcomeVersion:3,ownedListRead:false,ownedIdCount:0,candidateCount:0,attemptedCount:0,titleRequests:0,failedRequests:0,unresolvedCount:0,malformedRows:0,outcomes:{},httpStatuses:{},unsupportedTypes:{},firstFailure:{stage:'owned-list',kind:error.steamFailure??'other',...(error.httpStatus?{httpStatus:error.httpStatus}:{})}};
      throw error;
    }
    const appIds = ownedAppIdsFromDynamicStore(account);
    const ownedAppSet = new Set(appIds);
    const ownedPackageIds = ownedPackageIdsFromDynamicStore(account);
    const ownedPackageSet = new Set(ownedPackageIds);
    const subscriptions=new Set((account.rgMasterSubApps??[]).map(appId)),autoGrants=new Set((account.rgAutoGrantApps??[]).map(appId));
    if (!appIds.length) throw new Error('Steam Store did not return owned apps. Confirm you are signed in to Steam Store in this tab.');
    const incremental = Array.isArray(knownAppIds);
    const knownAppSet = new Set((incremental ? knownAppIds : []).map(appId).filter(Boolean));
    const appIdsToResolve = incremental ? newOwnedAppIds(appIds, knownAppIds) : appIds;

    const itemsById = new Map();
    const unresolvedById = new Map(),unsupportedIds=new Set(),outcomes=new Map(),issueEvidence=new Map(),types={},httpStatuses={},requests=[],placeholderResultCodes={},placeholderVisibility={};let failedRequestCount=0,titleRequests=0,malformedRows=0,canonicalTitleRejected=0,firstFailure=null;
    const countCode=(counts,code)=>{let key=Number.isSafeInteger(code)&&Math.abs(code)<=100000?String(code):'other';if(!Object.hasOwn(counts,key)&&Object.keys(counts).length>=31)key='other';counts[key]=(counts[key]??0)+1;};
    const observeFailure=value=>{firstFailure??={stage:'titles',kind:value.kind,...(value.httpStatus?{httpStatus:value.httpStatus}:{})};};
    const outcome=(id,kind,item,returnedEntry)=>{
      outcomes.set(id,kind);sampleOutcome(sample,id,kind,item,returnedEntry);
      if(ADMITTED_OUTCOMES.has(kind))issueEvidence.delete(id);
      else{
        const entry={appId:id,kind},type=appType(item?.type),name=titleText(item?.name);
        if(type!==null&&Math.abs(type)<=100000)entry.reportedType=type;
        if(name&&name.length<=500&&kind!=='invalidTitle')entry.title=name;
        issueEvidence.set(id,entry);
      }
    };
    const unresolved=(id,kind,status,item,returnedEntry)=>{outcome(id,kind,item,returnedEntry);unresolvedById.set(id,{appId:id,status:failureLabel({kind,httpStatus:status})});observeFailure({kind,httpStatus:status});};

    // Resolve owned packages to discover constituent apps omitted from rgOwnedApps
    // (for example Valve legacy Half-Life 2 episodes in The Orange Box) and build
    // package membership provenance. On unchanged Quick Updates, already-checked
    // package IDs are skipped with zero requests.
    const knownPkgSet = new Set(incremental && Array.isArray(knownPackageIds) ? knownPackageIds.map(appId).filter(Boolean) : []);
    const preservedPackageIds = incremental ? ownedPackageIds.filter(id => knownPkgSet.has(id)) : [];
    const packageIdsToResolve = incremental ? ownedPackageIds.filter(id => !knownPkgSet.has(id)) : ownedPackageIds;
    const preservedPackageAppIds = incremental && preservedPackageIds.length && Array.isArray(knownPackageAppIds)
      ? [...new Set(knownPackageAppIds.map(appId).filter(id => id && !ownedAppSet.has(id)))]
      : [];
    const resolvedPackageIds = [];
    const packageIdsByAppId = new Map();
    const packageNameBuckets = new Map();
    const discoveredPackageOnlyAppIds = new Set();
    let packageRequests = 0;

    for (let offset = 0; offset < packageIdsToResolve.length; offset += STORE_ITEMS_BATCH_SIZE) {
      const batch = packageIdsToResolve.slice(offset, offset + STORE_ITEMS_BATCH_SIZE);
      reportProgress({ completed: offset, total: packageIdsToResolve.length, ownedApps: appIds.length, games: 0, phase: 'packages' });
      try {
        packageRequests++;
        const { body } = await fetchStoreItems(batch, () => { packageRequests++; failedRequestCount++; }, 'packageid');
        const requested = new Set(batch);
        for (const row of body.response.store_items) {
          const pkgId = appId(row?.id) ?? appId(row?.packageid);
          if (!pkgId || !requested.has(pkgId)) continue;
          const included = Array.isArray(row?.included_appids) ? [...new Set(row.included_appids.map(appId).filter(Boolean))] : [];
          for (const includedAppId of included) {
            const list = packageIdsByAppId.get(includedAppId) ?? [];
            if (!list.includes(pkgId)) list.push(pkgId);
            packageIdsByAppId.set(includedAppId, list);
            if (!ownedAppSet.has(includedAppId) && (!incremental || !knownAppSet.has(includedAppId))) {
              discoveredPackageOnlyAppIds.add(includedAppId);
            }
          }
          const pkgNameKey = licenseKey(row?.name);
          if (pkgNameKey && included.length) {
            const bucket = packageNameBuckets.get(pkgNameKey) ?? { packageIds: new Set(), appIds: new Set() };
            bucket.packageIds.add(pkgId);
            for (const includedAppId of included) bucket.appIds.add(includedAppId);
            packageNameBuckets.set(pkgNameKey, bucket);
          }
        }
        resolvedPackageIds.push(...batch);
      } catch (error) {
        const kind = error.steamFailure ?? 'other';
        if (['http', 'authentication', 'malformed', 'network'].includes(kind)) failedRequestCount++;
        observeFailure({ kind, httpStatus: error.httpStatus });
      }
      if (offset + STORE_ITEMS_BATCH_SIZE < packageIdsToResolve.length) await wait(BETWEEN_BATCHES_MS);
    }

    async function validateSteamTitleBatch(candidates) {
      const bounded = candidates.filter(item => item.title.length <= 500);
      let statuses = [];
      if (bounded.length) {
        const reply = await global.chrome.runtime.sendMessage({ type: 'VALIDATE_STEAM_TITLES', titles: bounded.map(item => item.title) });
        if (!reply?.ok || !Array.isArray(reply.statuses) || reply.statuses.length !== bounded.length || reply.statuses.some(status => !['valid', 'invalidTitle', 'emptyCanonicalTitle'].includes(status))) throw Error('Steam title validation could not finish. Your saved library was kept. Retry the update.');
        statuses = reply.statuses;
      }
      return new Map(bounded.map((item, index) => [item.providerItemId, statuses[index]]));
    }

    for (let offset = 0; offset < appIdsToResolve.length; offset += STORE_ITEMS_BATCH_SIZE) {
      const batch = appIdsToResolve.slice(offset, offset + STORE_ITEMS_BATCH_SIZE);
      reportProgress({ completed: offset, total: appIdsToResolve.length, ownedApps: appIds.length, games: [...itemsById.values()].filter((item) => item.mediaType === 'game').length });
      const requestCounts={requestedCount:batch.length};
      try {
        titleRequests++;
        const {body,status}=await fetchStoreItems(batch,error=>{
          titleRequests++;failedRequestCount++;
          if(diagnostics&&error.httpStatus)httpStatuses[error.httpStatus]=(httpStatuses[error.httpStatus]??0)+1;
        });
        if(Number.isInteger(status)&&status>=100&&status<=599)requestCounts.httpStatus=status;
        requestCounts.returnedRowCount=body.response.store_items.length;requestCounts.unexpectedRowCount=0;requestCounts.malformedRowCount=0;requestCounts.duplicateRowCount=0;requestCounts.matchedRowCount=0;requestCounts.placeholderRowCount=0;requestCounts.unavailableCount=0;requestCounts.conflictingIdCount=0;
        if(diagnostics&&Number.isInteger(status)&&status>=100&&status<=599)httpStatuses[status]=(httpStatuses[status]??0)+1;
        const requested=new Set(batch),byId=new Map(),placeholders=new Map();
        for(const item of body.response.store_items){
          let id=appId(item?.appid);
          // Only an explicit application failure can use `id` for diagnostics.
          // Never use it as an importable appid, or guess what an error code means.
          if(!id&&appType(item?.item_type)===0&&Number.isSafeInteger(item?.success)&&item.success>1&&appId(item?.id)){
            id=appId(item.id);if(!requested.has(id)){requestCounts.unexpectedRowCount++;continue;}
            const group=placeholders.get(id)??[];if(group.length||byId.has(id))requestCounts.duplicateRowCount++;group.push(item);placeholders.set(id,group);
            requestCounts.placeholderRowCount++;
            if(diagnostics){countCode(placeholderResultCodes,item.success);const flag=typeof item.visible==='boolean'?String(item.visible):'unspecified';placeholderVisibility[flag]=(placeholderVisibility[flag]??0)+1;}
            continue;
          }
          if(!id){malformedRows++;requestCounts.malformedRowCount++;continue;}
          if(!requested.has(id)){requestCounts.unexpectedRowCount++;continue;}
          const group=byId.get(id)??[];if(group.length||placeholders.has(id))requestCounts.duplicateRowCount++;group.push(item);byId.set(id,group);requestCounts.matchedRowCount++;
        }
        requestCounts.matchedIdCount=byId.size;requestCounts.absentCount=batch.length-new Set([...byId.keys(),...placeholders.keys()]).size;
        for(const id of batch){
          const group=byId.get(id),placeholderGroup=placeholders.get(id);
          if(placeholderGroup){
            const item=placeholderGroup[0],signature=row=>JSON.stringify([row.success,typeof row.visible==='boolean'?row.visible:null]);
            if(group||placeholderGroup.some(row=>signature(row)!==signature(item))){requestCounts.conflictingIdCount++;unresolved(id,'conflictingDuplicate',undefined,null,true);}
            else{requestCounts.unavailableCount++;unresolved(id,'unavailable',undefined,item,true);}
            continue;
          }
          if(!group){unresolved(id,'absent',undefined,null,false);continue;}
          try{
          const item=group[0],type=appType(item.type),parentAppId=appId(item?.related_items?.parent_appid);
          const signature=entry=>JSON.stringify([appType(entry?.type),entry?.name==null?['missing']:typeof entry.name==='string'?['text',titleText(entry.name)]:['invalid',typeof entry.name],appId(entry?.related_items?.parent_appid)]);
          if(group.some(entry=>signature(entry)!==signature(item))){requestCounts.conflictingIdCount++;unresolved(id,'conflictingDuplicate',undefined,item,true);continue;}
          if(type===null){unresolved(id,'invalidType',undefined,item,true);continue;}
          const classification=classifySteamAppType(type,parentAppId);
          if(!classification){
            unsupportedIds.add(id);outcome(id,'unsupported',item,true);
            if(diagnostics){let key=Math.abs(type)<=100000?String(type):'other';if(!Object.hasOwn(types,key)&&Object.keys(types).length>=31)key='other';types[key]=(types[key]??0)+1;}
            continue;
          }
          if(item.name==null||typeof item.name==='string'&&!titleText(item.name)){unresolved(id,'missingTitle',undefined,item,true);continue;}
          if(typeof item.name!=='string'){unresolved(id,'invalidTitle',undefined,item,true);continue;}
          const parsed=libraryItemsFromStoreItems({response:{store_items:[item]}},requested)[0];
          if(!parsed){unresolved(id,'classification',undefined,item,true);continue;}
          parsed.ownership=subscriptions.has(id)?'subscription':autoGrants.has(id)?'unknown':'owned';
          parsed.metadata.ownershipBasis=subscriptions.has(id)?'master-subscription':autoGrants.has(id)?'auto-grant':'owned-app-index';
          const pkgIds = packageIdsByAppId.get(id);
          if (pkgIds?.length) parsed.metadata.steamPackageIds = [...pkgIds].sort((a, b) => Number(a) - Number(b)).slice(0, 50);
          itemsById.set(id,parsed);outcome(id,classification.outcome,item,true);
          }catch{
            // A parser fault belongs to this ID, never to its HTTP request or
            // valid neighbors. Do not inspect the offending raw fields again.
            itemsById.delete(id);unsupportedIds.delete(id);unresolved(id,'classification',undefined,null,true);
          }
        }
      } catch (error) {
        const kind=error.steamFailure??'other';
        if(['http','authentication','malformed','network'].includes(kind))failedRequestCount++;
        if(error.httpStatus)requestCounts.httpStatus=error.httpStatus;
        if(diagnostics&&error.httpStatus)httpStatuses[error.httpStatus]=(httpStatuses[error.httpStatus]??0)+1;
        for(const appId of batch)if(!outcomes.has(appId))unresolved(appId,kind,error.httpStatus);
      }
      // One bounded local worker message per readable batch, no provider request.
      // Keep this outside the transport/parser catch: unavailable validation is
      // fatal, never invented unresolved ownership or a successful partial save.
      const candidates=batch.map(id=>itemsById.get(id)).filter(Boolean);
      const decisions=await validateSteamTitleBatch(candidates);
      for(const item of candidates){
        const status=decisions.get(item.providerItemId);
        if(status==='valid')continue;
        if(status==='emptyCanonicalTitle')canonicalTitleRejected++;
        itemsById.delete(item.providerItemId);
        const typeCode=item.mediaType==='game'?0:item.mediaType==='software'?6:item.mediaType==='movie'?7:4;
        unresolved(item.providerItemId,'invalidTitle',undefined,{name:item.title,type:typeCode},true);
      }
      if(diagnostics&&requests.length<32)requests.push(requestCounts);
      reportProgress({ completed: offset + batch.length, total: appIdsToResolve.length, ownedApps: appIds.length, games: [...itemsById.values()].filter((item) => item.mediaType === 'game').length });
      if (offset + STORE_ITEMS_BATCH_SIZE < appIdsToResolve.length) await wait(BETWEEN_BATCHES_MS);
    }

    // Resolve constituent apps discovered exclusively through owned packages
    // (absent from rgOwnedApps). Only valid, admitted holdings are promoted into
    // applications.appIds; package-only tools, servers, betas, and retired IDs
    // are ignored cleanly rather than polluting unresolved issues.
    const packageOnlyList = [...discoveredPackageOnlyAppIds].sort((a, b) => Number(a) - Number(b));
    const admittedPackageAppIds = [];
    for (let offset = 0; offset < packageOnlyList.length; offset += STORE_ITEMS_BATCH_SIZE) {
      const batch = packageOnlyList.slice(offset, offset + STORE_ITEMS_BATCH_SIZE);
      try {
        titleRequests++;
        const { body } = await fetchStoreItems(batch, () => { titleRequests++; failedRequestCount++; });
        const requested = new Set(batch), batchCandidates = [];
        for (const parsed of libraryItemsFromStoreItems(body, requested)) {
          const id = parsed.providerItemId;
          if (itemsById.has(id)) continue;
          parsed.ownership = subscriptions.has(id) ? 'subscription' : autoGrants.has(id) ? 'unknown' : 'owned';
          parsed.metadata.ownershipBasis = subscriptions.has(id) ? 'master-subscription' : autoGrants.has(id) ? 'auto-grant' : 'owned-package-index';
          const pkgIds = packageIdsByAppId.get(id);
          if (pkgIds?.length) parsed.metadata.steamPackageIds = [...pkgIds].sort((a, b) => Number(a) - Number(b)).slice(0, 50);
          batchCandidates.push(parsed);
        }
        const decisions = await validateSteamTitleBatch(batchCandidates);
        for (const item of batchCandidates) {
          if (decisions.get(item.providerItemId) !== 'valid') continue;
          itemsById.set(item.providerItemId, item);
          admittedPackageAppIds.push(item.providerItemId);
          const kind = item.mediaType === 'game' ? 'games' : item.mediaType === 'software' ? 'software' : item.mediaType === 'movie' ? 'movies' : 'dlc';
          outcomes.set(item.providerItemId, kind);
        }
      } catch (error) {
        const kind = error.steamFailure ?? 'other';
        if (['http', 'authentication', 'malformed', 'network'].includes(kind)) failedRequestCount++;
        observeFailure({ kind, httpStatus: error.httpStatus });
      }
      if (offset + STORE_ITEMS_BATCH_SIZE < packageOnlyList.length) await wait(BETWEEN_BATCHES_MS);
    }

    // Optional first-party Steam Community fallback for owned AppIDs whose
    // storefront metadata returned unavailable (e.g. delisted base games).
    // Requires explicit optional host permission for https://steamcommunity.com/*
    // and strict SteamID64 account continuity with the signed-in Store tab.
    // On unchanged Quick Updates, already-checked unresolved IDs are skipped
    // with zero Community requests.
    const knownCommunityCheckedSet = new Set(Array.isArray(knownCommunityCheckedAppIds) ? knownCommunityCheckedAppIds.map(appId).filter(Boolean) : []);
    const preservedCommunityChecked = [...knownCommunityCheckedSet];
    const unavailableIds = [...outcomes.entries()].filter(([, kind]) => kind === 'unavailable').map(([id]) => id);
    const newlyCheckedCommunityIds = [];
    let communityFallbackRequests = 0;
    let communityRecoveredCount = 0;
    let communityAuxiliaryCount = 0;
    let communityFallbackStatus = 'skipped';
    if (includeCommunityFallback && unavailableIds.length > 0) {
      const needsCommunityCheck = !incremental || unavailableIds.some(id => !knownCommunityCheckedSet.has(id));
      if (!needsCommunityCheck) {
        communityFallbackStatus = 'cached';
      } else {
        const expectedSteamId = (typeof storeSteamId === 'string' && /^\d{17}$/u.test(storeSteamId.trim()))
          ? storeSteamId.trim()
          : readStoreSteamId();
        if (!expectedSteamId) {
          communityFallbackStatus = 'no-store-identity';
        } else if (typeof global.chrome?.runtime?.sendMessage === 'function') {
          try {
            reportProgress({ completed: appIdsToResolve.length, total: appIdsToResolve.length, ownedApps: appIds.length, games: [...itemsById.values()].filter((item) => item.mediaType === 'game').length, phase: 'community-fallback' });
            const reply = await global.chrome.runtime.sendMessage({
              type: 'FETCH_STEAM_COMMUNITY_FALLBACK',
              expectedSteamId,
              appIds: unavailableIds
            });
            communityFallbackStatus = typeof reply?.status === 'string' ? reply.status : 'error';
            if (reply?.ok && reply.status === 'ok') {
              communityFallbackRequests = 1;
              const matchedCandidates = [];
              for (const entry of Array.isArray(reply.matched) ? reply.matched : []) {
                const id = appId(entry?.appId);
                const title = titleText(entry?.title);
                if (!id || !title || !unavailableIds.includes(id) || itemsById.has(id)) continue;
                const pkgIds = packageIdsByAppId.get(id);
                matchedCandidates.push({
                  providerItemId: id,
                  title,
                  mediaType: 'game',
                  ownership: subscriptions.has(id) ? 'subscription' : autoGrants.has(id) ? 'unknown' : 'owned',
                  metadata: {
                    source: 'steam-store-browse-items',
                    steamMetadataSource: 'steam-community-games',
                    ownershipBasis: subscriptions.has(id) ? 'master-subscription' : autoGrants.has(id) ? 'auto-grant' : 'owned-app-index',
                    ...(pkgIds?.length ? { steamPackageIds: [...pkgIds].sort((a, b) => Number(a) - Number(b)).slice(0, 50) } : {})
                  }
                });
              }
              const decisions = await validateSteamTitleBatch(matchedCandidates);
              for (const item of matchedCandidates) {
                if (decisions.get(item.providerItemId) !== 'valid') continue;
                itemsById.set(item.providerItemId, item);
                unresolvedById.delete(item.providerItemId);
                outcome(item.providerItemId, 'games', { name: item.title, type: 0 }, true);
                communityRecoveredCount++;
              }
              for (const entry of Array.isArray(reply.auxiliary) ? reply.auxiliary : []) {
                const id = appId(entry?.appId);
                const title = titleText(entry?.title);
                if (!id || !unavailableIds.includes(id) || itemsById.has(id)) continue;
                unsupportedIds.add(id);
                unresolvedById.delete(id);
                outcome(id, 'unsupported', { ...(title ? { name: title } : {}) }, true);
                communityAuxiliaryCount++;
              }
              for (const id of unavailableIds) {
                if (!itemsById.has(id)) newlyCheckedCommunityIds.push(id);
              }
            }
          } catch {
            communityFallbackStatus = 'error';
          }
        }
      }
    }

    // Missing or unreadable Store metadata cannot replace a verified auxiliary
    // classification. Current typed Store metadata or a recovered title can.
    for (const entry of Array.isArray(knownCommunityAuxiliary) ? knownCommunityAuxiliary : []) {
      const id = appId(entry?.appId);
      if (!id || !knownCommunityCheckedSet.has(id) || !unresolvedById.has(id)) continue;
      unresolvedById.delete(id);
      unsupportedIds.add(id);
      outcome(id, 'unsupported', { name: entry.title }, false);
    }

    // Optional same-origin /account/licenses/ enrichment for unambiguous
    // acquisition dates and methods. Strictly non-fatal and skipped on
    // unchanged Quick Updates.
    let licenseRequests = 0;
    let licensesMatched = 0;
    if (includeLicenses && itemsById.size > 0) {
      try {
        licenseRequests = 1;
        const licenseResponse = await fetch('/account/licenses/', { credentials: 'same-origin', cache: 'no-store', signal: globalThis.AbortSignal?.timeout(15_000) });
        if (licenseResponse?.ok && typeof licenseResponse.text === 'function') {
          const licenseRows = parseSteamLicensesHtml(await licenseResponse.text());
          if (licenseRows.length) {
            const itemTitleBuckets = new Map();
            for (const item of itemsById.values()) {
              const key = licenseKey(item.title);
              if (!key) continue;
              const list = itemTitleBuckets.get(key) ?? [];
              list.push(item.providerItemId);
              itemTitleBuckets.set(key, list);
            }
            const applyLicense = (targetId, row) => {
              const item = itemsById.get(targetId);
              if (!item) return;
              if (!item.acquiredAt || row.acquiredAt < item.acquiredAt) {
                item.acquiredAt = row.acquiredAt;
                if (row.method) item.metadata.licenseAcquisitionMethod = row.method;
                licensesMatched++;
              } else if (row.method && !item.metadata.licenseAcquisitionMethod) {
                item.metadata.licenseAcquisitionMethod = row.method;
              }
            };
            for (const row of licenseRows) {
              const key = licenseKey(row.title);
              if (!key) continue;
              const pkgBucket = packageNameBuckets.get(key);
              if (pkgBucket && pkgBucket.packageIds.size === 1) {
                for (const includedAppId of pkgBucket.appIds) applyLicense(includedAppId, row);
                continue;
              }
              const titleMatches = itemTitleBuckets.get(key);
              if (titleMatches && titleMatches.length === 1) {
                applyLicense(titleMatches[0], row);
              }
            }
          }
        }
      } catch {
        // Optional license-date enrichment must never fail or degrade library acquisition.
      }
    }

    const finalPackageIds = [...new Set([...preservedPackageIds, ...resolvedPackageIds])].filter(id => ownedPackageSet.has(id)).sort((a, b) => Number(a) - Number(b));
    const finalPackageAppIds = [...new Set([...preservedPackageAppIds, ...admittedPackageAppIds])].filter(id => !ownedAppSet.has(id)).sort((a, b) => Number(a) - Number(b));
    const allOwnedAppIds = [...new Set([...appIds, ...finalPackageAppIds])].sort((a, b) => Number(a) - Number(b));
    const finalCommunityCheckedAppIds = [...new Set([...preservedCommunityChecked, ...newlyCheckedCommunityIds])].filter(id => ownedAppSet.has(id) && !itemsById.has(id)).sort((a, b) => Number(a) - Number(b));
    const access=allOwnedAppIds.flatMap(id=>subscriptions.has(id)?[{appId:id,basis:'master-subscription'}]:autoGrants.has(id)?[{appId:id,basis:'auto-grant'}]:[]).sort((a,b)=>Number(a.appId)-Number(b.appId));

    const aggregate=()=>({outcomeVersion:3,ownedListRead:true,ownedIdCount:allOwnedAppIds.length,candidateCount:appIdsToResolve.length+admittedPackageAppIds.length,attemptedCount:outcomes.size,titleRequests,failedRequests:failedRequestCount,unresolvedCount:unresolvedById.size,malformedRows,canonicalTitleRejected,
      outcomes:Object.fromEntries(OUTCOMES.map(kind=>[kind,[...outcomes.values()].filter(value=>value===kind).length])),httpStatuses,unsupportedTypes:types,placeholderResultCodes,placeholderVisibility,requests,requestSamplesDropped:Math.max(0,titleRequests-requests.length),...(firstFailure?{firstFailure}:{})});

    const unresolvedApps=[...unresolvedById.values()];
    const items = [...itemsById.values()];
    const metadataOutcomes=Object.fromEntries(OUTCOMES.map(kind=>[kind,[...outcomes.values()].filter(value=>value===kind).length]));
    const applications={
      version:1,
      source:'dynamicstore-owned-apps',
      complete:true,
      appIds:allOwnedAppIds,
      issues:[...issueEvidence.values()].sort((a,b)=>Number(a.appId)-Number(b.appId)),
      ...(access.length?{access}:{}),
      ...(finalPackageIds.length?{packageIds:finalPackageIds}:{}),
      ...(finalPackageAppIds.length?{packageAppIds:finalPackageAppIds}:{}),
      ...(finalCommunityCheckedAppIds.length?{communityCheckedAppIds:finalCommunityCheckedAppIds}:{})
    };
    return {
      items,
      applications,
      unresolvedApps,
      failedRequestCount,
      unsupportedAppCount:unsupportedIds.size,
      packageRequests,
      licenseRequests,
      licensesMatched,
      packageDiscoveredAppCount:admittedPackageAppIds.length,
      communityFallbackRequests,
      communityRecoveredCount,
      communityAuxiliaryCount,
      communityFallbackStatus,
      metadataOutcomes,
      ...(firstFailure?{failureSummary:failureLabel(firstFailure)}:{}),
      ...(diagnostics?{diagnostics:aggregate()}:{}),
      ownedAppIds: allOwnedAppIds,
      ownedPackageIds,
      newAppCount: appIdsToResolve.length + admittedPackageAppIds.length,
      snapshot: incremental ? undefined : global.GalacticProviderSnapshot.completeProviderSnapshot('steam', items, [global.GalacticProviderSnapshot.completedScope('library', allOwnedAppIds.length, allOwnedAppIds.length, 'index-complete', Math.max(1, Math.ceil(allOwnedAppIds.length / STORE_ITEMS_BATCH_SIZE)))])
    };
  }

  global.GalacticSteamStore = { ownedAppIdsFromDynamicStore, ownedPackageIdsFromDynamicStore, newOwnedAppIds, libraryItemsFromStoreItems, parseSteamLicensesHtml, fetchOwnedSteamGames,setDiagnosticSampling,getDiagnosticSample };
}(globalThis));
