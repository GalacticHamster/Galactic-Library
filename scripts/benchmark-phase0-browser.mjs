// Local-only real-browser baseline benchmark (GL 1.0.8 Phase 0 Dual-Track).
// Never packaged in release archives; uses synthetic data only; zero network calls.
// Usage: node scripts/benchmark-phase0-browser.mjs [--firefox] [--sizes=1000,10000] [--reps=5]
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { access, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep, dirname } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromePipe, freePort, firefoxMarionette } from '../tests/native-protocol.mjs';
import { createRelease, runtimeZip, projectRoot } from './release.mjs';

const args = process.argv.slice(2);
const firefox = args.includes('--firefox');
const sizesArg = args.find(a => a.startsWith('--sizes='))?.split('=')[1] ?? '1000,10000';
const sizes = sizesArg.split(',').map(Number).filter(n => Number.isInteger(n) && n >= 100 && n <= 100000);
const reps = Math.max(3, Math.min(25, Number(args.find(a => a.startsWith('--reps='))?.split('=')[1] ?? 7)));
assert(sizes.length > 0, 'Specify at least one valid size (100..100000).');

const release = await createRelease(projectRoot, undefined, firefox ? 'firefox' : 'chrome');
const files = new Map(release.files);

// Inject test-only benchmark page and ping handler inside disposable temp build only.
const worker = files.get('src/background/service-worker.js').toString();
const pingHook = `chrome.runtime.onMessage.addListener((r,s,reply)=>{
  if(r?.type==='PHASE0_BENCH_PING'){reply({ok:true,echoBytes:JSON.stringify(r.payload??null).length,payload:r.payload});return false;}
});
`;
files.set('src/background/service-worker.js', Buffer.from(pingHook + worker));
files.set('phase0-bench.html', Buffer.from('<!doctype html><html><head><meta charset="utf-8"><title>GL Phase 0 Bench</title></head><body><div id="mount"></div><script type="module" src="phase0-bench.js"></script></body></html>'));
files.set('phase0-bench.js', Buffer.from(`
import { createEmptyDatabase, normalizeProviderItem, rebuildCanonicalItems, validateDatabase } from './src/lib/models.js';
import { handleExternalApiRequestAsync } from './src/lib/external-api.js';
import { registerCommittedSnapshot } from './src/lib/committed-snapshot.js';
import { createPrivateStorage } from './src/background/private-storage.js';

function deepFreeze(value){
  if(!value||typeof value!=='object'||Object.isFrozen(value))return value;
  Object.freeze(value);
  for(const key of Object.keys(value))deepFreeze(value[key]);
  return value;
}

const PROVIDERS = ['steam','gog','epic','kindle','kobo','audible','fanatical','humble','amazon-video','fandango-at-home'];
const MEDIA = { steam:'game', gog:'game', epic:'game', kindle:'book', kobo:'book', audible:'audiobook', fanatical:'game', humble:'book', 'amazon-video':'movie', 'fandango-at-home':'movie' };
const WORDS = ['shadow','crystal','iron','silent','northern','emerald','ember','fallen','rising','echo','hollow','silver','obsidian','amber','broken','sacred','velvet','cobalt','astral','crimson','golden','ancient','storm','harbor','horizon','winter','summer','atlas','chronicle','odyssey','frontier','signal','citadel','labyrinth','nexus','sanctum','vanguard','horizon','bastion','meridian'];

function rng(seed){let s=seed>>>0;return()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296;};}
function makeDb(count, seed=32){
  const r=rng(seed),db=createEmptyDatabase(),items={};
  for(let i=0;i<count;i++){
    const provider=PROVIDERS[i%PROVIDERS.length];
    const mediaType=MEDIA[provider];
    const w1=WORDS[Math.floor(r()*WORDS.length)],w2=WORDS[Math.floor(r()*WORDS.length)],w3=WORDS[Math.floor(r()*WORDS.length)];
    const title=(w1[0].toUpperCase()+w1.slice(1))+' '+w2+' '+w3+' '+((i%200)+1)+(i%5===0?' Vol. '+((i%12)+1):'');
    const normalized=normalizeProviderItem({
      provider,providerItemId:'bench-'+i,title,mediaType,
      ownership:i%20===0?'subscription':'owned',
      metadata:{source:'bench-'+provider,...(mediaType==='book'?{authors:['Author '+(i%200)]}:{})},
      acquiredAt:new Date(Date.UTC(2018+(i%8),i%12,1+(i%28))).toISOString()
    });
    items[normalized.id]=normalized;
  }
  db.providerItems=items;
  db.canonicalItems=rebuildCanonicalItems(items);
  return db;
}
function stats(arr){
  const s=[...arr].sort((a,b)=>a-b);
  const pick=p=>s[Math.min(s.length-1,Math.floor(p*s.length))]??0;
  return {min:+s[0].toFixed(2),median:+pick(0.5).toFixed(2),p95:+pick(0.95).toFixed(2),max:+s[s.length-1].toFixed(2)};
}
async function openIdbRecords(name, durability='default'){
  await new Promise(res=>{const d=indexedDB.deleteDatabase(name);d.onsuccess=d.onerror=d.onblocked=res;});
  const db=await new Promise((res,rej)=>{
    const q=indexedDB.open(name,1);
    q.onupgradeneeded=()=>{
      const store=q.result.createObjectStore('providerItems',{keyPath:'recordRef'});
      store.createIndex('byProviderTitle',['provider','normalizedTitle','recordRef']);
      store.createIndex('byMediaTitle',['mediaType','normalizedTitle','recordRef']);
      store.createIndex('byTitle',['normalizedTitle','recordRef']);
      q.result.createObjectStore('settings');
    };
    q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error);
  });
  const tx=(stores,mode)=>db.transaction(stores,mode,{durability});
  const waitTx=t=>new Promise((res,rej)=>{t.oncomplete=res;t.onerror=t.onabort=()=>rej(t.error);});
  const getReq=req=>new Promise((res,rej)=>{req.onsuccess=()=>res(req.result);req.onerror=()=>rej(req.error);});
  return {
    async bulkLoad(rows,batch=500){
      const t0=performance.now();
      for(let i=0;i<rows.length;i+=batch){
        const t=tx(['providerItems'],'readwrite'),s=t.objectStore('providerItems');
        for(const row of rows.slice(i,i+batch))s.put(row);
        await waitTx(t);
      }
      return +(performance.now()-t0).toFixed(2);
    },
    async updateOne(row){
      const t0=performance.now(),t=tx(['providerItems'],'readwrite');
      t.objectStore('providerItems').put(row);await waitTx(t);
      return performance.now()-t0;
    },
    async updateSetting(k,v){
      const t0=performance.now(),t=tx(['settings'],'readwrite');
      t.objectStore('settings').put(v,k);await waitTx(t);
      return performance.now()-t0;
    },
    async lookupByRef(ref){
      const t0=performance.now(),t=tx(['providerItems'],'readonly');
      await getReq(t.objectStore('providerItems').get(ref));await waitTx(t);
      return performance.now()-t0;
    },
    async pageByTitle(limit=50,skip=0){
      const t0=performance.now(),t=tx(['providerItems'],'readonly'),out=[];
      await new Promise((res,rej)=>{
        let skipped=false;
        const req=t.objectStore('providerItems').index('byTitle').openCursor();
        req.onsuccess=()=>{
          const c=req.result;if(!c)return res();
          if(skip>0&&!skipped){skipped=true;c.advance(skip);return;}
          out.push(c.value);if(out.length>=limit)return res();c.continue();
        };
        req.onerror=()=>rej(req.error);
      });
      await waitTx(t);
      return {ms:performance.now()-t0,rows:out.length};
    },
    close(){db.close();},
    async destroy(){db.close();await new Promise(res=>{const d=indexedDB.deleteDatabase(name);d.onsuccess=d.onerror=d.onblocked=res;});}
  };
}
async function runSize(count, reps){
  const db=makeDb(count),rows=Object.values(db.providerItems),isFf=chrome.runtime.getURL('').startsWith('moz-extension://');
  // 1. Validation & canonical grouping
  const tVal0=performance.now();const validated=validateDatabase(db);const validateMs=+(performance.now()-tVal0).toFixed(2);
  const tVal1=performance.now();validateDatabase(validated);const validateSecondMs=+(performance.now()-tVal1).toFixed(2);
  const tCan0=performance.now();rebuildCanonicalItems(rows.reduce((m,r)=>{m[r.id]=r;return m;},{}));const canonicalRebuildMs=+(performance.now()-tCan0).toFixed(2);

  // 2. Serialization
  const tSer0=performance.now();const json=JSON.stringify(db);const stringifyMs=+(performance.now()-tSer0).toFixed(2);
  const tPar0=performance.now();JSON.parse(json);const parseMs=+(performance.now()-tPar0).toFixed(2);
  const tClo0=performance.now();structuredClone(db);const cloneMs=+(performance.now()-tClo0).toFixed(2);

  // 3. Messaging & onChanged
  let onChangedBytes=0;const onCh=changes=>{for(const c of Object.values(changes)){if(c.newValue!==undefined)onChangedBytes+=JSON.stringify(c.newValue).length;}};
  if(!isFf&&chrome.storage?.onChanged)chrome.storage.onChanged.addListener(onCh);
  const msg1=[],msg50=[];
  for(let i=0;i<reps;i++){
    let t0=performance.now();await chrome.runtime.sendMessage({type:'PHASE0_BENCH_PING',payload:rows[0]});msg1.push(performance.now()-t0);
    t0=performance.now();await chrome.runtime.sendMessage({type:'PHASE0_BENCH_PING',payload:rows.slice(0,50)});msg50.push(performance.now()-t0);
  }
  const msgReply50Bytes=JSON.stringify(rows.slice(0,50)).length;

  // 4. Persistence: current monolith vs native record-level IDB (default / strict / relaxed)
  const monoArea=isFf?createPrivateStorage(indexedDB):chrome.storage.local;
  const monoKey='phase0BenchMonolith';
  const tMw0=performance.now();await monoArea.set({[monoKey]:db});const monoWriteMs=+(performance.now()-tMw0).toFixed(2);
  const tMr0=performance.now();await monoArea.get(monoKey);const monoReadMs=+(performance.now()-tMr0).toFixed(2);
  const monoUpd=[];
  for(let i=0;i<Math.min(reps,5);i++){
    const next={...db,providerItems:{...db.providerItems,[rows[i].id]:{...rows[i],title:rows[i].title+' u'+i}}};
    const t0=performance.now();await monoArea.set({[monoKey]:next});monoUpd.push(performance.now()-t0);
  }
  await monoArea.remove(monoKey);
  if(!isFf&&chrome.storage?.onChanged)chrome.storage.onChanged.removeListener(onCh);

  const idb={};
  for(const dur of ['default','strict','relaxed']){
    const store=await openIdbRecords('phase0-bench-'+count+'-'+dur,dur);
    const bulkLoadMs=await store.bulkLoad(rows,500);
    const upd=[],set=[],lkp=[],p1=[],pDeep=[];
    for(let i=0;i<reps;i++){
      upd.push(await store.updateOne({...rows[i],title:rows[i].title+' u'+i}));
      set.push(await store.updateSetting('k','v'+i));
      lkp.push(await store.lookupByRef(rows[i%rows.length].recordRef));
      p1.push((await store.pageByTitle(50,0)).ms);
      pDeep.push((await store.pageByTitle(50,Math.floor(rows.length*0.9))).ms);
    }
    await store.destroy();
    idb[dur]={bulkLoadMs,updateOne:stats(upd),updateSetting:stats(set),lookupByRef:stats(lkp),page1_50:stats(p1),deepPage_90pct_50:stats(pDeep)};
  }

  // 5. Matching (cold + warm)
  const queries=n=>Array.from({length:n},(_,i)=>({requestId:'q-'+i,title:rows[(i*13)%rows.length].title,mediaType:rows[(i*13)%rows.length].mediaType}));
  const tMc0=performance.now();const cold20=await handleExternalApiRequestAsync(db,{type:'MATCH_ITEMS',apiVersion:1,items:queries(20)},{cacheImmutableRecords:true,cacheCommittedProjection:true});const matchCold20Ms=+(performance.now()-tMc0).toFixed(2);
  const matchWarm1=[],matchWarm20=[];
  for(let i=0;i<reps;i++){
    let t0=performance.now();await handleExternalApiRequestAsync(db,{type:'MATCH_ITEMS',apiVersion:1,items:queries(1)},{cacheImmutableRecords:true,cacheCommittedProjection:true});matchWarm1.push(performance.now()-t0);
    t0=performance.now();await handleExternalApiRequestAsync(db,{type:'MATCH_ITEMS',apiVersion:1,items:queries(20)},{cacheImmutableRecords:true,cacheCommittedProjection:true});matchWarm20.push(performance.now()-t0);
  }
  const tM100=performance.now();const r100=await handleExternalApiRequestAsync(db,{type:'MATCH_ITEMS',apiVersion:1,items:queries(100)},{cacheImmutableRecords:true,cacheCommittedProjection:true});const matchWarm100Ms=+(performance.now()-tM100).toFixed(2);

  // 6. Rendering (DOM browse: 50-row paged vs filter/sort over full list)
  const mount=document.getElementById('mount');
  const renderRows=list=>{
    const frag=document.createDocumentFragment();
    for(const item of list){const tr=document.createElement('div');tr.className='row';const a=document.createElement('span');a.textContent=item.title;const b=document.createElement('span');b.textContent=item.provider;const c=document.createElement('span');c.textContent=item.ownership;tr.append(a,b,c);frag.append(tr);}
    mount.replaceChildren(frag);
  };
  const tSort0=performance.now();const sorted=[...rows].sort((a,b)=>a.normalizedTitle.localeCompare(b.normalizedTitle));const sortMs=+(performance.now()-tSort0).toFixed(2);
  const tFilt0=performance.now();const filtered=rows.filter(r=>r.normalizedTitle.includes('shadow'));const filterMs=+(performance.now()-tFilt0).toFixed(2);
  const tRp50=performance.now();renderRows(sorted.slice(0,50));const renderPaged50Ms=+(performance.now()-tRp50).toFixed(2);
  let renderFullMs=null;
  if(count<=10000){const tRf=performance.now();renderRows(sorted);renderFullMs=+(performance.now()-tRf).toFixed(2);}
  mount.replaceChildren();

  const estimate=navigator.storage?.estimate?await navigator.storage.estimate():null;
  return {
    records:count,jsonBytes:json.length,
    validation:{validateMs,validateSecondMs,canonicalRebuildMs},
    serialization:{stringifyMs,parseMs,cloneMs},
    messaging:{roundTrip1:stats(msg1),roundTrip50:stats(msg50),msgReply50Bytes,onChangedBytes},
    persistence:{monolith:{engine:isFf?'idb-kv-private':'chrome.storage.local',writeMs:monoWriteMs,readMs:monoReadMs,updateOne:stats(monoUpd)},idbRecords:idb},
    matching:{matchCold20Ms,matchCold20Bytes:JSON.stringify(cold20).length,matchWarm1:stats(matchWarm1),matchWarm20:stats(matchWarm20),matchWarm100Ms,matchWarm100Bytes:JSON.stringify(r100).length},
    rendering:{sortMs,filterMs,filteredCount:filtered.length,renderPaged50Ms,renderFullMs},
    storageEstimate:estimate
  };
}
const longTasks=[];
try{new PerformanceObserver(l=>{for(const e of l.getEntries())longTasks.push(+e.duration.toFixed(2));}).observe({type:'longtask',buffered:true});}catch{}
const ctx={};
window.__phase0Init=(count)=>{
  const db=makeDb(count),rows=Object.values(db.providerItems),isFf=chrome.runtime.getURL('').startsWith('moz-extension://');
  ctx[count]={db,rows,isFf};return {records:count,isFf};
};
window.__phase0ValSer=(count)=>{
  const {db,rows}=ctx[count];
  const tVal0=performance.now();const validated=validateDatabase(db);const validateMs=+(performance.now()-tVal0).toFixed(2);
  const tVal1=performance.now();validateDatabase(validated);const validateSecondMs=+(performance.now()-tVal1).toFixed(2);
  const tCan0=performance.now();rebuildCanonicalItems(rows.reduce((m,r)=>{m[r.id]=r;return m;},{}));const canonicalRebuildMs=+(performance.now()-tCan0).toFixed(2);
  const tSer0=performance.now();const json=JSON.stringify(db);const stringifyMs=+(performance.now()-tSer0).toFixed(2);
  const tPar0=performance.now();JSON.parse(json);const parseMs=+(performance.now()-tPar0).toFixed(2);
  const tClo0=performance.now();structuredClone(db);const cloneMs=+(performance.now()-tClo0).toFixed(2);
  return {jsonBytes:json.length,validation:{validateMs,validateSecondMs,canonicalRebuildMs},serialization:{stringifyMs,parseMs,cloneMs}};
};
window.__phase0Msg=async(count,reps)=>{
  const {rows,isFf}=ctx[count];
  const msg1=[],msg50=[];
  for(let i=0;i<reps;i++){
    let t0=performance.now();await chrome.runtime.sendMessage({type:'PHASE0_BENCH_PING',payload:rows[0]});msg1.push(performance.now()-t0);
    t0=performance.now();await chrome.runtime.sendMessage({type:'PHASE0_BENCH_PING',payload:rows.slice(0,50)});msg50.push(performance.now()-t0);
  }
  return {roundTrip1:stats(msg1),roundTrip50:stats(msg50),msgReply50Bytes:JSON.stringify(rows.slice(0,50)).length};
};
window.__phase0Mono=async(count,reps)=>{
  const {db,rows,isFf}=ctx[count];
  let onChangedBytes=0;const onCh=changes=>{for(const c of Object.values(changes)){if(c.newValue!==undefined)onChangedBytes+=JSON.stringify(c.newValue).length;}};
  if(!isFf&&chrome.storage?.onChanged)chrome.storage.onChanged.addListener(onCh);
  const monoArea=isFf?createPrivateStorage(indexedDB):chrome.storage.local,monoKey='phase0BenchMonolith';
  const tMw0=performance.now();await monoArea.set({[monoKey]:db});const writeMs=+(performance.now()-tMw0).toFixed(2);
  const tMr0=performance.now();await monoArea.get(monoKey);const readMs=+(performance.now()-tMr0).toFixed(2);
  const monoUpd=[];
  for(let i=0;i<Math.min(reps,5);i++){
    const next={...db,providerItems:{...db.providerItems,[rows[i].id]:{...rows[i],title:rows[i].title+' u'+i}}};
    const t0=performance.now();await monoArea.set({[monoKey]:next});monoUpd.push(performance.now()-t0);
  }
  await monoArea.remove(monoKey);
  if(!isFf&&chrome.storage?.onChanged)chrome.storage.onChanged.removeListener(onCh);
  return {engine:isFf?'idb-kv-private':'chrome.storage.local',writeMs,readMs,updateOne:stats(monoUpd),onChangedBytes};
};
window.__phase0Idb=async(count,dur,reps)=>{
  const {rows}=ctx[count];
  const store=await openIdbRecords('phase0-bench-'+count+'-'+dur,dur);
  const bulkLoadMs=await store.bulkLoad(rows,500);
  const upd=[],set=[],lkp=[],p1=[],pDeep=[];
  for(let i=0;i<reps;i++){
    upd.push(await store.updateOne({...rows[i],title:rows[i].title+' u'+i}));
    set.push(await store.updateSetting('k','v'+i));
    lkp.push(await store.lookupByRef(rows[i%rows.length].recordRef));
    p1.push((await store.pageByTitle(50,0)).ms);
    pDeep.push((await store.pageByTitle(50,Math.floor(rows.length*0.9))).ms);
  }
  await store.destroy();
  return {bulkLoadMs,updateOne:stats(upd),updateSetting:stats(set),lookupByRef:stats(lkp),page1_50:stats(p1),deepPage_90pct_50:stats(pDeep)};
};
window.__phase0Match=async(count,reps)=>{
  const {db,rows}=ctx[count];
  // Register a deeply frozen snapshot so Chrome/Firefox measure GL's actual cached production query path.
  const committed=registerCommittedSnapshot(deepFreeze(structuredClone(db)));
  const v1Rows=rows.filter(r=>['game','book','audiobook','software'].includes(r.mediaType));
  const queries=n=>Array.from({length:n},(_,i)=>{const src=v1Rows[(i*13)%v1Rows.length];return {requestId:'q-'+i,title:src.title,mediaType:src.mediaType};});
  const makeStats=()=>{const s={yields:0,cpuMs:0,waitMs:0,maxWaitMs:0};return {s,onSlice:(d,y)=>{s.cpuMs+=d;s.yields+=Number(y);},onWait:d=>{s.waitMs+=d;s.maxWaitMs=Math.max(s.maxWaitMs,d);}};};
  // Use MessageChannel yield to avoid background-tab setTimeout(0) 1000ms throttling during micro-benchmarks,
  // while also recording one real default setTimeout(0) probe so timer-clamping impact is visible separately.
  const fastYield=()=>new Promise(resolve=>{const ch=new MessageChannel();ch.port1.onmessage=()=>resolve();ch.port2.postMessage(null);});
  const coldTrack=makeStats();
  const tMc0=performance.now();
  const cold20=await handleExternalApiRequestAsync(committed,{type:'MATCH_ITEMS',apiVersion:1,items:queries(20)},{cacheImmutableRecords:true,cacheCommittedProjection:true,yieldTask:fastYield,onSlice:coldTrack.onSlice,onWait:coldTrack.onWait});
  const matchCold20Ms=+(performance.now()-tMc0).toFixed(2);
  if(!cold20.ok)throw Error('MATCH_ITEMS cold20 failed: '+cold20.error);
  const matchWarm1=[],matchWarm20=[];
  for(let i=0;i<reps;i++){
    let t0=performance.now();const r1=await handleExternalApiRequestAsync(committed,{type:'MATCH_ITEMS',apiVersion:1,items:queries(1)},{cacheImmutableRecords:true,cacheCommittedProjection:true,yieldTask:fastYield});matchWarm1.push(performance.now()-t0);if(!r1.ok)throw Error(r1.error);
    t0=performance.now();const r20=await handleExternalApiRequestAsync(committed,{type:'MATCH_ITEMS',apiVersion:1,items:queries(20)},{cacheImmutableRecords:true,cacheCommittedProjection:true,yieldTask:fastYield});matchWarm20.push(performance.now()-t0);if(!r20.ok)throw Error(r20.error);
  }
  const w100Track=makeStats();
  const tM100=performance.now();
  const r100=await handleExternalApiRequestAsync(committed,{type:'MATCH_ITEMS',apiVersion:1,items:queries(100)},{cacheImmutableRecords:true,cacheCommittedProjection:true,yieldTask:fastYield,onSlice:w100Track.onSlice,onWait:w100Track.onWait});
  const matchWarm100Ms=+(performance.now()-tM100).toFixed(2);
  if(!r100.ok)throw Error(r100.error);
  // Single default setTimeout(0) yield probe (10-item batch) to quantify timer-clamping wait in this browser context.
  const defTrack=makeStats();
  const tDef0=performance.now();
  await handleExternalApiRequestAsync(committed,{type:'MATCH_ITEMS',apiVersion:1,items:queries(10)},{cacheImmutableRecords:true,cacheCommittedProjection:true,onSlice:defTrack.onSlice,onWait:defTrack.onWait});
  const defaultYield10Ms=+(performance.now()-tDef0).toFixed(2);
  return {
    matchCold20Ms,matchCold20Bytes:JSON.stringify(cold20).length,
    cold20Cooperative:{yields:coldTrack.s.yields,cpuMs:+coldTrack.s.cpuMs.toFixed(2),waitMs:+coldTrack.s.waitMs.toFixed(2),maxWaitMs:+coldTrack.s.maxWaitMs.toFixed(2)},
    matchWarm1:stats(matchWarm1),matchWarm20:stats(matchWarm20),
    matchWarm100Ms,matchWarm100Bytes:JSON.stringify(r100).length,
    warm100Cooperative:{yields:w100Track.s.yields,cpuMs:+w100Track.s.cpuMs.toFixed(2),waitMs:+w100Track.s.waitMs.toFixed(2),maxWaitMs:+w100Track.s.maxWaitMs.toFixed(2)},
    defaultSetTimeoutProbe10:{totalMs:defaultYield10Ms,yields:defTrack.s.yields,cpuMs:+defTrack.s.cpuMs.toFixed(2),waitMs:+defTrack.s.waitMs.toFixed(2),maxWaitMs:+defTrack.s.maxWaitMs.toFixed(2)}
  };
};
window.__phase0Render=async(count)=>{
  const {rows}=ctx[count],mount=document.getElementById('mount');
  const renderRows=list=>{
    const frag=document.createDocumentFragment();
    for(const item of list){const tr=document.createElement('div');tr.className='row';const a=document.createElement('span');a.textContent=item.title;const b=document.createElement('span');b.textContent=item.provider;const c=document.createElement('span');c.textContent=item.ownership;tr.append(a,b,c);frag.append(tr);}
    mount.replaceChildren(frag);
  };
  const tSort0=performance.now();const sorted=[...rows].sort((a,b)=>a.normalizedTitle.localeCompare(b.normalizedTitle));const sortMs=+(performance.now()-tSort0).toFixed(2);
  const tFilt0=performance.now();const filtered=rows.filter(r=>r.normalizedTitle.includes('shadow'));const filterMs=+(performance.now()-tFilt0).toFixed(2);
  const tRp50=performance.now();renderRows(sorted.slice(0,50));const renderPaged50Ms=+(performance.now()-tRp50).toFixed(2);
  let renderFullMs=null;
  if(count<=10000){const tRf=performance.now();renderRows(sorted);renderFullMs=+(performance.now()-tRf).toFixed(2);}
  mount.replaceChildren();
  delete ctx[count];
  return {rendering:{sortMs,filterMs,filteredCount:filtered.length,renderPaged50Ms,renderFullMs},storageEstimate:navigator.storage?.estimate?await navigator.storage.estimate():null};
};
window.__phase0Meta=()=>({browser:navigator.userAgent,glVersion:chrome.runtime.getManifest().version,timestamp:new Date().toISOString(),longTasksMs:longTasks});
window.__phase0Ready=true;
`));

