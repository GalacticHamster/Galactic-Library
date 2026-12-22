import {fanaticalKeyOrigins} from '../lib/reminders.js';
import '../../shared/purchase-snapshot.js';
import '../../shared/purchase-transfer.js';
import '../../shared/purchase-sync.js';
import '../../shared/purchase-adapters.js';
import {builtinCompanions,resolvePurchasePeer} from '../lib/companion-identities.js';
import {effectiveOwnershipRecord} from '../lib/ownership.js';
import {PROVIDER_SOURCES} from '../lib/metadata-validation.js';
import {newProviderProfile} from '../lib/provider-profiles.js';
import {normalizeProviderItem,providerItemKey,rebuildCanonicalItems} from '../lib/models.js';
import {keyObservationSummary,mergePurchaseOrigins,MAX_PURCHASE_ORIGINS,PurchaseOriginLimitError} from '../lib/purchase-origins.js';
import {strictDatabaseSerialization} from '../lib/validation-certificate.js';
import {equalStoredJson} from '../lib/data-equality.js';
import {committedIdentityView,hasCommittedProfile} from '../lib/committed-identity.js';
const S=globalThis.GalacticPurchaseSnapshot,A=globalThis.GalacticPurchaseAdapters;
export function existingHumbleEntitlementId(database,profile,row){
 const native=row.providerItemId,meta=row.metadata;
 if(!native||meta?.entitlement!=='third-party-key'||database.providerItems[providerItemKey('humble',native,profile.keySpace)])return native;
 const alias=A.humbleEntitlementAlias(native,meta.purchaseId),prior=alias?database.providerItems[providerItemKey('humble',alias,profile.keySpace)]:null;
 return prior?.metadata.entitlement==='third-party-key'&&prior.metadata.purchaseId===meta.purchaseId?alias:native;
}
export function preserveHumbleEntitlementReference(database,profile,row){
 const native=existingHumbleEntitlementId(database,profile,row);
 if(native===row.providerItemId)return row;
 const prior=database.providerItems[providerItemKey('humble',native,profile.keySpace)];
 return {...row,providerItemId:native,mediaType:prior.mediaType};
}
// Companions keep account references and stamps, so everything shared here reads
// the committed-identity view, and an account whose own ID was never saved is
// not offered until the repair that created it is.
async function accountStamp(database,profile){database=committedIdentityView(database);return S.hash(strictDatabaseSerialization({profile,items:Object.values(database.providerItems).filter(i=>i.profileId===profile.profileId).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0)}));}
export async function purchaseAccounts(database,provider){if(!['humble','fanatical'].includes(provider))throw Error('Unsupported purchase provider.');database=committedIdentityView(database);const grouped=new Map();for(const item of Object.values(database.providerItems)){const rows=grouped.get(item.profileId)??[];rows.push(item);grouped.set(item.profileId,rows);}return Promise.all(Object.values(database.providerProfiles).filter(p=>p.provider===provider&&hasCommittedProfile(database,p.profileId)).map(async p=>{const rows=grouped.get(p.profileId)??[],eligible=rows.filter(item=>transferableItem(item,database)&&!(provider==='humble'&&!item.metadata.purchaseId));const historicalCount=Object.values(database.providerHistory).filter(h=>h.item.profileId===p.profileId).length,unassigned=!p.nickname&&!rows.length&&!historicalCount&&!p.state.lastSync&&!p.state.connected&&!Object.values(database.companionFeeds??{}).some(f=>f.profileId===p.profileId);return {accountRef:p.profileId,label:p.nickname,active:database.providers[provider]?.activeProfileId===p.profileId,count:rows.length,historicalCount,unassigned,eligibleCount:eligible.length,limitations:eligible.length<rows.length?[(rows.length-eligible.length)+' saved items cannot be shared because their purchase information or item type is not supported.']:[],stamp:await accountStamp(database,p)};}));}
function transferableItem(item,database){return ['book','audiobook','game','software'].includes(item.mediaType)&&((item.ownership==='owned'&&effectiveOwnershipRecord(item,database,Date.now(),{ignoreOverride:true}).ownership==='owned')||(item.provider==='humble'&&item.metadata.entitlement==='third-party-key'&&item.metadata.purchaseId));}
export async function purchaseSnapshot(database,provider,ref){database=committedIdentityView(database);const profile=database.providerProfiles[ref];if(!hasCommittedProfile(database,ref)||profile.provider!==provider)throw Error('Saved provider account is unavailable.');const records=[],limitations=[];
 for(const item of Object.values(database.providerItems).filter(i=>i.profileId===ref)){
 if((item.ownership!=='owned'||effectiveOwnershipRecord(item,database,Date.now(),{ignoreOverride:true}).ownership!=='owned')&&!(provider==='humble'&&item.metadata.entitlement==='third-party-key'&&item.metadata.purchaseId)||!['book','audiobook','game','software'].includes(item.mediaType)){limitations.push('Records without supported underlying owned-purchase evidence were excluded; display ownership overrides are not exported.');continue;}
 const metadata=A.pick(item.metadata,provider,()=>limitations.push('Optional Humble key observations could not be shared; purchase evidence was retained. Refresh key reminders in Humble Library.'));if(provider==='humble'&&!metadata.purchaseId){limitations.push('A Humble record without purchase identity was excluded.');continue;}
 if(item.platform?.length)metadata.platforms=item.platform;
 const groups=new Map();if(provider==='fanatical')for(const origin of fanaticalKeyOrigins(item,database)){const key=JSON.stringify([origin.orderRef,origin.bundleId]),group=groups.get(key)??{orderRef:origin.orderRef,bundleId:origin.bundleId,bundleTitle:origin.bundleTitle,bundleSlug:metadata.bundleSlug??'',purchasedAt:origin.purchasedAt,quantity:0,occurrenceRefs:[]};group.quantity++;Object.assign(group,keyObservationSummary([group,origin]));const review=S.mergeKeyReview(group.keyReview,origin.keyReview);if(review)group.keyReview=review;if(origin.basis==='order-bundle-count')group.aggregate=true;else group.occurrenceRefs.push(origin.occurrenceRef);groups.set(key,group);}
 records.push({providerItemId:item.providerItemId,title:item.title,mediaType:item.mediaType,metadata,purchasedAt:item.acquiredAt,origins:[...groups.values()].map(({aggregate,...group})=>({...group,occurrenceRefs:aggregate?[]:group.occurrenceRefs}))});}
 return S.validate({protocolVersion:1,provider,snapshotId:crypto.randomUUID(),accountRef:ref,accountLabel:profile.nickname,capturedAt:new Date().toISOString(),scope:'historical',completeness:'partial',limitations:[...new Set(limitations),'GL retains supported provider records, not raw orders, Humble prices, signed download links or unsupported Fanatical product types.'],records});}
