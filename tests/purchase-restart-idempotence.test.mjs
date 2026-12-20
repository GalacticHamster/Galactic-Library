import test from 'node:test';import assert from 'node:assert/strict';
import '../shared/purchase-snapshot.js';import '../shared/purchase-transfer.js';
import {createEmptyDatabase} from '../src/lib/models.js';
import {newProviderProfile} from '../src/lib/provider-profiles.js';
import {purchaseAccounts,applyPurchaseSnapshot} from '../src/background/purchase-handoff.js';
import {equalStoredJson} from '../src/lib/data-equality.js';
const S=globalThis.GalacticPurchaseSnapshot;

// Chrome storage.local returns every object with alphabetically ordered keys
// after a reload; this reproduces what a restarted worker reads back.
const sortedKeys=value=>Array.isArray(value)?value.map(sortedKeys):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,sortedKeys(value[key])])):value;
const row=(n,provider)=>({providerItemId:provider==='fanatical'?'product_'+n:'purchase_'+n+':product:native_'+n,title:'Synthetic restart title '+n,mediaType:n%2?'book':'game',
  metadata:provider==='fanatical'?{bundleId:'bundle_123',bundleTitle:'Synthetic bundle',authors:['Synthetic Author'],steamAppId:String(1000+n)}:{purchaseId:'purchase_'+n,sourceBundle:'Synthetic bundle',authors:['Synthetic Author']},
  purchasedAt:'2026-10-01T00:00:00.000Z',origins:provider==='fanatical'?[{orderRef:'a'.repeat(64),bundleId:'bundle_123',bundleTitle:'Synthetic bundle',purchasedAt:'2026-10-01T00:00:00.000Z',quantity:1,occurrenceRefs:[]}]:[]});
const snapshot=(records,provider)=>S.validate({protocolVersion:1,provider,snapshotId:'snapshot-restart',accountRef:'source-profile',accountLabel:'Personal',capturedAt:'2026-10-09T12:00:00Z',scope:'historical',completeness:'partial',limitations:[],records});
async function seeded(provider,count){
  const db=createEmptyDatabase(),p=newProviderProfile(provider,'Personal');db.providerProfiles[p.profileId]=p;db.providers[provider]={activeProfileId:p.profileId,profileLabel:p.nickname};
  const data=snapshot(Array.from({length:count},(_,n)=>row(n,provider)),provider);
  const first=await applyPurchaseSnapshot(db,data,(await purchaseAccounts(db,provider))[0]);assert.equal(first.added,count);
  return {db,data};
}

for(const provider of ['humble','fanatical']){
  test(provider+' import after a worker restart (reordered stored keys) reports every unchanged record as unchanged',async()=>{
    const {db,data}=await seeded(provider,40);
    const restarted=sortedKeys(JSON.parse(JSON.stringify(db))),before=JSON.stringify(restarted);
    const result=await applyPurchaseSnapshot(restarted,data,(await purchaseAccounts(restarted,provider))[0]);
    assert.deepEqual({added:result.added,updated:result.updated,unchanged:result.unchanged},{added:0,updated:0,unchanged:40});
    // No record, canonical group or provider state (lastSync) is rewritten, so nothing needs persisting.
    assert.equal(JSON.stringify(restarted),before);
    // A second restart without any source change is equally idempotent.
    const again=sortedKeys(JSON.parse(JSON.stringify(restarted)));
    assert.equal((await applyPurchaseSnapshot(again,data,(await purchaseAccounts(again,provider))[0])).unchanged,40);
  });
  test(provider+' import after a worker restart still detects a genuine metadata change',async()=>{
    const {db,data}=await seeded(provider,6);
    const restarted=sortedKeys(JSON.parse(JSON.stringify(db)));
    const changed=snapshot(data.records.map((record,n)=>n===3?{...record,metadata:{...record.metadata,publisher:'Synthetic Publisher'}}:record),provider);
    const result=await applyPurchaseSnapshot(restarted,changed,(await purchaseAccounts(restarted,provider))[0]);
    assert.deepEqual({updated:result.updated,unchanged:result.unchanged},{updated:1,unchanged:5});
    assert.equal(Object.values(restarted.providerItems).find(item=>item.title.endsWith(' 3')).metadata.publisher,'Synthetic Publisher');
  });
}

test('stored-JSON equality ignores key order and undefined properties but not values',()=>{
  assert.equal(equalStoredJson({a:1,b:{c:[1,{d:2,e:3}]}},{b:{c:[1,{e:3,d:2}]},a:1}),true);
  assert.equal(equalStoredJson({a:1,b:undefined},{a:1}),true);
  assert.equal(equalStoredJson({a:1},{a:1,b:undefined}),true);
  assert.equal(equalStoredJson([undefined],[null]),true);
  for(const [left,right] of [[{a:1},{a:2}],[{a:[1,2]},{a:[2,1]}],[{a:1},{a:1,b:null}],[{a:{}},{a:[]}],[{a:'1'},{a:1}],[{a:1},{b:1}]])assert.equal(equalStoredJson(left,right),false,JSON.stringify([left,right]));
});

import {createStorageWriter} from '../src/background/storage-writer.js';
import {parsePurchaseEvidence} from '../src/lib/ownership-review.js';
test('re-importing the same purchase evidence after a worker restart adds no duplicate proposal',async()=>{
  const stored={},area=()=>({get:async defaults=>structuredClone({...defaults,...stored}),set:async updates=>{Object.assign(stored,structuredClone(updates));},remove:async keys=>{for(const key of [keys].flat())delete stored[key];}});
  // A persistent validation certificate lets the restarted worker use the stored value without rebuilding it.
  const certificates={},certificateArea={get:async key=>Object.hasOwn(certificates,key)?{[key]:structuredClone(certificates[key])}:{},set:async updates=>{Object.assign(certificates,structuredClone(updates));},remove:async keys=>{for(const key of [keys].flat())delete certificates[key];}};
  const options={cacheQuerySnapshots:true,certificateArea};
  let writer=createStorageWriter(area(),Promise.resolve(),options);
  await writer.mergeProviderItems('audible',[{providerItemId:'B000000001',title:'Synthetic audio book',mediaType:'audiobook',ownership:'subscription'}]);
  const evidence=()=>parsePurchaseEvidence('[{"title":"Synthetic audio book","asin":"B000000001","acquiredAt":"2026-09-01"}]',{provider:'audible'});
  assert.equal(Object.keys((await writer.importPurchaseEvidence(evidence())).ownershipProposals).length,1);
  assert.equal(Object.keys((await writer.importPurchaseEvidence(evidence())).ownershipProposals).length,1);
  for(const key of Object.keys(stored))stored[key]=sortedKeys(stored[key]);
  await writer.getQueryDatabase();await new Promise(resolve=>setTimeout(resolve,50));assert(Object.keys(certificates).length,"certificate issued");
  writer=createStorageWriter(area(),Promise.resolve(),options);await writer.getQueryDatabase();
  assert.equal(Object.keys((await writer.importPurchaseEvidence(evidence())).ownershipProposals).length,1);
});
