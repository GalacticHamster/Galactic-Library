import { PROVIDERS } from './constants.js';
import { object, text, strings, date, count } from './validation.js';
import {audibleHistoryFailures,audibleHistoryYears,audibleGiftHistory} from './audible-ownership.js';
import {validateSyncHealth} from './sync-health.js';
import {normalizeGameTitle} from './normalization.js';
import {validateMissingCandidates} from './retirement-policy.js';

// Steam's classic collector delegates to the model's existing text/key rules.
// This is metadata admission only: it grants no account or ownership authority.
export function steamTitleStatuses(titles){
  if(!Array.isArray(titles)||titles.length>100||titles.some(title=>typeof title!=='string'||title.length>500))throw Error('Invalid Steam title validation batch.');
  return titles.map(title=>{
    let bounded;try{bounded=text(title,500,'Steam title');}catch{return 'invalidTitle';}
    return !bounded?'invalidTitle':normalizeGameTitle(bounded).normalizedTitle?'valid':'emptyCanonicalTitle';
  });
}

const STEAM_METADATA_ISSUES=['unsupported','unavailable','absent','missingTitle','invalidTitle','invalidType','conflictingDuplicate','http','authentication','malformed','classification','network','other'];
export function validateSteamApplications(value){
  object(value,'Steam owned applications');
  if(value.version!==1||value.source!=='dynamicstore-owned-apps'||value.complete!==true||Object.keys(value).some(k=>!['version','source','complete','appIds','issues','access','previouslyObservedAppIds','packageIds','packageAppIds','communityCheckedAppIds'].includes(k)))throw Error('Invalid Steam owned application evidence.');
  const validSteamId=id=>/^\d+$/u.test(id)&&String(Number(id))===id&&Number(id)>=1&&Number(id)<=0xffffffff;
  const ids=strings(value.appIds,50000,10,'Steam owned App IDs');
  if(!Array.isArray(value.appIds)||!ids.length||ids.length!==value.appIds.length||ids.some(id=>!validSteamId(id)))throw Error('Invalid Steam owned application identity.');
  const owned=new Set(ids),seen=new Set();
  const accessSeen=new Set(),access=value.access??[];
  if(!Array.isArray(access)||access.length>ids.length)throw Error('Invalid Steam access evidence.');
  const accessEvidence=access.map(entry=>{
    object(entry,'Steam access evidence');
    if(Object.keys(entry).some(k=>!['appId','basis'].includes(k))||!owned.has(entry.appId)||accessSeen.has(entry.appId)||!['master-subscription','auto-grant'].includes(entry.basis))throw Error('Invalid Steam access evidence.');
    accessSeen.add(entry.appId);return {appId:entry.appId,basis:entry.basis};
  }).sort((a,b)=>Number(a.appId)-Number(b.appId));
  if(!Array.isArray(value.issues)||value.issues.length>ids.length)throw Error('Invalid Steam metadata issues.');
  const issues=value.issues.map(issue=>{
    object(issue,'Steam metadata issue');
    if(Object.keys(issue).some(k=>!['appId','kind','reportedType','title'].includes(k))||!owned.has(issue.appId)||seen.has(issue.appId)||!STEAM_METADATA_ISSUES.includes(issue.kind))throw Error('Invalid Steam metadata issue.');
    seen.add(issue.appId);const entry={appId:issue.appId,kind:issue.kind};
    if(issue.reportedType!==undefined){if(!Number.isSafeInteger(issue.reportedType)||Math.abs(issue.reportedType)>100000)throw Error('Invalid Steam application type.');entry.reportedType=issue.reportedType;}
    if(issue.title!==undefined){entry.title=text(issue.title,500,'Steam application title');if(!entry.title)throw Error('Empty Steam application title.');}
    return entry;
  }).sort((a,b)=>Number(a.appId)-Number(b.appId));
  const previous=value.previouslyObservedAppIds===undefined?[]:strings(value.previouslyObservedAppIds,50000,10,'Earlier Steam App IDs');
  if(value.previouslyObservedAppIds!==undefined&&(!Array.isArray(value.previouslyObservedAppIds)||previous.length!==value.previouslyObservedAppIds.length||previous.some(id=>!validSteamId(id)||owned.has(id))))throw Error('Invalid earlier Steam application evidence.');
  const packageIds=value.packageIds===undefined?[]:strings(value.packageIds,50000,10,'Steam owned Package IDs');
  if(value.packageIds!==undefined&&(!Array.isArray(value.packageIds)||packageIds.length!==value.packageIds.length||packageIds.some(id=>!validSteamId(id))))throw Error('Invalid Steam package identity.');
  const packageAppIds=value.packageAppIds===undefined?[]:strings(value.packageAppIds,50000,10,'Steam package App IDs');
  if(value.packageAppIds!==undefined&&(!Array.isArray(value.packageAppIds)||packageAppIds.length!==value.packageAppIds.length||packageAppIds.some(id=>!validSteamId(id)||!owned.has(id))))throw Error('Invalid Steam package application evidence.');
  const communityCheckedAppIds=value.communityCheckedAppIds===undefined?[]:strings(value.communityCheckedAppIds,50000,10,'Steam Community checked App IDs');
  if(value.communityCheckedAppIds!==undefined&&(!Array.isArray(value.communityCheckedAppIds)||communityCheckedAppIds.length!==value.communityCheckedAppIds.length||communityCheckedAppIds.some(id=>!validSteamId(id)||!owned.has(id))))throw Error('Invalid Steam Community checkpoint evidence.');
  return {version:1,source:'dynamicstore-owned-apps',complete:true,appIds:ids.sort((a,b)=>Number(a)-Number(b)),issues,...(accessEvidence.length?{access:accessEvidence}:{}),...(previous.length?{previouslyObservedAppIds:previous.sort((a,b)=>Number(a)-Number(b))}:{}),...(packageIds.length?{packageIds:packageIds.sort((a,b)=>Number(a)-Number(b))}:{}),...(packageAppIds.length?{packageAppIds:packageAppIds.sort((a,b)=>Number(a)-Number(b))}:{}),...(communityCheckedAppIds.length?{communityCheckedAppIds:communityCheckedAppIds.sort((a,b)=>Number(a)-Number(b))}:{})};
}

