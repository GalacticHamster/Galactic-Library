// Synthetic compatibility cases. These do not establish the real A/B/C schema.
import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {readFileSync} from 'node:fs';import {webcrypto,createHash} from 'node:crypto';
import {importFanaticalOrdersInPage as canonical} from '../shared/fanatical-acquisition.js';
import {importFanaticalOrdersInPage as fan} from '../../Fanatical/src/order-importer.mjs';
import {readFanaticalOrdersInPage as gl} from '../src/providers/fanatical-scan.js';
import {fanaticalCompatibilityReport,assertFanaticalAcquisitionContract} from '../shared/provider-acquisition-contract.js';
import {multiBundlePurchase} from './fixtures/fanatical-multi-bundle.mjs';
const hash=s=>createHash('sha256').update(s).digest('hex');
const partialRefs=(engine,r)=>engine===gl?r.result.recovery?.partialOrderFingerprints??[]:r.result.partialOrderFingerprints??[];
const order=i=>({_id:`synthetic-order-${i}`,status:'COMPLETE',items:[{_id:'synthetic-bundle',name:'Bundle',bundles:[{games:[{_id:`synthetic-product-${i}`,name:`Book ${i}`,type:'book'}]}]}]});
const reorder=v=>Array.isArray(v)?v.map(reorder):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).reverse().map(([k,v])=>[k,reorder(v)])):v;
async function run(engine,{list=[order(0)],details=list,detailResponses={},known=[],fullScan=true,headers={},detailStatus=200,sessionChange=false,rawDetail=false,orderNavigationRefs}={}){
 let reads=0;const paths=[],scope={URL,Headers,TextEncoder,Uint8Array,AbortController,setTimeout,clearTimeout,crypto:webcrypto,localStorage:{getItem:()=>JSON.stringify({token:sessionChange&&reads++?'CHANGED_TOKEN':'PRIVATE_TOKEN'})},fetch:async path=>{paths.push(path);const listing=path==='/api/user/orders',status=listing?200:detailStatus;return {ok:status===200,status,headers:new Headers(listing?headers:{}),json:async()=>{const value=listing?list:Object.hasOwn(detailResponses,path.split('/').at(-1))?detailResponses[path.split('/').at(-1)]:details.find(o=>path.endsWith(o._id));return rawDetail&&!listing?value:structuredClone(value);}};}};
 const result=structuredClone(await vm.runInNewContext('('+engine.toString()+')',scope)({fullScan,knownOrderFingerprints:known,accountOrderFingerprints:known,allowPartial:true,returnFailure:true,diagnostics:true,orderNavigationRefs}));
 const diagnostic=engine===gl?result.diagnostic?.compatibility:result.coverage?.compatibility??result.diagnostic?.compatibility;
 assert(diagnostic);assert(!/PRIVATE_TOKEN|synthetic-order-|Book |synthetic-product-/.test(JSON.stringify(diagnostic)));
 return {result,compatibility:diagnostic,counts:diagnostic.counts,paths};
}
test('FAN opts into private order navigation and the GL callable never returns it',async()=>{
 const book=order(0), steam=order(1), list=[book,steam];
 Object.assign(steam.items[0].bundles[0].games[0],{type:'game',status:'fulfilled',drm:{steam:true}});
 const expected=list.map(purchase=>[hash(purchase._id),purchase._id]);
 assert(!Object.hasOwn((await run(fan,{list})).result,'orderNavigation'));
 const withNavigation=(await run(fan,{list,orderNavigationRefs:[]})).result;
 assert.deepEqual(withNavigation.orderNavigation,expected);
 assert(!withNavigation.items.find(item=>item.title==='Book 0').keyCheckedAt);
 const result=(await run(gl,{list,orderNavigationRefs:expected.map(([ref])=>ref)})).result;
 for(const purchase of list)assert(!JSON.stringify(result).includes(purchase._id));
});
for(const [name,engine]of [['canonical',canonical],['FAN mirror',fan],['GL callable',gl]]){
 test(name+': Steam key absence is dated evidence, fulfilled is not reveal/activation, and secret getters are never read',async()=>{
  const purchase={_id:'synthetic-order-keys',status:'COMPLETE',items:[{_id:'key-product',name:'Synthetic Steam product',type:'game',display_type:'game',status:'fulfilled',drm:{steam:true},bundles:[],serialExpiry:null}]};
  const r=await run(engine,{list:[purchase]});const item=r.result.items[0];assert.equal(item.keyStatus,'unrevealed');assert(Number.isFinite(Date.parse(item.keyCheckedAt)));assert.equal(item.occurrences[0].keyStatus,'unrevealed');assert.equal(item.purchaseOrigins[0].keyStatus,'unrevealed');assert(!/activationStatus|PRIVATE_TOKEN/.test(JSON.stringify(item)));
  const detail=structuredClone(purchase);Object.defineProperty(detail.items[0],'key',{enumerable:true,get(){throw Error('SECRET VALUE MUST NEVER BE READ');}});
  const present=await run(engine,{list:[purchase],details:[detail],rawDetail:true});assert.equal(present.result.items.length,1);assert.equal(present.result.items[0].keyStatus,'unknown');assert.equal(present.result.items[0].occurrences[0].keyStatus,'unknown');assert(!JSON.stringify(present.result).includes('SECRET'));
  for(const patch of [{status:'revealed'},{status:'refunded'},{noKeyDelivery:true},{mystery:true},{mysteryV2:true},{preorder_pending:true},{epic_ska:true},{vaultnKeyless:true},{reveal_template:'unrecognized'},{serialExpiry:'2020-01-01'}]){const unsupported=structuredClone(purchase);Object.assign(unsupported.items[0],patch);const checked=await run(engine,{list:[unsupported]});assert.equal(checked.result.items[0].keyStatus,'unknown');}
  const other=structuredClone(purchase);other.items[0].drm={gog:true};const unobserved=await run(engine,{list:[other]});assert.equal(unobserved.result.items[0].keyStatus,undefined);
 });
 // Direct-item fixtures follow Fanatical's public AccountArea order renderer
 // (AccountArea~102ff935.00f250fe.js, inspected 2026-11-09): empty bundles
 // passes the authenticated item itself as game; pickAndMix only groups it.
 // These are synthetic products, not a captured customer purchase payload.
 test(name+': authenticated direct pick-and-mix games are purchased items, not empty bundle catalogs',async()=>{
  const direct={_id:'synthetic-order-direct',status:'COMPLETE',date:'2026-11-01',items:Array.from({length:10},(_,i)=>({_id:'direct-game-'+i,name:'Selected '+i,type:'game',bundles:[],pickAndMix:'Synthetic pick and mix',drm:{steam:true},steam:{type:'app',id:1000+i}}))};
  const r=await run(engine,{list:[order(0),direct]});assert.equal(r.result.items.length,11);assert.equal(r.result.ordersScanned,2);if(engine===gl)assert.equal(r.result.diagnostic.ordersUnresolved,0);else assert.equal(r.result.unresolvedOrderFingerprints.length,0);assert.equal(r.result.coverage.complete,true);assert.equal(r.counts.detailStructure,0);
  const game=r.result.items.find(p=>p.sourceItemId==='direct-game-0');assert.equal(game.mediaType,'game');assert.equal(game.externalIds.steamAppId,'1000');assert.equal(game.bundle.sourceItemId,'direct-game-0');assert.equal(game.bundle.title,'Selected 0');assert.equal(game.purchaseDate,'2026-11-01');if(engine===gl){assert.equal(game.purchaseOrigins[0].orderRef,hash(direct._id));assert(!JSON.stringify(game).includes('pick and mix'));}else {assert.equal(game.purchaseOrigins[0].purchaseRef,hash(direct._id));assert.equal(game.purchaseOrigins[0].quantity,1);assert.equal(game.purchaseOrigins[0].pickAndMix,'Synthetic pick and mix');}assert.equal(game.occurrences.length,1);
  const quick=await run(engine,{list:[order(0),direct],known:[hash(order(0)._id),hash(direct._id)],fullScan:false});assert.equal(quick.paths.length,1);assert.equal(quick.counts.knownSkipped,2);
  const mixed=structuredClone(direct);mixed.items.push(structuredClone(order(0).items[0]));const combined=await run(engine,{list:[mixed]});assert.equal(combined.result.items.length,11);
  // A substituted selection is never admitted; its nine verified siblings are.
  const partlySparse=structuredClone(direct);delete partlySparse.items[9].type;const substituted=structuredClone(direct);substituted.items[0].type='bundle';substituted.items[0].bundles=[{games:[{_id:'different-game',name:'Different',type:'game'}]}];const conflict=await run(engine,{list:[order(0),partlySparse],details:[order(0),substituted]});assert.equal(conflict.result.items.length,10);assert.equal(conflict.counts.detailProductMismatch,1);
  assert(!conflict.result.items.some(p=>['different-game','direct-game-0'].includes(p.sourceItemId)));assert.deepEqual(partialRefs(engine,conflict),[hash(direct._id)]);assert.equal(conflict.compatibility.components.categories['identityMismatch'],1);
  for(const p of conflict.result.items.filter(p=>p.sourceItemId.startsWith('direct-game-')))assert.equal(p.occurrences[0].basis,'order-bundle-count');
  const sparse=structuredClone(direct);for(const p of sparse.items)delete p.type;
  const recovered=await run(engine,{list:[sparse],details:[direct]});assert.equal(recovered.result.items.length,10);assert.equal(recovered.compatibility.summaryRecovery.recovered,1);
  const twice=structuredClone(direct);twice.items.push(structuredClone(twice.items[0]));const copies=await run(engine,{list:[twice]});const repeated=copies.result.items.find(p=>p.sourceItemId==='direct-game-0');if(engine===gl)assert.equal(repeated.purchaseOrigins.length,2);else assert.equal(repeated.purchaseOrigins[0].quantity,2);assert.equal(repeated.occurrences.length,2);assert.notEqual(repeated.occurrences[0].occurrenceRef,repeated.occurrences[1].occurrenceRef);
  const mixedBundleSummary={_id:'synthetic-order-mixed-bundle',status:'COMPLETE',date:'2026-11-05',items:[structuredClone(order(0).items[0]),{name:'Sparse Bundle',bundles:[]}]};
  const mixedBundleDetail={_id:'synthetic-order-mixed-bundle',status:'COMPLETE',date:'2026-11-05',items:[structuredClone(order(0).items[0]),{_id:'sparse-bundle-id',name:'Sparse Bundle',bundles:[{games:[{_id:'recovered-game',name:'Recovered Game',type:'game'}]}]}]};
  const mixedRecovered=await run(engine,{list:[mixedBundleSummary],details:[mixedBundleDetail]});
  assert.equal(mixedRecovered.result.items.length,2);
  assert.equal(mixedRecovered.counts.invalidBundles,0);
  assert.equal(mixedRecovered.compatibility.summaryRecovery.recovered,1);
 });
 test(name+': direct game details preserve exact identities and multiplicity; only corroborated components are admitted',async()=>{
  const direct={_id:'synthetic-order-direct',status:'COMPLETE',items:[{_id:'direct-game',name:'Selected',type:'game',bundles:[]}]};
  for(const mutation of [d=>{d.items[0]._id='foreign-game';},d=>{d.status='PENDING';},d=>{d._id='foreign-order';},d=>{d.items.push(structuredClone(d.items[0]));},d=>{d.items[0].type='bundle';},d=>{d.items[0].products=[{_id:'catalog-only',name:'Not purchased'}];}]){
   const detail=structuredClone(direct);mutation(detail);const r=await run(engine,{list:[order(0),direct],detailResponses:{[direct._id]:detail}});if(detail._id!==direct._id){if(engine===gl)assert.equal(r.result.fanaticalFailure,1);else assert.equal(r.result.fanaticalImportFailure,1);assert.equal(r.result.items,undefined);}else if(detail.items.length===2){
    // The summary corroborates one copy. That copy is admitted provisionally;
    // the uncorroborated second copy stays unresolved, never a second purchase.
    const game=r.result.items.find(p=>p.sourceItemId==='direct-game');assert.equal(r.result.items.length,2);assert.equal(game.occurrences.length,1);assert.equal(game.occurrences[0].basis,'order-bundle-count');assert.deepEqual(partialRefs(engine,r),[hash(direct._id)]);assert.equal(r.compatibility.components.categories['unexpectedDetailItem'],1);
   }else {assert.equal(r.result.items.length,1);assert.equal(r.result.items[0].sourceItemId,order(0).items[0].bundles[0].games[0]._id);if(engine===gl){assert.equal(r.result.recovery.failedOrders,1);assert.equal(r.result.recovery.failedOrderFingerprints.length,1);assert.equal(r.result.diagnostic.ordersUnresolved,1);}else assert.equal(r.result.unresolvedOrderFingerprints.length,1);}
  }
  for(const mutation of [d=>{delete d.items[0]._id;},d=>{d.items[0].bundles={};},d=>{d.items[0].type='bundle';},d=>{d.items[0].display_type='software';},d=>{d.items[0].games=[];}]){
   const bad=structuredClone(direct);mutation(bad);const r=await run(engine,{list:[order(0),bad]});assert.equal(r.result.items.length,1);if(engine===gl){assert.equal(r.result.recovery.failedOrders,1);assert.equal(r.result.recovery.failedOrderFingerprints.length,1);assert.equal(r.result.diagnostic.ordersUnresolved,1);}else assert.equal(r.result.unresolvedOrderFingerprints.length,1);
  }
 });
 test(name+': detail failure branch survives ten sparse summary observations without leaking selected titles',async()=>{
  const sparse={_id:order(1)._id,status:'COMPLETE',items:Array.from({length:10},(_,i)=>({name:'PRIVATE_SELECTION_'+i,bundles:[]}))};
  for(const reason of ['invalidGames','missing-parent-name','missing-leaf-name']){
   const detail={...sparse,items:sparse.items.map((p,i)=>({_id:'private-parent-'+i,name:p.name,bundles:[{games:[{_id:'private-leaf-'+i,name:'PRIVATE_LEAF',type:'game'}]}]}))};
   if(reason==='invalidGames')detail.items[9].bundles[0].games={PRIVATE_TOKEN:'PRIVATE_TOKEN'};
   if(reason==='missing-parent-name')delete detail.items[9].name;
   if(reason==='missing-leaf-name')delete detail.items[9].bundles[0].games[0].name;
   const r=await run(engine,{list:[order(0),sparse],details:[order(0),detail]}),shapes=r.compatibility.bundleShapes;
   // Nine corroborated siblings are admitted; the malformed tenth is not.
   assert.equal(r.counts.detailStructure,1);assert.equal(r.result.items.length,10);assert(!r.result.items.some(p=>p.sourceItemId==='private-leaf-9'));assert.deepEqual(partialRefs(engine,r),[hash(sparse._id)]);assert.equal(shapes.records.length,8);assert.equal(shapes.truncated,true);const failure=shapes.records.find(s=>s.stage==='details');assert(failure);assert.equal(failure.reason,reason);assert(!/PRIVATE|private-/.test(JSON.stringify(shapes)));
   if(reason==='invalidGames')assert.equal(failure.childGames,'object');if(reason==='missing-parent-name')assert.equal(failure.parentName,'missing');if(reason==='missing-leaf-name'){assert.equal(failure.childName,'missing');assert.equal(failure.childId,'string');}
  }
 });
 test(name+': rejected bundle containers export shapes, never alternate ownership or private values',async()=>{
  const leaf={_id:'PRIVATE_ID',name:'PRIVATE_TITLE',token:'PRIVATE_TOKEN'};
  for(const [bundles,type,size,reason]of [[[], 'array','empty','empty-array'],[{},'object','empty','non-array'],[{games:[leaf]},'object','one','non-array'],[{PRIVATE_KEY:{games:[leaf]}},'object','one','non-array'],[{PRIVATE_KEY:{games:[leaf]},PRIVATE_SECOND:{games:[leaf]}},'object','many','non-array'],['PRIVATE_STRING','string','not-container','non-array'],[42,'number','not-container','non-array'],[false,'boolean','not-container','non-array'],[null,'null','not-container','missing'],[undefined,'missing','not-container','missing']]){
   const bad=order(1);Object.assign(bad.items[0],{name:'PRIVATE_TITLE',bundles,products:[leaf],tiers:[{token:'PRIVATE_TOKEN'}]});
   const r=await run(engine,{list:[order(0),bad]});const shapes=r.compatibility.bundleShapes,record=shapes.records[0];
   assert.equal(shapes.version,1);assert.equal(shapes.truncated,false);assert.equal(shapes.records.length,1);assert.equal(record.stage,'summaries');assert.equal(record.reason,reason);assert.equal(record.bundlesType,type);assert.equal(record.bundlesSize,size);assert.equal(record.parentProducts,'array');assert.equal(record.parentTiers,'array');assert.equal(record.parentName,'string');
   // A parent-level catalog (products/tiers) cannot corroborate anything, so the
   // order stays unresolved at the summary and its detail is not requested.
   assert.equal(r.result.items.length,1);assert.equal(r.counts.scheduled,1);assert.equal(r.paths.length,2);assert.equal(r.result.coverage.complete,false);assert.equal(r.counts[reason==='missing'?'missingBundles':'invalidBundles'],1);assert(!/PRIVATE|42/.test(JSON.stringify(shapes)));
   assert.deepEqual(partialRefs(engine,r),[]);assert.equal(r.compatibility.components,undefined);
   if(bundles?.games)assert.equal(record.bundleGames,'array');if(bundles?.PRIVATE_KEY)assert.equal(record.childGames,'array');
   if(engine===gl)assert(!r.result.coverage.compatibility,'diagnostics cannot enter GL stored coverage');
  }
 });
 test(name+': shape collection is capped and detail failures retain their own stage',async()=>{
  const bad=Array.from({length:10},(_,i)=>{const o=order(i+1);o.items[0].bundles=[];o.items[0].products=[];return o;});
  const r=await run(engine,{list:[order(0),...bad]});assert.equal(r.compatibility.bundleShapes.records.length,8);assert.equal(r.compatibility.bundleShapes.truncated,true);assert.equal(r.counts.invalidBundles,10);assert.equal(r.result.items.length,1);
  const detail=order(1);detail.items[0].bundles={games:[{name:'PRIVATE_TITLE'}]};const d=await run(engine,{list:[order(0),order(1)],details:[order(0),detail]});assert.equal(d.compatibility.bundleShapes.records[0].stage,'details');assert.equal(d.compatibility.bundleShapes.records[0].bundleGames,'array');assert.equal(d.counts.detailStructure,1);assert.equal(d.result.items.length,1);
 });
 test(name+': identity-bearing sparse summaries recover only from validated details, including known Quick orders',async()=>{
  const detail=order(1),sparse={_id:detail._id,status:'COMPLETE',items:[{name:'Bundle',bundles:[]}]};
  for(const options of [{},{known:[hash(order(0)._id),hash(detail._id)],fullScan:false}]){
   const r=await run(engine,{list:[order(0),sparse],details:[order(0),detail],...options}),d=r.compatibility.summaryRecovery;
   assert.equal(r.result.items.length,options.fullScan===false?1:2);assert.equal(d.eligible,1);assert.equal(d.scheduled,1);assert.equal(d.recovered,1);assert.equal(d.unresolved,0);assert.equal(d.detailItemTypes.array,1);assert.equal(r.counts.invalidBundles,0);assert(r.paths.some(p=>p.endsWith(detail._id)));assert.equal(r.result.coverage.complete,true);
  }
  const covered=await run(engine,{list:[sparse],details:[detail],headers:{'x-total-count':'1'}});assert.equal(covered.result.coverage.complete,true);
 });
 test(name+': missing detail products, changed parents, wrong identities and ineligible statuses cannot recover sparse summaries',async()=>{
  const detail=order(1),sparse={_id:detail._id,status:'COMPLETE',items:[{name:'Bundle',bundles:[]}]};
  for(const bad of [{...detail,items:[]},{...detail,items:null},{...detail,items:{}},{...detail,status:'PENDING'},{...detail,status:'UNRECOGNIZED'}, {...detail,_id:'foreign-order'}, {...detail,items:[{name:'Different',_id:'other-bundle',bundles:detail.items[0].bundles}]},{...detail,items:[{...detail.items[0],bundles:[]}]},{...detail,items:[{...detail.items[0],bundles:[{games:[{name:'No ID'}]}]}]}]){
   const r=await run(engine,{list:[order(0),sparse],detailResponses:{[detail._id]:bad}});assert.equal(r.compatibility.summaryRecovery.recovered,0);assert.equal(r.compatibility.summaryRecovery.unresolved,1);assert.equal(r.result.coverage?.complete??false,false);if(bad._id!==detail._id)assert(!r.result.items);else assert.equal(r.result.items.length,1);
  }
  const withId={...sparse,items:[{...sparse.items[0],_id:'different-bundle'}]},r=await run(engine,{list:[order(0),withId],details:[order(0),detail]});assert.equal(r.result.items.length,1);assert.equal(r.counts.detailProductMismatch,1);
 });
 test(name+': sparse recovery retains summary conflicts, scope/session guards and ordinary product-mismatch validation',async()=>{
  const detail=order(1),sparse={_id:detail._id,status:'COMPLETE',items:[{name:'Bundle',bundles:[]}]};
  // An unknown status is order-level evidence and withholds the detail request,
  // as does a parent-level catalog. Another unrecognized summary shape still
  // locates its detail, admitted only when it corroborates that parent by name and ID.
  for(const [bad,paths,admitted] of [[{...sparse,status:'UNKNOWN'},2,false],[{...sparse,items:[{name:'Bundle',bundles:[],products:[]}]},2,false],[{...sparse,items:[{name:'Bundle'}]},3,true],[{...sparse,items:[{name:'Bundle',bundles:{}}]},3,true],[{...sparse,items:[{name:'Bundle',bundles:[],_id:'bad'}]},3,false]]){
   const r=await run(engine,{list:[order(0),bad],details:[order(0),detail]});assert(!r.compatibility.summaryRecovery);assert.equal(r.paths.length,paths);assert.equal(r.result.items.length,admitted?2:1);assert.deepEqual(partialRefs(engine,r),[]);
   assert.equal(r.result.coverage?.complete??false,admitted);
  }
  const mixedMismatched={...sparse,items:[...sparse.items,order(2).items[0]]};
  const mismatchRun=await run(engine,{list:[order(0),mixedMismatched],details:[order(0),detail]});
  assert.equal(mismatchRun.result.items.length,1);
  assert.equal(mismatchRun.counts.detailProductMismatch,1);
  assert.equal(mismatchRun.compatibility.summaryRecovery.unresolved,1);
  const conflict=await run(engine,{list:[order(0),sparse,{...sparse,status:'REFUNDED'}]});assert.equal(conflict.counts.summaryConflict,1);assert.equal(conflict.paths.length,2);
  for(const options of [{known:[hash('other-account')]},{sessionChange:true}]){const r=await run(engine,{list:[order(0),sparse],details:[order(0),detail],...options});assert(!r.result.items);if(options.known)assert.equal(r.paths.length,1);}
  const ordinary=await run(engine,{list:[order(0),detail],detailResponses:{[detail._id]:{...detail,items:order(2).items}}});assert.equal(ordinary.result.items.length,1);assert.equal(ordinary.counts.detailProductMismatch,1);
 });
 test(name+': reordered identical JSON summaries do not quarantine a legitimate purchase',async()=>{
  const a=order(0),r=await run(engine,{list:[a,reorder(a)]});assert.equal(r.result.items.length,1);assert.equal(r.counts.summaryConflict,0);assert.equal(r.counts.scheduled,1);assert.equal(r.result.coverage.complete,false);
 });
 test(name+': changed status, arbitrary gift metadata, multiplicity and array order remain conflicts',async()=>{
  for(const mutate of [o=>{o.status='REFUNDED';},o=>{o.gift={sent:true};},o=>{o.items[0].bundles[0].games.push({...o.items[0].bundles[0].games[0]});},o=>{o.items.reverse();}]){
   const a=order(0);a.items.push({...structuredClone(a.items[0]),name:'Other bundle'});const b=structuredClone(a);mutate(b);const r=await run(engine,{list:[a,b]});assert.equal(r.counts.summaryConflict,1);assert.equal(r.counts.scheduled,0);assert.equal(r.paths.length,1);assert(!r.result.items?.length);
  }
 });
 test(name+': A/B-like Full patterns distinguish unsupported statuses from malformed structures',async()=>{
  const a=order(0),bad=[{...order(1),status:'UNKNOWN_GIFT_STATUS'},{...order(2),status:null},{...order(3),items:null},{...order(4),items:[]},order(5),order(6),order(7),order(8)];
  delete bad[4].items[0].bundles;bad[5].items[0].bundles={};delete bad[6].items[0].bundles[0].games;bad[7].items[0].bundles[0].games=[{name:''}];
  // Orders with a named but malformed parent still have their details read; none is admitted.
  const r=await run(engine,{list:[a,...bad]});assert.equal(r.result.items.length,1);for(const key of ['unsupportedStatus','invalidStatus','missingItems','invalidItems','missingBundles','invalidBundles','missingGames','missingNames'])assert.equal(r.counts[key],1,key);assert.equal(r.counts.scheduled,5);assert.deepEqual(partialRefs(engine,r),[]);assert.equal(r.counts.knownSkipped,0);assert.equal(r.result.coverage.complete,false);
 });
 test(name+': C-like Quick checks validated summaries, skips four known purchases, retries four unresolved',async()=>{
  const good=Array.from({length:4},(_,i)=>order(i)),bad=Array.from({length:4},(_,i)=>({...order(i+4),status:'UNKNOWN_STATUS'})),known=good.map(o=>hash(o._id));
  const r=await run(engine,{list:[...good,...bad],known,fullScan:false});assert.equal(r.counts.knownSkipped,4);assert.equal(r.counts.unsupportedStatus,4);assert.equal(r.counts.scheduled,0);assert.equal(r.paths.length,1);assert.equal(r.result.coverage?.complete??false,false);
  const repaired=await run(engine,{list:[...good,...bad.map(o=>({...o,status:'COMPLETE'}))],known,fullScan:false});assert.equal(repaired.counts.scheduled,4);assert.equal(repaired.paths.length,5);assert.equal(repaired.result.items.length,4);
 });
 test(name+': separate copies retain purchase occurrences without creating duplicate catalog identities',async()=>{
  const a=order(0);a.items[0].bundles[0].games.push(structuredClone(a.items[0].bundles[0].games[0]));const b={...structuredClone(a),_id:'synthetic-order-second'};
  const r=await run(engine,{list:[a,b]});assert.equal(r.counts.multipleCopies,2);assert.equal(r.result.items.length,1);const origins=r.result.items[0].occurrences??r.result.items[0].purchaseOrigins;assert.equal(origins.length,4);assert.equal(new Set(origins.map(o=>o.orderRef)).size,2);assert.equal(new Set(origins.map(o=>o.occurrenceRef)).size,4);
 });
 test(name+': detail transport, structure, status and product mismatch remain separate',async()=>{
  for(const [key,options]of [['detailRequest',{detailStatus:404}],['detailStructure',{details:[{...order(0),items:[]}]}],['detailStatus',{details:[{...order(0),status:'PENDING'}]}],['detailProductMismatch',{details:[{...order(0),items:order(1).items}]}]]){
   const r=await run(engine,options);assert.equal(r.counts[key],1,key);assert.equal(r.counts.scheduled,1);assert(!r.result.items?.length);
  }
 });

  test(name+': populated products inside mixed sparse orders retain summary/detail mismatch protection',async()=>{
   const populated=order(1).items[0],summary={...order(1),items:[populated,{name:'Sparse',bundles:[]}]};
   const detail={...order(1),items:[structuredClone(populated),{_id:'sparse-bundle',name:'Sparse',bundles:[{games:[{_id:'other-product',name:'Other',type:'book'}]}]}]};
   detail.items[0].bundles[0].games[0].name='Conflicting product';
   const r=await run(engine,{list:[order(0),summary],details:[order(0),detail]});
   // The conflicting populated product is not admitted; the corroborated sparse sibling is.
   assert.deepEqual(r.result.items.map(p=>p.sourceItemId).sort(),['other-product','synthetic-product-0']);assert.equal(r.counts.detailProductMismatch,1);assert.equal(r.compatibility.summaryRecovery.unresolved,1);
   assert.deepEqual(partialRefs(engine,r),[hash(summary._id)]);assert.equal(r.compatibility.components.categories['productUnexpected'],1);assert.equal(r.compatibility.components.categories['productMissing'],1);
  });

  test(name+': three-order mixed catalog with direct games and sparse bundle recovers without invalidBundles',async()=>{
   const comicOrder={_id:'order-comic-47',status:'COMPLETE',date:'2026-10-01',items:[{_id:'bundle-comic',name:'Comic Collection',bundles:[{games:Array.from({length:47},(_,i)=>({_id:`comic-${i}`,name:`Comic Volume ${i+1}`,type:'book'}))}]}]};
   const directSummary={_id:'order-direct-10',status:'COMPLETE',date:'2026-11-01',items:Array.from({length:10},(_,i)=>({name:`Direct Game ${i}`,bundles:[]}))};
   const directDetail={_id:'order-direct-10',status:'COMPLETE',date:'2026-11-01',items:Array.from({length:10},(_,i)=>({_id:`direct-game-${i}`,name:`Direct Game ${i}`,type:'game',bundles:[]}))};
   const mixedSummary={_id:'order-mixed-3',status:'COMPLETE',date:'2026-11-05',items:[{_id:'bundle-pop',name:'Populated Bundle',bundles:[{games:[{_id:'pop-game-1',name:'Pop Game 1',type:'game'}]}]},{name:'Sparse Bundle',bundles:[]}]};
   const mixedDetail={_id:'order-mixed-3',status:'COMPLETE',date:'2026-11-05',items:[{_id:'bundle-pop',name:'Populated Bundle',bundles:[{games:[{_id:'pop-game-1',name:'Pop Game 1',type:'game'}]}]},{_id:'bundle-sparse',name:'Sparse Bundle',bundles:[{games:[{_id:'sparse-game-1',name:'Sparse Game 1',type:'game'}]}]}]};
   const list=[mixedSummary,directSummary,comicOrder];
   const details=[mixedDetail,directDetail,comicOrder];
   const r=await run(engine,{list,details});
   assert.equal(r.counts.invalidBundles,0);
   if(engine===gl)assert.equal(r.result.diagnostic.ordersUnresolved,0);else assert.equal(r.result.unresolvedOrderFingerprints.length,0);
   assert.equal(r.result.items.length,59);
   assert.equal(r.compatibility.summaryRecovery.eligible,2);
   assert.equal(r.compatibility.summaryRecovery.recovered,2);
   assert.equal(r.compatibility.summaryRecovery.unresolved,0);
   const quick=await run(engine,{list,details,known:[hash(comicOrder._id),hash(directSummary._id),hash(mixedSummary._id)],fullScan:false});
   assert.equal(quick.counts.knownSkipped,1);
   assert.equal(quick.counts.scheduled,2);
   assert.equal(quick.compatibility.summaryRecovery.recovered,2);
  });

  test(name+': empty bundle container in authenticated detail leaves order unresolved with detailStructure: 1 (reproduces report 10)',async()=>{
   const comicOrder={_id:'order-comic-47',status:'COMPLETE',date:'2026-10-01',items:[{_id:'bundle-comic',name:'Comic Collection',bundles:[{games:Array.from({length:47},(_,i)=>({_id:`comic-${i}`,name:`Comic Volume ${i+1}`,type:'book'}))}]}]};
   const directSummary={_id:'order-direct-10',status:'COMPLETE',date:'2026-11-01',items:Array.from({length:10},(_,i)=>({name:`Direct Game ${i}`,bundles:[]}))};
   const directDetail={_id:'order-direct-10',status:'COMPLETE',date:'2026-11-01',items:Array.from({length:10},(_,i)=>({_id:`direct-game-${i}`,name:`Direct Game ${i}`,type:'game',bundles:[]}))};
   const mixedSummary={_id:'order-mixed-3',status:'COMPLETE',date:'2026-11-05',items:[{_id:'bundle-pop',name:'Populated Bundle',bundles:[{games:[{_id:'pop-game-1',name:'Pop Game 1',type:'game'}]}]},{name:'Sparse Item',bundles:[]}]};
   const mixedDetail={_id:'order-mixed-3',status:'COMPLETE',date:'2026-11-05',items:[{_id:'bundle-pop',name:'Populated Bundle',bundles:[{games:[{_id:'pop-game-1',name:'Pop Game 1',type:'game'}]}]},{_id:'empty-bundle-id',name:'Sparse Item',type:'bundle',bundles:[]}]};
   const list=[mixedSummary,directSummary,comicOrder];
   const details=[mixedDetail,directDetail,comicOrder];
   const r=await run(engine,{list,details});
   assert.equal(r.counts.detailStructure,1);
   assert.equal(r.counts.invalidBundles,0);
   // The empty container stays unresolved; its populated sibling is admitted.
   assert.equal(r.result.items.length,58);assert(r.result.items.some(p=>p.sourceItemId==='pop-game-1'));assert.deepEqual(partialRefs(engine,r),[hash(mixedSummary._id)]);
   assert.equal(r.compatibility.summaryRecovery.eligible,2);
   assert.equal(r.compatibility.summaryRecovery.recovered,1);
   assert.equal(r.compatibility.summaryRecovery.unresolved,1);
   if(engine===gl){
     assert.equal(r.result.diagnostic.ordersUnresolved,1);
     assert.equal(r.result.diagnostic.ordersValidated,2);
   }else{
     assert.equal(r.result.unresolvedOrderFingerprints.length,1);
     assert.equal(r.result.verifiedOrderFingerprints.length,2);
   }
   const shapes=r.compatibility.bundleShapes;
   const detailFailure=shapes.records.find(s=>s.stage==='details');
   assert(detailFailure);
   assert.equal(detailFailure.reason,'invalidBundles');
   assert.equal(detailFailure.bundlesSize,'empty');
   assert.equal(detailFailure.parentId,'string');
   assert.equal(detailFailure.parentName,'string');
  });

  test(name+': multi-bundle order with 108 comic titles, 14 direct pick-and-mix books and 1 promotional mystery gift admits 122 items cleanly',async()=>{
   const comicBundle1={_id:'bndl-house-of-horrors',name:'Image Comics House of Horrors Collection',type:'bundle',display_type:'comic-bundle',bundles:[
     {games:Array.from({length:4},(_,i)=>({_id:`hoh-t1-${i}`,name:`HoH Vol ${i+1}`,type:'book'}))},
     {games:Array.from({length:21},(_,i)=>({_id:`hoh-t2-${i}`,name:`HoH Vol ${i+5}`,type:'book'}))},
     {games:Array.from({length:38},(_,i)=>({_id:`hoh-t3-${i}`,name:`HoH Vol ${i+26}`,type:'book'}))}
   ]};
   const comicBundle2={_id:'bndl-monster-mash',name:'Monster Mash Horror Comic Collection',type:'bundle',display_type:'comic-bundle',bundles:[
     {games:Array.from({length:4},(_,i)=>({_id:`mm-t1-${i}`,name:`MM Vol ${i+1}`,type:'book'}))},
     {games:Array.from({length:16},(_,i)=>({_id:`mm-t2-${i}`,name:`MM Vol ${i+5}`,type:'book'}))},
     {games:Array.from({length:25},(_,i)=>({_id:`mm-t3-${i}`,name:`MM Vol ${i+21}`,type:'book'}))}
   ]};
   const directBooks=Array.from({length:14},(_,i)=>({_id:`direct-book-${i}`,name:`Pick Book ${i+1}`,type:'book',display_type:'book',bundles:[],pickAndMix:'Nightmare Tales Pick and Mix'}));
   const promoGift={_id:'promo-gift-id',name:'BIRTHDAY BASH SALE - GIFT',type:'game',display_type:'game',isFreeProduct:true,mystery:true,reveal_template:'present',status:'fulfilled',bundles:[],drm:{steam:true}};
   const multiDetail={_id:'order-multi-123',status:'COMPLETE',date:'2026-11-10',items:[
     directBooks[0], directBooks[1], directBooks[2],
     comicBundle1,
     ...directBooks.slice(3, 7),
     comicBundle2,
     ...directBooks.slice(7),
     promoGift
   ]};
   // Realistic summary represents the checkout as 2 bundles, 1 pick-and-mix container, and 1 promo gift
   const multiSummary={_id:'order-multi-123',status:'COMPLETE',date:'2026-11-10',items:[
     comicBundle1,
     comicBundle2,
     {name:'Nightmare Tales Pick and Mix',bundles:[]},
     {name:'BIRTHDAY BASH SALE - GIFT',bundles:[]}
   ]};
   const r=await run(engine,{list:[multiSummary],details:[multiDetail]});
   assert.equal(r.result.ordersScanned,1);
   assert.equal(r.counts.detailStructure,0);
   assert.equal(r.counts.invalidBundles,0);
   assert.equal(r.counts.detailProductMismatch,0);
   assert.equal(r.result.items.length,122);
   assert(!r.result.items.some(p=>p.title.includes('BIRTHDAY BASH')||p.title==='Troublemaker'));
   assert.equal(new Set(r.result.items.map(p=>p.sourceItemId)).size,122);
   // Sparse checkout summaries must be rechecked in Quick; saved identity alone
   // cannot stand in for the selected products on the authenticated detail.
   const quick=await run(engine,{list:[multiSummary],details:[multiDetail],known:[hash(multiDetail._id)],fullScan:false});
   assert.equal(quick.result.ordersScanned,1);assert.equal(quick.paths.length,2);
   assert.deepEqual(quick.result.items.map(p=>p.sourceItemId),r.result.items.map(p=>p.sourceItemId));
   assert.equal(quick.counts.invalidBundles,0);assert.equal(quick.compatibility.summaryRecovery.recovered,1);
   if(engine===gl){
     assert.equal(r.result.diagnostic.ordersUnresolved,0);
     assert.equal(r.result.diagnostic.ordersValidated,1);
   }else{
     assert.equal(r.result.unresolvedOrderFingerprints.length,0);
     assert.equal(r.result.verifiedOrderFingerprints.length,1);
   }
   if(r.result.rejectedPurchaseItems){
     assert.equal(r.result.rejectedPurchaseItems.length,1);
     assert.equal(r.result.rejectedPurchaseItems[0].title,'BIRTHDAY BASH SALE - GIFT');
     assert.equal(r.result.rejectedPurchaseItems[0].reason,'Unclassified promotional or non-product content');
     assert.equal(r.result.rejectedPurchaseItems[0].delivery,'external-key');
   }
  });

  test(name+': synthetic multi-bundle checkout recovers every summary representation without private input',async()=>{
   const {detail,summaries}=multiBundlePurchase();
   assert.equal(summaries.length,3);
   for(const summary of summaries){
     const r=await run(engine,{list:[summary],details:[detail]});
     assert.equal(r.result.ordersScanned,1);
     assert.equal(r.counts.detailStructure,0);
     assert.equal(r.counts.invalidBundles,0);
     assert.equal(r.counts.detailProductMismatch,0);
     assert.equal(r.result.items.length,4);
     assert.equal(new Set(r.result.items.map(p=>p.sourceItemId)).size,4);
     assert(!r.result.items.some(p=>p.title==='Synthetic mystery gift'));
     if(engine===gl)assert.equal(r.result.diagnostic.ordersUnresolved,0);
     else assert.equal(r.result.unresolvedOrderFingerprints.length,0);
     assert.equal(r.result.rejectedPurchaseItems.length,1);
     assert.equal(r.result.rejectedPurchaseItems[0].title,'Synthetic mystery gift');
   }
  });
}
test('optional aggregate diagnostic contract remains backward compatible and rejects unsafe values',async()=>{
 const {result}=await run(canonical);assert(assertFanaticalAcquisitionContract(result).compatibility);const legacy=structuredClone(result);delete legacy.coverage.compatibility;assert.equal(assertFanaticalAcquisitionContract(legacy).compatibility,undefined);
 const clean=result.coverage.compatibility;
 const context=vm.createContext({});vm.runInContext(readFileSync(new URL('../src/providers/fanatical.js',import.meta.url),'utf8'),context);
 const ui=context.GalacticFanatical,report=ui.failureReport('unknown');
 assert.deepEqual(structuredClone(ui.scanReport({...report,compatibility:clean})).compatibility,clean);
 for(const alter of [v=>v.counts.unsupportedStatus=-1,v=>v.counts.scheduled=100001,v=>v.counts.missingItems='PRIVATE_TITLE',v=>v.counts.rawStatus='PRIVATE_STATUS',v=>v.raw='PRIVATE_ORDER',v=>v.version=2]){
  const unsafe=structuredClone(clean);alter(unsafe);assert.equal(fanaticalCompatibilityReport(unsafe),null);assert(!ui.scanReport({...report,compatibility:unsafe}).compatibility);
  const receipt=structuredClone(result);receipt.coverage.compatibility=unsafe;assert.throws(()=>assertFanaticalAcquisitionContract(receipt),/Invalid or contradictory/);
 }
});