export async function humbleInventory(database,ref){database=committedIdentityView(database);const profile=database.providerProfiles[ref];if(!hasCommittedProfile(database,ref)||profile.provider!=='humble')throw Error('Saved Humble account is unavailable.');const order=(a,b)=>{const x=a.id+'\0'+a.recordRef,y=b.id+'\0'+b.recordRef;return x<y?-1:x>y?1:0;},rows=Object.values(database.providerItems).filter(i=>i.profileId===ref).sort(order),history=Object.values(database.providerHistory).filter(h=>h.item.profileId===ref).map(h=>h.item).sort(order),archived=database.providers.humble?.activeProfileId!==ref;
 const observations=[];for(const [status,items]of [[archived?'archived-current':'current',rows],[archived?'archived-history':'history',history]])items.forEach((item,index)=>observations.push({rowRef:status+':'+index,status,title:item.title,mediaType:item.mediaType,providerItemId:item.providerItemId,purchaseId:item.metadata.purchaseId,entitlement:item.metadata.entitlement,bundle:item.metadata.sourceBundle,purchasedAt:item.acquiredAt}));
 return A.inventory({role:'gl',accountRef:ref,accountLabel:profile.nickname,currentCount:rows.length,historicalCount:history.length,observations});}
export async function previewPurchaseSnapshot(database,raw,target){database=committedIdentityView(database);if(target?.accountRef&&!hasCommittedProfile(database,target.accountRef))throw Error('Saved provider account is unavailable.');const data=S.validate(raw),copy=structuredClone(database),profile=database.providerProfiles[target?.accountRef],destinationCount=profile?Object.values(database.providerItems).filter(i=>i.profileId===profile.profileId).length:0;
 let stats;try{stats=await applyPurchaseSnapshot(copy,data,target);}catch(error){if(!error.message.startsWith('No compatible records can be imported.'))throw error;stats={added:0,updated:0,unchanged:0,skipped:data.records.length};}
 const rows=profile?Object.values(database.providerItems).filter(i=>i.profileId===profile.profileId):[],index=new Map(),nativeIndex=new Map(),purchaseTitleIndex=new Map();for(const i of rows){nativeIndex.set(i.providerItemId,i);const pt=JSON.stringify([i.metadata.purchaseId,i.title.normalize('NFKC').replace(/\s+/gu,' ').trim().toLocaleLowerCase()]);purchaseTitleIndex.set(pt,(purchaseTitleIndex.get(pt)??0)+1);const key=JSON.stringify([i.metadata.purchaseId,i.mediaType,i.title.normalize('NFKC').replace(/\s+/gu,' ').trim().toLocaleLowerCase()]);index.set(key,[...(index.get(key)??[]),i]);}
 let legacyMatchable=0,ambiguous=0,conflicts=0;for(const r of data.records){const candidates=index.get(JSON.stringify([r.metadata.purchaseId,r.mediaType,r.title.normalize('NFKC').replace(/\s+/gu,' ').trim().toLocaleLowerCase()]))??[];if(!r.providerItemId){if(candidates.length===1)legacyMatchable++;if(candidates.length>1)ambiguous++;if(!candidates.length&&purchaseTitleIndex.has(JSON.stringify([r.metadata.purchaseId,r.title.normalize('NFKC').replace(/\s+/gu,' ').trim().toLocaleLowerCase()])))conflicts++;}else {const prior=nativeIndex.get(r.providerItemId);if(prior&&(prior.mediaType!==r.mediaType||prior.metadata.purchaseId!==r.metadata.purchaseId))conflicts++;}}
 let enrichment=0,observationOnly=0,ownershipReevaluation=0;for(const [id,item]of Object.entries(copy.providerItems)){const prior=database.providerItems[id];if(!prior||S.equal(prior,item))continue;const {observedAt:beforeObservation,...before}=prior,{observedAt:afterObservation,...after}=item;if(S.equal(before,after))observationOnly++;else enrichment++;if(prior.ownership!==item.ownership)ownershipReevaluation++;}
 const addedRows=Object.values(copy.providerItems).filter(i=>!database.providerItems[i.id]);
 return {readOnly:true,sourceRecords:data.records.length,destinationRecords:destinationCount,...stats,...A.previewTitles(rows,addedRows),updateBreakdownKnown:true,enrichment,observationOnly,ownershipReevaluation,legacyMatchable,ambiguous,conflicts,limitations:data.limitations};}