export const steamApplicationAccess=registry=>{
  const access=new Map((registry.access??[]).map(entry=>[entry.appId,entry.basis]));
  const packageApps=new Set(registry.packageAppIds??[]);
  return id=>{const basis=access.get(id)??(packageApps.has(id)?'owned-package-index':'owned-app-index');return {basis,ownership:basis==='master-subscription'?'subscription':basis==='auto-grant'?'unknown':'owned'};};
};

export function validateSteamApplicationImport(values,evidence,existing=[],full=false){
  const registry=validateSteamApplications(evidence),owned=new Set(registry.appIds),issues=new Set(registry.issues.map(i=>i.appId)),captured=new Set(),accessFor=steamApplicationAccess(registry);
  for(const item of values){const id=String(item.providerItemId??'');if(!owned.has(id)||issues.has(id)||captured.has(id)||item.ownership!==accessFor(id).ownership||!['game','game-addon','software','movie'].includes(item.mediaType))throw Error('Steam application evidence does not match its readable records.');captured.add(id);}
  if(!full)for(const item of existing)if(owned.has(item.providerItemId)&&!issues.has(item.providerItemId))captured.add(item.providerItemId);
  if(registry.appIds.some(id=>!captured.has(id)&&!issues.has(id)))throw Error('Steam owned enumeration has unexplained applications. Previous records were kept.');
  return registry;
}