test('both export boundaries accept bounded bundle shapes and reject injected keys, types and oversized lists',async()=>{
 const bad=order(1);bad.items[0].bundles=[];const {compatibility:clean,result}=await run(canonical,{list:[order(0),bad]});
 const context=vm.createContext({});vm.runInContext(readFileSync(new URL('../src/providers/fanatical.js',import.meta.url),'utf8'),context);const ui=context.GalacticFanatical,report=ui.failureReport('unknown');
 assert.deepEqual(fanaticalCompatibilityReport(clean),clean);assert.deepEqual(structuredClone(ui.scanReport({...report,compatibility:clean})).compatibility,clean);
 for(const mutate of [v=>v.bundleShapes.records[0].raw='PRIVATE',v=>v.bundleShapes.records[0].parentName='PRIVATE_TITLE',v=>v.bundleShapes.records[0].stage='PRIVATE_URL',v=>v.bundleShapes.records=Array(9).fill(v.bundleShapes.records[0]),v=>v.bundleShapes.truncated='PRIVATE',v=>v.bundleShapes.raw='PRIVATE_TOKEN',v=>v.bundleShapes.version=2]){
  const unsafe=structuredClone(clean);mutate(unsafe);assert.equal(fanaticalCompatibilityReport(unsafe),null);assert(!ui.scanReport({...report,compatibility:unsafe}).compatibility);const receipt=structuredClone(result);receipt.coverage.compatibility=unsafe;assert.throws(()=>assertFanaticalAcquisitionContract(receipt),/Invalid or contradictory/);
 }
 const old=structuredClone(clean);delete old.bundleShapes;assert(fanaticalCompatibilityReport(old),'old counter-only reports remain valid');
});