const temporary = await mkdtemp(join(tmpdir(), 'gl-phase0-bench-'));
let child, driver, session, exited;
try {
  const profile = join(temporary, 'profile'), stage = join(temporary, 'extension');
  await mkdir(profile); await mkdir(stage);
  for (const [name, bytes] of files) {
    const target = join(stage, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  const candidates = firefox
    ? [process.env.FIREFOX_BIN, 'C:/Program Files/Mozilla Firefox/firefox.exe']
    : [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  if (firefox && process.platform === 'win32') {
    const location = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], { windowsHide: true, encoding: 'utf8' }).trim();
    if (location) candidates.push(join(location, 'VFS/ProgramFiles/Firefox Package Root/firefox.exe'));
  }
  let binary;
  for (const p of candidates.filter(Boolean)) try { await access(p); binary = p; break; } catch {}
  if (!binary) throw Error('Browser binary not found. Set CHROME_BIN or FIREFOX_BIN.');

  const port = firefox ? await freePort() : 0;
  if (firefox) await writeFile(join(profile, 'user.js'), `user_pref("marionette.port",${port});\nuser_pref("extensions.update.enabled",false);\nuser_pref("toolkit.telemetry.enabled",false);\nuser_pref("network.captive-portal-service.enabled",false);\n`);
  child = spawn(binary, firefox
    ? ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank']
    : ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-extension-debugging', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'],
    { windowsHide: true, env: { ...process.env, ...(firefox ? { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } : {}) }, stdio: firefox ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
  exited = new Promise(done => child.once('exit', done));
  child.on('error', () => {});
  driver = firefox ? await firefoxMarionette(port) : chromePipe(child, { timeoutMs: 120000 });

  let benchUrl;
  if (firefox) {
    await driver.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { browserName: 'firefox' } } });
    const archive = join(temporary, 'extension.zip');
    await writeFile(archive, runtimeZip(files));
    const addon = await driver.send('Addon:Install', { path: archive, temporary: true });
    const id = addon.value ?? addon;
    await driver.send('Marionette:SetContext', { value: 'chrome' });
    const urlReply = await driver.send('WebDriver:ExecuteScript', { script: 'return WebExtensionPolicy.getByID(arguments[0]).getURL("phase0-bench.html");', args: [id], newSandbox: true });
    benchUrl = urlReply.value ?? urlReply;
    await driver.send('Marionette:SetContext', { value: 'content' });
    await driver.send('WebDriver:Navigate', { url: benchUrl });
  } else {
    const ext = await driver.send('Extensions.loadUnpacked', { path: stage });
    benchUrl = `chrome-extension://${ext.id}/phase0-bench.html`;
    const target = await driver.send('Target.createTarget', { url: benchUrl });
    session = (await driver.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
    await driver.send('Runtime.enable', {}, session);
  }
  const evaluate = async script => {
    if (firefox) {
      const r = await driver.send('WebDriver:ExecuteAsyncScript', { script: '(async()=>{' + script + '})().then(arguments[arguments.length-1],e=>arguments[arguments.length-1]({error:String(e?.stack??e)}));', args: [], newSandbox: false });
      const v = Object.hasOwn(r, 'value') ? r.value : r;
      if (v?.error) throw Error(v.error);
      return v;
    }
    const r = await driver.send('Runtime.evaluate', { expression: '(async()=>{' + script + '})()', awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  for (let i = 0; i < 200; i++) {
    if (await evaluate('return window.__phase0Ready===true;')) break;
    await pause(100);
  }
  const results = [];
  for (const size of sizes) {
    const label = firefox ? 'Firefox' : 'Chrome';
    console.log(`Running ${label} benchmark for ${size} items (reps=${reps})...`);
    console.log(`  [${label} ${size}] init`);
    await evaluate(`return window.__phase0Init(${size});`);
    console.log(`  [${label} ${size}] valSer`);
    const valSer = await evaluate(`return window.__phase0ValSer(${size});`);
    console.log(`  [${label} ${size}] msg`);
    const msg = await evaluate(`return await window.__phase0Msg(${size},${reps});`);
    console.log(`  [${label} ${size}] mono`);
    const mono = await evaluate(`return await window.__phase0Mono(${size},${reps});`);
    const idbRecords = {};
    for (const dur of ['default', 'strict', 'relaxed']) {
      console.log(`  [${label} ${size}] idb-${dur}`);
      idbRecords[dur] = await evaluate(`return await window.__phase0Idb(${size},${JSON.stringify(dur)},${reps});`);
    }
    console.log(`  [${label} ${size}] match`);
    const matching = await evaluate(`return await window.__phase0Match(${size},${reps});`);
    console.log(`  [${label} ${size}] render`);
    const rend = await evaluate(`return await window.__phase0Render(${size});`);
    results.push({
      records: size, jsonBytes: valSer.jsonBytes,
      validation: valSer.validation, serialization: valSer.serialization,
      messaging: { ...msg, onChangedBytes: mono.onChangedBytes },
      persistence: { monolith: { engine: mono.engine, writeMs: mono.writeMs, readMs: mono.readMs, updateOne: mono.updateOne }, idbRecords },
      matching, rendering: rend.rendering, storageEstimate: rend.storageEstimate
    });
  }
  const meta = await evaluate('return window.__phase0Meta();');
  const output = { ...meta, reps, results };
  const outDir = join(projectRoot, 'audit-artifacts', 'phase0-benchmarks');
  await mkdir(outDir, { recursive: true });
  const outFile = join(outDir, `baseline-${firefox ? 'firefox' : 'chrome'}.json`);
  await writeFile(outFile, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`Saved ${firefox ? 'Firefox' : 'Chrome'} baseline to audit-artifacts/phase0-benchmarks/baseline-${firefox ? 'firefox' : 'chrome'}.json`);
  console.log(JSON.stringify(output, null, 2));
} finally {
  if (firefox && driver) try { await driver.send('Marionette:Quit', { flags: ['eForceQuit'] }); } catch {}
  child?.kill();
  driver?.close?.();
  if (exited) await exited;
  const target = resolve(temporary), base = resolve(tmpdir());
  if (target.startsWith(base + sep) && target.slice(base.length + 1).startsWith('gl-phase0-bench-')) await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