// Saved relationships and edition separations cannot cross media types, and a contents review describes a book.
function mediaPinned(database,id){return Boolean(database.contentReviews?.[id])||Object.values(database.manualMatchDecisions??{}).some(d=>d?.itemIds?.includes(id))||Object.values(database.editionSeparations??{}).some(s=>s?.itemId===id||s?.otherItemIds?.includes(id));}
export async function applyPurchaseSnapshot(database,raw,target,exclusions){const data=S.validate(raw),provider=data.provider,stats={added:0,updated:0,unchanged:0,skipped:0};let profile=database.providerProfiles[target?.accountRef];
 const skip=reason=>{stats.skipped++;if(exclusions)exclusions[reason]++;};
 if(target?.newLabel){const label=String(target.newLabel).trim();if(!label||label.length>100||Object.values(database.providerProfiles).some(p=>p.provider===provider&&p.nickname===label)||target.expectedActiveId!==(database.providers[provider]?.activeProfileId??null))throw Error('Invalid or stale new account choice.');profile=newProviderProfile(provider,label);database.providerProfiles[profile.profileId]=profile;}
 else if(!profile||profile.provider!==provider||target.stamp!==await accountStamp(database,profile))throw Error('Destination account changed. Refresh and confirm again.');
 const now=new Date().toISOString(),oldRecords=Object.values(database.providerItems).filter(i=>i.profileId===profile.profileId);
 const historical=new Map();if(provider==='humble')for(const entry of Object.values(database.providerHistory))if(entry.item.profileId===profile.profileId){const rows=historical.get(entry.item.id)??[];rows.push(entry.item);historical.set(entry.item.id,rows);}
 const fallback=new Map();for(const item of oldRecords){const key=JSON.stringify([item.metadata.purchaseId,item.mediaType,item.title.normalize('NFKC').replace(/\s+/gu,' ').trim().toLocaleLowerCase()]);const rows=fallback.get(key)??[];rows.push(item);fallback.set(key,rows);}
 for(const row of data.records){if(!['book','audiobook','game','software'].includes(row.mediaType)){skip('unsupportedMedia');continue;}let native=row.providerItemId;
 if(!native){const candidates=fallback.get(JSON.stringify([row.metadata.purchaseId,row.mediaType,row.title.normalize('NFKC').replace(/\s+/gu,' ').trim().toLocaleLowerCase()]))??[];if(candidates.length!==1){stats.skipped++;continue;}native=candidates[0].providerItemId;}
 if(provider==='humble')native=existingHumbleEntitlementId(database,profile,{...row,providerItemId:native});
 const id=providerItemKey(provider,native,profile.keySpace),active=database.providerItems[id],earlier=historical.get(id)??[];
 if(!active&&earlier.length>1){stats.skipped++;continue;}
 const previous=active??earlier[0],reactivated=!active&&Boolean(previous),reclassified=Boolean(previous)&&previous.mediaType!==row.mediaType;
 // A Humble record identified by its own product or entitlement ID follows Humble Library's latest media
 // classification. GL decisions that depend on the current media type keep GL's classification instead.
 const followMedia=reclassified&&provider==='humble'&&Boolean(row.providerItemId)&&!mediaPinned(database,id);
 if(previous&&(reclassified&&!followMedia||(reactivated||target?.autoSync)&&previous.metadata.purchaseId&&row.metadata.purchaseId&&previous.metadata.purchaseId!==row.metadata.purchaseId)){skip('conflictingSavedRecord');continue;}
 const metadata=S.richer(previous?.metadata??{},row.metadata);delete metadata.platforms;for(const field of ['editionId','seriesId','runId'])delete metadata[field];
 if(Array.isArray(metadata.isbn)){metadata.isbns=metadata.isbn;metadata.isbn=metadata.isbn[0]??'';}metadata.source=PROVIDER_SOURCES[provider];
 if(provider==='fanatical'){
 if(row.origins.reduce((total,origin)=>total+origin.quantity,0)>MAX_PURCHASE_ORIGINS){skip('purchaseOccurrenceLimit');continue;}
 const prior=previous?.metadata.purchaseOrigins??[],incoming=[];for(const origin of row.origins){
 const refs=origin.occurrenceRefs.length?origin.occurrenceRefs:Array.from({length:origin.quantity},(_,index)=>index);
 for(let index=0;index<origin.quantity;index++)incoming.push({occurrenceRef:typeof refs[index]==='string'?refs[index]:await S.hash(JSON.stringify(['handoff',origin.orderRef,origin.bundleId,native,index])),...(typeof refs[index]==='string'?{}:{basis:'order-bundle-count'}),orderRef:origin.orderRef,...(origin.keyStatus!==undefined?{keyStatus:origin.keyStatus,keyCheckedAt:origin.keyCheckedAt,...(origin.keyReview?{keyReview:S.keyReview(origin.keyReview)}:{})}:{}),bundleId:origin.bundleId,bundleTitle:origin.bundleTitle,purchasedAt:origin.purchasedAt,observedAt:prior.find(p=>p.occurrenceRef===refs[index])?.observedAt??now});}
 try{metadata.purchaseOrigins=mergePurchaseOrigins(prior,incoming.map(entry=>({...entry,observedAt:prior.find(p=>p.occurrenceRef===entry.occurrenceRef)?.observedAt??entry.observedAt})));}
 catch(error){if(!(error instanceof PurchaseOriginLimitError))throw error;skip('purchaseOccurrenceLimit');continue;}
 Object.assign(metadata,keyObservationSummary(metadata.purchaseOrigins));}
 const item=normalizeProviderItem({...(previous??{}),provider,providerItemId:native,title:previous?.title??row.title,mediaType:row.mediaType,ownership:previous?.ownership??'owned',profileId:profile.profileId,metadata,platform:previous?.platform?.length?previous.platform:row.metadata.platforms??[],acquiredAt:previous?.acquiredAt??row.purchasedAt,observedAt:previous?.observedAt??now},previous?.updatedAt??now,{allowEnrichment:true,profileKeySpace:profile.keySpace});
 // Stored records may come back with a different key order (Chrome sorts them after a worker restart).
 if(previous&&!reactivated&&equalStoredJson(item,previous))stats.unchanged++;else{database.providerItems[id]=item;if(reactivated)delete database.providerHistory[previous.recordRef];if(previous)stats.updated++;else stats.added++;}}
 // Automatic sharing needs the receiver's actual skip count even if none of
 // the rows can be applied. The coordinator still guards an empty destination.
 if(data.records.length&&stats.skipped===data.records.length&&!(provider==='fanatical'&&target?.autoSync&&!target.newLabel))throw Error(provider==='humble'?'No compatible records can be imported. Older Humble records need a retained native product ID or an unambiguous existing GL purchase/title. Run a separate fresh HB scan if necessary.':'No compatible Fanatical records can be imported. GL currently supports books, audiobooks, games and software; incompatible media are skipped.');
 if(exclusions)return stats; // A preview owns its copy and does not need a canonical rebuild.
 if(stats.added||stats.updated||target?.newLabel){
 database.canonicalItems=rebuildCanonicalItems(database.providerItems,database.manualMatchDecisions,database.canonicalItems,database.editionSeparations);
 const records=Object.values(database.providerItems).filter(i=>i.profileId===profile.profileId),state={...profile.state,connected:true,lastSync:now,recordCount:records.length};for(const [field,type]of [['itemCount','game'],['bookCount','book'],['audiobookCount','audiobook'],['softwareCount','software']])state[field]=records.filter(i=>i.mediaType===type).length;profile.state=state;
 if(!database.providers[provider]?.activeProfileId||database.providers[provider].activeProfileId===profile.profileId)database.providers[provider]={...state,profileLabel:profile.nickname,activeProfileId:profile.profileId};}
 return stats;}