test('product mismatch diagnostics are allowlisted, bounded and independent from persisted purchase authority',async()=>{
 const bad=order(1);
 const {compatibility:clean,result}=await run(canonical,{list:[order(0)],detailResponses:{[order(0)._id]:{...order(0),items:bad.items}}});
 assert.equal(clean.counts.detailProductMismatch,1);
 assert(clean.productMismatches);
 assert.equal(clean.productMismatches.records.length,1);
 assert.equal(clean.productMismatches.records[0].category,'product-missing');
 const context=vm.createContext({});vm.runInContext(readFileSync(new URL('../src/providers/fanatical.js',import.meta.url),'utf8'),context);const ui=context.GalacticFanatical,report=ui.failureReport('unknown');
 assert.deepEqual(fanaticalCompatibilityReport(clean),clean);
 assert.deepEqual(structuredClone(ui.scanReport({...report,compatibility:clean})).compatibility,clean);
 for(const mutate of [v=>v.productMismatches.records[0].raw='PRIVATE',v=>v.productMismatches.records[0].category='PRIVATE_CAT',v=>v.productMismatches.records[0].expectedCount=-1,v=>v.productMismatches.records=Array(9).fill(v.productMismatches.records[0]),v=>v.productMismatches.truncated='PRIVATE',v=>v.productMismatches.version=2]){
  const unsafe=structuredClone(clean);mutate(unsafe);assert.equal(fanaticalCompatibilityReport(unsafe),null);assert(!ui.scanReport({...report,compatibility:unsafe}).compatibility);
 }
 const old=structuredClone(clean);delete old.productMismatches;assert(fanaticalCompatibilityReport(old));
});

