import { titleKey } from './normalization.js';
import { identityConflicts as recordConflicts, identityEvidence, relationshipReason, sameEditionEvidence, titleIdentity } from './identity.js';
import { contentCoverage, proposeContents } from './contents.js';
import { canonicalItemsSteps } from './models.js';
import {finishWork,finishWorkAsync} from './cooperative-work.js';
import {isCommittedSnapshot,committedCatalogSnapshot,committedIdentityKey} from './committed-snapshot.js';
import { editionBarriers, pairKey } from './relationships.js';
import { entitlementEvidence, effectiveOwnershipRecord, effectiveEntitlementSummary } from './ownership.js';
import { candidateTitleKeys, possibleTitleRelation, presentationTitle } from './title-candidates.js';
import { createBoundedCache } from './normalization-cache.js';
const acronymCache = createBoundedCache();
const ownershipKeysCache = createBoundedCache();
const policy = globalThis.LibraryMatchingPolicy;
// A dotted game acronym names the same game as its undotted form (F.E.A.R. 2 and FEAR 2), as in Humble Library
// and Fanatical Library. Only the dots between single letters are removed; numbers, subtitles and edition words still decide.
const gameAcronymKey = title => {
  if (typeof title === 'string' && title.length <= 512) {
    const cached = acronymCache.get(title);
    if (cached !== undefined) return cached;
    return acronymCache.set(title, presentationTitle(title.replace(/\b(?:[A-Za-z]\.){2,}[A-Za-z]\.?(?=$|[\s:,\-\u2013\u2014)\]])/gu, value => value.replace(/\./gu, '')), 'game'));
  }
  return presentationTitle(String(title ?? '').replace(/\b(?:[A-Za-z]\.){2,}[A-Za-z]\.?(?=$|[\s:,\-\u2013\u2014)\]])/gu, value => value.replace(/\./gu, '')), 'game');
};
// The worker alone enables this for its deeply frozen committed snapshots.
// Cache only title/identity derivations, never entitlement, expiry or decisions.
const immutableRecordKeys=new WeakMap();
const committedIndexes=new WeakMap();
const identityConflicts = (left, right, options = {}) => {
  const leftEvidence = options.leftEvidence ?? identityEvidence(left);
  const rightEvidence = options.rightEvidence ?? identityEvidence(right);
  const sharedSteamApp = left.mediaType === 'game' && right.mediaType === 'game' && Boolean(leftEvidence.steamAppId) && leftEvidence.steamAppId === rightEvidence.steamAppId;
  return !sharedSteamApp && policy.gameInstallmentConflict(left.title, right.title, left.mediaType)
    ? ['game installment'] : recordConflicts(left, right, { ...options, leftEvidence, rightEvidence, companion: true });
};

// Companion checks can establish a full storefront title without merging GL's
// canonical editions or approving enrichment. Missing metadata is not a conflict.
function ownershipTitleKeys(item) {
  if (typeof item?.title === 'string' && item.title.length <= 512 && typeof item?.mediaType === 'string' && item.mediaType.length <= 40) {
    const key = item.mediaType + '\u0000' + item.title;
    const cached = ownershipKeysCache.get(key);
    if (cached !== undefined) return cached;
    return ownershipKeysCache.set(key, Object.freeze(policy.ownershipTitleKeys(item.title, item.mediaType)));
  }
  return policy.ownershipTitleKeys(item.title, item.mediaType);
}

const DEGRADABLE_CONTRADICTIONS = new Set(['Steam AppID', 'release year', 'developer', 'director', 'narrator', 'translator', 'abridgement', 'included issues']);

function ambiguousMatches(items, barriers) {
  // Collapse repeated observations for this comparison only. Keep every row
  // when manual barriers exist, so duplicate purchases cannot hide a review.
  const unique = new Map();
  for (const item of items) {
    const { source, ...evidence } = identityEvidence(item);
    const keys = ownershipTitleKeys(item);
    const signature = barriers.size ? item.id : JSON.stringify({ keys, evidence });
    unique.set(signature, { item, evidence, keys });
  }
  // Year, Steam ID, narrator or printing differences between two saved copies do not by themselves
  // make an offer ambiguous: they usually describe two owned releases, and treating them as distinct
  // same-titled works is homonym policy. Contradictions between the offer and a saved record are
  // handled per candidate in matchItemsSteps.
  const entries = [...unique.values()];
  return policy.ambiguousWorks(entries.map(row => row.item), identityEvidence,
    (left, right) => barriers.has(pairKey(left.id, right.id)));
}

