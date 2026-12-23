// Known defect PS-1 (docs/development/maintenance-backlog.md) in the installed extensions: force a manual
// Humble Library connection to overlap Galactic Library's automatic setup, confirm that no saved data is
// lost, and recover through the Repair connection control. This check passes while the defect exists; when
// no attempt reproduces it any more, it fails so that the backlog entry and this check are reviewed.
import assert from 'node:assert/strict';
const pause=ms=>new Promise(done=>setTimeout(done,ms));
export async function pairingRaceChecks({navigate,evaluate,call,driver,firefox,checks,measurements}){
 const row=n=>({title:'Synthetic race book '+n,kind:'book',source:'humble',purchaseKey:'race-'+n,providerItemId:`race-${n}:product:x`,sourceBundle:'Synthetic race bundle',entitlement:'direct-download',purchasedAt:'2020-01-01T00:00:00.000Z'});
 const state=async role=>(await call(role,'syncState','humble')).state,synced=async(role,seconds=25)=>{let s;for(const end=Date.now()+seconds*1000;Date.now()<end;await pause(150)){s=await state(role);if(s?.confirmed&&s.remoteConfirmed&&s.status==='synced'&&!s.pending)return s;}throw Error(role+' did not finish sharing: '+JSON.stringify(await call(role,'syncState','humble')).slice(0,1500));};
 const library=()=>evaluate(`const S=await import('./src/lib/storage.js'),d=await S.getDatabase();return JSON.stringify({items:Object.values(d.providerItems).map(i=>[i.recordRef,i.provider,i.title]).sort(),profiles:Object.values(d.providerProfiles).map(p=>[p.profileId,p.nickname]).sort(),reading:d.readingStates,reviews:d.ownershipReviews,decisions:d.manualMatchDecisions});`);
 const purchases=()=>evaluate(`const s=await chrome.storage.local.get({libraryItems:[],purchaseSummaries:[]});return JSON.stringify([s.libraryItems.map(i=>i.title).sort(),s.purchaseSummaries]);`);
 await navigate('gl');await evaluate(`const S=await import('./src/lib/storage.js'),M=await import('./src/lib/models.js'),P=await import('./src/lib/provider-profiles.js'),d=M.createEmptyDatabase();
  const h=P.newProviderProfile('humble','Personal');d.providerProfiles[h.profileId]=h;h.state={connected:true};d.providers.humble={...h.state,profileLabel:h.nickname,activeProfileId:h.profileId};
  const s=P.newProviderProfile('steam','Steam');d.providerProfiles[s.profileId]=s;const item=M.normalizeProviderItem({provider:'steam',profileId:s.profileId,providerItemId:'620',title:'Synthetic Steam Game',mediaType:'game',ownership:'owned',metadata:{}},undefined,{profileKeySpace:s.keySpace});d.providerItems[item.id]=item;s.state={connected:true};d.providers.steam={...s.state,profileLabel:s.nickname,activeProfileId:s.profileId};
  d.canonicalItems=M.rebuildCanonicalItems(d.providerItems);await S.restoreDatabase(d);await S.saveReadingState?.(Object.values((await S.getDatabase()).providerItems)[0].recordRef,{status:'finished'}).catch(()=>{});return true;`);
 await navigate('hb');await evaluate(`await chrome.storage.local.set({humbleProfileLabel:'Personal',libraryItems:${JSON.stringify([row(1),row(2)])},purchaseSummaries:[]});return true;`);
 await navigate('gl');await call('gl','syncRetry','humble');await synced('gl');const shared=await library();assert.equal(JSON.parse(shared).items.length,3);
 const done=message=>{checks.push(message);console.error('PASS '+message);};
 done('normal path: automatic setup alone connects the accounts and shares both purchases');
 const books=json=>JSON.parse(json).items.map(i=>i[2]).filter(t=>t.startsWith('Synthetic race book')).sort(),kept=json=>{const {items,...rest}=JSON.parse(json);return {...rest,items:items.filter(i=>i[1]!=='humble')};};
 let next=3,known=books(shared);
 for(const side of ['gl','hb']){
  // Saving a purchase in the unconnected companion wakes GL's automatic setup, as it does after an import.
  // The manual request follows after a short delay that varies until the two overlap.
  let raced=null,attempts=0;await navigate('hb');
  while(attempts<40&&!raced){
   const {state:s}=await evaluate(`const ask=(action,more={})=>chrome.runtime.sendMessage({type:'GH_PURCHASE_ACTION',action,provider:'humble',...more});const choice=await ask('syncChoices');await ask('syncDisconnect');
    const s=await chrome.storage.local.get({libraryItems:[]});await chrome.storage.local.set({libraryItems:[...s.libraryItems,${JSON.stringify(row(next++))}]});
    await new Promise(done=>setTimeout(done,${(attempts++*23)%400}));const now=await ask('syncChoices').catch(()=>choice);
    await ask('syncConnect',{peerId:choice.peerId,localId:choice.accounts[0].stableId,remoteId:(now.remoteAccounts??choice.remoteAccounts)[0].stableId,confirmed:true,sameAccount:true}).catch(()=>{});
    for(let n=0;n<100;n++){const {state}=await ask('syncState');if(state?.status==='attention'||state?.status==='synced'&&!state.pending&&state.remoteConfirmed)return {state};await new Promise(done=>setTimeout(done,100));}return ask('syncState');`);
   if(s?.status==='attention'&&/relationship changed/.test(s.error??''))raced=s;
  }
  assert(raced,'the overlapping setup was not reproduced in '+attempts+' attempts; review PS-1');
  await pause(1500);const saved=await purchases();assert.equal(JSON.parse(saved)[0].length,next-1,'HB keeps every purchase');
  await navigate('gl');const other=await state('gl'),before=await library();assert.equal(other.status,'attention');assert.notEqual(other.id,raced.id);
  for(const title of known)assert(books(before).includes(title),'GL keeps every purchase shared before');assert.deepEqual(kept(before),kept(shared),'other GL information is unchanged');
  measurements.push({race:side,attempts,gl:other.error,hb:raced.error});
  // Recover with the visible control.
  await navigate(side);const root=side==='gl'?'[data-purchase-handoff="gl"][data-provider="humble"]':'[data-purchase-handoff]';
  await evaluate(`const host=document.querySelector(${JSON.stringify(root)});for(let n=host;n;n=n.parentElement){if(n.tagName==='DETAILS')n.open=true;if(n.hidden&&n.dataset.workspacePanel)n.hidden=false;}host.querySelector('[data-sync-advanced]').open=true;window.confirm=()=>true;return true;`);
  let label='';for(let n=0;n<100;n++){label=await evaluate(`const h=document.querySelector(${JSON.stringify(root)}),b=h.querySelector('[data-sync-repair]');return !b.hidden&&!b.disabled?h.querySelector('[data-sync-status]').textContent:'';`);if(label)break;await pause(100);}
  if(!label)label=await evaluate(`const h=document.querySelector(${JSON.stringify(root)});return 'Repair not offered: '+JSON.stringify({text:h.textContent.slice(0,900),visible:h.offsetParent!==null,state:await chrome.runtime.sendMessage({type:'GH_PURCHASE_ACTION',action:'syncState',provider:'humble'})});`);
  assert.match(label,/^(?:Needs attention|Review the saved account relationship in Advanced)/);console.error(side+' shows: '+label);measurements.push({side,shown:label});
  await evaluate(`setTimeout(()=>document.querySelector(${JSON.stringify(root)}).querySelector('[data-sync-repair]').click(),20);return true;`);
  if(firefox)for(let n=0;n<100;n++){await pause(100);if(await driver.send('WebDriver:AcceptAlert',{}).then(()=>true,()=>false))break;}
  const repaired=await synced(side);await navigate(side==='gl'?'hb':'gl');assert.equal((await synced(side==='gl'?'hb':'gl')).id,repaired.id,'one relationship on both sides');
  await navigate('gl');const old=JSON.parse(before),after=JSON.parse(await library());for(const item of old.items)assert(after.items.some(i=>i.join()===item.join()),'a saved record was lost');
  for(const key of ['profiles','reading','reviews','decisions'])assert.deepEqual(after[key],old[key],key);
  for(let n=1;n<next;n++)assert.equal(after.items.filter(i=>i[2]==='Synthetic race book '+n).length,1,'every purchase is present once');
  known=books(await library());await navigate('hb');assert.deepEqual(JSON.parse(await purchases())[0],JSON.parse(saved)[0],'HB purchases are kept');
  done(`known failure PS-1 reproduced (attempt ${attempts}); no saved data changed; Repair connection in ${side==='gl'?'Galactic Library':'Humble Library'} reconnected both and shared every purchase once`);
 }
}