test('recovery diagnostics are allowlisted, bounded and independent from persisted purchase authority',async()=>{
 const detail=order(1),sparse={_id:detail._id,status:'COMPLETE',items:[{name:'Bundle',bundles:[]}]},r=await run(canonical,{list:[sparse],details:[detail]}),clean=r.compatibility;
 const context=vm.createContext({});vm.runInContext(readFileSync(new URL('../src/providers/fanatical.js',import.meta.url),'utf8'),context);const ui=context.GalacticFanatical,report=ui.failureReport('unknown');assert.deepEqual(fanaticalCompatibilityReport(clean),clean);assert.deepEqual(structuredClone(ui.scanReport({...report,compatibility:clean})).compatibility,clean);
 for(const mutate of [v=>v.summaryRecovery.raw='PRIVATE',v=>v.summaryRecovery.eligible=-1,v=>v.summaryRecovery.scheduled=100001,v=>v.summaryRecovery.recovered=2,v=>v.summaryRecovery.detailItemTypes.raw='PRIVATE',v=>v.summaryRecovery.detailItemTypes.array=2,v=>v.summaryRecovery.emptyDetailItems=2]){const unsafe=structuredClone(clean);mutate(unsafe);assert.equal(fanaticalCompatibilityReport(unsafe),null);assert(!ui.scanReport({...report,compatibility:unsafe}).compatibility);}
 const old=structuredClone(clean);delete old.summaryRecovery;assert(fanaticalCompatibilityReport(old));
 for(const items of [[],null,{},undefined]){const d=await run(canonical,{list:[sparse],detailResponses:{[detail._id]:{...detail,items}}});assert.equal(d.compatibility.summaryRecovery.recovered,0);assert.equal(d.compatibility.summaryRecovery.emptyDetailItems,Array.isArray(items)?1:0);assert.equal(Object.values(d.compatibility.summaryRecovery.detailItemTypes).reduce((a,b)=>a+b),1);assert.equal(d.result.items.length,0);}
 const failed=await run(canonical,{list:[sparse],detailStatus:404});assert.equal(failed.compatibility.summaryRecovery.unresolved,1);assert.equal(failed.compatibility.summaryRecovery.recovered,0);assert.equal(failed.counts.detailRequest,1);assert.equal(failed.result.items.length,0);
});