export function validateProviderStates(value = {}) {
  object(value,'Provider states');
  return Object.fromEntries(PROVIDERS.filter(provider=>Object.hasOwn(value,provider)).map(provider=>{
    const state=object(value[provider],'Provider state');const result={};
    for(const key of ['activeProfileId','connected','itemCount','addOnCount','audiobookCount','softwareCount','bookCount','movieCount','tvCount','linkedAddOnCount','recordCount','lastSync','lastError','source','syncMode','quickSyncAt','fullSyncAt','accountLabel','profileLabel']){
      if(!Object.hasOwn(state,key))continue;
      if(key==='activeProfileId'){if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(state[key]??''))throw Error('Invalid active profile.');result[key]=state[key];}
      else if(key==='connected'){if(typeof state[key]!=='boolean')throw new Error('Provider connected must be boolean.');result[key]=state[key];}
      else if(key.endsWith('Count'))result[key]=count(state[key],key);
      else if(['lastSync','quickSyncAt','fullSyncAt'].includes(key))result[key]=date(state[key],key);
      else result[key]=state[key]===null?null:text(state[key],key==='lastError'?600:500,key);
    }
    if(result.syncMode && !['full','incremental'].includes(result.syncMode))throw new Error('Invalid provider scan mode.');
    if(state.syncHealth!==undefined)result.syncHealth=validateSyncHealth(state.syncHealth);
    if(state.missingCandidates!==undefined){const candidates=validateMissingCandidates(state.missingCandidates);if(Object.keys(candidates).length)result.missingCandidates=candidates;}
    if(state.syncState!==undefined){
      object(state.syncState,'Provider sync state');result.syncState={};
      if(provider==='amazon-games'&&(state.syncState.listingIncomplete!==undefined||state.syncState.pendingWindows!==undefined)){
        if(typeof state.syncState.listingIncomplete!=='boolean')throw Error('Invalid Amazon Games recovery status.');
        if(state.syncState.listingIncomplete)result.syncState.listingIncomplete=true;
        if(state.syncState.pendingWindows!==undefined){
          const pending=strings(state.syncState.pendingWindows,200,20,'Amazon Games pending windows');
          if(pending.some(id=>!/^(?:\d{4}|past-3-months)$/u.test(id))||pending.length&&!state.syncState.listingIncomplete)throw Error('Invalid Amazon Games pending windows.');
          if(pending.length)result.syncState.pendingWindows=pending;
        }
      }
      if(['amazon-video','kindle','fandango-at-home','audible','kobo'].includes(provider)&&state.syncState.listingIncomplete!==undefined){
        if(typeof state.syncState.listingIncomplete!=='boolean')throw Error(provider==='kobo'?'Invalid Kobo recovery status.':provider==='audible'?'Invalid Audible recovery status.':'Invalid Amazon Video recovery status.');
        if(state.syncState.listingIncomplete)result.syncState.listingIncomplete=true;
      }
      if(provider==='kobo'&&state.syncState.pendingKoboScopes!==undefined){
        const scopes=state.syncState.pendingKoboScopes;
        if(!Array.isArray(scopes)||scopes.length>4||scopes.length&&!state.syncState.listingIncomplete||new Set(scopes).size!==scopes.length||scopes.some(id=>!['my-books','archive','audiobooks','audiobooks-archive'].includes(id)))throw Error('Invalid Kobo recovery sections.');
        if(scopes.length)result.syncState.pendingKoboScopes=scopes;
      }
      if(provider==='kindle'&&state.syncState.acquisitionCheckedAt!==undefined)result.syncState.acquisitionCheckedAt=date(state.syncState.acquisitionCheckedAt,'Kindle acquisition check');
      if(provider==='steam'&&state.syncState.applications!==undefined)result.syncState.applications=validateSteamApplications(state.syncState.applications);
      if(provider==='audible'&&state.syncState.audibleHistory!==undefined){
        const h=object(state.syncState.audibleHistory,'Audible history checkpoint');
        if(h.version!==1||!['full','recent'].includes(h.scope??'full')||typeof h.ordersComplete!=='boolean'||typeof h.refundsComplete!=='boolean'||!Array.isArray(h.years)||h.years.length>200||h.years.some(y=>!Number.isInteger(y)||y<1900||y>2100))throw Error('Invalid Audible history checkpoint.');
        if(audibleHistoryYears(h.refundPurchaseYearsChecked).some(y=>!h.years.includes(y)))throw Error('Invalid Audible refund year scope.');
        result.syncState.audibleHistory={version:1,scope:h.scope??'full',...audibleGiftHistory(h),...(h.failures?{failures:audibleHistoryFailures(h.failures)}:{}),...(h.uncertainRefunds!==undefined?{uncertainRefunds:count(h.uncertainRefunds,'Uncertain Audible refunds',50000)}:{}),ordersComplete:h.ordersComplete,refundsComplete:h.refundsComplete,...(h.refundPurchaseYearsChecked?{refundPurchaseYearsChecked:audibleHistoryYears(h.refundPurchaseYearsChecked)}:{}),years:[...new Set(h.years)],pagesRead:count(h.pagesRead,'Audible pages',10000),checkedAt:date(h.checkedAt),...(h.fullCheckedAt?{fullCheckedAt:date(h.fullCheckedAt)}:{}),reason:text(h.reason??'',100)};
      }
      // Missing/non-array acquisition checkpoints are not completed empty scans.
      // Keep validation of supplied values, but let admission request a full scan.
      if(provider==='gog'){
        if(state.syncState.acquisitionCheckedAt!==undefined)result.syncState.acquisitionCheckedAt=date(state.syncState.acquisitionCheckedAt,'GOG acquisition check');
        if(state.syncState.listingIncomplete!==undefined){if(typeof state.syncState.listingIncomplete!=='boolean')throw Error('Invalid GOG recovery status.');if(state.syncState.listingIncomplete)result.syncState.listingIncomplete=true;}
        if(state.syncState.knownPackIds!==undefined){
          const packs=strings(state.syncState.knownPackIds,50000,32,'GOG known pack IDs');
          if(!Array.isArray(state.syncState.knownPackIds)||packs.length!==state.syncState.knownPackIds.length||packs.some(id=>!/^\d+$/u.test(id)))throw Error('Invalid GOG pack checkpoint.');
          if(packs.length)result.syncState.knownPackIds=packs.sort((a,b)=>Number(a)-Number(b));
        }
        if(state.syncState.unlistedOwnedIds!==undefined){
          const unlisted=strings(state.syncState.unlistedOwnedIds,50000,32,'GOG unlisted owned IDs');
          if(!Array.isArray(state.syncState.unlistedOwnedIds)||unlisted.length!==state.syncState.unlistedOwnedIds.length||unlisted.some(id=>!/^\d+$/u.test(id)))throw Error('Invalid GOG unlisted owned checkpoint.');
          if(unlisted.length)result.syncState.unlistedOwnedIds=unlisted.sort((a,b)=>Number(a)-Number(b));
        }
        if(state.syncState.unresolvedOwnedIds!==undefined){
          const unresolved=strings(state.syncState.unresolvedOwnedIds,50000,32,'GOG unresolved owned IDs');
          if(!Array.isArray(state.syncState.unresolvedOwnedIds)||unresolved.length!==state.syncState.unresolvedOwnedIds.length||unresolved.some(id=>!/^\d+$/u.test(id)))throw Error('Invalid GOG unresolved owned checkpoint.');
          if(unresolved.length)result.syncState.unresolvedOwnedIds=unresolved.sort((a,b)=>Number(a)-Number(b));
        }
      }
      if(provider==='storybundle'){
        const validKey=k=>{
          if(typeof k!=='string'||!k||k.length>560||/https?:\/\/|\/downloads\//iu.test(k))return false;
          const parts=k.split('\u0000');
          if(parts.length!==2||!parts[0].trim()||parts[0].length>500)return false;
          return parts[1]===''||Number.isFinite(Date.parse(parts[1]));
        };
        if(state.syncState.completedPurchaseKeys!==undefined){
          if(!Array.isArray(state.syncState.completedPurchaseKeys)||state.syncState.completedPurchaseKeys.length>50000||state.syncState.completedPurchaseKeys.some(k=>!validKey(k)))throw Error('Invalid StoryBundle completed purchase checkpoint.');
          result.syncState.completedPurchaseKeys=[...new Set(state.syncState.completedPurchaseKeys)];
        }
        if(state.syncState.unresolvedPurchaseKeys!==undefined){
          if(!Array.isArray(state.syncState.unresolvedPurchaseKeys)||state.syncState.unresolvedPurchaseKeys.length>50000||state.syncState.unresolvedPurchaseKeys.some(k=>!validKey(k)))throw Error('Invalid StoryBundle unresolved purchase checkpoint.');
          const unresolved=[...new Set(state.syncState.unresolvedPurchaseKeys)];
          if(unresolved.length)result.syncState.unresolvedPurchaseKeys=unresolved;
        }
        if(state.syncState.acquisitionCheckedAt!==undefined)result.syncState.acquisitionCheckedAt=date(state.syncState.acquisitionCheckedAt,'StoryBundle acquisition check');
      }
      if(provider==='humble'){
        const ids=strings(state.syncState.knownPurchaseIds,50000,256,'Purchase IDs');
        if(Array.isArray(state.syncState.knownPurchaseIds))result.syncState.knownPurchaseIds=ids;
        if(state.syncState.failedPurchaseIds!==undefined)result.syncState.failedPurchaseIds=strings(state.syncState.failedPurchaseIds,50000,256,'Unresolved Humble purchases');
        if(state.syncState.acquisitionCheckedAt!==undefined)result.syncState.acquisitionCheckedAt=date(state.syncState.acquisitionCheckedAt,'Humble acquisition check');
      }
      if(provider==='fanatical'){
        if(state.syncState.failedOrderFingerprints!==undefined){const failed=strings(state.syncState.failedOrderFingerprints,50000,64,'Failed order fingerprints');if(failed.some(id=>!/^[a-f0-9]{64}$/u.test(id)))throw Error('Invalid failed order fingerprint.');result.syncState.failedOrderFingerprints=failed;}
        if(state.syncState.listingIncomplete!==undefined){if(typeof state.syncState.listingIncomplete!=='boolean')throw Error('Invalid Fanatical listing status.');if(state.syncState.listingIncomplete)result.syncState.listingIncomplete=true;}
        if(state.syncState.componentScopes!==undefined){
          // Remaining recovery scope of partly resolved orders still in the retry set.
          const scopes=state.syncState.componentScopes,failed=new Set(result.syncState.failedOrderFingerprints??[]),bounded=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000;
          if(!Array.isArray(scopes)||scopes.length>50000||new Set(scopes.map(s=>s?.order)).size!==scopes.length||scopes.some(s=>!s||typeof s!=='object'||!failed.has(s.order)||!bounded(s.unresolved)||s.unresolved<1||!Array.isArray(s.bundles)||s.bundles.length>1000||s.bundles.some(b=>!b||typeof b.bundle!=='string'||!/^[a-zA-Z0-9_-]{6,128}$/u.test(b.bundle)||!bounded(b.admitted)||!bounded(b.unresolved)||b.unresolved<1)))throw Error('Invalid Fanatical recovery scope.');
          if(scopes.length)result.syncState.componentScopes=scopes.map(s=>({order:s.order,unresolved:s.unresolved,bundles:s.bundles.map(b=>({bundle:b.bundle,admitted:b.admitted,unresolved:b.unresolved}))}));
        }
        if(state.syncState.acquisitionCheckedAt!==undefined)result.syncState.acquisitionCheckedAt=date(state.syncState.acquisitionCheckedAt,'Fanatical acquisition check');
        const fingerprints=strings(state.syncState.knownOrderFingerprints,50000,64,'Order fingerprints');
        if(fingerprints.some(entry=>!/^[a-f0-9]{64}$/iu.test(entry)))throw new Error('Invalid order fingerprint.');
        if(Array.isArray(state.syncState.knownOrderFingerprints))result.syncState.knownOrderFingerprints=fingerprints.map(entry=>entry.toLowerCase());
      }
    }
    if(state.snapshotValidation!==undefined){
      const snapshot=object(state.snapshotValidation,'Snapshot validation');
      if(snapshot.version!==1||snapshot.provider!==provider||snapshot.complete!==true||!Array.isArray(snapshot.scopes)||!snapshot.scopes.length||snapshot.scopes.length>100)throw new Error('Invalid saved snapshot.');
      result.snapshotValidation={version:1,provider,complete:true,itemCount:count(snapshot.itemCount),validatedAt:date(snapshot.validatedAt),scopes:snapshot.scopes.map(entry=>{
        object(entry,'Snapshot section');
        if(entry.complete!==true||entry.limitReached!==false||!['reported-count','pagination-end','scroll-end','index-complete'].includes(entry.end))throw new Error('Invalid saved snapshot section.');
        const section={id:text(entry.id,80,'Snapshot section ID'),readCount:count(entry.readCount),expectedCount:entry.expectedCount===null?null:count(entry.expectedCount),end:entry.end,pagesRead:count(entry.pagesRead),complete:true,limitReached:false,...(entry.duplicateCount!==undefined?{duplicateCount:count(entry.duplicateCount)}:{})};
        if(!section.id || !section.pagesRead || (section.expectedCount!==null && section.expectedCount!==section.readCount) || (section.expectedCount===null && (!section.readCount || section.end==='reported-count')) || (section.duplicateCount??0)>section.readCount)throw new Error('Inconsistent saved snapshot section.');
        return section;
      })};
      const sections=result.snapshotValidation.scopes.map(section=>section.id);
      if(new Set(sections).size!==sections.length || (provider==='kindle'?['books','personal-documents']:provider==='fandango-at-home'?['movie','tv']:[]).some(id=>!sections.includes(id)))throw new Error('Missing or duplicate saved snapshot sections.');
    }
    return [provider,result];
  }));
}
