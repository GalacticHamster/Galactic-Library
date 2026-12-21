// Phase A: exercise the existing shared renderer without changing its behavior.
// Profile replies are synthetic boundary responses, not an authenticated site,
// worker restart, or production persistence test. Existing worker/profile suites
// independently cover save authority and record isolation.
import '../src/providers/floating-panel.js';
const checks = [], originalFetch = globalThis.fetch;
const assert = (value, message) => { if (!value) throw Error(message); };
const providers = ['steam','gog','epic','amazon-games','audible','kindle','amazon-video','fandango-at-home','kobo','fanatical','humble','xbox','playstation','nintendo'];
let profiles = [], active = null, requests = [], starts = 0,commitHold=null,startReplies=[];
globalThis.chrome = {runtime: {sendMessage: async request => {
  requests.push(structuredClone(request));
  if (request.type === 'GET_PROVIDER_PROFILE_HINT') return {ok:true,hint:null};
  if (request.type === 'GET_PROVIDER_PROFILE') return {ok:true, profileLabel:active?.nickname ?? '',profileId:active?.profileId,
    profiles, reuseAllowed:profiles.length === 1 && Boolean(active?.synced)};
  if (request.type === 'GET_PROVIDER_SYNC_STATE') { starts++; if(startReplies.length)return startReplies.shift(); return {ok:true,scanToken:crypto.randomUUID(),profileId:active?.profileId}; }
  if (request.type === 'COMMIT_PROVIDER_SCAN') {if(commitHold)await commitHold;return {ok:true};}
  return {ok:true};
}}};
async function mount(provider, mode='full') {
  const host = document.createElement('div');document.body.append(host);
  const root = host.attachShadow({mode:'open'});
  globalThis.GalacticFloatingPanel.render(root,provider);
  const diagnostic=document.createElement('button');diagnostic.dataset.diagnostic='';diagnostic.textContent='Export diagnostic';root.querySelector('.panel-body').append(diagnostic);
  globalThis.GalacticFloatingPanel.attach(root,provider);
  await new Promise(resolve=>setTimeout(resolve,0));
  return {host,root,input:root.querySelector('[data-profile-label]'),confirm:root.querySelector('[data-profile-confirm]'),
    confirmLabel:root.querySelector('[data-profile-confirm-label]'),switcher:root.querySelector('[data-profile-switch]'),action:root.querySelector('[data-mode],[data-import-action]')};
}
const edit=(ui,value)=>{ui.input.value=value;ui.input.dispatchEvent(new Event('input'));};
const start=async(provider,ui)=>{ui.action.click();return globalThis.GalacticSync.send({type:'GET_PROVIDER_SYNC_STATE',provider});};
async function rejects(run, pattern) {let message='';try{await run();}catch(error){message=error.message;}assert(pattern.test(message),'Expected account safeguard: '+pattern);}
try {
  // The common builder's contract is authored once; the native fixture separately
  // checks each provider's configuration and specialized slots against it.
  const host=document.createElement('div'),root=host.attachShadow({mode:'open'}),calls=[];
  globalThis.GalacticFloatingPanel.render(root,'gog',{onImport:mode=>calls.push(mode)});
  for(const action of root.querySelectorAll('[data-mode]'))action.click();
  assert(calls.join('|')==='incremental|full','Shared action callbacks lost standard ordering or mode');
  assert(root.querySelector('[data-import-help]')&&!root.querySelector('[data-import-help]').open,'Shared help can be omitted or starts expanded');
  for(const provider of ['unknown-provider','toString']){let rejected=false;try{globalThis.GalacticFloatingPanel.render(root,provider);}catch{rejected=true;}assert(rejected,'Unknown provider rendered without a complete definition');}
  checks.push('One shared structural builder requires a provider definition, always adds collapsed help and dispatches standard ordered action callbacks');
  for (const provider of providers) {
    profiles=[];active=null;requests=[];
    let ui=await mount(provider,provider==='epic'||provider==='nintendo'?'full':'incremental');
    const help=ui.root.querySelector('[data-import-help]');
    assert(Boolean(help),provider+': incorrect optional help');
    assert(!help||!help.open,provider+': import help should start collapsed');
    assert(ui.root.querySelector('[data-profile-summary] p').textContent==='Using a different account on this site? Select Change account first.','Account reminder changed meaning');
    const before=starts;
    await start(provider,ui);
    assert(starts===before+1&&requests.at(-1).profileLabel===''&&requests.at(-1).confirmed===true,'Fresh default import required a nickname or checkbox.');
    assert(ui.root.querySelector('[data-profile-editor]').hidden,'Fresh single-account setup exposed account management.');
    edit(ui,'  Personal  ');ui.confirm.checked=true;await start(provider,ui);
    assert(requests.at(-1).profileLabel==='Personal'&&requests.at(-1).confirmed===true,'Initial declared consent not sent.');
    assert(!ui.confirmLabel.hidden,'Unexpected same-page disappearance of initial confirmation.');
    active={profileId:crypto.randomUUID(),nickname:'Personal',synced:true};profiles=[active];
    await globalThis.GalacticSync.send({type:'IMPORT_PROVIDER_ITEMS',provider,items:[]});
    assert(ui.root.querySelector('[data-profile-editor]').hidden&&!ui.root.querySelector('[data-profile-summary]').hidden,'Acknowledged setup did not refresh to authoritative compact state.');
    ui.root.querySelector('[data-profile-change]').click();
    assert(!ui.root.querySelector('[data-profile-editor]').hidden,'Change account did not reveal selection.');
    ui.root.querySelector('[data-profile-cancel]').click();
    assert(ui.root.querySelector('[data-profile-editor]').hidden&&ui.input.value==='Personal','Cancelling account change lost the saved target.');
    await start(provider,ui);let releaseCommit;commitHold=new Promise(resolve=>{releaseCommit=resolve;});
    const pendingSave=globalThis.GalacticSync.send({type:'IMPORT_PROVIDER_ITEMS',provider,items:[]});
    edit(ui,'Unsubmitted edit');releaseCommit();await pendingSave;commitHold=null;
    assert(ui.input.value==='Unsubmitted edit'&&!ui.confirm.checked&&!ui.root.querySelector('[data-profile-editor]').hidden,'Save acknowledgement overwrote a newer account edit.');
    ui.host.remove();
    active={profileId:crypto.randomUUID(),nickname:'Personal',synced:true};profiles=[active];
    ui=await mount(provider);
    assert(ui.input.value==='Personal'&&ui.confirmLabel.hidden&&!ui.confirm.checked,'Single-account returning view did not hide initial checkbox.');
    await start(provider,ui);
    assert(requests.at(-1).rememberedProfile===true&&requests.at(-1).profileId===active.profileId,'Saved-profile authority not scoped.');
    ui.root.querySelector('[data-galactic-floating-panel-control="minimize"]').click();
    assert(ui.root.querySelector('.panel').hidden,'Minimize failed.');
    ui.root.querySelector('[data-galactic-floating-panel-control="restore"]').click();
    assert(!ui.root.querySelector('.panel').hidden&&ui.input.value==='Personal','Restore lost account state.');
    // Unrelated actions preserve the admitted token. Explicit new imports and
    // account edits must still discard it rather than reuse stale authority.
    ui.root.querySelector('[data-import-help] summary')?.click();
    ui.root.querySelector('[data-diagnostic]').click();
    await globalThis.GalacticSync.send({type:'IMPORT_PROVIDER_ITEMS',provider,items:[]});
    assert(requests.some(r=>r.type==='COMMIT_PROVIDER_SCAN'),'Diagnostic cleared an admitted save.');
    ui.action.click();
    await rejects(()=>globalThis.GalacticSync.send({type:'IMPORT_PROVIDER_ITEMS',provider,items:[]}),/Start a fresh/);
    edit(ui,'Personal');await rejects(()=>start(provider,ui),/confirm/);
    ui.confirm.checked=true;await start(provider,ui);
    ui.host.remove();
    const alternate={profileId:crypto.randomUUID(),nickname:'Alternate',synced:true};profiles=[active,alternate];
    ui=await mount(provider);
    assert(!ui.confirmLabel.hidden&&ui.input.value==='Personal','Multiple profiles unexpectedly reused consent.');
    assert(ui.root.querySelectorAll('datalist option').length===2,'Alternate account suggestions missing.');
    ui.root.querySelector('[data-profile-choice]').value=alternate.profileId;ui.root.querySelector('[data-profile-choice]').dispatchEvent(new Event('change'));ui.confirm.checked=true;ui.switcher.checked=true;await start(provider,ui);
    assert(requests.at(-1).switchProfile&&requests.at(-1).profileLabel==='Alternate'&&!requests.at(-1).rememberedProfile,'Switch gesture lost explicit consent.');
    const count=starts;edit(ui,'New account');ui.switcher.checked=false;
    await rejects(()=>start(provider,ui),/confirm/);assert(starts===count,'Cancelled/unconfirmed switch started.');
    ui.host.remove();
    // Simulated remount uses the same persisted boundary reply. This verifies
    // renderer rehydration, not an actual browser/extension process restart.
    active=alternate;profiles=[active];ui=await mount(provider);
    assert(ui.confirmLabel.hidden&&ui.input.value==='Alternate','Remount failed to restore a single saved profile.');ui.host.remove();
    checks.push(provider+': optional-name setup, saved-profile rehydration, editing, alternate selection, switch gesture and minimize/restore');
  }
  checks.push('All 14 shared renderers preserve scan authority across diagnostics and minimize/restore while new imports and edits reject stale context');
  const path=location.href;
  for(const [provider,flag]of [['steam','gl-steam-diagnostics'],['amazon-games','gl-date-check'],['audible','gl-audible-ownership-check']]){
    history.replaceState(null,'','?'+flag+'=1');assert(await globalThis.GalacticFloatingPanel.diagnosticsEnabled(provider),'Explicit support override stopped working.');
  }
  history.replaceState(null,'',path);
  // Account resolution (Phase 2F): only explicit user-resolvable outcomes show choices; each choice
  // restarts the same action with exactly one explicit change, and Cancel changes nothing.
  {
    const main={profileId:'00000000-0000-4000-8000-0000000000a1',nickname:'Main',synced:true},family={profileId:'00000000-0000-4000-8000-0000000000a2',nickname:'Family',synced:true};
    profiles=[main];active=main;const ui=await mount('xbox');const settle=()=>new Promise(resolve=>setTimeout(resolve,20));
    // The provider script starts a scan from its action button; model that boundary.
    const wire=u=>u.action.addEventListener('click',()=>{globalThis.GalacticSync.send({type:'GET_PROVIDER_SYNC_STATE',provider:'xbox'}).catch(()=>{});});wire(ui);const box=ui.root.querySelector('[data-account-resolution]');
    const lastStart=()=>requests.filter(r=>r.type==='GET_PROVIDER_SYNC_STATE').at(-1);const buttons=()=>[...box.querySelectorAll('button')].map(b=>b.textContent);
    const run=async reply=>{startReplies.push(reply);ui.action.click();await settle();return {ok:reply.ok};};
    assert(box&&box.hidden,'Resolution box must start hidden');
    let r=await run({ok:false,error:'This saved account belongs to a different Xbox account. Nothing was saved.',resolution:{code:'account-mismatch',options:['create-profile','confirm-replace'],profileLabel:'Main'}});
    assert(!r.ok&&!box.hidden&&box.textContent.includes('different from the one saved as “Main”')&&box.textContent.includes('Nothing was saved'),'Mismatch explanation missing');
    assert(buttons().join('|')==='Save as a separate account|Use “Main” for this account|Cancel','Mismatch choices changed: '+buttons().join('|'));
    assert(!lastStart().confirmAccountReplace,'Replacement must never be sent without an explicit choice');
    [...box.querySelectorAll('button')].find(b=>b.textContent==='Cancel').click();assert(box.hidden,'Cancel must hide choices');
    const before=starts;await run({ok:false,error:'x',resolution:{code:'account-mismatch',options:['create-profile','confirm-replace'],profileLabel:'Main'}});
    [...box.querySelectorAll('button')].find(b=>b.textContent.startsWith('Use “Main”')).click();await settle();
    assert(starts===before+2&&lastStart().confirmAccountReplace===true&&lastStart().confirmed===true&&lastStart().profileId===main.profileId,'Replace must restart once, confirmed, for the same saved account');
    await run({ok:true,scanToken:crypto.randomUUID(),profileId:main.profileId});assert(!lastStart().confirmAccountReplace,'Replacement confirmation must be single-use');
    await run({ok:false,error:'x',resolution:{code:'account-mismatch',options:['create-profile','confirm-replace'],profileLabel:'Main'}});
    [...box.querySelectorAll('button')].find(b=>b.textContent==='Save as a separate account').click();await new Promise(resolve=>setTimeout(resolve,0));
    assert(lastStart().switchProfile===true&&lastStart().profileLabel===''&&!lastStart().profileId&&!lastStart().confirmAccountReplace,'Separate account must create a new profile without replacing');
    ui.host.remove();profiles=[main,family];active=main;const multi=await mount('xbox');const mbox=multi.root.querySelector('[data-account-resolution]');
    startReplies.push({ok:false,error:'x',resolution:{code:'matched-other-profile',options:['switch-profile'],matchedProfileId:family.profileId}});
    wire(multi);multi.confirm.checked=true;multi.action.click();await settle();
    assert(mbox.textContent.includes('already saved as “Family”'),'Matched profile name missing');
    [...mbox.querySelectorAll('button')].find(b=>b.textContent==='Update “Family” instead').click();await settle();
    assert(lastStart().profileId===family.profileId&&lastStart().switchProfile===true&&lastStart().confirmed===true,'Switch must target the matched saved account explicitly');
    startReplies.push({ok:false,error:'x',resolution:{code:'ambiguous-multi-account',options:['select-profile']}});
    multi.confirm.checked=true;multi.action.click();await settle();
    assert(mbox.textContent.includes('More than one Xbox account is saved')&&[...mbox.querySelectorAll('button')].map(b=>b.textContent).join('|')==='Choose account|Cancel','Ambiguous destination must ask for a choice');
    const n=starts;[...mbox.querySelectorAll('button')].find(b=>b.textContent==='Choose account').click();assert(starts===n&&!multi.root.querySelector('[data-profile-editor]').hidden,'Choose account must open selection without starting a scan');
    multi.host.remove();
    checks.push('Account resolution offers explicit, single-use choices for different-account and ambiguous outcomes; ordinary starts never send replacement');
  }
  checks.push('Steam, Amazon Games and Audible explicit support flags still enable their diagnostic interface without changing account authority');
} catch(error) { await originalFetch('/test-result',{method:'POST',body:JSON.stringify({checks,error:error.stack})});throw error; }
await originalFetch('/test-result',{method:'POST',body:JSON.stringify({checks})});