for(const [name,engine] of [['canonical',canonical],['FAN mirror',fan]])test(name+': legacy purchased-detail projection recognizes direct games only for matching completed order identities',async()=>{
 const direct={_id:'direct-order',status:'COMPLETE',date:'2026-11-01',items:[{_id:'direct-game',name:'Selected',type:'game',bundles:[]}]};
 const projected=await engine({operation:'project',orderSummaries:[direct],orderDetails:[direct]});assert.equal(projected.items.length,1);assert.equal(projected.items[0].sourceItemId,'direct-game');assert.equal(projected.items[0].purchaseOrigins[0].purchaseRef,hash(direct._id));
 for(const changed of [{...direct,status:'PENDING'},{...direct,_id:'foreign-order'}]){const rejected=await engine({operation:'project',orderSummaries:[direct],orderDetails:[changed]});assert.equal(rejected.items.length,0);}
});


for(const [name,engine] of [['canonical',canonical],['FAN mirror',fan],['GL callable',gl]]){
 test(name+': promotional leaves stripped of gift flags in sparse summaries recover without inflating owned items',async()=>{
  const ownedBundle=structuredClone(order(0).items[0]);
  for(const promoFlags of [{isFreeProduct:true,mystery:true},{isFreeProduct:true,reveal_template:'present'}]){
   const sparse={_id:'synthetic-order-promo',status:'COMPLETE',date:'2026-10-29',items:[structuredClone(ownedBundle),{name:'Seasonal Box',bundles:[]}]};
   const detail={_id:'synthetic-order-promo',status:'COMPLETE',date:'2026-10-29',items:[structuredClone(ownedBundle),{_id:'promo-leaf',name:'Seasonal Box',type:'game',bundles:[],...promoFlags}]};
   const r=await run(engine,{list:[sparse],details:[detail]});
   assert.equal(r.counts.detailProductMismatch,0);
   assert.equal(r.compatibility.summaryRecovery.recovered,1);
   assert.equal(r.compatibility.summaryRecovery.unresolved,0);
   assert.equal(r.result.items.length,1);
   assert.equal(r.result.items[0].sourceItemId,ownedBundle.bundles[0].games[0]._id);
   if(engine!==gl)assert.equal(r.result.rejectedPurchaseItems.length,1);
  }
 });

 test(name+': genuine parent-missing failures keep orders unresolved and emit bounded zero-PII parentContext',async()=>{
  const cases=[
   {
    label:'renamed-parent',
    summaryItems:[{name:'PRIVATE_SUMMARY_TITLE',bundles:[]}],
    detailItems:[{_id:'detail-game',name:'PRIVATE_DETAIL_TITLE',type:'game',bundles:[]}],
    expectedContext:{summaryParents:1,detailParents:1,promotionalDetailParents:0,unexpectedDetailParents:1,detailDirectParents:1,detailBundleParents:0,nonStringPickAndMix:0,summaryPromotionalParents:0,normalizedNameMatched:false,missingParentHasId:false,promotionalIdMatched:false,promotionalParentHasId:false}
   },
   {
    label:'non-string-pickAndMix-with-matching-object-name',
    summaryItems:[{name:'PRIVATE_PICK_MIX_POOL',bundles:[]}],
    detailItems:[{_id:'detail-game',name:'PRIVATE_LEAF_TITLE',type:'game',bundles:[],pickAndMix:{name:'private pick mix pool'}}],
    expectedContext:{summaryParents:1,detailParents:1,promotionalDetailParents:0,unexpectedDetailParents:1,detailDirectParents:1,detailBundleParents:0,nonStringPickAndMix:1,summaryPromotionalParents:0,normalizedNameMatched:true,missingParentHasId:false,promotionalIdMatched:false,promotionalParentHasId:false}
   },
   {
    label:'omitted-detail-parent',
    summaryItems:[{name:'Bundle',bundles:[]},{name:'PRIVATE_OMITTED_PARENT',bundles:[]}],
    detailItems:[{_id:'bundle-id',name:'Bundle',bundles:[{games:[{_id:'synthetic-leaf',name:'Leaf Title',type:'game'}]}]}],
    expectedContext:{summaryParents:2,detailParents:1,promotionalDetailParents:0,unexpectedDetailParents:0,detailDirectParents:0,detailBundleParents:1,nonStringPickAndMix:0,summaryPromotionalParents:0,normalizedNameMatched:false,missingParentHasId:false,promotionalIdMatched:false,promotionalParentHasId:false}
   }
  ];
  for(const tc of cases){
   const sparse={_id:'synthetic-order-miss',status:'COMPLETE',items:tc.summaryItems};
   const detail={_id:'synthetic-order-miss',status:'COMPLETE',items:tc.detailItems};
   const r=await run(engine,{list:[order(0),sparse],details:[order(0),detail]});
   assert.equal(r.counts.detailProductMismatch,1,tc.label);
   // Only a detail parent corroborated by its summary sibling is admitted; the order stays unresolved.
   assert.equal(r.result.items.length,tc.label==='omitted-detail-parent'?2:1,tc.label);assert.deepEqual(partialRefs(engine,r),tc.label==='omitted-detail-parent'?[hash(sparse._id)]:[],tc.label);
   assert(!/PRIVATE_/.test(JSON.stringify(r.compatibility)),tc.label);
   const rec=r.compatibility.productMismatches?.records?.[0];
   assert.equal(rec?.category,'parent-missing',tc.label);
   assert.deepEqual(rec?.parentContext,tc.expectedContext,tc.label);
  }
 });
}