const owned=(item)=>['owned','claimed'].includes(item.ownership);
export function publicMatch(item, relationship='same-edition', reason='Exact normalized title.', confidence=1) {
  const identity=identityEvidence(item);
  return {provider:item.provider,itemRef:item.recordRef,title:String(item.title).slice(0,500),ownership:item.ownership,confidence,relationship,reason,
    evidence:{isbn:identity.isbn,authors:identity.authors,language:identity.language,edition:identity.edition,series:identity.series,run:identity.run,unit:identity.unit,source:identity.source,checkedAt:item.observedAt??null,...entitlementEvidence(item),...(item.manualOwnershipEvidence?{ownershipBasis:'dated-manual-confirmation',ownershipConfirmedAt:item.manualOwnershipEvidence.confirmedAt,accessExpiresAt:item.manualOwnershipEvidence.expiresAt}:{}),
      ...(item.ownershipOverride?{ownershipBasis:'user-assumed-owned',observedOwnership:item.ownershipOverride.observedOwnership}:{})}};
}

function requestRecord(request) {
  return {title:request.title,mediaType:String(request.mediaType??'game').trim().toLowerCase(),normalizedTitle:titleKey(request.title),metadata:{
    ...(request.identifiers??{}),authors:request.authors,language:request.language,edition:request.edition,series:request.series,run:request.run,volume:request.volume,issue:request.issue,
    publicationDate:request.publicationDate,developers:request.developers,directors:request.directors,narrators:request.narrators,translators:request.translators,abridgement:request.abridgement,containsIssues:request.containsIssues
  }};
}