export async function inspectFanaticalSharing(database,data,target,sourceSavedRecords){
 if(data.provider!=='fanatical'||!Number.isSafeInteger(sourceSavedRecords)||sourceSavedRecords<data.records.length)throw Error('Inconsistent Fanatical record counts.');
 const all=Object.values(database.providerItems).filter(item=>item.provider==='fanatical');
 const mapped=all.filter(item=>item.profileId===target.accountRef);
 const ids=new Set(mapped.map(item=>item.providerItemId));
 const exclusions={unsupportedMedia:0,conflictingSavedRecord:0,purchaseOccurrenceLimit:0};
 const preview=await applyPurchaseSnapshot(structuredClone(database),data,{...target,autoSync:true},exclusions);
 return {
  status:'checked',
  fanaticalSavedProductRecords:sourceSavedRecords,
  projectedProductRecords:data.records.length,
  omittedBeforeTransfer:sourceSavedRecords-data.records.length,
  glSavedProductRecordsInMappedAccount:mapped.length,
  glSavedProductRecordsAcrossAccounts:all.length,
  sourceProductIdsAlreadyInGl:data.records.filter(row=>ids.has(row.providerItemId)).length,
  ifAppliedNow:{wouldAdd:preview.added,wouldUpdate:preview.updated,unchanged:preview.unchanged,wouldSkip:preview.skipped,skipReasons:exclusions}
 };
}