test('parentContext validation accepts allowlisted context and rejects invalid or unallowlisted parentContext',async()=>{
 const sparse={_id:'synthetic-order-ctx',status:'COMPLETE',items:[{name:'Expected Parent',bundles:[]}]};
 const detail={_id:'synthetic-order-ctx',status:'COMPLETE',items:[{_id:'actual-leaf',name:'Other Parent',type:'game',bundles:[]}]};
 const {compatibility:clean}=await run(canonical,{list:[order(0),sparse],details:[order(0),detail]});
 const context=vm.createContext({});vm.runInContext(readFileSync(new URL('../src/providers/fanatical.js',import.meta.url),'utf8'),context);
 const ui=context.GalacticFanatical,report=ui.failureReport('unknown');
 assert(clean.productMismatches.records[0].parentContext);
 assert.deepEqual(fanaticalCompatibilityReport(clean),clean);
 assert.deepEqual(structuredClone(ui.scanReport({...report,compatibility:clean})).compatibility,clean);
 for(const mutate of [
  v=>v.productMismatches.records[0].parentContext.extra='PRIVATE',
  v=>v.productMismatches.records[0].parentContext.summaryParents=-1,
  v=>v.productMismatches.records[0].parentContext.detailParents=100001,
  v=>v.productMismatches.records[0].parentContext.normalizedNameMatched='true',
  v=>{delete v.productMismatches.records[0].parentContext.normalizedNameMatched;},
  v=>{v.productMismatches.records[0].parentContext=null;}
 ]){
  const unsafe=structuredClone(clean);mutate(unsafe);
  assert.equal(fanaticalCompatibilityReport(unsafe),null);
  assert(!ui.scanReport({...report,compatibility:unsafe}).compatibility);
 }
});