export function matchItems(items, requestedItems, context = {}) {
  return finishWork(matchItemsSteps(items,requestedItems,context));
}
export async function matchItemsAsync(items,requestedItems,context={},options={}){
  let projection;
  const catalog=committedCatalogSnapshot(context),key=committedIdentityKey(context);
  if(options.cacheCommittedProjection&&items===context.providerItems&&catalog){
    options.onStage?.('matching_index');
    let entry=committedIndexes.get(key);
    const end=options.beginSpan?.(entry?.value?'matching_index_hit':entry?'matching_index_wait':'matching_index_build');
    try{
      if(!entry){
        entry={};committedIndexes.set(key,entry);
        entry.pending=finishWorkAsync(identityIndexSteps(catalog.providerItems,catalog,{...options,indexReferencesOnly:true}),{...options,budgetMs:options.budgetMs??16,onStage:()=>{}})
          .then(value=>{entry.value=value;return value;},error=>{committedIndexes.delete(key);throw error;});
      }
      projection=entry.value??await entry.pending;
    }finally{end?.();}
  }
  return finishWorkAsync(matchItemsSteps(items,requestedItems,context,{...options,projection}),options);
}
function* identityIndexSteps(items,context,{cacheImmutableRecords=false,beginSpan,indexReferencesOnly=false}={}) {
  const all=Object.values(items);const byTitle=new Map();const byBase=new Map();const byIdentifier=new Map();const byAlias=new Map();
  const references=new Map();
  const add=(index,key,item)=>{const group=index.get(key);if(group)group.push(item);else index.set(key,[item]);};
  const byCandidateTitle = new Map();const byPresentation = new Map();
  for(const item of all){
    yield;
    let entryItem=item;if(indexReferencesOnly){entryItem=references.get(item.id);if(!entryItem){entryItem={id:item.id};references.set(item.id,entryItem);}}
    const source=item,useCache=cacheImmutableRecords&&Object.isFrozen(source);
    let keys=useCache?immutableRecordKeys.get(source):null;
    if(!keys){keys={presentation:ownershipTitleKeys(item),candidate:candidateTitleKeys(item.title,item.mediaType),identity:identityEvidence(item),acronym:item.mediaType==='game'?gameAcronymKey(item.title):''};if(useCache)immutableRecordKeys.set(source,keys);}
    for (const key of keys.presentation) add(byPresentation, item.mediaType + ':' + key, entryItem);
    if (keys.acronym) add(byPresentation, 'game:acronym:' + keys.acronym, entryItem);
    for (const key of keys.candidate) add(byCandidateTitle, item.mediaType + ':' + key, entryItem);
    const identity=keys.identity;add(byTitle,`${item.mediaType}:${item.normalizedTitle}`,entryItem);add(byBase,`${item.mediaType}:${identity.candidateKey}`,entryItem);
    for(const alias of context.titleAliases?.[item.recordRef]?.titles??[])add(byAlias,`${item.mediaType}:${titleKey(alias)}`,entryItem);
    for(const isbn of identity.isbn)add(byIdentifier,`${item.mediaType}:isbn:${isbn}`,entryItem);
    if(identity.asin)add(byIdentifier,`${item.mediaType}:asin:${identity.asin}`,entryItem);
    if(identity.steamAppId&&item.mediaType==='game')add(byIdentifier,`game:steam-app:${identity.steamAppId}`,entryItem);
    for(const work of identity.workIds)add(byBase,`${item.mediaType}:work:${work}`,entryItem);
  }
  const barriers=editionBarriers(context.manualMatchDecisions,context.editionSeparations);
  const trusted=items===context.providerItems&&isCommittedSnapshot(context)&&Boolean(context.canonicalItems);
  const endCanonical=beginSpan?.(trusted?'matching_canonical_reuse':'matching_canonical');let canonical;
  try{canonical=Object.values(trusted?context.canonicalItems:barriers.size?yield* canonicalItemsSteps(items,context.manualMatchDecisions,context.canonicalItems,context.editionSeparations):context.canonicalItems??(yield* canonicalItemsSteps(items,context.manualMatchDecisions)));}
  finally{endCanonical?.();}
  const editionByRecord=new Map(canonical.flatMap(group=>group.providerItemIds.map(id=>[id,group])));
  const graph=new Map();const negative=new Set();
  for(const decision of Object.values(context.manualMatchDecisions??{})){
    const [a,b]=decision.itemIds??[];if(!items[a]||!items[b]||items[a].mediaType!==items[b].mediaType)continue;
    if(decision.decision==='different'){negative.add([a,b].sort().join('\u0000'));continue;}
    if(!['same','same-work','same-edition'].includes(decision.decision))continue;
    for(const [left,right]of[[a,b],[b,a]]){const edges=graph.get(left)??[];edges.push({id:right,decision:decision.decision==='same-edition'&&barriers.has(pairKey(a,b))?'same-work':decision.decision});graph.set(left,edges);}
  }
  for(const separation of Object.values(context.editionSeparations??{}))for(const other of separation.otherItemIds){
    if(!items[separation.itemId]||!items[other])continue;
    for(const [left,right]of[[separation.itemId,other],[other,separation.itemId]]){const edges=graph.get(left)??[];edges.push({id:right,decision:'same-work'});graph.set(left,edges);}
  }
  const history=Object.values(context.providerHistory??{}).filter(entry=>entry.reason==='missing-from-complete-scan'
    &&(entry.item.profileId?Boolean(context.providerProfiles?.[entry.item.profileId]):entry.profileLabel===(context.providers?.[entry.item.provider]?.profileLabel??''))&&!items[entry.item.id]);
  return {byTitle,byBase,byIdentifier,byAlias,byCandidateTitle,byPresentation,barriers,editionByRecord,graph,negative,history:indexReferencesOnly?history.map(entry=>entry.item.recordRef):history,historyRefs:indexReferencesOnly};
}
function* matchItemsSteps(items, requestedItems, context = {}, options={}) {
  yield 'matching_index';

  let projection=options.projection;
  if(!projection){
    items=Object.fromEntries(Object.entries(items).map(([id,item])=>[id,effectiveOwnershipRecord(item,context)]));
    projection=yield* identityIndexSteps(items,context,options);
  }else{
    const resolved=new Map(),raw=items;
    const resolve=id=>{if(!resolved.has(id))resolved.set(id,effectiveOwnershipRecord(raw[id],context));return resolved.get(id);};
    // Lazily resolve ownership for encountered candidates. Whole-library contents
    // coverage still enumerates this view and therefore gets fresh ownership too.
    items=new Proxy(Object.create(null),{
      ownKeys:()=>Reflect.ownKeys(raw),
      getOwnPropertyDescriptor:(_target,key)=>Object.hasOwn(raw,key)?{configurable:true,enumerable:true}:undefined,
      get:(_target,key)=>Object.hasOwn(raw,key)?resolve(key):undefined
    });
    const view=index=>({get:key=>index.get(key)?.map(item=>resolve(item.id))});
    projection={...projection,...Object.fromEntries(['byTitle','byBase','byIdentifier','byAlias','byCandidateTitle','byPresentation'].map(key=>[key,view(projection[key])]))};
  }
  const database={...context,providerItems:items};

  const {byTitle,byBase,byIdentifier,byAlias,byCandidateTitle,byPresentation,barriers,editionByRecord,graph,negative}=projection;
  const history=projection.historyRefs?projection.history.map(ref=>context.providerHistory?.[ref]).filter(Boolean):projection.history;
  const historicalResults=history.length?yield* matchItemsSteps(Object.fromEntries(history.map(entry=>[entry.item.id,{...entry.item,ownership:'unknown'}])),requestedItems,{manualMatchDecisions:context.manualMatchDecisions}):[];
  yield 'matching_execution';
  const results=[];
  for(const [index,request] of requestedItems.entries()){
    yield;
    const query=requestRecord(request);const evidence=identityEvidence(query);const exclude=new Set(request.excludeProviders??[]);
    const titled=byTitle.get(`${query.mediaType}:${query.normalizedTitle}`)??[];
    const identified=[
      ...evidence.isbn.flatMap(isbn=>byIdentifier.get(`${query.mediaType}:isbn:${isbn}`)??[]),
      ...(evidence.asin?byIdentifier.get(`${query.mediaType}:asin:${evidence.asin}`)??[]:[]),
      ...(query.mediaType==='game'&&evidence.steamAppId?byIdentifier.get(`game:steam-app:${evidence.steamAppId}`)??[]:[])
    ].filter(item=>!exclude.has(item.provider));
    const identifierRequired=evidence.isbn.length>0||Boolean(evidence.asin)||query.mediaType==='game'&&Boolean(evidence.steamAppId);
    const bookTitle=['book','audiobook'].includes(query.mediaType);
    const acronym=query.mediaType==='game'?gameAcronymKey(query.title):'';
    const presented=[...byPresentation.get(query.mediaType+':'+presentationTitle(query.title,query.mediaType))??[],...(acronym?byPresentation.get('game:acronym:'+acronym)??[]:[])];
    // A supplied identifier that actually hits the library can distinguish a
    // homonym. Use title fallback when the imported copy lacks that identifier,
    // rather than making sparse title candidates override a validated hit.
    const anchors=[...new Set(identified.length?identified:presented)].filter(item=>!exclude.has(item.provider));
    const anchorConflicts=anchors.map(item=>({item,conflicts:identityConflicts(query,item,{leftEvidence:evidence})}));
    const compatible=anchorConflicts.filter(entry=>!entry.conflicts.length).map(entry=>entry.item);
    // Repeat purchase rows often have distinct canonical IDs because enrichment
    // needs stronger edition evidence. Only real contradictions or review
    // barriers make an otherwise identical companion title ambiguous.
    const ambiguous=ambiguousMatches(compatible,barriers);
    const exact=new Map();const possible=new Map();
    const candidate=(item,reason,relationship='same-work')=>{
      if(policy.gameInstallmentConflict(query.title,item.title,query.mediaType))return;
      if(compatible.length && compatible.every(anchor=>negative.has([anchor.id,item.id].sort().join('\u0000'))))return;
      if(!exclude.has(item.provider)&&!exact.has(item.id))possible.set(item.id,publicMatch(item,relationship,reason,0.8));
    };
    // High-reliability metadata contradictions (year, Steam AppID, developer,
    // director, narrator, translator, abridgement, printing contents) prevent
    // Owned and degrade identical-title matches to Possible for user review.
    for(const {item,conflicts} of anchorConflicts){
      if(!conflicts.length||conflicts.includes('game installment'))continue;
      if(!conflicts.some(c=>DEGRADABLE_CONTRADICTIONS.has(c)))continue;
      if(conflicts.some(c=>['media type','authors','run','unit','unitType'].includes(c)))continue;
      candidate(item,'Matching title has conflicting evidence ('+conflicts.join(', ')+'); compare editions before purchasing.');
    }
    for(const item of compatible){
      if(ambiguous){candidate(item,'Matching signals refer to multiple distinct editions or works.');continue;}
      if(!bookTitle&&!['game','game-addon','software'].includes(query.mediaType)&&!identifierRequired&&!sameEditionEvidence(query,item)){
        const group=editionByRecord.get(item.id);
        const reviewed=(graph.get(item.id)??[]).some(edge=>edge.decision==='same-edition'&&group?.providerItemIds.includes(edge.id));
        if(!reviewed){candidate(item,'Title identity needs an identifier, compatible creator evidence, or a reviewed same-edition relationship.');continue;}
      }
      const steamMatched=query.mediaType==='game'&&Boolean(evidence.steamAppId)&&identified.includes(item)&&identityEvidence(item).steamAppId===evidence.steamAppId;
      const reason=steamMatched?'Matching validated Steam AppID.':identified.includes(item)?'Matching validated edition identifier.':bookTitle
        ?'Matching full book title with no conflicting identity evidence.':'Exact normalized title with no conflicting edition evidence.';
      if(!exclude.has(item.provider))exact.set(item.id,publicMatch(item,'same-edition',reason));
      // Older inferred canonical groups cannot bypass companion identity rules.
      const reviewed=new Set([item.id]),queue=[item.id];
      while(queue.length)for(const edge of graph.get(queue.shift())??[]){
        if(edge.decision!=='same-edition'||reviewed.has(edge.id)||barriers.has(pairKey(item.id,edge.id)))continue;
        reviewed.add(edge.id);queue.push(edge.id);
      }
      for(const id of editionByRecord.get(item.id)?.providerItemIds??[]){
        const other=items[id];
        if(!other||exclude.has(other.provider)||exact.has(id)||identityConflicts(query,other,{leftEvidence:evidence}).length)continue;
        if(!reviewed.has(id)&&!identified.includes(other)&&!policy.fullTitleMatches(query.title,other.title,query.mediaType))continue;
        exact.set(id,publicMatch(other,'same-edition',reviewed.has(id)?'Reviewed same-edition relationship.':'Matching compatible full title or validated identifier.'));
      }
    }
    const related=[...titled,...(byBase.get(`${query.mediaType}:${evidence.candidateKey}`)??[]),...evidence.workIds.flatMap(work=>byBase.get(`${query.mediaType}:work:${work}`)??[])];
    for(const item of new Set(related)){
      if(exact.has(item.id)||possible.has(item.id))continue;
      const reason=relationshipReason(query,item);
      if(reason)candidate(item,reason);
    }
    for(const item of byAlias.get(`${query.mediaType}:${query.normalizedTitle}`)??[]){
      if(!identityConflicts(query,item,{edition:false,leftEvidence:evidence}).some(field=>['authors','run','unit','unitType'].includes(field)))candidate(item,'User-supplied alternate title; edition ownership still needs identifier or relationship evidence.');
    }
    const discovered = new Set(candidateTitleKeys(query.title, query.mediaType).flatMap(key => byCandidateTitle.get(query.mediaType + ':' + key) ?? []));
    for (const item of discovered) {
      if (exclude.has(item.provider) || exact.has(item.id) || possible.has(item.id) || identityConflicts(query, item, { edition: false, leftEvidence: evidence }).some(field => ['media type', 'authors', 'run', 'unit', 'unitType'].includes(field))) continue;
      // A numbered issue in this exact complete series is a related item, not
      // proof that the unnumbered offer contains it or has a complete manifest.
      const numbered=titleIdentity(item.title,item.mediaType);
      const seriesItem=query.mediaType==='book' && !evidence.unit && numbered.unit
        && presentationTitle(numbered.series,'book')===presentationTitle(query.title,'book');
      const reason = seriesItem ? 'Numbered series item related to this title; collection membership and completeness are unconfirmed.'
        : possibleTitleRelation(query.title, item.title, query.mediaType);
      if (reason) {
        const differences = identityConflicts(query, item, { leftEvidence: evidence });
        candidate(item, reason + (differences.length ? ' Differences: ' + differences.join(', ') + '.' : ''));
      }
    }
    for(const anchor of anchors){
      const visited=new Set([anchor.id]);const queue=[anchor.id];
      while(queue.length){const id=queue.shift();for(const edge of graph.get(id)??[]){
        if(visited.has(edge.id)||negative.has([anchor.id,edge.id].sort().join('\u0000')))continue;
        visited.add(edge.id);queue.push(edge.id);
        candidate(items[edge.id],`Reviewed ${edge.decision==='same-edition'?'same-edition':'same-work'} relationship.`,edge.decision==='same-edition'?'same-edition':'same-work');
      }}
    }
    let requested=request.contents;
    if(!requested&&query.mediaType==='book'){
      const proposal=proposeContents(query.title);
      if(!proposal.unparsed.length&&proposal.entries.length)requested=proposal.entries.map(entry=>({...entry,run:request.run??entry.run,language:request.language??entry.language}));
    }
    let coverage=null;const partialMatches=new Map();
    if(requested?.length){
      // Content coverage evaluates database.contentReviews and lazily resolves
      // only referenced parent items via the per-request ownership view.


      // API v1 has no trusted parent scope. Never forward caller parent fields.
      const result=contentCoverage(database,requested,{excludeProviders:[...exclude],mediaType:query.mediaType});
      const exposed=entries=>entries.map(entry=>({...entry,evidence:entry.evidence.map(({item,review})=>({...publicMatch(item,'contains','Reviewed collected contents.'),verifiedAt:review.verifiedAt}))}));
      coverage={...result,covered:exposed(result.covered),possibleCovered:exposed(result.possibleCovered)};
      for(const entry of result.covered)for(const {item}of entry.evidence)partialMatches.set(item.id,publicMatch(item,'contains','Verified coverage of requested contents.'));
      for(const entry of result.possibleCovered)for(const {item}of entry.evidence)candidate(item,entry.unitType==='component'?'Reviewed named contents are parent-local; the offered parent identity is not established.':'Reviewed contents may overlap; the series/run or language needs confirmation.','contains');
      if(result.complete&&request.contentsComplete===true)for(const [id,item]of partialMatches)exact.set(id,{...item,reason:'All explicitly enumerated requested contents are verified owned.'});
    }
    for(const id of exact.keys())possible.delete(id);
    for(const match of [...(historicalResults[index]?.matches??[]),...(historicalResults[index]?.possibleMatches??[])])possible.set(`history:${match.itemRef}`,{
      ...match,reason:'Previously recorded; not observed in the last complete scan. Current access needs review.',
      evidence:{...match.evidence,availability:'not-observed-in-last-full-scan'}});
    const contradictions = [...new Set(
      anchorConflicts
        .flatMap(({ conflicts }) => conflicts)
        .filter(c => DEGRADABLE_CONTRADICTIONS.has(c))
    )];
    // Structured identity evidence for companions (review F6): set only when the
    // requested Steam AppID equals this record's validated Steam AppID. Companions
    // must not infer this from human-readable reason text.
    if (query.mediaType === 'game' && evidence.steamAppId) for (const map of [exact, possible, partialMatches]) for (const [id, match] of map) {
      const item = items[id];
      if (item && identityEvidence(item).steamAppId === evidence.steamAppId) map.set(id, { ...match, evidence: { ...match.evidence, identityBasis: 'steam-app-id' } });
    }
    const primaryMatchId = [...exact.keys()].find(id => owned(items[id])) ?? [...exact.keys()][0] ?? null;
    const primaryEntitlement = primaryMatchId ? effectiveEntitlementSummary(items[primaryMatchId], context) : null;
    results.push({requestId:request.requestId??null,owned:[...exact.keys()].some(id=>owned(items[id])),confidence:exact.size?1:0,
      matches:[...exact.values()],possibleMatches:[...possible.values()],partialMatches:[...partialMatches.values()],coverage,
      contradictions, primaryEntitlement});
  }
  return results;
}
