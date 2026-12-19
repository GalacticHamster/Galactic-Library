// Local-only Phase 1A real-browser benchmark & BL-1..7 lifecycle suite.
// Never packaged in release archives; uses synthetic data only; zero network calls.
// Usage: node scripts/benchmark-phase1a-browser.mjs [--firefox] [--sizes=10000,25000,50000,75000,100000] [--reps=5]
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
const sizesArg = args.find(a => a.startsWith('--sizes='))?.split('=')[1] ?? '10000,25000,50000,75000,100000';
const sizes = sizesArg.split(',').map(Number).filter(n => Number.isInteger(n) && n >= 100 && n <= 100000);
const reps = Math.max(3, Math.min(15, Number(args.find(a => a.startsWith('--reps='))?.split('=')[1] ?? 5)));
const outDir = resolve(projectRoot, 'audit-artifacts', 'phase1a-benchmarks');
await mkdir(outDir, { recursive: true });
const outFile = join(outDir, firefox ? 'phase1a-firefox.json' : 'phase1a-chrome.json');

const release = await createRelease(projectRoot, undefined, firefox ? 'firefox' : 'chrome');
const files = new Map(release.files);

// Inject test-only benchmark hook inside disposable temp build only.
const worker = files.get('src/background/service-worker.js').toString();
const hook = `chrome.runtime.onMessage.addListener((r,s,reply)=>{
  if(r?.type==='PHASE1A_ECHO'){reply({ok:true,len:(r.payload??'').length});return false;}
});
`;
files.set('src/background/service-worker.js', Buffer.from(hook + worker));
files.set('phase1a-bench.html', Buffer.from('<!doctype html><html><head><meta charset="utf-8"><title>GL Phase 1A Bench</title></head><body><div id="mount"></div><script type="module" src="phase1a-bench.js"></script></body></html>'));
files.set('phase1a-bench.js', Buffer.from(`
import { createEmptyDatabase, normalizeProviderItem, rebuildCanonicalItems, validateDatabase } from './src/lib/models.js';
import { handleExternalApiRequestAsync } from './src/lib/external-api.js';
import { registerCommittedSnapshot } from './src/lib/committed-snapshot.js';
import { createValidationCertificates, createPersistentCertificateArea, VALIDATION_CERTIFICATE_KEY, strictDatabaseSerialization } from './src/lib/validation-certificate.js';
import { createPrivateStorage } from './src/background/private-storage.js';
import { defaultYieldScheduler, finishWorkAsync } from './src/lib/cooperative-work.js';
import { getNormalizationCacheStats, resetNormalizationCaches } from './src/lib/normalization-cache.js';

function deepFreeze(v){if(!v||typeof v!=='object'||Object.isFrozen(v))return v;Object.freeze(v);for(const k of Object.keys(v))deepFreeze(v[k]);return v;}
const PROVIDERS=['steam','gog','epic','kindle','kobo','audible','fanatical','humble','amazon-video','fandango-at-home'];
const MEDIA={steam:'game',gog:'game',epic:'game',kindle:'book',kobo:'book',audible:'audiobook',fanatical:'game',humble:'book','amazon-video':'movie','fandango-at-home':'movie'};
const WORDS=['shadow','crystal','iron','silent','northern','emerald','ember','fallen','rising','echo','hollow','silver','obsidian','amber','broken','sacred','velvet','cobalt','astral','crimson','golden','ancient','storm','harbor','horizon','winter','summer','atlas','chronicle','odyssey','frontier','signal','citadel','labyrinth','nexus','sanctum','vanguard','bastion','meridian','aurora'];
function rng(seed){let s=seed>>>0;return()=>{s=(Math.imul(1664525,s)+1013904223)>>>0;return s/4294967296;};}
function makeDb(count,seed=42){
  const r=rng(seed),db=createEmptyDatabase(),items={};
  for(let i=0;i<count;i++){
    const provider=PROVIDERS[i%PROVIDERS.length],mediaType=MEDIA[provider];
    const w1=WORDS[Math.floor(r()*WORDS.length)],w2=WORDS[Math.floor(r()*WORDS.length)],w3=WORDS[Math.floor(r()*WORDS.length)];
    const title=(w1[0].toUpperCase()+w1.slice(1))+' '+w2+' '+w3+' '+((i%200)+1)+(i%5===0?' Vol. '+((i%12)+1):'');
    const n=normalizeProviderItem({provider,providerItemId:'b-'+i,title,mediaType,ownership:i%20===0?'subscription':'owned',metadata:{source:'bench-'+provider,...(mediaType==='book'?{authors:['Author '+(i%200)]}:{})},acquiredAt:new Date(Date.UTC(2018+(i%8),i%12,1+(i%28))).toISOString()});
    items[n.id]=n;
  }
  db.providerItems=items;
  db.canonicalItems=rebuildCanonicalItems(items);
  return db;
}
function stats(arr){const s=[...arr].sort((a,b)=>a-b);const p=q=>s[Math.min(s.length-1,Math.floor(q*s.length))]??0;return{min:+s[0].toFixed(2),median:+p(0.5).toFixed(2),p95:+p(0.95).toFixed(2),max:+s[s.length-1].toFixed(2)};}
function heapMb(){return typeof performance.memory?.usedJSHeapSize==='number'?+(performance.memory.usedJSHeapSize/(1024*1024)).toFixed(2):null;}

async function openIdbRecords(name){
  await new Promise(res=>{const d=indexedDB.deleteDatabase(name);d.onsuccess=d.onerror=d.onblocked=res;});
  return new Promise((res,rej)=>{
    const q=indexedDB.open(name,1);
    q.onupgradeneeded=()=>{const st=q.result.createObjectStore('providerItems',{keyPath:'recordRef'});st.createIndex('byProviderTitle',['provider','normalizedTitle','recordRef']);};
    q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error);
  });
}

let activeDb=null,activeFrozen=null,activeQueries=[];
globalThis.__p1a={
  info(){return{yieldScheduler:defaultYieldScheduler,hasPerformanceMemory:typeof performance.memory?.usedJSHeapSize==='number',heapMb:heapMb()};},
  build(size){
    activeDb=makeDb(size);activeFrozen=registerCommittedSnapshot(deepFreeze(structuredClone(activeDb)));
    const all=Object.values(activeDb.providerItems).filter(i=>['game','book','audiobook','software'].includes(i.mediaType));
    activeQueries=Array.from({length:20},(_,i)=>{const row=all[(i*Math.floor(all.length/20))%all.length];return{title:row.title,mediaType:row.mediaType};});
    const ser=JSON.stringify(activeDb);
    return{size,canonical:Object.keys(activeDb.canonicalItems).length,jsonBytes:new TextEncoder().encode(ser).length,heapMb:heapMb()};
  },
  validateAndCert(reps){
    const valMs=[],certMs=[];
    for(let i=0;i<reps;i++){const t0=performance.now();validateDatabase(activeDb);valMs.push(performance.now()-t0);}
    return (async()=>{
      const memArea=(()=>{const m={};return{get:async k=>({[k]:m[k]}),set:async o=>Object.assign(m,o),remove:async k=>{delete m[k];}};})();
      const certs=createValidationCertificates(memArea);
      await certs.issue(activeFrozen);
      for(let i=0;i<reps;i++){const t0=performance.now();const ok=await certs.verify(activeDb);if(!ok)throw Error('cert verify failed');certMs.push(performance.now()-t0);}
      const serT0=performance.now();strictDatabaseSerialization(activeDb);const serMs=+(performance.now()-serT0).toFixed(2);
      return{validationMs:stats(valMs),certVerifyMs:stats(certMs),strictSerializeMs:serMs,speedupX:+(stats(valMs).median/Math.max(0.01,stats(certMs).median)).toFixed(2),heapMb:heapMb()};
    })();
  },
  async matching(reps){
    const req={type:'MATCH_ITEMS',apiVersion:1,items:activeQueries};
    // Cold (empty normalization cache, new snapshot object so index builds)
    resetNormalizationCaches();
    const coldSnapshot=registerCommittedSnapshot(deepFreeze(structuredClone(activeDb)));
    const coldStages={cpu:0,wait:0,yields:0};
    const t0=performance.now();
    const coldReply=await handleExternalApiRequestAsync(coldSnapshot,req,{cacheImmutableRecords:true,cacheCommittedProjection:true,onSlice:d=>{coldStages.cpu+=d;},onWait:w=>{coldStages.wait+=w;coldStages.yields++;}});
    const coldMs=+(performance.now()-t0).toFixed(2);
    if(!coldReply.ok)throw Error('cold match failed: '+coldReply.error);
    const coldCache=getNormalizationCacheStats();
    // Warm (reused index + warm normalization cache)
    const warmMs=[];
    let lastReply=null;
    for(let i=0;i<reps;i++){
      const s=performance.now();
      lastReply=await handleExternalApiRequestAsync(coldSnapshot,req,{cacheImmutableRecords:true,cacheCommittedProjection:true});
      warmMs.push(performance.now()-s);
    }
    if(JSON.stringify(lastReply.results)!==JSON.stringify(coldReply.results))throw Error('cold/warm match mismatch');
    return{coldMs,coldWaitMs:+coldStages.wait.toFixed(2),coldYields:coldStages.yields,coldCache,warmMs:stats(warmMs),warmCache:getNormalizationCacheStats(),heapMb:heapMb()};
  },
  async storage(reps,isFirefox){
    const monoMs=[],idbMs=[];
    const sampleKey=Object.keys(activeDb.providerItems)[0];
    if(!isFirefox){
      // Chrome: chrome.storage.local monolith 1-row update
      try{
        await chrome.storage.local.set({__p1a_mono:activeDb});
        for(let i=0;i<reps;i++){
          activeDb.providerItems[sampleKey].ownership=i%2?'subscription':'owned';
          const t0=performance.now();
          await chrome.storage.local.set({__p1a_mono:activeDb});
          monoMs.push(performance.now()-t0);
        }
        await chrome.storage.local.remove('__p1a_mono');
      }catch(e){monoMs.push(-1);return{monolithError:String(e),idbMs:null};}
    }else{
      const area=createPrivateStorage(indexedDB);
      await area.set({__p1a_mono:activeDb});
      for(let i=0;i<reps;i++){
        activeDb.providerItems[sampleKey].ownership=i%2?'subscription':'owned';
        const t0=performance.now();
        await area.set({__p1a_mono:activeDb});
        monoMs.push(performance.now()-t0);
      }
      await area.remove('__p1a_mono');
    }
    // Native record-level IndexedDB 1-row update
    const idb=await openIdbRecords('p1a-bench-records');
    try{
      const rows=Object.values(activeDb.providerItems);
      for(let off=0;off<rows.length;off+=2000){
        await new Promise((res,rej)=>{const tx=idb.transaction('providerItems','readwrite'),st=tx.objectStore('providerItems');for(const row of rows.slice(off,off+2000))st.put(row);tx.oncomplete=res;tx.onerror=()=>rej(tx.error);});
      }
      const sample=rows[0];
      for(let i=0;i<reps;i++){
        const updated={...sample,ownership:i%2?'subscription':'owned'};
        const t0=performance.now();
        await new Promise((res,rej)=>{const tx=idb.transaction('providerItems','readwrite');tx.objectStore('providerItems').put(updated);tx.oncomplete=res;tx.onerror=()=>rej(tx.error);});
        idbMs.push(performance.now()-t0);
      }
    }finally{idb.close();await new Promise(res=>{const d=indexedDB.deleteDatabase('p1a-bench-records');d.onsuccess=d.onerror=d.onblocked=res;});}
    return{monolith1RowMs:stats(monoMs),nativeIdb1RowMs:stats(idbMs),idbSpeedupX:+(stats(monoMs).median/Math.max(0.01,stats(idbMs).median)).toFixed(1),heapMb:heapMb()};
  },
  async render50(){
    const mount=document.querySelector('#mount');
    const rows=Object.values(activeDb.providerItems).slice(0,50);
    const t0=performance.now();
    const frag=document.createDocumentFragment();
    for(const r of rows){const li=document.createElement('li');li.textContent=r.title+' — '+r.provider+' ('+r.ownership+')';frag.append(li);}
    mount.replaceChildren(frag);
    return{render50Ms:+(performance.now()-t0).toFixed(2)};
  },
  async messagingCeiling(){
    const results=[];
    for(const mb of [1,8,16,32,48,60,64,65]){
      const payload='x'.repeat(mb*1024*1024);
      try{
        const t0=performance.now();
        const r=await chrome.runtime.sendMessage({type:'PHASE1A_ECHO',payload});
        results.push({mb,ok:r?.ok===true,ms:+(performance.now()-t0).toFixed(1)});
      }catch(e){
        results.push({mb,ok:false,error:String(e.message??e).slice(0,120)});
        break;
      }
    }
    return results;
  },
  async lifecycle(){
    // BL-1..7: cert persistence across reload, corrupt fallback, identical restore, clear, scheduling
    const checks={};
    const db=makeDb(500,77);
    const {createStorageWriter}=await import('./src/background/storage-writer.js');
    const {DATABASE_STORAGE_KEY}=await import('./src/lib/constants.js');
    const area=createPrivateStorage(indexedDB);
    const certArea=createPersistentCertificateArea(indexedDB);
    await area.set({[DATABASE_STORAGE_KEY]:db});
    const w1=createStorageWriter(area,Promise.resolve(),{cacheQuerySnapshots:true,certificateArea:certArea});
    await w1.getQueryDatabase();
    await new Promise(r=>setTimeout(r,30));
    checks.BL1_certPersisted=Boolean((await certArea.get(VALIDATION_CERTIFICATE_KEY))[VALIDATION_CERTIFICATE_KEY]);
    const w2=createStorageWriter(area,Promise.resolve(),{cacheQuerySnapshots:true,certificateArea:certArea});
    const st=[];await w2.getQueryDatabase({beginSpan:n=>{st.push(n);return()=>{};}});
    checks.BL2_restartCertHit=st.includes('certificate_hit')&&!st.includes('snapshot_validation');
    const cert=(await certArea.get(VALIDATION_CERTIFICATE_KEY))[VALIDATION_CERTIFICATE_KEY];
    await certArea.set({[VALIDATION_CERTIFICATE_KEY]:{...cert,validationVersion:'stale-v0'}});
    const st3=[];const w3=createStorageWriter(area,Promise.resolve(),{cacheQuerySnapshots:true,certificateArea:certArea});
    await w3.getQueryDatabase({beginSpan:n=>{st3.push(n);return()=>{};}});
    checks.BL3_upgradeInvalidatesCert=st3.includes('certificate_invalid')&&st3.includes('snapshot_validation');
    await certArea.set({[VALIDATION_CERTIFICATE_KEY]:'corrupt'});
    const st4=[];const w4=createStorageWriter(area,Promise.resolve(),{cacheQuerySnapshots:true,certificateArea:certArea});
    await w4.getQueryDatabase({beginSpan:n=>{st4.push(n);return()=>{};}});
    checks.BL4_corruptCertFallback=st4.includes('certificate_invalid')&&st4.includes('snapshot_validation');
    await w4.restoreDatabase(db);await new Promise(r=>setTimeout(r,30));
    checks.BL5_identicalRestoreRecertified=Boolean((await certArea.get(VALIDATION_CERTIFICATE_KEY))[VALIDATION_CERTIFICATE_KEY]);
    await w4.clearDatabase();
    checks.BL6_clearRemovesCert=(await certArea.get(VALIDATION_CERTIFICATE_KEY))[VALIDATION_CERTIFICATE_KEY]===undefined;
    // BL-7: production finishWorkAsync timing & MessageChannel scheduler
    let waits=0,waitMs=0;
    await finishWorkAsync((function*(){for(let i=0;i<15;i++){const e=performance.now()+9;while(performance.now()<e){}yield i;}})(),{budgetMs:8,onWait:w=>{waits++;waitMs+=w;}});
    checks.BL7_cooperativeScheduling={scheduler:defaultYieldScheduler,waits,waitMs:+waitMs.toFixed(2),bounded:waitMs<50};
    return checks;
  },
  free(){activeDb=null;activeFrozen=null;activeQueries=[];return{heapMb:heapMb()};}
};
`));