for(const [name,engine] of [['canonical',canonical],['FAN mirror',fan],['GL callable',gl]]){
 test(name+': promotional and purchased-product reconciliation distinguishes comics, games, copies, duplicate names and ID conflicts without admitting promo items',async()=>{
  const comicBundle={_id:'comic-bundle',name:'Comic Pack',bundles:[{games:[{_id:'comic-1',name:'Issue 1',type:'comic'},{_id:'comic-2',name:'Issue 2',type:'comic'}]}]};
  const gameBundle={_id:'game-bundle',name:'Game Pack',bundles:[{games:[{_id:'game-1',name:'Quest 1',type:'game'},{_id:'game-2',name:'Quest 1',type:'game'}]}]};
  const gameCopy2={_id:'game-bundle-2',name:'Game Pack',bundles:[{games:[{_id:'game-1',name:'Quest 1',type:'game'}]}]};
  const mixedPick={_id:'pick-book-1',name:'Pick Comic',type:'book',bundles:[],pickAndMix:'Mix Pool'};
  const gamePick={_id:'pick-game-1',name:'Pick Game',type:'game',bundles:[],pickAndMix:'Mix Pool'};
  const sharedNameOwned={_id:'owned-bonus-id',name:'Bonus',type:'game',bundles:[]};
  const promoOne={_id:'promo-1',name:'Mystery Surprise Alpha',type:'game',isFreeProduct:true,mystery:true,bundles:[]};
  const promoTwo={_id:'promo-2',name:'Present Box Beta',type:'game',isFreeProduct:true,reveal_template:'present',bundles:[]};
  const sharedNamePromo={_id:'promo-bonus-id',name:'Bonus',type:'game',isFreeProduct:true,mystery:true,bundles:[]};
  const fullOrder={_id:'synthetic-order-reconcile',status:'COMPLETE',date:'2026-10-30',items:[comicBundle,gameBundle,gameCopy2,mixedPick,gamePick,sharedNameOwned,promoOne,promoTwo,sharedNamePromo]};
  const sparseSummary={_id:fullOrder._id,status:'COMPLETE',date:'2026-10-30',items:[
   {name:comicBundle.name,bundles:[]},
   {name:gameBundle.name,bundles:[]},
   {name:gameCopy2.name,bundles:[]},
   {name:'Mix Pool',bundles:[]},
   {name:'Bonus',bundles:[]},
   {name:promoOne.name,bundles:[]},
   {name:promoTwo.name,bundles:[]},
   {name:'Bonus',bundles:[]}
  ]};
  const ok=await run(engine,{list:[sparseSummary],details:[fullOrder]});
  assert.equal(ok.counts.detailProductMismatch,0);
  assert.equal(ok.compatibility.summaryRecovery.recovered,1);
  assert.equal(ok.compatibility.summaryRecovery.unresolved,0);
  assert.deepEqual(ok.result.items.map(i=>i.sourceItemId).sort(),['comic-1','comic-2','game-1','game-2','owned-bonus-id','pick-book-1','pick-game-1']);
  assert.equal(ok.result.items.find(i=>i.sourceItemId==='game-1').occurrences.length,2);
  if(engine!==gl)assert.equal(ok.result.rejectedPurchaseItems.length,3);

  // Conflicting _id on a promotional item must fail id-missing instead of reconciling silently
  const summaryWithPromoId={_id:'synthetic-order-id-conflict',status:'COMPLETE',items:[{_id:'summary-promo-id',name:'Seasonal Box',bundles:[]}]};
  const detailWithOtherId={_id:'synthetic-order-id-conflict',status:'COMPLETE',items:[{_id:'detail-promo-id',name:'Seasonal Box',type:'game',isFreeProduct:true,mystery:true,bundles:[]}]};
  const idConflict=await run(engine,{list:[order(0),summaryWithPromoId],details:[order(0),detailWithOtherId]});
  assert.equal(idConflict.counts.detailProductMismatch,1);
  assert.equal(idConflict.compatibility.productMismatches.records[0].category,'id-missing');
  assert.equal(idConflict.result.items.length,1);

  // Promotional item cannot substitute for an unrelated missing purchased product
  const summaryWithMissing={_id:'synthetic-order-promo-sub',status:'COMPLETE',items:[{name:'Purchased Game',bundles:[]}]};
  const detailOnlyOtherPromo={_id:'synthetic-order-promo-sub',status:'COMPLETE',items:[{_id:'promo-only',name:'Seasonal Box',type:'game',isFreeProduct:true,mystery:true,bundles:[]}]};
  const promoSub=await run(engine,{list:[order(0),summaryWithMissing],details:[order(0),detailOnlyOtherPromo]});
  assert.equal(promoSub.counts.detailProductMismatch,1);
  assert.equal(promoSub.compatibility.productMismatches.records[0].category,'parent-missing');
  assert.deepEqual(promoSub.compatibility.productMismatches.records[0].parentContext,{
   summaryParents:1,detailParents:0,promotionalDetailParents:1,unexpectedDetailParents:0,detailDirectParents:0,detailBundleParents:0,nonStringPickAndMix:0,summaryPromotionalParents:0,normalizedNameMatched:false,missingParentHasId:false,promotionalIdMatched:false,promotionalParentHasId:true
  });
  assert.equal(promoSub.result.items.length,1);
 });
}