async function fanaticalAccounting({service,sync,writer,runtime}){
 const provider='fanatical';
 const {state,sharing}=await sync.local({action:'syncState',provider});
 if(!sharing||!state?.confirmed||!state.remoteConfirmed||state.pending||state.status!=='synced')return {status:'needs-settled-connection'};
 const {peerId,id,localId,remoteId}=state;
 const lastBidirectionalSkipped=Number.isSafeInteger(state.skipped)&&state.skipped>=0?state.skipped:null;
 const request=type=>service.request(peerId,{type:'GH_PURCHASE_SYNC_'+type,provider});
 const peerMatches=m=>m?.confirmed&&m.remoteConfirmed&&m.id===id&&m.peerId===runtime.id&&m.localId===remoteId&&m.remoteId===localId;
 const remote=await request('ACCOUNTS');
 const source=remote.accounts.find(a=>a.stableId===remoteId);
 if(!source||!peerMatches(remote.mapping))return {status:'needs-settled-connection'};
 const data=await service.readSnapshot(peerId,provider,source.accountRef);
 const database=await writer.getQueryDatabase(),profile=database.providerProfiles[localId];
 if(!hasCommittedProfile(database,localId)||profile.provider!==provider)return {status:'needs-settled-connection'};
 const stamp=await accountStamp(database,profile);
 const numbers=await inspectFanaticalSharing(database,data,{accountRef:localId,stamp},source.count);
 const {mapping}=await request('CONSENT');
 const current=await sync.local({action:'syncState',provider});
 const latest=await writer.getQueryDatabase(),currentProfile=latest.providerProfiles[localId];
 if(!peerMatches(mapping)||!current.sharing||!current.state?.confirmed||!current.state.remoteConfirmed||current.state.pending||current.state.status!=='synced'||
    current.state.id!==id||current.state.peerId!==peerId||current.state.localId!==localId||current.state.remoteId!==remoteId||
    current.state.epoch!==state.epoch||!currentProfile||stamp!==await accountStamp(latest,currentProfile))return {status:'needs-settled-connection'};
 return {...numbers,lastBidirectionalSkipped};
}
export function createPurchaseHandoff({runtime,area,writer}){
 const bindingKey='galacticPurchasePeerRoles';
 const role=provider=>provider==='humble'?'hb':provider==='fanatical'?'fan':null;
 const allowed=()=>writer.getQueryAllowedExternalClientIds();
 const builtin=provider=>builtinCompanions(runtime).find(item=>item.role===role(provider))?.id;
 async function peer(provider,id){if(!role(provider))throw Error('Wrong purchase provider.');return resolvePurchasePeer(runtime,provider,await allowed(),(await area.get({[bindingKey]:{}}))[bindingKey],id);}
 let pairingWrites=Promise.resolve();
 function bind(id,provider){const work=async()=>{if(id===builtin(provider))return;const value=(await area.get({[bindingKey]:{}}))[bindingKey];const next={...value,[provider]:id};if(JSON.stringify(value)!==JSON.stringify(next))await area.set({[bindingKey]:next});};const pending=pairingWrites.then(work,work);pairingWrites=pending.catch(()=>{});return pending;}
 async function authorize(id,provider){if(!role(provider)||(await allowed()).includes(id)===false)return false;if(id===builtin(provider))return true;
 const bindings=(await area.get({[bindingKey]:{}}))[bindingKey];if(bindings[provider]===id)return true;if(Object.entries(bindings).some(([other,peerId])=>other!==provider&&peerId===id))return false;
 // Already authorized incoming development peers may initialize their role only
 // through a reverse PING to the actual sender ID, never a payload-supplied ID.
 try{await resolvePurchasePeer(runtime,provider,await allowed(),{},id);await bind(id,provider);return true;}catch{return false;}}
 const service=GalacticPurchaseTransfer.createService({runtime,area,peer,bind,authorize,
 accounts:async provider=>purchaseAccounts(await writer.getQueryDatabase(),provider),snapshot:async(provider,ref)=>purchaseSnapshot(await writer.getQueryDatabase(),provider,ref),inventory:async(_,ref)=>humbleInventory(await writer.getQueryDatabase(),ref),preview:async(data,target)=>previewPurchaseSnapshot(await writer.getQueryDatabase(),data,target),commit:(data,target)=>writer.importPurchaseSnapshot(data,target)});
 return {...service,setSync(sync){
  service.setSync({...sync,async local(message){
   const result=await sync.local(message);
   if(message.action==='syncDiagnostics'&&message.provider==='fanatical'&&result.report.verifiedPeerConfirmation){
    result.report.fanaticalAccounting=await fanaticalAccounting({service,sync,writer,runtime}).catch(()=>({status:'unavailable'}));
   }
   return result;
  }});
 }};}
