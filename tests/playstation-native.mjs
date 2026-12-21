// Install the packaged PlayStation importer with synthetic page-owned requests only.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {access,mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve,sep,dirname} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {chromePipe,freePort,firefoxMarionette} from './native-protocol.mjs';
import {createRelease,runtimeZip} from '../scripts/release.mjs';
const firefox=process.argv.includes('--firefox'),release=await createRelease(undefined,undefined,firefox?'firefox':'chrome'),files=new Map(release.files);
const server=createServer((req,res)=>{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><body><button id="load" onclick="loadPurchases()">Load synthetic purchases</button></body></html>');});
await new Promise(done=>server.listen(0,'127.0.0.1',done));const origin='http://127.0.0.1:'+server.address().port;
const manifest=JSON.parse(files.get('manifest.json'));for(const entry of manifest.content_scripts)entry.matches=entry.matches.map(pattern=>pattern==='https://library.playstation.com/*'?'http://127.0.0.1/*':pattern);
manifest.host_permissions.push('http://127.0.0.1/*');files.set('manifest.json',Buffer.from(JSON.stringify(manifest)));
for(const path of ['src/providers/playstation-capture.js','src/providers/playstation-content.js','src/background/service-worker.js'])files.set(path,Buffer.from(files.get(path).toString().replaceAll("'https://library.playstation.com'",JSON.stringify(origin))));
files.set('src/providers/playstation-capture.js',Buffer.from(`
window.fixtureCount=60;window.fixtureActor='synthetic-account';window.fixtureStatus=200;window.fixtureRequests=0;
const endpoint='https://web.np.playstation.com/api/graphql/v1/op';
window.fetch=async(input,options={})=>{
  window.fixtureRequests++;const url=new URL(input),operation=url.searchParams.get('operationName'),v=JSON.parse(url.searchParams.get('variables'));
  if(operation==='getProfileOracle'){
    if(options.headers?.['apollographql-client-name']!=='FixtureLibrary'||options.headers?.['apollographql-client-version']!=='1.2.3')return new Response('{}',{status:400});
    return new Response(JSON.stringify({data:{oracleUserProfileRetrieve:{accountId:window.fixtureActor,onlineId:'private-online'}}}));
  }
  const count=window.fixtureCount,offset=v.start,rows=Array.from({length:Math.max(0,Math.min(v.size,count-offset))},(_,j)=>{const i=offset+j;return {productId:'synthetic-product-'+(i===1?0:i),titleId:'synthetic-title-'+i,name:'Synthetic game '+i,platform:i<2?'PS5':'PS4',membership:i===58?'PS_PLUS':'NONE',isTrial:i===59,isActive:true};});
  return new Response(JSON.stringify({data:{purchasedTitlesRetrieve:{games:rows,pageInfo:{offset,size:rows.length,isLast:offset+v.size>=count}}}}),{status:window.fixtureStatus});
};
window.loadPurchases=async()=>{for(const operation of ['getProfileOracle','getPurchasedGameList']){
 const u=new URL(endpoint);u.search=new URLSearchParams({operationName:operation,variables:JSON.stringify(operation==='getProfileOracle'?{}:{start:0,size:24,isActive:true,platform:['ps4','ps5'],sortBy:'ACTIVE_DATE',sortDirection:'desc'}),extensions:JSON.stringify({persistedQuery:{version:1,sha256Hash:(operation==='getProfileOracle'?'a':'b').repeat(64)}})});
 await fetch(u.href,{headers:operation==='getProfileOracle'?{'Content-Type':'application/json','apollographql-client-name':'FixtureLibrary','apollographql-client-version':'1.2.3'}:{'Content-Type':'application/json'}});
}};
`+files.get('src/providers/playstation-capture.js').toString()));
files.set('src/providers/playstation-content.js',Buffer.from(files.get('src/providers/playstation-content.js').toString()+"\ndocument.documentElement.dataset.testReportUrl=chrome.runtime.getURL('test-report.html');"));
files.set('test-report.html',Buffer.from('<html><body><script type="module" src="test-report.js"></script></body></html>'));
files.set('test-report.js',Buffer.from(`
import {createBackup,parseBackup} from './src/lib/storage.js';
try {const r=await chrome.runtime.sendMessage({type:'LIBRARY_STORAGE_OPERATION',operation:'getDatabase',args:[]});if(!r.ok)throw Error(r.error);const d=r.result,items=Object.values(d.providerItems),p=d.providerProfiles[d.providers.playstation.activeProfileId];
 const restored=parseBackup(createBackup(d));document.documentElement.dataset.result=JSON.stringify({records:items.length,owned:items.filter(i=>i.ownership==='owned').length,unknown:items.filter(i=>i.ownership==='unknown').length,subscriptions:items.filter(i=>i.ownership==='subscription').length,refs:new Set(items.map(i=>i.recordRef)).size,history:Object.keys(d.providerHistory).length,source:items[0].metadata.source,binding:p.sourceAccountFingerprint===undefined&&p.accountBinding?.status==='verified'&&p.accountBinding.strength==='legacy-console'?p.accountBinding.hmac.length:0,backupBinding:restored.providerProfiles[p.profileId].accountBinding?.status,roundTrip:(x=>{const c=structuredClone(x);for(const q of Object.values(c.providerProfiles)){delete q.accountBinding;delete q.sourceAccountFingerprint;}return JSON.stringify(c);})(restored)===(x=>{const c=structuredClone(x);for(const q of Object.values(c.providerProfiles)){delete q.accountBinding;delete q.sourceAccountFingerprint;}return JSON.stringify(c);})(d),snapshot:d.providers.playstation.snapshotValidation.itemCount});
}catch(error){document.documentElement.dataset.result=JSON.stringify({error:error.message});}`));
const temporary=await mkdtemp(join(tmpdir(),'gl-playstation-native-'));let child,driver,session,exited;
try{
  const profile=join(temporary,'profile'),stage=join(temporary,'extension');await mkdir(profile);await mkdir(stage);
  for(const [name,bytes]of files){const target=join(stage,name);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes);}
  const candidates=firefox?[process.env.FIREFOX_BIN,'C:/Program Files/Mozilla Firefox/firefox.exe']:[process.env.CHROME_BIN,'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  if(firefox&&process.platform==='win32'){const location=execFileSync('powershell.exe',['-NoProfile','-Command','(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'],{windowsHide:true,encoding:'utf8'}).trim();if(location)candidates.push(join(location,'VFS/ProgramFiles/Firefox Package Root/firefox.exe'));}
  let binary;for(const path of candidates.filter(Boolean))try{await access(path);binary=path;break;}catch{}if(!binary)throw Error('Set CHROME_BIN or FIREFOX_BIN.');
  const port=firefox?await freePort():0;if(firefox)await writeFile(join(profile,'user.js'),`user_pref("marionette.port",${port});\nuser_pref("extensions.update.enabled",false);\nuser_pref("toolkit.telemetry.enabled",false);\nuser_pref("network.captive-portal-service.enabled",false);\n`);
  child=spawn(binary,firefox?['--headless','--no-remote','--profile',profile,'--marionette','--remote-allow-system-access','about:blank']:['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--enable-unsafe-extension-debugging','--remote-debugging-pipe',`--user-data-dir=${profile}`,'about:blank'],{windowsHide:true,stdio:firefox?['ignore','pipe','pipe']:['ignore','pipe','pipe','pipe','pipe']});
  exited=new Promise(done=>child.once('exit',done));child.on('error',()=>{});driver=firefox?await firefoxMarionette(port):chromePipe(child);
  if(firefox){await driver.send('WebDriver:NewSession',{capabilities:{alwaysMatch:{browserName:'firefox'}}});const archive=join(temporary,'extension.zip');await writeFile(archive,runtimeZip(files));await driver.send('Addon:Install',{path:archive,temporary:true});
    await driver.send('Marionette:SetContext',{value:'chrome'});
    const granted=await driver.send('WebDriver:ExecuteAsyncScript',{script:'const done=arguments[arguments.length-1];const {ExtensionPermissions}=ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");ExtensionPermissions.add(arguments[0],{permissions:[],origins:["http://127.0.0.1/*"]},WebExtensionPolicy.getByID(arguments[0]).extension).then(()=>done(true),error=>done({error:error.message}));',args:['galactic-library@galactichamster.com'],newSandbox:true});assert.equal(granted.value??granted,true);
    await driver.send('Marionette:SetContext',{value:'content'});
  }else await driver.send('Extensions.loadUnpacked',{path:stage});
  async function evaluate(script){
    if(firefox){const r=await driver.send('WebDriver:ExecuteAsyncScript',{script:'(async()=>{'+script+'})().then(arguments[arguments.length-1],e=>arguments[arguments.length-1]({error:String(e)}));',args:[],newSandbox:false});const value=Object.hasOwn(r,'value')?r.value:r;assert(!value?.error,value?.error);return value;}
    const r=await driver.send('Runtime.evaluate',{expression:'(async()=>{'+script+'})()',awaitPromise:true,returnByValue:true},session);assert(!r.exceptionDetails,JSON.stringify(r.exceptionDetails));return r.result.value;
  }
  async function navigate(url){if(firefox)await driver.send('WebDriver:Navigate',{url});else{const t=await driver.send('Target.createTarget',{url});session=(await driver.send('Target.attachToTarget',{targetId:t.targetId,flatten:true})).sessionId;await driver.send('Runtime.enable',{},session);}}
  async function wait(script,message){for(let i=0;i<250;i++){const v=await evaluate(script);if(v)return v;await pause(100);}const state=await evaluate('return {url:location.href,ready:document.readyState,status:document.querySelector("#galactic-library-playstation-importer")?.shadowRoot?.querySelector("[data-import-status]")?.textContent};');throw Error(message+' '+JSON.stringify(state));}
  await navigate(origin+'/recently-purchased');await wait('return !!document.querySelector("#galactic-library-playstation-importer")?.shadowRoot?.querySelector("[data-profile-label]");','Nintendo panel missing');
  const root='document.querySelector("#galactic-library-playstation-importer").shadowRoot';
  await evaluate(`const s=${root};s.querySelector('[data-profile-label]').value='Personal';s.querySelector('[data-profile-label]').dispatchEvent(new Event('input'));s.querySelector('[data-profile-confirm]').checked=true;s.querySelector('[data-mode=full]').click();return true;`);
  await wait(`const s=${root};return !s.querySelector('[data-mode=full]').disabled&&/finish loading/.test(s.querySelector('[data-import-status]').textContent);`,'Unloaded purchases were not rejected');
  await evaluate('await loadPurchases();await new Promise(r=>setTimeout(r,50));return true;');
  for(const mode of ['full','incremental']){
    await evaluate(`const s=${root};s.querySelector('[data-mode=${mode}]').click();return true;`);
    await wait(`const s=${root};return !s.querySelector('[data-mode=full]').disabled&&s.querySelector('[data-import-status]').textContent.includes('Saved 60 checked titles');`,'Complete import/quick update did not commit');
  }
  await evaluate('window.fixtureCount=59;return true;');await evaluate(`const s=${root};s.querySelector('[data-mode=full]').click();return true;`);
  await wait(`const s=${root};return !s.querySelector('[data-mode=full]').disabled&&s.querySelector('[data-import-status]').textContent.includes('Saved 59 checked titles');`,'Additive reimport did not finish');
  await evaluate("window.fixtureActor='synthetic-other-account';return true;");await evaluate(`const s=${root};s.querySelector('[data-mode=full]').click();return true;`);
  await wait(`const s=${root};return !s.querySelector('[data-mode=full]').disabled&&/account or library changed/.test(s.querySelector('[data-import-status]').textContent);`,'Account switch was not blocked');
  const reportUrl=await evaluate('return document.documentElement.dataset.testReportUrl;');await navigate(reportUrl);
  const result=JSON.parse(await wait('return document.documentElement?.dataset.result;','Committed database report unavailable'));
  assert.equal(result.error,undefined);assert.equal(result.records,60);assert.equal(result.refs,60);assert.equal(result.owned,58);assert.equal(result.unknown,1);assert.equal(result.subscriptions,1);assert.equal(result.history,0);assert.equal(result.binding,64,'keyed console binding');assert.equal(result.backupBinding,'needs-reverify','backup carries no console account value');assert.equal(result.roundTrip,true);assert.equal(result.snapshot,59);assert.equal(result.source,'playstation-web-purchased-library');
  console.log('PASS '+(firefox?'Firefox':'Chrome')+' packaged PlayStation: client context, 3-page traversal, 60 rows/59 products, progress, account consent, full/quick/additive reimport, switch rejection, real worker save and backup round trip.');

}finally{
  if(firefox&&driver)try{await driver.send('Marionette:Quit',{flags:['eForceQuit']});}catch{}child?.kill();driver?.close?.();if(exited)await exited;await new Promise(done=>server.close(done));
  const target=resolve(temporary),base=resolve(tmpdir());if(target.startsWith(base+sep)&&target.slice(base.length+1).startsWith('gl-playstation-native-'))await rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