// Reported structure: 8 orders, 4 known and skipped by Quick, 4 sparse summaries
// rechecked. One summary lists three parents; its detail returns two purchased
// parents and one promotional gift renamed after reveal but keeping its parent ID.
const renamedGiftScan=({giftSummary={_id:'synthetic-gift-parent',name:'Synthetic seasonal present',bundles:[]},gift={_id:'synthetic-gift-parent',name:'Synthetic revealed game',type:'game',display_type:'game',isFreeProduct:true,mystery:true,reveal_template:'present',status:'fulfilled',bundles:[],drm:{steam:true}},extraSummary=[],extraDetail=[]}={})=>{
 const populated=i=>({_id:'synthetic-known-'+i,status:'COMPLETE',date:'2026-11-0'+(i+1),items:[{_id:'synthetic-known-bundle-'+i,name:'Known bundle '+i,bundles:[{games:Array.from({length:5},(_,n)=>({_id:`synthetic-known-${i}-${n}`,name:`Known ${i} ${n}`,type:'book'}))}]}]});
 const bundle=(order,parent,count)=>({_id:`${order}-${parent}`,name:`Recovered ${order} ${parent}`,bundles:[{games:Array.from({length:count},(_,n)=>({_id:`${order}-${parent}-${n}`,name:`Recovered ${order} ${parent} ${n}`,type:'game'}))}]});
 const sparse=(id,parents,detailItems)=>({summary:{_id:id,status:'COMPLETE',date:'2026-11-10',items:parents.map(p=>({_id:p._id,name:p.name,bundles:[]}))},detail:{_id:id,status:'COMPLETE',date:'2026-11-10',items:detailItems}});
 const ok=['synthetic-sparse-a','synthetic-sparse-b','synthetic-sparse-c'].map(id=>{const parents=[bundle(id,'one',4),bundle(id,'two',4)];return sparse(id,parents,parents);});
 const giftOrder='synthetic-sparse-gift',paid=[bundle(giftOrder,'one',3),bundle(giftOrder,'two',3)];
 const failing={summary:{_id:giftOrder,status:'COMPLETE',date:'2026-11-12',items:[...paid.map(p=>({_id:p._id,name:p.name,bundles:[]})),giftSummary,...extraSummary]},detail:{_id:giftOrder,status:'COMPLETE',date:'2026-11-12',items:[...paid,gift,...extraDetail]}};
 const known=[0,1,2,3].map(populated);
 return {list:[...known,...ok.map(o=>o.summary),failing.summary],details:[...known,...ok.map(o=>o.detail),failing.detail],known:known.map(o=>hash(o._id)),giftOrder,paidIds:paid.flatMap(p=>p.bundles[0].games.map(g=>g._id))};
};
const unresolved=(engine,r)=>engine===gl?r.result.diagnostic.ordersUnresolved:r.result.unresolvedOrderFingerprints.length;
for(const [name,engine] of [['canonical',canonical],['FAN mirror',fan],['GL callable',gl]]){
 test(name+': a renamed promotional parent with the same parent ID recovers the reported partial order without admitting the gift',async()=>{
  const scan=renamedGiftScan(),r=await run(engine,{list:scan.list,details:scan.details,known:scan.known,fullScan:false});
  assert.equal(r.counts.knownSkipped,4);assert.equal(r.counts.scheduled,4);
  assert.equal(r.compatibility.summaryRecovery.scheduled,4);assert.equal(r.compatibility.summaryRecovery.detailItemTypes.array,4);
  assert.equal(r.counts.detailProductMismatch,0,JSON.stringify(r.compatibility.productMismatches));
  assert.equal(r.compatibility.summaryRecovery.recovered,4);assert.equal(r.compatibility.summaryRecovery.unresolved,0);assert.equal(unresolved(engine,r),0);
  assert.equal(r.result.items.length,30);
  for(const id of scan.paidIds)assert(r.result.items.some(i=>i.sourceItemId===id),id);
  assert(!r.result.items.some(i=>i.sourceItemId==='synthetic-gift-parent'||/revealed|seasonal/i.test(i.title)));
  if(engine!==gl){assert.equal(r.result.rejectedPurchaseItems.length,1);assert.equal(r.result.rejectedPurchaseItems[0].title,'Synthetic revealed game');}
  const again=await run(engine,{list:scan.list,details:scan.details,known:scan.known,fullScan:false});
  assert.deepEqual(again.result.items.map(i=>[i.sourceItemId,i.occurrences.map(o=>o.occurrenceRef)]),r.result.items.map(i=>[i.sourceItemId,i.occurrences.map(o=>o.occurrenceRef)]));
 });

 test(name+': renamed promotional parents never stand in without matching parent identity or for purchased-product claims; paid siblings are still admitted',async()=>{
  const cases=[
   {label:'summary parent without ID',giftSummary:{name:'Synthetic seasonal present',bundles:[]},category:'parent-missing',context:{missingParentHasId:false,promotionalIdMatched:false}},
   {label:'different parent ID',giftSummary:{_id:'synthetic-other-parent',name:'Synthetic seasonal present',bundles:[]},category:'parent-missing',context:{missingParentHasId:true,promotionalIdMatched:false}},
   {label:'summary claims a direct purchased game',giftSummary:{_id:'synthetic-gift-parent',name:'Synthetic seasonal present',type:'game',bundles:[]},category:'parent-missing',context:{missingParentHasId:true,promotionalIdMatched:true}},
   {label:'one gift cannot satisfy two summary parents',extraSummary:[{_id:'synthetic-gift-parent',name:'Synthetic second present',bundles:[]}],category:'parent-missing',context:{missingParentHasId:true,promotionalIdMatched:true}},
   {label:'name already returned by a purchased parent with another ID',extraDetail:[{_id:'synthetic-other-bundle',name:'Synthetic seasonal present',bundles:[{games:[{_id:'synthetic-other-game',name:'Other game',type:'game'}]}]}],category:'id-missing'}
  ];
  for(const tc of cases){
   const scan=renamedGiftScan(tc),r=await run(engine,{list:scan.list,details:scan.details,known:scan.known,fullScan:false});
   assert.equal(r.counts.detailProductMismatch,1,tc.label);assert.equal(r.compatibility.summaryRecovery.recovered,3,tc.label);assert.equal(r.compatibility.summaryRecovery.unresolved,1,tc.label);assert.equal(unresolved(engine,r),1,tc.label);
   // The gift never stands in, so the order stays unresolved for retry, but its
   // two independently verified paid bundles are admitted (provisional occurrences).
   assert.equal(r.result.items.length,30,tc.label);for(const id of scan.paidIds)assert.equal(r.result.items.find(i=>i.sourceItemId===id)?.occurrences[0].basis,'order-bundle-count',tc.label+' '+id);
   assert(!r.result.items.some(i=>i.sourceItemId==='synthetic-gift-parent'||/revealed|seasonal|Other game/i.test(i.title)),tc.label);assert.deepEqual(partialRefs(engine,r),[hash(scan.giftOrder)],tc.label);
   assert.equal(r.compatibility.components.ordersPartiallyResolved,1,tc.label);assert.equal(r.compatibility.components.componentsAdmitted,6,tc.label);
   const record=r.compatibility.productMismatches.records[0];assert.equal(record.category,tc.category,tc.label);
   if(tc.context)for(const [key,value] of Object.entries(tc.context))assert.equal(record.parentContext[key],value,tc.label+' '+key);
   assert(!/synthetic-gift-parent|seasonal|revealed|synthetic-sparse/i.test(JSON.stringify(r.compatibility)),tc.label);
  }
 });
}

test('parentContext identity booleans are optional, boolean-only and preserved at both export boundaries',async()=>{
 const scan=renamedGiftScan({giftSummary:{_id:'synthetic-other-parent',name:'Synthetic seasonal present',bundles:[]}});
 const {compatibility:clean}=await run(canonical,{list:scan.list,details:scan.details,known:scan.known,fullScan:false});
 const context=vm.createContext({});vm.runInContext(readFileSync(new URL('../src/providers/fanatical.js',import.meta.url),'utf8'),context);
 const ui=context.GalacticFanatical,report=ui.failureReport('unknown');
 assert.equal(clean.productMismatches.records[0].parentContext.missingParentHasId,true);
 assert.deepEqual(fanaticalCompatibilityReport(clean),clean);assert.deepEqual(structuredClone(ui.scanReport({...report,compatibility:clean})).compatibility,clean);
 const legacy=structuredClone(clean);delete legacy.productMismatches.records[0].parentContext.missingParentHasId;delete legacy.productMismatches.records[0].parentContext.promotionalIdMatched;
 assert.deepEqual(fanaticalCompatibilityReport(legacy),legacy);assert.deepEqual(structuredClone(ui.scanReport({...report,compatibility:legacy})).compatibility,legacy);
 for(const mutate of [v=>{v.productMismatches.records[0].parentContext.missingParentHasId='true';},v=>{v.productMismatches.records[0].parentContext.promotionalIdMatched=1;},v=>{v.productMismatches.records[0].parentContext.parentId='PRIVATE';}]){
  const unsafe=structuredClone(clean);mutate(unsafe);assert.equal(fanaticalCompatibilityReport(unsafe),null);assert(!ui.scanReport({...report,compatibility:unsafe}).compatibility);
 }
});