const temporary = await mkdtemp(join(tmpdir(), 'gl-phase1a-bench-'));
let child, driver, session, exited;
try {
  const profile = join(temporary, 'profile'), stage = join(temporary, 'ext');
  await mkdir(profile); await mkdir(stage);
  for (const [name, buf] of files) { const t = join(stage, name); await mkdir(dirname(t), { recursive: true }); await writeFile(t, buf); }
  const candidates = firefox ? [process.env.FIREFOX_BIN, 'C:/Program Files/Mozilla Firefox/firefox.exe'] : [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  if (firefox && process.platform === 'win32') {
    const loc = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], { windowsHide: true, encoding: 'utf8' }).trim();
    if (loc) candidates.push(join(loc, 'VFS/ProgramFiles/Firefox Package Root/firefox.exe'));
  }
  let binary;
  for (const p of candidates.filter(Boolean)) try { await access(p); binary = p; break; } catch {}
  const port = firefox ? await freePort() : 0;
  if (firefox) await writeFile(join(profile, 'user.js'), `user_pref("marionette.port",${port});\nuser_pref("extensions.update.enabled",false);\nuser_pref("toolkit.telemetry.enabled",false);\n`);
  child = spawn(binary, firefox
    ? ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank']
    : ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-extension-debugging', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'],
  { windowsHide: true, env: { ...process.env, ...(firefox ? { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } : {}) }, stdio: firefox ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
  exited = new Promise(r => child.once('exit', r));
  driver = firefox ? await firefoxMarionette(port, { timeoutMs: 300000 }) : chromePipe(child, { timeoutMs: 300000 });

  let baseUrl;
  if (firefox) {
    await driver.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { browserName: 'firefox' } } });
    await driver.send('WebDriver:SetTimeouts', { script: 300000 });
    const archive = join(temporary, 'ext.zip'); await writeFile(archive, runtimeZip(files));
    await driver.send('Addon:Install', { path: archive, temporary: true });
    await driver.send('Marionette:SetContext', { value: 'chrome' });
    const uuid = await driver.send('WebDriver:ExecuteScript', { script: 'return WebExtensionPolicy.getByID("galactic-library@galactichamster.com").extension.uuid;', args: [], newSandbox: true });
    baseUrl = `moz-extension://${uuid.value ?? uuid}/`;
    await driver.send('Marionette:SetContext', { value: 'content' });
    await driver.send('WebDriver:Navigate', { url: baseUrl + 'phase1a-bench.html' });
  } else {
    const inst = await driver.send('Extensions.loadUnpacked', { path: stage });
    baseUrl = `chrome-extension://${inst.id}/`;
    const t = await driver.send('Target.createTarget', { url: baseUrl + 'phase1a-bench.html' });
    session = (await driver.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId;
    await driver.send('Runtime.enable', {}, session);
  }

  async function ev(expr) {
    if (firefox) {
      const r = await driver.send('WebDriver:ExecuteAsyncScript', { script: `(async()=>{return await (${expr});})().then(arguments[arguments.length-1],e=>arguments[arguments.length-1]({__err:String(e)}));`, args: [], newSandbox: false });
      const v = Object.hasOwn(r, 'value') ? r.value : r;
      if (v?.__err) throw Error(v.__err);
      return v;
    }
    const r = await driver.send('Runtime.evaluate', { expression: `(async()=>{return await (${expr});})()`, awaitPromise: true, returnByValue: true }, session);
    if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  }

  for (let i = 0; i < 60; i++) { if (await ev('Boolean(globalThis.__p1a)')) break; await pause(100); }
  const info = await ev('globalThis.__p1a.info()');
  const lifecycle = await ev('globalThis.__p1a.lifecycle()');
  const messagingCeiling = await ev('globalThis.__p1a.messagingCeiling()');
  const bySize = [];
  for (const size of sizes) {
    const built = await ev(`globalThis.__p1a.build(${size})`);
    const valCert = await ev(`globalThis.__p1a.validateAndCert(${reps})`);
    const match = await ev(`globalThis.__p1a.matching(${reps})`);
    const store = await ev(`globalThis.__p1a.storage(${Math.min(reps, size >= 50000 ? 3 : reps)}, ${firefox})`);
    const render = await ev('globalThis.__p1a.render50()');
    await ev('globalThis.__p1a.free()');
    bySize.push({ size, built, valCert, match, store, render });
    console.log(`[${firefox ? 'Firefox' : 'Chrome'}] ${size}: val=${valCert.validationMs.median}ms cert=${valCert.certVerifyMs.median}ms matchCold=${match.coldMs}ms matchWarm=${match.warmMs.median}ms mono=${store.monolith1RowMs?.median ?? store.monolithError}ms idb=${store.nativeIdb1RowMs?.median}ms bytes=${(built.jsonBytes/1048576).toFixed(2)}MiB`);
  }
  const report = { browser: firefox ? 'Firefox' : 'Chrome', generatedAt: new Date().toISOString(), reps, info, lifecycle, messagingCeiling, bySize };
  await writeFile(outFile, JSON.stringify(report, null, 2) + '\n');
  console.log(`Saved ${outFile}`);
} finally {
  if (firefox && driver) try { await driver.send('Marionette:Quit', { flags: ['eForceQuit'] }); } catch {}
  child?.kill(); driver?.close?.(); if (exited) await exited;
  const t = resolve(temporary), b = resolve(tmpdir());
  if (t.startsWith(b + sep) && t.slice(b.length + 1).startsWith('gl-phase1a-bench-')) await rm(t, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
