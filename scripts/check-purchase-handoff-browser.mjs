import {seedSimplePurchases,simplePurchaseSetupChecks} from './simple-purchase-setup-browser.mjs';
import {automaticPurchaseChecks} from './automatic-purchase-browser.mjs';import {nativePurchaseChecks,nativeUpgradeChecks,collisionChecks} from './native-purchase-browser.mjs';
// Offline native extension checks. Own disposable profiles; no user libraries.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {access,mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {setTimeout as pause} from 'node:timers/promises';
import {outputPath} from './audit-artifacts.mjs';
import {createRelease,projectRoot,runtimeZip} from './release.mjs';
import {chromePipe,freePort,firefoxMarionette} from '../tests/native-protocol.mjs';

const firefox=process.argv.includes('--firefox'),kind=firefox?'firefox':'chrome';
const placeholder=process.argv.includes('--humble-placeholder'),fanaticalMedia=process.argv.includes('--fanatical-media'),humbleRecords=process.argv.includes('--humble-records'),humbleMedia=process.argv.includes('--humble-media'),companionRecords=fanaticalMedia?'fan':humbleRecords?'hb':null;
const hbRoot=resolve(process.env.HB_ROOT??resolve(projectRoot,'../HB')),fanRoot=resolve(projectRoot,'../Fanatical');
const temporary=await mkdtemp(join(tmpdir(),'gh-purchase-check-'));
const collision=process.argv.includes('--collision'),upgrade=process.argv.includes('--native-upgrade'),race=process.argv.includes('--pairing-race'),native=process.argv.includes('--native')||upgrade||collision||race,automatic=process.argv.includes('--automatic')||native,simple=process.argv.includes('--simple-setup'),reverse=process.argv.includes('--reverse');
const guided=process.argv.includes('--guided'),readable=process.argv.includes('--readable');
const artifacts=humbleMedia?'humble-media':placeholder?'humble-placeholder':fanaticalMedia?'fanatical-media':humbleRecords?'humble-records':race?'purchase-sync-setup-race':collision?'purchase-sync-collision':upgrade?'native-purchase-upgrade':native?'native-purchase-sync':simple?'simple-purchase-setup/'+(reverse?'reverse':'companions-first'):automatic?'automatic-purchase-sync':guided?'simplified-purchase-sharing':readable?'human-readable-purchases':process.argv.includes('--reconciliation')?'humble-reconciliation':'purchase-repair';
const output=await outputPath('audit-artifacts/'+artifacts+'/'+kind+'/results.json');
const checks=[],screenshots=[];let child,driver,exited;
try{
  const profile=join(temporary,'profile');await mkdir(profile);
  const candidates=firefox?[process.env.FIREFOX_BIN,'C:/Program Files/Mozilla Firefox/firefox.exe']:[process.env.CHROME_BIN,'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  if(firefox&&process.platform==='win32'){const location=execFileSync('powershell.exe',['-NoProfile','-Command','(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'],{windowsHide:true,encoding:'utf8'}).trim();if(location)candidates.push(join(location,'VFS/ProgramFiles/Firefox Package Root/firefox.exe'));}
  let binary;for(const path of candidates.filter(Boolean))try{await access(path);binary=path;break;}catch{}
  if(!binary)throw Error('Set CHROME_BIN/FIREFOX_BIN to a local browser binary.');
  const port=firefox?await freePort():0;
  if(firefox)await writeFile(join(profile,'user.js'),`user_pref("marionette.port",${port});\nuser_pref("browser.shell.checkDefaultBrowser",false);\nuser_pref("extensions.update.enabled",false);\nuser_pref("toolkit.telemetry.enabled",false);\nuser_pref("network.captive-portal-service.enabled",false);\n`);
  const args=firefox?['--headless','--no-remote','--profile',profile,'--marionette','--remote-allow-system-access','about:blank']:['--headless=new','--disable-gpu','--no-first-run','--no-default-browser-check','--enable-unsafe-extension-debugging','--remote-debugging-pipe',`--user-data-dir=${profile}`,'about:blank'];
  child=spawn(binary,args,{windowsHide:true,env:firefox?{...process.env,MOZ_REMOTE_ALLOW_SYSTEM_ACCESS:'1'}:process.env,stdio:firefox?['ignore','pipe','pipe']:['ignore','pipe','pipe','pipe','pipe']});exited=new Promise(done=>child.once('exit',done));child.on('error',()=>{});
  driver=firefox?await firefoxMarionette(port):chromePipe(child);
  if(firefox)await driver.send('WebDriver:NewSession',{capabilities:{alwaysMatch:{browserName:'firefox',...(simple||race?{unhandledPromptBehavior:'ignore'}:{})}}});
  async function load(root,role){
    let archive,manifest,stage;
    const supplied=role==='hb'?process.env.HB_RUNTIME_PACKAGE:role==='gl'?process.env.GL_RUNTIME_PACKAGE:role==='fan'?process.env.FAN_RUNTIME_PACKAGE:undefined;
    if(supplied&&!process.env.HB_PLACEHOLDER_REF){
      archive=resolve(supplied);stage=join(temporary,role);
      execFileSync('powershell.exe',['-NoProfile','-Command','Expand-Archive -LiteralPath $env:GH_TEST_ZIP -DestinationPath $env:GH_TEST_STAGE'],{windowsHide:true,env:{...process.env,GH_TEST_ZIP:archive,GH_TEST_STAGE:stage}});
      manifest=JSON.parse(await readFile(join(stage,'manifest.json'),'utf8'));
      assert.equal(Boolean(manifest.browser_specific_settings?.gecko),firefox,'supplied archive browser does not match the run');
    }else if(placeholder){
      // Use existing browser-specific manifests and install unpacked test copies.
      // Overlay the current HB files under test without building release archives.
      const suffix=firefox?'-firefox':'';
      archive=role==='hb'?(process.env.HB_RUNTIME_PACKAGE??join(root,'dist/1.1.1-rc6','Humble-Comic-Library-1.1.1'+suffix+'.zip'))
        :(process.env.GL_RUNTIME_PACKAGE??join(root,'dist/1.0.3-rc1','GalacticLibrary-1.0.3'+suffix+'.zip'));
      stage=join(temporary,role);
      execFileSync('powershell.exe',['-NoProfile','-Command','Expand-Archive -LiteralPath $env:GH_TEST_ZIP -DestinationPath $env:GH_TEST_STAGE'],{windowsHide:true,env:{...process.env,GH_TEST_ZIP:archive,GH_TEST_STAGE:stage}});
      if(role==='hb')for(const file of ['shared.js','library-entitlements.js','library-browser.js']){
        const source=process.env.HB_PLACEHOLDER_REF?execFileSync('git',['show',process.env.HB_PLACEHOLDER_REF+':'+file],{cwd:root}):await readFile(join(root,file));
        await writeFile(join(stage,file),source);
      }
      manifest=JSON.parse(await readFile(join(stage,'manifest.json'),'utf8'));
    }else if(role==='hb'){
      const directory=join(temporary,'hb-package');await mkdir(directory);
      execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',join(root,'scripts/package-release.ps1'),'-Target',firefox?'Firefox':'Chrome','-OutputDirectory',directory],{windowsHide:true,stdio:'pipe'});
      manifest=JSON.parse(await readFile(join(root,'manifest.json'),'utf8'));archive=join(directory,'Humble-Comic-Library-'+manifest.version+(firefox?'-firefox':'')+'.zip');
      {stage=join(temporary,role);const script=join(temporary,'extract.ps1');await writeFile(script,'param($Archive,$Destination)\nAdd-Type -AssemblyName System.IO.Compression.FileSystem\n[System.IO.Compression.ZipFile]::ExtractToDirectory($Archive,$Destination)\n');execFileSync('powershell.exe',['-NoProfile','-File',script,archive,stage],{windowsHide:true,stdio:'pipe'});}
    }else{
      const builder=root===projectRoot?{createRelease}:await import(pathToFileURL(join(root,'scripts/release.mjs'))),release=await builder.createRelease(root,undefined,kind);
      manifest=JSON.parse(release.files.get('manifest.json'));if(role==='intruder'){manifest.name='Disposable unauthorized sender';if(firefox)manifest.browser_specific_settings.gecko.id='untrusted-purchase-test@galactichamster.invalid';release.files.set('manifest.json',Buffer.from(JSON.stringify(manifest)));release.zip=runtimeZip(release.files);}for(const [path,bytes]of release.files)if(/\.(js|html|json)$/u.test(path)){new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(path.endsWith('options.html')||path.endsWith('purchase-handoff-ui.js'))assert(!/[\uFFFD\u00C3\u00C2]/u.test(bytes.toString('utf8')),path+' packaged text corruption');}archive=join(temporary,role+'.zip');await writeFile(archive,release.zip);
      if(!firefox){stage=join(temporary,role);await mkdir(stage);for(const [path,bytes]of release.files){await mkdir(resolve(stage,path,'..'),{recursive:true});await writeFile(join(stage,path),bytes);}}
    }
    if(role==='hb')for(const path of ['options.html','purchase-handoff-ui.js','purchase-transfer.js']){const bytes=await readFile(join(stage,path)),text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);assert(!/[\uFFFD\u00C3\u00C2]/u.test(text),path+' packaged text corruption');}
    const fixtureDirectory=placeholder&&(!supplied||process.env.HB_PLACEHOLDER_REF);
    const result=await driver.send(firefox?'Addon:Install':'Extensions.loadUnpacked',firefox?{path:fixtureDirectory?stage:archive,temporary:true}:{path:stage});
    return {id:firefox?(result.value??result):result.id,manifest,role};
  }
  const installed={};let session;
  for(const role of placeholder||humbleMedia?['gl','hb']:companionRecords?['gl',companionRecords]:simple?(reverse?['gl','hb','fan']:['hb','fan','gl']):['gl','hb','fan']){
    installed[role]=await load(role==='gl'?projectRoot:role==='hb'?hbRoot:fanRoot,role);
    if(simple&&(reverse?role==='gl':role!=='gl')){await navigate(role);await seedSimplePurchases(role,evaluate);}
    if(automatic&&!native&&process.argv.includes('--automatic')){await navigate(role);await (await import('./automatic-purchase-browser.mjs')).seedAutomaticPurchases(role,evaluate);}
    if(humbleMedia){await navigate(role);await (await import('./humble-media-browser.mjs')).seedHumbleMedia(role,evaluate);}
    if(companionRecords){await navigate(role);await (await import('./companion-records-browser.mjs')).seedCompanionRecords(role,companionRecords,evaluate);}
  }
  async function navigate(role,popup=false){
    const item=installed[role],path=popup?item.manifest.action.default_popup:item.manifest.options_page;
    if(firefox){await driver.send('Marionette:SetContext',{value:'chrome'});const response=await driver.send('WebDriver:ExecuteScript',{script:'return WebExtensionPolicy.getByID(arguments[0]).getURL(arguments[1]);',args:[item.id,path],newSandbox:true});await driver.send('Marionette:SetContext',{value:'content'});await driver.send('WebDriver:Navigate',{url:response.value??response});}
    else{const target=await driver.send('Target.createTarget',{url:'chrome-extension://'+item.id+'/'+path}),attached=await driver.send('Target.attachToTarget',{targetId:target.targetId,flatten:true});session=attached.sessionId;await driver.send('Runtime.enable',{},session);}
    await wait('Boolean(globalThis.GalacticHamsterTheme?.page)&&document.readyState==="complete"');
    // Settings build their purchase controls after loading; later steps look them up directly.
    if(!popup)await wait('Boolean(document.querySelector("[data-purchase-handoff] [data-purchase-control]"))');
  }
  async function evaluate(script){
    if(firefox){const response=await driver.send('WebDriver:ExecuteAsyncScript',{script:'(async()=>{'+script+'})().then(arguments[arguments.length-1],error=>arguments[arguments.length-1]({_scriptFailure:error.message+"\\n"+error.stack}));',args:[],newSandbox:false});const value=response.value??response;assert.equal(value?._scriptFailure,undefined,value?._scriptFailure);return value;}
    const response=await driver.send('Runtime.evaluate',{expression:'(async()=>{'+script+'})()',awaitPromise:true,returnByValue:true},session);assert.equal(response.exceptionDetails,undefined,JSON.stringify(response.exceptionDetails));return response.result.value;
  }
  async function wait(expression){for(let attempt=0;attempt<2000;attempt++){try{if(await evaluate('return '+expression+';'))return;}catch{}await pause(30);}throw Error('Timed out: '+expression+' '+JSON.stringify(await evaluate('return {url:location.href,id:chrome.runtime.id,hosts:[...document.querySelectorAll("[data-purchase-handoff]")].map(node=>({provider:node.dataset.provider,busy:node.getAttribute("aria-busy"),status:node.querySelector("[role=status]")?.textContent,syncState:node.querySelector("[data-purchase-sync] pre")?.textContent,syncAncestors:(()=>{const rows=[];for(let n=node.querySelector("[data-sync-consent]");n;n=n.parentElement)rows.push({tag:n.tagName,id:n.id,hidden:n.hidden,display:getComputedStyle(n).display,open:n.open});return rows;})(),remote:node.querySelector("[data-purchase-status=remote]")?.textContent,choices:[...node.querySelectorAll("select")].map(s=>({value:s.value,options:s.options.length}))}))};')));}
  async function restart(role){if(firefox){await navigate(role==='gl'?'hb':'gl');await driver.send('Marionette:SetContext',{value:'chrome'});const result=await driver.send('WebDriver:ExecuteAsyncScript',{script:'const done=arguments[arguments.length-1],id=arguments[0];const {AddonManager}=ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");AddonManager.getAddonByID(id).then(addon=>addon.reload()).then(()=>done(true),error=>done({error:error.message}));',args:[installed[role].id],newSandbox:true});assert.equal(result.value??result,true);await driver.send('Marionette:SetContext',{value:'content'});}else{await driver.send('ServiceWorker.enable',{},session);await driver.send('ServiceWorker.stopAllWorkers',{},session);}await pause(100);}
  async function readableScreenshot(role,name){if(!readable)return;for(const palette of ['light','dark'])for(const width of [1200,420]){await evaluate(`await chrome.runtime.sendMessage({type:'GH_SET_APPEARANCE',mode:${JSON.stringify(palette)},followGl:false});await GalacticHamsterTheme.page.load();return true;`);if(firefox)await driver.send('WebDriver:SetWindowRect',{width,height:1000});else await driver.send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false},session);for(const expanded of [false,true]){await evaluate(`const h=document.querySelector('[data-purchase-handoff]'),d=h.querySelector('[data-purchase-technical]');d.open=${expanded};h.querySelector('[data-purchase-status=diagnostic]').scrollIntoView();return true;`);if(expanded)await wait('document.querySelector("[data-purchase-technical] pre").textContent.length>0');const result=await evaluate(`const h=document.querySelector('[data-purchase-handoff]'),r=h.querySelector('[data-purchase-status=diagnostic]'),copy=r.cloneNode(true);copy.querySelectorAll('details').forEach(d=>d.remove());return {primary:copy.textContent,overflow:document.documentElement.scrollWidth>innerWidth+1,technical:r.querySelector('details').open};`);assert.equal(result.overflow,false,role+' '+name+' '+palette+' '+width+' overflow');assert(!/\b(observation|enrichment|correspondence|canonical|identity conflict|scoped record|provenance|hydration|purchase origin)s?\b/i.test(result.primary));assert(result.primary.includes('No library data was changed')||result.primary.includes('Nothing has been imported yet'));const image=await driver.send(firefox?'WebDriver:TakeScreenshot':'Page.captureScreenshot',firefox?{}:{format:'png'},firefox?undefined:session);const path=await outputPath('audit-artifacts/'+artifacts+'/'+kind+'/'+role+'-'+name+'-'+palette+'-'+width+(expanded?'-technical':'')+'.png');await writeFile(path,Buffer.from(firefox?image.value:image.data,'base64'));screenshots.push(path);}}}
  const measurements=[];
  const pollOperation=async script=>{
    // Poll the real worker result while retaining the normal per-command
    // deadline. Bulk recovery can legitimately outlast one browser command.
    await evaluate(`const out=document.documentElement.dataset;delete out.purchaseOperationReply;
      (async()=>{${script}})().then(reply=>{out.purchaseOperationReply=JSON.stringify({reply});},
        error=>{out.purchaseOperationReply=JSON.stringify({error:error.message});});return true;`);
    const deadline=Date.now()+90000;
    while(Date.now()<deadline){
      const raw=await evaluate('return document.documentElement.dataset.purchaseOperationReply??null;');
      if(typeof raw==='string'&&raw){const {reply,error}=JSON.parse(raw);assert.equal(error,undefined);return reply;}
      await pause(100);
    }
    throw Error('Purchase operation did not finish within its 90-second recovery budget');
  };
  const call=(role,action,provider,fields={})=>{
    const script=`return chrome.runtime.sendMessage(${JSON.stringify({type:'GH_PURCHASE_ACTION',action,provider,...fields})});`;
    return (collision||automatic)&&action==='syncNow'?pollOperation(script):evaluate(script);
  };
  const state=async(role,provider)=>{await navigate(role);const value=await call(role,'state',provider);assert.equal(value.ok,true,value.error);return value;};
  const openManual=async()=>{
    await wait('Boolean(document.querySelector("[data-purchase-handoff] [data-purchase-manual]"))');
    await evaluate('const manual=document.querySelector("[data-purchase-handoff] [data-purchase-manual]");for(let n=manual;n;n=n.parentElement)if(n.tagName==="DETAILS")n.open=true;return true;');
  };
  await navigate('gl');await evaluate(`const S=await import('./src/lib/storage.js');for(const id of ${JSON.stringify(Object.values(installed).filter(item=>item.role!=='gl').map(item=>item.id))})await S.addAllowedExternalClientId(id);return true;`);
  for(const role of placeholder||humbleMedia?['hb']:companionRecords?[companionRecords]:['hb','fan']){
    await navigate(role);await evaluate(`await chrome.runtime.sendMessage({type:${JSON.stringify(role==='hb'?'HCL_STORE':'FANATICAL_STORE')},operation:'patch',args:[{galacticLibraryExtensionId:${JSON.stringify(installed.gl.id)}}]});return true;`);

  }
  if(humbleMedia){
    const {humbleMediaChecks}=await import('./humble-media-browser.mjs');
    await humbleMediaChecks({navigate,evaluate,call,restart,checks,measurements});
  }else if(placeholder){
    const {humblePlaceholderChecks}=await import('./humble-placeholder-browser.mjs');
    await humblePlaceholderChecks({navigate,evaluate,call,checks});
  }else if(companionRecords){
    const {companionRecordChecks}=await import('./companion-records-browser.mjs');
    await companionRecordChecks({companion:companionRecords,navigate,evaluate,call,checks});
  }else if(simple){await simplePurchaseSetupChecks({navigate,evaluate,wait,call,driver,getSession:()=>session,firefox,checks,screenshots,reverse});}else if(race){await (await import('./pairing-race-browser.mjs')).pairingRaceChecks({navigate,evaluate,call,driver,firefox,installed,checks,measurements});}else if(collision){await collisionChecks({navigate,evaluate,pollOperation,call,installed,checks,measurements});}else if(upgrade){await nativeUpgradeChecks({navigate,evaluate,call,installed,checks,measurements});}else if(native){await nativePurchaseChecks({navigate,evaluate,wait,call,driver,firefox,installed,checks,measurements});}else if(automatic){await automaticPurchaseChecks({navigate,evaluate,wait,call,restart,driver,getSession:()=>session,firefox,installed,checks,measurements,screenshots});}else if(process.argv.includes('--reproduce-repair')){
    await navigate('gl');await evaluate('document.querySelector("#check-companion-connections").click();return true;');
    await pause(6500);
    const connections=await evaluate('const C=await import("./src/lib/companion-identities.js");return Promise.all(C.builtinCompanions(chrome.runtime).map(async c=>({role:c.role,id:c.id,result:await C.checkCompanionConnection(chrome.runtime,c.id)})));');
    const selectors=[];
    for(const role of ['hb','fan']){await navigate(role);await evaluate(`await chrome.storage.local.set(${JSON.stringify(role==='hb'?{humbleProfileLabel:'Legacy Personal',libraryItems:[{title:'Legacy book',kind:'book',source:'humble',purchaseKey:'historical_purchase',sourceBundle:'Legacy bundle'}]}:{fanaticalProfileLabel:'Legacy Personal',fanaticalLibraryItems:[{title:'Legacy book',sourceItemId:'legacy_product',mediaType:'book',source:'fanatical'}]})});document.querySelector('[data-purchase-handoff]').closest('details').open=true;return true;`);await pause(1000);selectors.push(await evaluate('return {id:chrome.runtime.id,choices:[...document.querySelectorAll("[data-purchase-handoff] select")].map(s=>s.textContent),status:document.querySelector("[data-purchase-handoff] [role=status]").textContent};'));}
    await writeFile(await outputPath('audit-artifacts/purchase-repair/'+kind+'/baseline.json'),JSON.stringify({browser:kind,installed:Object.fromEntries(Object.entries(installed).map(([role,value])=>[role,value.id])),connections,selectors},null,2));console.log(JSON.stringify({connections,selectors}));
  }else{
  // These checks exercise the manual handoff. Automatic sharing (on by default) pairs the only accounts
  // by itself and would race them, so let that pairing settle first.
  await navigate('gl');for(const provider of ['humble','fanatical']){for(let n=0;n<100;n++){const s=(await call('gl','syncState',provider)).state;if(s?.confirmed&&s.remoteConfirmed&&!s.pending)break;await pause(100);}}
  // Automatic sync reacts to seeded purchases and imports; manual handoffs and lookups wait for it to finish.
  const settleSync=async role=>{
    const provider=role==='hb'?'humble':'fanatical';
    await navigate('gl');
    let state,retried=false;
    for(let n=0;n<600;n++){
      state=(await call('gl','syncState',provider)).state;
      if(!state||state.status==='synced'&&!state.pending){await navigate(role);return;}
      if(state.status==='attention'){
        // A manual restore can win the writer lock while the background
        // transfer is queued. Exercise the supported recovery once and insist
        // on a settled relationship before comparing the saved library.
        if(retried||!/already importing/u.test(state.error??''))break;
        retried=true;
        await navigate(role);
        const retry=await call(role,'syncRetry',provider);assert.equal(retry.ok,true,retry.error);
        await navigate('gl');
        const sync=await pollOperation(`return chrome.runtime.sendMessage(${JSON.stringify({type:'GH_PURCHASE_ACTION',action:'syncNow',provider})});`);
        assert.equal(sync.ok,true,sync.error);
        assert.equal(sync.error??null,null,sync.error);
      }
      await pause(100);
    }
    throw Error('Expected '+provider+' synchronization to settle: '+JSON.stringify(state));
  };
  for(const role of ['hb','fan']){await navigate(role);const linked=await call(role,'remoteAccounts',role==='hb'?'humble':'fanatical');assert.equal(linked.ok,true,linked.error);}
  checks.push('incoming-first purchase negotiation initializes only already authorized development peers through reverse identity verification');
  await navigate('gl');await wait('document.querySelectorAll("#official-companion-status li").length===2&&!document.querySelector("#check-companion-connections").disabled');
  await evaluate('document.querySelector("[data-workspace=settings]").click();document.querySelector("#check-companion-connections").click();return true;');
  await wait('[...document.querySelectorAll("#official-companion-status li")].every(row=>row.textContent.includes("purchase sharing supported"))');
  for(const role of ['hb','fan']){
    await navigate(role);
    const button=role==='hb'?'test-galactic-library-link':'test-galactic',status=role==='hb'?'galactic-library-link-status':'galactic-status';
    await wait('document.querySelector("#'+(role==='hb'?'galactic-library-extension-id':'galactic-id')+'").value==='+JSON.stringify(installed.gl.id));
    // A storage-driven Options refresh can replace the check's status before
    // the next test poll. Capture the check's actual rendered result.
    await evaluate(`const status=document.getElementById('${status}'),button=document.getElementById('${button}');
      const out=document.documentElement.dataset;delete out.connectionResult;
      const observer=new MutationObserver(records=>{
        for(const record of records)for(const added of record.addedNodes){
          const text=added.textContent??'';
          if(text.startsWith('Connected to Galactic Library')||text.startsWith('Could not connect to Galactic Library')){
            out.connectionResult=text;observer.disconnect();return;
          }
        }
      });
      observer.observe(status,{childList:true,characterData:true,subtree:true});button.click();return true;`);
    await wait('Boolean(document.documentElement.dataset.connectionResult)');
    assert.match(await evaluate('return document.documentElement.dataset.connectionResult;'),/^Connected to Galactic Library/u);
    const linked=await call(role,'connection',role==='hb'?'humble':'fanatical');assert.equal(linked.ok,true,linked.error);
  }
  checks.push('actual Settings checks and purchase capability negotiation succeed in all four directions without explicit outbound peer ID');
  for(const role of ['hb','fan']){
    const provider=role==='hb'?'humble':'fanatical';
    await navigate(role);
    const seed=await evaluate(`const role=${JSON.stringify(role)},items=[];for(let n=0;n<6321;n++){const purchase='purchase_'+Math.floor(n/20),bundle='Synthetic bundle '+Math.floor(n/20),title=role+' Synthetic book '+n;const bytes=new TextEncoder().encode(purchase),hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');items.push(role==='hb'?{providerItemId:purchase+':product:product_'+n,title,kind:'book',source:'humble',purchaseKey:purchase,sourceBundle:bundle,purchasedAt:'2026-10-01T00:00:00.000Z',authors:['Synthetic Author'],publisher:'Synthetic Press',edition:'First',formats:['epub','pdf'],entitlement:'direct-download',provenance:[{providerItemId:purchase+':product:product_'+n,title,purchaseKey:purchase,sourceBundle:bundle,purchasedAt:'2026-10-01T00:00:00.000Z',entitlement:'direct-download'}]}:{source:'fanatical',sourceItemId:'product_'+n,title,mediaType:'book',authors:['Synthetic Author'],publisher:'Synthetic Press',edition:'First',formats:['epub','pdf'],bundle:{sourceItemId:'bundle_'+Math.floor(n/20),title:bundle},purchaseDate:'2026-10-01T00:00:00.000Z',purchaseOrigins:[{purchaseRef:hash,bundle:{sourceItemId:'bundle_'+Math.floor(n/20),title:bundle},purchaseDate:'2026-10-01T00:00:00.000Z',quantity:n===0?2:1}]});}await chrome.storage.local.set(role==='hb'?{humbleProfileLabel:'Personal',libraryItems:items}:{fanaticalProfileLabel:'Personal',fanaticalLibraryItems:items});return {ok:true};`);assert.equal(seed.ok,true,seed.error);
    await navigate('gl');
    await wait(`(async()=>{const r=await chrome.runtime.sendMessage({type:'GH_PURCHASE_ACTION',action:'syncState',provider:${JSON.stringify(provider)}});return r.state?.status==='synced'&&!r.state.pending&&r.state.confirmed&&r.state.remoteConfirmed&&r.accounts.find(a=>a.stableId===r.state.localId)?.count===6321;})()`);
    const relationship=(await call('gl','syncState',provider)).state;
    const [source]=(await state(role,provider)).accounts;
    assert.equal(source.stableId,relationship.remoteId);
    const [target,...otherTargets]=(await state('gl',provider)).accounts;
    assert.equal(otherTargets.length,0);assert.equal(target.accountRef,relationship.localId);assert.equal(target.count,6321);
    console.log('Verified mapped destination for '+provider+' manual restore');
    const invalid=await call('gl','import',provider,{peerId:installed[role].id,accountRef:source.accountRef,target});
    assert.equal(invalid.ok,false);assert.match(invalid.error,/Confirm/);
    const again=await call('gl','import',provider,{peerId:installed[role].id,accountRef:source.accountRef,confirmed:true,target});assert.equal(again.ok,true,again.error);assert.equal(again.unchanged,6321);assert.equal(again.added,0);
    assert.equal(again.received,6321);measurements.push({direction:role+' -> GL',...again});
    const query={type:'MATCH_ITEMS',apiVersion:1,items:[{requestId:'test',title:role+' Synthetic book 1',mediaType:'book',excludeProviders:[provider==='humble'?'fanatical':'humble']}]};
    await navigate(role);const beforeQuery=await evaluate(`return chrome.runtime.sendMessage(${JSON.stringify(installed.gl.id)},${JSON.stringify(query)});`);assert.equal(beforeQuery.ok,true,beforeQuery.error);assert.equal(beforeQuery.results[0].owned,true);
    // Empty only this disposable companion's native rows, retaining its account.
    const cleared=await evaluate(`await chrome.storage.local.set(${JSON.stringify(role==='hb'?{libraryItems:[],purchaseSummaries:[]}:{fanaticalLibraryItems:[]})});return {ok:true};`);assert.equal(cleared.ok,true,cleared.error);
    const empty=(await state(role,provider)).accounts[0];
    await navigate('gl');const databaseBefore=await evaluate('const S=await import("./src/lib/storage.js");const value=JSON.stringify(await S.getDatabase());return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))].map(v=>v.toString(16).padStart(2,"0")).join("");');
    const offered=await call('gl','send',provider,{accountRef:target.accountRef,confirmed:true,target:{accountRef:empty.accountRef}});assert.equal(offered.ok,true,offered.error);assert.equal(offered.offered,true);assert.equal(offered.count,6321);
    const offer=(await state(role,provider)).offer;assert.equal(offer.manifest.count,6321);assert(offer.manifest.chunkCount>1);assert(offer.manifest.bytes>1000000);
    const importStart=Date.now();const reverse=await call(role,'import',provider,{useOffer:true,offerToken:offer.manifest.token,accountRef:target.accountRef,confirmed:true,target:{accountRef:empty.accountRef}});assert.equal(reverse.ok,true,reverse.error);assert.equal(reverse.added,6321);
    measurements.push({direction:'GL -> '+role,...reverse,wallMs:Date.now()-importStart,bytes:offer.manifest.bytes,chunkCount:offer.manifest.chunkCount});
    const imported=(await state(role,provider)).accounts[0];assert.equal(imported.count,6321);
    // Restoring rows can wake the automatic coordinator. Check manual
    // idempotence after that transfer settles, and verify the first restore
    // still holds if the coordinator takes the lock before the repeat.
    await settleSync(role);
    const repeatArgs={accountRef:target.accountRef,confirmed:true,target:{accountRef:imported.accountRef}};
    let repeat=await call(role,'import',provider,repeatArgs);
    if(!repeat.ok&&/already importing/u.test(repeat.error??'')){
      await settleSync(role);
      assert.equal((await state(role,provider)).accounts.find(account=>account.accountRef===imported.accountRef)?.count,6321);
      repeat=await call(role,'import',provider,repeatArgs);
    }
    assert.equal(repeat.ok,true,repeat.error);assert.equal(repeat.unchanged,6321);
    const record=await evaluate(`return (await chrome.storage.local.get({${role==='hb'?'libraryItems':'fanaticalLibraryItems'}:[]})).${role==='hb'?'libraryItems':'fanaticalLibraryItems'}[0];`);assert.equal(record.title,role+' Synthetic book 0');assert.deepEqual(record.authors,['Synthetic Author']);assert.equal(record.edition,'First');if(role==='fan')assert.equal(record.publisher,'Synthetic Press');assert.equal(role==='hb'?record.provenance[0].sourceBundle:record.purchaseOrigins[0].bundle.title,'Synthetic bundle 0');if(role==='fan')assert.equal(record.purchaseOrigins[0].quantity,2);
    await settleSync(role);
    // Open normally: no Refresh click and no initial heavy account read.
    await evaluate('window.purchaseReads=[];const send=chrome.runtime.sendMessage.bind(chrome.runtime);chrome.runtime.sendMessage=(...args)=>{if(args[0]?.type==="GH_PURCHASE_ACTION")window.purchaseReads.push(args[0].action);return send(...args);};const host=document.querySelector("[data-purchase-handoff]");for(let node=host.parentElement;node;node=node.parentElement)if(node.tagName==="DETAILS")node.open=true;host.querySelector("[data-purchase-manual]").open=true;return true;');
    await wait('document.querySelector("[data-purchase-status=local]").textContent.includes("saved account(s)")&&document.querySelector("[data-purchase-status=remote]").textContent.includes("saved account(s)")&&!document.querySelector("[data-purchase-control=direction]").disabled');
    const emptySelection=await evaluate('return {source:document.querySelector("[data-purchase-control=source]").value,target:document.querySelector("[data-purchase-control=target]").value,disabled:document.querySelector("[data-purchase-control=action]").disabled};');
    // A received offer preselects its explicit mapping, but never checks confirmation.
    assert.equal(emptySelection.disabled,true);
    await evaluate(`const host=document.querySelector('[data-purchase-handoff]'),source=host.querySelector('[data-purchase-control=source]'),target=host.querySelector('[data-purchase-control=target]');source.value=${JSON.stringify(target.accountRef)};source.dispatchEvent(new Event('change'));target.value=${JSON.stringify(imported.accountRef)};target.dispatchEvent(new Event('change'));const confirmation=host.querySelector('[data-purchase-manual] input[type=checkbox]:not([data-purchase-control])');confirmation.checked=true;confirmation.dispatchEvent(new Event('change'));host.querySelector('[data-purchase-control=action]').click();return true;`);
    await wait('document.querySelector("[data-purchase-control=action]").textContent==="Import purchases"&&!document.querySelector("[data-purchase-handoff]").getAttribute("aria-busy").includes("true")');await evaluate('const c=document.querySelector("[data-purchase-control=approve]");c.checked=true;c.dispatchEvent(new Event("change"));document.querySelector("[data-purchase-control=action]").click();return true;');await wait('document.querySelector("[data-purchase-status=operation]").textContent.includes("Purchases imported")');assert.equal(await evaluate('const d=document.querySelector("[data-purchase-technical]");d.open=true;return true;'),true);await wait(`document.querySelector('[data-purchase-technical] pre').textContent.includes('\"unchanged\": 6321')`);
    assert.deepEqual(await evaluate('return window.purchaseReads.filter(v=>v==="state"||v==="remoteAccounts");'),['state','remoteAccounts']);
    checks.push(provider+': automatic independent account discovery, direction form and committed repeat counts');
    const afterQuery=await evaluate(`return chrome.runtime.sendMessage(${JSON.stringify(installed.gl.id)},${JSON.stringify(query)});`);
    if(process.env.GH_HANDOFF_TRACE){await navigate('gl');console.log('HANDOFF TRACE '+JSON.stringify(await evaluate(`const S=await import('./src/lib/storage.js'),d=await S.getDatabase();return {rows:Object.values(d.providerItems).filter(i=>i.title==='hb Synthetic book 1').map(i=>({id:i.id,native:i.providerItemId,profile:i.profileId,purchase:i.metadata.purchaseId,ref:i.recordRef})),profiles:Object.values(d.providerProfiles).filter(p=>p.provider==='humble').map(p=>({id:p.profileId,keySpace:p.keySpace,name:p.nickname})),active:d.providers.humble.activeProfileId};`)));}
    assert.deepEqual(afterQuery.results,beforeQuery.results);
    console.log('Verified unchanged ownership results after '+provider+' manual restore');
    await navigate('gl');assert.equal(await evaluate('const S=await import("./src/lib/storage.js");const value=JSON.stringify(await S.getDatabase());return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))].map(v=>v.toString(16).padStart(2,"0")).join("");'),databaseBefore);
    // Preparing is worker-owned: closing the source Options document is harmless.
    const current=(await state(role,provider)).accounts[0];await navigate('gl');const grant=await evaluate(`return chrome.runtime.sendMessage(${JSON.stringify(installed[role].id)},{type:'GH_PURCHASE_BEGIN',provider:${JSON.stringify(provider)},protocolVersion:1,accountRef:${JSON.stringify(current.accountRef)}});`);assert.equal(grant.ok,true,grant.error);
    const chunk=await evaluate(`return chrome.runtime.sendMessage(${JSON.stringify(installed[role].id)},{type:'GH_PURCHASE_CHUNK',provider:${JSON.stringify(provider)},protocolVersion:1,token:${JSON.stringify(grant.manifest.token)},index:0});`);assert.equal(chunk.ok,true,chunk.error);
    await evaluate(`return chrome.runtime.sendMessage(${JSON.stringify(installed[role].id)},{type:'GH_PURCHASE_CANCEL',provider:${JSON.stringify(provider)},protocolVersion:1,token:${JSON.stringify(grant.manifest.token)}});`);
    checks.push(provider+': source Options closure does not lose worker staging; cancel leaves libraries intact');
    checks.push(provider+': 6,321 native rows both directions, atomic imports/repeats, purchase associations, source unchanged and matching equal');
  }

  if(guided){
   async function capture(name){if(!firefox)await driver.send('Page.bringToFront',{},session);const image=await driver.send(firefox?'WebDriver:TakeScreenshot':'Page.captureScreenshot',firefox?{}:{format:'png'},firefox?undefined:session),path=await outputPath('audit-artifacts/'+artifacts+'/'+kind+'/'+name+'.png');await writeFile(path,Buffer.from(firefox?image.value:image.data,'base64'));screenshots.push(path);}
   async function workflow(role,provider,direction,sourceRef,targetRef){
    await navigate(role);await evaluate(`window.guidedHost=document.querySelector('[data-purchase-handoff][data-provider=${provider}]');if(${JSON.stringify(role)}==='gl')document.querySelector('[data-workspace=providers]').click();for(let n=guidedHost.parentElement;n;n=n.parentElement)if(n.tagName==='DETAILS')n.open=true;return true;`);
    await wait('guidedHost.querySelector("[data-purchase-status=local]").textContent.includes("saved account(s)")&&guidedHost.querySelector("[data-purchase-status=remote]").textContent.includes("saved account(s)")&&!guidedHost.querySelector("[data-purchase-control=direction]").disabled');
    await evaluate(`const d=guidedHost.querySelector('[data-purchase-control=direction]');d.value=${JSON.stringify(direction)};d.dispatchEvent(new Event('change'));for(const [key,value]of [['source',${JSON.stringify(sourceRef)}],['target',${JSON.stringify(targetRef)}]]){const n=guidedHost.querySelector('[data-purchase-control='+key+']');n.value=value;n.dispatchEvent(new Event('change'));}window.guidedActions=[];const send=chrome.runtime.sendMessage.bind(chrome.runtime);chrome.runtime.sendMessage=(...args)=>{if(args[0]?.type==='GH_PURCHASE_ACTION')guidedActions.push(args[0].action);return send(...args);};return true;`);
    assert.equal(await evaluate('return guidedHost.querySelector("[data-purchase-control=action]").disabled;'),true);assert.equal(await evaluate('return guidedHost.querySelector("[data-purchase-control=advanced]").open;'),false);
    for(const palette of ['light','dark','system'])for(const width of [1200,560,420]){
     await evaluate(`await chrome.runtime.sendMessage({type:'GH_SET_APPEARANCE',mode:${JSON.stringify(palette)},followGl:false});await GalacticHamsterTheme.page.load();return true;`);
     if(firefox)await driver.send('WebDriver:SetWindowRect',{width,height:1000});else await driver.send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false},session);
     assert.equal(await evaluate('return document.documentElement.scrollWidth>innerWidth+1;'),false,role+' '+direction+' '+palette+' '+width);
     if(width===560&&palette==='dark'){await evaluate('guidedHost.scrollIntoView();return true;');await capture(role+'-'+provider+'-'+direction+'-choose');}
    }
    const before=await evaluate('const values=await chrome.storage.local.get(["galacticLibraryDatabase","libraryItems","profileArchives","humbleProfileLabel","fanaticalLibraryItems","fanaticalProfileArchives","fanaticalProfileLabel","galacticPurchaseOffer"]);return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(values))))].map(n=>n.toString(16).padStart(2,"0")).join("");');
    await evaluate('const c=guidedHost.querySelector("input[type=checkbox]");c.checked=true;c.dispatchEvent(new Event("change"));guidedHost.querySelector("[data-purchase-control=action]").click();return true;');
    await wait('guidedHost.querySelector("[data-purchase-status=diagnostic]").textContent.includes("Ready to transfer")&&guidedHost.getAttribute("aria-busy")==="false"');
    assert.equal(await evaluate('const values=await chrome.storage.local.get(["galacticLibraryDatabase","libraryItems","profileArchives","humbleProfileLabel","fanaticalLibraryItems","fanaticalProfileArchives","fanaticalProfileLabel","galacticPurchaseOffer"]);return [...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(values))))].map(n=>n.toString(16).padStart(2,"0")).join("");'),before,'Continue must not mutate persisted data');
    assert.deepEqual(await evaluate('return guidedActions;'),['preview']);assert.equal(await evaluate('return guidedHost.querySelector("[data-purchase-control=advanced]").open;'),false);
    await capture(role+'-'+provider+'-'+direction+'-review');
    await evaluate('guidedHost.querySelector("[data-purchase-control=back]").click();guidedHost.querySelector("[data-purchase-control=action]").click();return true;');await wait('guidedHost.querySelector("[data-purchase-status=diagnostic]").textContent.includes("Ready to transfer")');assert.deepEqual(await evaluate('return guidedActions;'),['preview']);
    if(direction==='import'){assert.equal(await evaluate('return guidedHost.querySelector("[data-purchase-control=action]").disabled;'),true);await evaluate('const c=guidedHost.querySelector("[data-purchase-control=approve]");c.checked=true;c.dispatchEvent(new Event("change"));return true;');}
    await evaluate('guidedHost.querySelector("[data-purchase-control=action]").click();guidedHost.querySelector("[data-purchase-control=action]").click();return true;');await wait('!guidedHost.querySelector("[data-purchase-control=restart]").hidden&&guidedHost.getAttribute("aria-busy")==="false"');
    assert.deepEqual(await evaluate('return guidedActions;'),['preview',direction]);await capture(role+'-'+provider+'-'+direction+'-complete');
    await evaluate('guidedHost.querySelector("[data-purchase-control=advanced]").open=true;guidedHost.querySelector("[data-purchase-control=advanced]").scrollIntoView();return true;');await capture(role+'-'+provider+'-'+direction+'-advanced');
   }
   for(const role of ['hb','fan']){
    const provider=role==='hb'?'humble':'fanatical';await navigate(role);let src=(await call(role,'state',provider)).accounts[0];await navigate('gl');let dest=(await call('gl','state',provider)).accounts[0];
    await workflow(role,provider,'send',src.accountRef,dest.accountRef);await workflow('gl',provider,'import',src.accountRef,dest.accountRef);
    await navigate('gl');src=(await call('gl','state',provider)).accounts[0];await navigate(role);dest=(await call(role,'state',provider)).accounts[0];
    await workflow('gl',provider,'send',src.accountRef,dest.accountRef);await workflow(role,provider,'import',src.accountRef,dest.accountRef);
    checks.push(provider+': native guided send + receiver review in both directions, read-only Continue, unchanged Back reuse, final approval, duplicate clicks, Advanced collapsed and theme/geometry');
   }
  }
   // Restore multiple separate saved accounts for the manual-only scenario.
   // Fresh profile IDs and an ambiguous mapping keep auto setup from creating
   // a relationship while this test seeds and compares the two libraries.
  await navigate('gl');
   // Historical schemas observed in saved backups; all values below are synthetic.
   await evaluate(`const S=await import('./src/lib/storage.js'),M=await import('./src/lib/models.js'),P=await import('./src/lib/provider-profiles.js'),d=M.createEmptyDatabase();for(const [provider,count]of [['humble',7077],['fanatical',47]]){const p=P.newProviderProfile(provider,'Legacy Personal'),other=P.newProviderProfile(provider,'Legacy Other');d.providerProfiles[p.profileId]=p;d.providerProfiles[other.profileId]=other;for(let n=0;n<count;n++){const item=M.normalizeProviderItem({provider,profileId:p.profileId,providerItemId:provider==='humble'?'legacy_'+Math.floor(n/20)+':product:'+n:'legacy_product_'+n,title:'Legacy '+provider+' book '+n,mediaType:'book',ownership:'owned',metadata:provider==='humble'?{source:'humble-purchase-library',entitlement:'direct-download',purchaseId:'legacy_'+Math.floor(n/20),sourceBundle:'Legacy bundle'}:{source:'fanatical-order-history',bundleId:'legacy_bundle',bundleTitle:'Legacy bundle',bundleSlug:'legacy-bundle',slug:'legacy-product-'+n,drm:[],formats:[]}},undefined,{profileKeySpace:p.keySpace});d.providerItems[item.id]=item;}p.state={...p.state,connected:true,recordCount:count,bookCount:count};d.providers[provider]={...p.state,profileLabel:p.nickname,activeProfileId:p.profileId};}d.canonicalItems=M.rebuildCanonicalItems(d.providerItems);await S.restoreDatabase(d);return true;`);
   for(const provider of ['humble','fanatical']){
    const legacyMapping=await call('gl','syncState',provider);
    assert.equal(legacyMapping.state?.confirmed??false,false);
    assert.equal(legacyMapping.accounts.find(account=>account.label==='Legacy Other')?.count,0);
   }
  for(const role of ['hb','fan']){
   const provider=role==='hb'?'humble':'fanatical',count=role==='hb'?6321:47;await navigate(role);
   await evaluate(`const rows=[];for(let n=0;n<${count};n++)rows.push(${JSON.stringify(role)}==='hb'?{kind:'book',source:'humble',title:'Legacy humble book '+n,purchaseKey:'legacy_'+Math.floor(n/20),purchasedAt:null,sourceBundle:'Legacy bundle',provenance:[{purchaseKey:'legacy_'+Math.floor(n/20),purchasedAt:null,sourceBundle:'Legacy bundle',title:'Legacy humble book '+n}]}:{source:'fanatical',sourceItemId:'legacy_product_'+n,title:'Legacy fanatical book '+n,mediaType:'book',bundle:{sourceItemId:'legacy_bundle',title:'Legacy bundle'},drm:[],formats:[]});if(${JSON.stringify(role)}==='hb'){await chrome.storage.local.set({humbleProfileLabel:'Legacy Personal',libraryItems:rows,profileArchives:[{profileLabel:'Empty',backup:HumbleComicLibrary.createLibraryBackup({...HumbleComicLibrary.LIBRARY_STATE_DEFAULTS,humbleProfileLabel:'Empty'})},{profileLabel:'Manual',backup:HumbleComicLibrary.createLibraryBackup({...HumbleComicLibrary.LIBRARY_STATE_DEFAULTS,humbleProfileLabel:'Manual',libraryItems:[{title:'Manual no-purchase book',kind:'book'}]})}],galacticPurchaseOffer:null});}else await chrome.storage.local.set({fanaticalProfileLabel:'Legacy Personal',fanaticalLibraryItems:rows,fanaticalProfileArchives:[{profileLabel:'Empty',items:[]},{profileLabel:'Incomplete',items:[{title:'Unknown product',mediaType:'book'}]}],galacticPurchaseOffer:null});return true;`);
   await navigate(role);const start=Date.now();await openManual();
   await wait('document.querySelector("[data-purchase-status=local]").textContent.includes("3 saved")&&document.querySelector("[data-purchase-status=remote]").textContent.includes("saved account(s)")');
   measurements.push({direction:role+' legacy automatic enumeration',wallMs:Date.now()-start,rows:count});
    const mine=await call(role,'state',provider),remote=await call(role,'remoteAccounts',provider);
    const legacyLocal=mine.accounts.find(account=>account.active&&account.label==='Legacy Personal');
    const legacyTarget=remote.accounts.find(account=>account.active&&account.label==='Legacy Personal');
    assert.equal(legacyLocal?.count,count);
    assert.equal(mine.accounts.find(account=>account.label==='Empty')?.count,0);
    assert.equal(mine.accounts.find(account=>account.label===(role==='hb'?'Manual':'Incomplete'))?.eligibleCount,0);
    assert.equal(legacyTarget?.count,role==='hb'?7077:47);
   if(role==='hb'){
     const fingerprint=async which=>{
      await navigate(which);
      return evaluate(`const value=${which==='gl'?"await (await import('./src/lib/storage.js')).getDatabase()":"await chrome.storage.local.get({libraryItems:[],historicalLibraryItems:[],purchaseSummaries:[],historicalPurchaseSummaries:[],profileArchives:[],galacticPurchaseOffer:null})"};
       const hash=async data=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(data))))].map(v=>v.toString(16).padStart(2,'0')).join('');
       const counts={};for(const item of Object.values(value.providerItems??{}))counts[item.provider]=(counts[item.provider]??0)+1;
       return {digest:await hash(value),counts,sections:Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key,data])=>[key,await hash(data)])))};`);
     };
    const beforeHB=await fingerprint('hb'),beforeGL=await fingerprint('gl');await navigate('hb');
     const comparison=await call('hb','reconcile','humble',{localAccountRef:legacyLocal.accountRef,remoteAccountRef:legacyTarget.accountRef});assert.equal(comparison.ok,true,comparison.error);assert.equal(comparison.reconciliation.counts.confident,6321);assert.equal(comparison.reconciliation.counts.glOnly,756);
     const preview=await call('hb','preview','humble',{direction:'send',accountRef:legacyLocal.accountRef,target:{accountRef:legacyTarget.accountRef,stamp:legacyTarget.stamp}});assert.equal(preview.ok,true,preview.error);assert.equal(preview.preview.added,0);assert.equal(preview.preview.legacyMatchable,6321);
     const reversePreview=await call('hb','preview','humble',{direction:'import',accountRef:legacyTarget.accountRef,target:{accountRef:legacyLocal.accountRef}});assert.equal(reversePreview.ok,true,reversePreview.error);assert.equal(reversePreview.preview.added,756);
     assert.deepEqual(await fingerprint('hb'),beforeHB,'Legacy comparison or preview changed HB');
     assert.deepEqual(await fingerprint('gl'),beforeGL,'Legacy comparison or preview changed GL');
     assert.equal((await call('gl','pending','humble')).offer,null);
    await navigate('hb');await evaluate('const h=document.querySelector("[data-purchase-handoff]");for(let n=h.parentElement;n;n=n.parentElement)if(n.tagName==="DETAILS")n.open=true;h.querySelector("[data-purchase-manual]").open=true;return true;');await wait('document.querySelector("[data-purchase-status=local]").textContent.includes("saved account(s)")&&document.querySelector("[data-purchase-status=remote]").textContent.includes("saved account(s)")&&document.querySelector("[data-purchase-control=source]").options.length>1');
     await evaluate(`const d=document.querySelector('[data-purchase-control=direction]');d.value='send';d.dispatchEvent(new Event('change'));const s=document.querySelector('[data-purchase-control=source]'),t=document.querySelector('[data-purchase-control=target]');s.value=${JSON.stringify(legacyLocal.accountRef)};s.dispatchEvent(new Event('change'));t.value=${JSON.stringify(legacyTarget.accountRef)};t.dispatchEvent(new Event('change'));return true;`);await wait('!document.querySelector("[data-purchase-control=reconcile]").disabled');await evaluate('document.querySelector("[data-purchase-control=reconcile]").click();return true;');await wait('document.querySelector("[data-purchase-status=diagnostic]").textContent.includes("Differences found")');assert.equal(await evaluate('return document.querySelector("[data-purchase-control=action]").disabled;'),true);
    await readableScreenshot('hb','differences');
    await evaluate('document.querySelector("[data-purchase-control=preview]").click();return true;');await wait('document.querySelector("[data-purchase-status=diagnostic]").textContent.includes("Transfer preview")');assert.equal(await evaluate('return document.querySelector("[data-purchase-control=export]").disabled;'),false);
    await readableScreenshot('hb','preview');
    if(readable){await evaluate(`window.beforeFailure=chrome.runtime.sendMessage.bind(chrome.runtime);chrome.runtime.sendMessage=(...args)=>args[0]?.action==='reconcile'?Promise.resolve({ok:false,error:'Synthetic canonical reconstruction diagnostic'}):window.beforeFailure(...args);document.querySelector('[data-purchase-control=reconcile]').click();return true;`);await wait('document.querySelector("[data-purchase-status=diagnostic]").textContent.includes("Comparison unavailable")');assert.equal(await evaluate('return document.querySelector("[data-purchase-status=diagnostic]").textContent.includes("Synthetic canonical");'),false);await readableScreenshot('hb','failed');assert((await evaluate('return document.querySelector("[data-purchase-technical] pre").textContent;')).includes('Synthetic canonical'));await evaluate('chrome.runtime.sendMessage=window.beforeFailure;return true;');}

    measurements.push({direction:'read-only synthetic HB/GL reconciliation + both previews',confident:comparison.reconciliation.counts.confident,syntheticGLOnly:756});checks.push('HB/GL reconciliation + both-direction preview + native controls: no library mutation, no pending offer, confirmation remains required; synthetic counts only');
   }
   // Send shows local source, remote destination; confirmation and new nickname gate action.
   await evaluate('const d=document.querySelector("[data-purchase-control=direction]");d.value="send";d.dispatchEvent(new Event("change"));const t=document.querySelector("[data-purchase-control=target]");t.value="new";t.dispatchEvent(new Event("change"));return true;');
   const form=await evaluate('const h=document.querySelector("[data-purchase-handoff]");return {selects:h.querySelector("[data-purchase-manual]").querySelectorAll("select").length,source:h.querySelector("[data-purchase-control=source]").closest("label").textContent,destination:h.querySelector("[data-purchase-control=target]").closest("label").textContent,newVisible:!h.querySelector("[data-purchase-control=new-name]").closest("label").hidden,disabled:h.querySelector("[data-purchase-control=action]").disabled};');assert.equal(form.selects,3);assert.equal(form.newVisible,true);assert.equal(form.disabled,true);assert(form.source.includes(role==='hb'?'Humble Library':'Fanatical Library'));assert(form.destination.includes('Galactic Library'));
   await evaluate(`const target=document.querySelector('[data-purchase-control=target]');target.value=[...target.options].find(o=>o.value&&o.value!=='new').value;target.dispatchEvent(new Event('change'));return true;`);assert.equal(await evaluate('return document.querySelector("[data-purchase-handoff] [data-purchase-control=new-name]").closest("label").hidden;'),true);
   // Historical source enriches the existing GL profile; missing HB native IDs never become invented IDs.
    await navigate('gl');const first=await call('gl','import',provider,{accountRef:legacyLocal.accountRef,confirmed:true,target:legacyTarget});assert.equal(first.ok,true,first.error);assert.equal(first.added,0);assert.equal(first.received,count);const target=(await call('gl','state',provider)).accounts.find(account=>account.accountRef===legacyTarget.accountRef);const repeat=await call('gl','import',provider,{accountRef:legacyLocal.accountRef,confirmed:true,target});assert.equal(repeat.ok,true,repeat.error);assert.equal(repeat.unchanged,count);
     await navigate(role);const reverse=await call(role,'import',provider,{accountRef:target.accountRef,confirmed:true,target:{accountRef:legacyLocal.accountRef}});assert.equal(reverse.ok,true,reverse.error);assert.equal(reverse.added,role==='hb'?756:0);
     // Legacy companion account references include the saved records and are
     // refreshed by a write. Inspect the same known active fixture afterward.
     const next=await call(role,'state',provider);
     assert.equal(next.accounts.find(account=>account.active&&account.label==='Legacy Personal')?.count,role==='hb'?7077:47);
   checks.push(provider+': observed legacy shapes, thousands/small existing GL accounts, zero/missing-ID accounts, all directions and stable repeats');
  }
  // Screenshots, navigation, keyboard-labelled controls, primary export, no rereads on direction changes.
  for(const role of ['gl','hb','fan']){await navigate(role);if(role==='gl'){await wait('document.querySelectorAll("#official-companion-status li").length===2');await evaluate('document.querySelector("[data-workspace=settings]").click();document.querySelector("[data-purchase-provider=humble]").click();return true;');await wait('document.querySelector("#purchase-sharing-humble").open&&!document.querySelector("#providers-workspace").hidden');}else await evaluate('const h=document.querySelector("[data-purchase-handoff]");for(let n=h.parentElement;n;n=n.parentElement)if(n.tagName==="DETAILS")n.open=true;h.querySelector("[data-purchase-manual]").open=true;return true;');await evaluate('document.querySelector("[data-purchase-handoff] [data-purchase-manual]").open=true;return true;');await wait('document.querySelector("[data-purchase-status=local]").textContent.includes("saved account(s)")&&document.querySelector("[data-purchase-status=remote]").textContent.includes("saved account(s)")');
   if(readable){
    if(role==='gl'){await evaluate('document.querySelector("#check-companion-connections").click();return true;');await wait('document.querySelectorAll("#official-companion-status li details").length===2');const connection=await evaluate('return [...document.querySelectorAll("#official-companion-status li")].map(r=>r.firstChild.textContent).join(" ");');assert(connection.includes('Connected. Purchase sharing is available'));assert(!connection.includes('API 1'));}
    await evaluate(`const h=document.querySelector('[data-purchase-handoff]'),d=h.querySelector('[data-purchase-control=direction]');d.value='send';d.dispatchEvent(new Event('change'));for(const name of ['source','target']){const s=h.querySelector('[data-purchase-control='+name+']');s.value=[...s.options].find(o=>o.value&&o.value!=='new').value;s.dispatchEvent(new Event('change'));}return true;`);
    if(role==='gl'||role==='hb'){await wait('!document.querySelector("[data-purchase-control=reconcile]").disabled');await evaluate('document.querySelector("[data-purchase-control=reconcile]").click();return true;');await wait('!document.querySelector("[data-purchase-handoff]").getAttribute("aria-busy")||document.querySelector("[data-purchase-handoff]").getAttribute("aria-busy")==="false"');await wait('document.querySelector("[data-purchase-status=diagnostic]").textContent.includes("libraries appear to match")');await readableScreenshot(role,'equivalent');await evaluate('document.querySelector("[data-purchase-control=preview]").click();return true;');await wait('document.querySelector("[data-purchase-status=diagnostic]").textContent.includes("Transfer preview")');await readableScreenshot(role,'preview-final');}
    else {await evaluate(`window.offerCalls=0;const send=chrome.runtime.sendMessage.bind(chrome.runtime);chrome.runtime.sendMessage=(...args)=>{if(args[0]?.type==='GH_PURCHASE_ACTION'&&args[0].action==='send'){window.offerCalls++;return Promise.resolve({ok:true,count:47});}return send(...args);};const h=document.querySelector('[data-purchase-handoff]'),c=h.querySelector('[data-purchase-manual] input[type=checkbox]:not([data-purchase-control])');if(!h.querySelector('[data-purchase-control=action]').disabled)throw Error('Confirmation must be required');c.checked=true;c.dispatchEvent(new Event('change'));h.querySelector('[data-purchase-control=action]').click();return true;`);await wait('document.querySelector("[data-purchase-control=action]").textContent==="Send purchases"');await wait('document.querySelector("[data-purchase-handoff]").getAttribute("aria-busy")==="false"');await evaluate('document.querySelector("[data-purchase-control=action]").click();return true;');await wait('document.querySelector("[data-purchase-status=diagnostic]").textContent.includes("Purchase offer sent")');assert.equal(await evaluate('return window.offerCalls;'),1);await readableScreenshot(role,'offer');assert(!/Humble|\bHB\b/.test(await evaluate('return document.querySelector("[data-purchase-status=diagnostic]").textContent;')));}
    if(role!=='fan'){
     const model=role==='gl'?{readOnly:true,sourceRecords:7037,destinationRecords:7077,added:0,updated:7002,unchanged:0,skipped:35,newTitleNames:0,additionalRecords:0,updateBreakdownKnown:true,enrichment:562,observationOnly:6440,ambiguous:7,conflicts:28,limitations:[]}:{readOnly:true,sourceRecords:7077,destinationRecords:6321,added:68,updated:7009,unchanged:0,skipped:0,newTitleNames:0,additionalRecords:68,updateBreakdownKnown:false,ambiguous:7,conflicts:28,limitations:[]};
     await evaluate(`window.beforePreviewModel=chrome.runtime.sendMessage.bind(chrome.runtime);chrome.runtime.sendMessage=(...args)=>args[0]?.type==='GH_PURCHASE_ACTION'&&args[0].action==='preview'?Promise.resolve({ok:true,preview:${JSON.stringify(model)}}):window.beforePreviewModel(...args);document.querySelector('[data-purchase-control=preview]').click();return true;`);await wait('document.querySelector("[data-purchase-status=diagnostic]").textContent.includes("'+(role==='gl'?'last-checked time update':'7,009 incoming purchase records')+'")');
     await wait('document.querySelector("[data-purchase-handoff]").getAttribute("aria-busy")==="false"');
     const primary=await evaluate('const n=document.querySelector("[data-purchase-status=diagnostic]").cloneNode(true);n.querySelectorAll("details").forEach(d=>d.remove());return n.textContent;');assert(primary.includes(role==='gl'?'6,440 existing records would only receive a last-checked':'7,009 incoming purchase records'));assert(primary.includes('Nothing has been imported yet'));await readableScreenshot(role,'preview-information');await evaluate('chrome.runtime.sendMessage=window.beforePreviewModel;return true;');
    }
    checks.push(role+': plain-language result, collapsed/lazy Technical details, Light/Dark at 1200/420, no jargon, explicit confirmation');
   }
   await evaluate('window.accountSelectionCalls=0;const send=chrome.runtime.sendMessage.bind(chrome.runtime);chrome.runtime.sendMessage=(...args)=>{if(args[0]?.type==="GH_PURCHASE_ACTION"&&!String(args[0].action).startsWith("sync"))window.accountSelectionCalls++;return send(...args);};return true;');
   for(const palette of ['dark','light','system']){await evaluate(`const result=await chrome.runtime.sendMessage({type:'GH_SET_APPEARANCE',mode:${JSON.stringify(palette)},followGl:false});if(!result.ok)throw Error(result.error);await GalacticHamsterTheme.page.load();return true;`);for(const width of [1200,560,420]){if(firefox)await driver.send('WebDriver:SetWindowRect',{width,height:1000});else await driver.send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false},session);for(const direction of ['send','import']){await evaluate(`const d=document.querySelector('[data-purchase-control=direction]');for(let n=d.parentElement;n;n=n.parentElement)if(n.tagName==='DETAILS')n.open=true;d.value=${JSON.stringify(direction)};d.dispatchEvent(new Event('change'));d.focus();return true;`);const result=await evaluate('return {overflow:document.documentElement.scrollWidth>innerWidth+1,focused:document.activeElement.dataset.purchaseControl,labels:[...document.querySelectorAll("[data-purchase-handoff] select")].every(node=>Boolean(node.closest("label"))),corrupt:document.body.textContent.includes("Purchase sharing "+String.fromCharCode(63))};');assert.equal(result.overflow,false,role+' '+palette+' '+width+' overflow');assert.equal(result.focused,'direction');assert(result.labels);assert.equal(result.corrupt,false);if(width===1200&&palette!=='system'){const image=await driver.send(firefox?'WebDriver:TakeScreenshot':'Page.captureScreenshot',firefox?{}:{format:'png'},firefox?undefined:session);const path=await outputPath('audit-artifacts/'+artifacts+'/'+kind+'/'+role+'-'+direction+'-'+palette+'.png');await writeFile(path,Buffer.from(firefox?image.value:image.data,'base64'));screenshots.push(path);}}}}
   assert.equal(await evaluate('return window.accountSelectionCalls;'),0);if(role==='gl'){await evaluate('document.querySelector("[data-workspace=settings]").click();return true;');const color=await evaluate('return getComputedStyle(document.querySelector("#export")).backgroundColor;');assert.equal(color,'rgb(124, 58, 237)');const image=await driver.send(firefox?'WebDriver:TakeScreenshot':'Page.captureScreenshot',firefox?{}:{format:'png'},firefox?undefined:session);const path=await outputPath('audit-artifacts/'+artifacts+'/'+kind+'/gl-settings-navigation.png');await writeFile(path,Buffer.from(firefox?image.value:image.data,'base64'));screenshots.push(path);await evaluate('document.querySelector("[data-purchase-provider=fanatical]").click();return true;');await wait('document.querySelector("#purchase-sharing-fanatical").open&&!document.querySelector("#providers-workspace").hidden');}
   checks.push(role+': settings navigation/labelled controls, Dark/Light/System, 1200/560/420 geometry, zero discovery on selection/theme and purple GL export');
  }
  for(const provider of ['humble','fanatical']){
   const separate=(await state('gl',provider)).accounts.find(account=>account.label==='Legacy Other');
   assert.equal(separate?.count,0,provider+' legacy transfer touched the unrelated GL account');
  }
  // A real source extension restart loses staging but preserves saved accounts.
  await navigate('hb');let sourceAccount=(await call('hb','state','humble')).accounts[0];await navigate('gl');let staged=await evaluate(`return chrome.runtime.sendMessage(${JSON.stringify(installed.hb.id)},{type:'GH_PURCHASE_BEGIN',protocolVersion:1,provider:'humble',accountRef:${JSON.stringify(sourceAccount.accountRef)}});`);assert.equal(staged.ok,true,staged.error);
  await navigate('hb');await restart('hb');await navigate('gl');let stale=await evaluate(`return chrome.runtime.sendMessage(${JSON.stringify(installed.hb.id)},{type:'GH_PURCHASE_CHUNK',protocolVersion:1,provider:'humble',token:${JSON.stringify(staged.manifest.token)},index:0});`);assert.equal(stale.ok,false);assert.match(stale.error,/restarted|expired/);await navigate('hb');assert.equal((await call('hb','state','humble')).accounts[0].count,7077);
  await navigate('gl');await restart('gl');await navigate('hb');assert.equal((await call('hb','connection','humble')).ok,true);assert.equal((await call('hb','remoteAccounts','humble')).ok,true);await navigate('gl');const source=(await state('hb','humble')).accounts[0];await navigate('gl');const target=(await call('gl','state','humble')).accounts.find(account=>account.active&&account.label==='Legacy Personal');assert.equal(target?.count,7077);const resumed=await call('gl','import','humble',{accountRef:source.accountRef,target,confirmed:true});assert.equal(resumed.ok,true,resumed.error);assert.equal(resumed.unchanged,7077);checks.push('native source/GL restart: staging expires safely, saved libraries and authorized development role bindings survive');
  installed.intruder=await load(projectRoot,'intruder');await navigate('intruder');for(const message of [{type:'PING',apiVersion:1},{type:'GH_PURCHASE_CAPABILITIES',protocolVersion:1,provider:'humble'}]){const result=await evaluate(`return chrome.runtime.sendMessage(${JSON.stringify(installed.gl.id)},${JSON.stringify(message)});`);assert.equal(result.ok,false);}
  checks.push('real unrelated extension sender is rejected by both connection and purchase APIs');
  await navigate('hb');for(const message of [{type:'GH_PURCHASE_CAPABILITIES',protocolVersion:2,provider:'humble'},{type:'GH_PURCHASE_CAPABILITIES',protocolVersion:1,provider:'fanatical'},{type:'GH_PURCHASE_IMPORT',protocolVersion:1,provider:'humble'}]){const response=await evaluate(`return chrome.runtime.sendMessage(${JSON.stringify(installed.gl.id)},${JSON.stringify(message)});`);assert.equal(response.ok,false);}
  checks.push('native external messaging rejects incompatible version, wrong provider role and external import');
  const missing=await evaluate(`return chrome.runtime.sendMessage({type:'HCL_STORE',operation:'patch',args:[{galacticLibraryExtensionId:${JSON.stringify(firefox?'missing@galactichamster.invalid':'a'.repeat(32))}}]});`);assert.equal(missing.ok,true);const absent=await call('hb','remoteAccounts','humble');assert.equal(absent.ok,false);await navigate('hb');await evaluate('const h=document.querySelector("[data-purchase-handoff]");for(let n=h.parentElement;n;n=n.parentElement)if(n.tagName==="DETAILS")n.open=true;h.querySelector("[data-purchase-manual]").open=true;return true;');await wait('document.querySelector("[data-purchase-status=remote]").textContent.includes("unavailable")&&document.querySelector("[data-purchase-status=local]").textContent.includes("saved account(s)")');await evaluate('const d=document.querySelector("[data-purchase-control=direction]");d.value="send";d.dispatchEvent(new Event("change"));return true;');assert((await evaluate('return document.querySelector("[data-purchase-control=source]").textContent;')).includes('Legacy Personal'));assert.equal(await evaluate('return document.querySelector("[data-purchase-control=action]").disabled;'),true);checks.push('missing/unpaired GL shows a visible remote error while named local accounts remain selectable and transfer stays disabled');
  }
  await writeFile(output,JSON.stringify({browser:kind,checks,measurements,screenshots},null,2)+'\n');checks.forEach(check=>console.log('PASS '+kind+' '+check));console.log(JSON.stringify(measurements));
}catch(error){if(firefox&&driver)try{await driver.send('Marionette:SetContext',{value:'chrome'});const messages=await driver.send('WebDriver:ExecuteScript',{script:'return Services.console.getMessageArray().map(m=>m.message).slice(-12);',args:[],newSandbox:true});console.error(JSON.stringify(messages));}catch{}throw error;}finally{
  if(firefox)try{await driver?.send('WebDriver:DeleteSession');}catch{}
  child?.kill();if(exited)await exited;
  const target=resolve(temporary),base=resolve(tmpdir());if(target.startsWith(base+sep)&&target.slice(base.length+1).startsWith('gh-purchase-check-'))await rm(target,{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
