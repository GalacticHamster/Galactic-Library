/* Shared collapse/restore control for Galactic Library's provider panels. */
(function attachFloatingPanelControls(global) {
  'use strict';
  if(global.GalacticFloatingPanel)return;
  const sessions=new Map();
  const panelStates=new Set();
  let observingPanelState=false;
  const panelStateKey=provider=>'galacticLibraryPanelState:'+provider;
  function observePanelStates(){
    for(const state of panelStates)if(!state.shadow.host.isConnected)panelStates.delete(state);
    if(observingPanelState)return;
    observingPanelState=true;
    // A change made in another tab reaches provider pages from the service worker; extension pages may also see
    // the storage change itself. Either way only this provider's panels follow it, and nothing is written back.
    chrome.runtime?.onMessage?.addListener?.(message=>{
      if(message?.type!=='GL_PROVIDER_PANEL_STATE_CHANGED')return;
      for(const state of panelStates){
        if(!state.shadow.host.isConnected){panelStates.delete(state);continue;}
        if(state.provider!==message.provider)continue;
        if(typeof message.minimized==='boolean'){state.changed=true;state.apply(message.minimized);}
        if(typeof message.helpOpen==='boolean'){state.helpChanged=true;state.applyHelp(message.helpOpen);}
      }
    });
    chrome.storage?.onChanged?.addListener?.((changes,area)=>{
      if(area!=='local')return;
      for(const state of panelStates){
        if(!state.shadow.host.isConnected){panelStates.delete(state);continue;}
        if(Object.hasOwn(changes,state.key)){state.changed=true;state.apply(changes[state.key].newValue===true);}
        if(Object.hasOwn(changes,state.helpKey)){state.helpChanged=true;state.applyHelp(changes[state.helpKey].newValue===true);}
      }
    });
  }
  // Library storage is open only to extension pages (TRUSTED_CONTEXTS), so provider pages read and save their
  // panel preferences (minimized, help open) through the service worker, one provider at a time.
  async function readPanelPreferences(provider){
    if(!Object.hasOwn(names,provider))return null;
    try{const result=await chrome.runtime.sendMessage({type:'GET_PROVIDER_PANEL_STATE',provider});return result?.ok===true?result:null;}catch{return null;}
  }
  function savePanelPreference(provider,update){
    if(!Object.hasOwn(names,provider))return;
    try{Promise.resolve(chrome.runtime.sendMessage({type:'SET_PROVIDER_PANEL_STATE',provider,...update})).catch(()=>{});}catch{}
  }
  let profiling=false,profileSequence=100;
  let profilePrefix;
  async function diagnosticsEnabled(provider){
    const flag={steam:'gl-steam-diagnostics','amazon-games':'gl-date-check',audible:'gl-audible-ownership-check'}[provider];
    if(flag&&new URLSearchParams(global.location?.search??'').get(flag)==='1')return true;
    try{const result=await chrome.runtime.sendMessage({type:'GET_PROVIDER_DIAGNOSTICS_SETTING',provider});return result?.ok===true&&result.enabled===true;}catch{return false;}
  }
  async function send(request) {
    const provider=request.provider??(request.type==='FANDANGO_IMPORT_STATE'?'fandango-at-home':null);
    const session=sessions.get(provider);
    if(request.type==='GET_PROVIDER_SYNC_STATE'){
      if(!session)throw new Error('Reload this page to start a profile scan.');
      const timing=global.GalacticContentsPerformance?.validId(request.diagnosticLookupId)?global.GalacticContentsPerformance.trace(request.diagnosticLookupId,'provider'):null;
      const waitEnd=timing?.begin('provider_profile_wait');
      await session.ready;
      waitEnd?.();
      const context=session.resume??session.read();session.resume=null;
      const generation=session.generation;
      if(!context.rememberedProfile&&!context.confirmed)throw new Error('Enter a profile label and confirm the signed-in account.');
      const result=await chrome.runtime.sendMessage({...request,...context,beginScan:true,...(timing?{diagnosticSentEpochMs:global.GalacticContentsPerformance.now()}: {})});
      session.resolved?.(result);
      if(generation!==session.generation)throw new Error('Account selection changed. Confirm the account and start a fresh import.');
      if(result.ok){
        session.context={...context,confirmed:true,mode:result.forceFull?'full':context.mode,scanToken:result.scanToken,profileId:result.profileId};
        if(context.mode==='incremental'&&result.forceFull){
          const status=session.status;
          if(status)status.textContent=result.scanReason==='first-import'?'First import: scanning your library...':'Incremental history unavailable: performing a full scan...';
        }
      }
      if(timing){global.GalacticContentsPerformance.merge(timing,result.performance);result.performance=global.GalacticContentsPerformance.clean(timing.finish(result.ok?'prepared':'failed'));}
      return result;
    }
    if(request.type==='IMPORT_PROVIDER_ITEMS'){
      if(!session?.context?.scanToken)throw new Error('Start a fresh confirmed profile scan.');
      const generation=session.generation;
      const result=await chrome.runtime.sendMessage({...request,type:'COMMIT_PROVIDER_SCAN',scanToken:session.context.scanToken,...(request.diagnosticLookupId?{diagnosticSentEpochMs:global.GalacticContentsPerformance?.now()}: {})});
      if(result?.ok&&generation===session.generation)await session.refresh?.(generation);
      return result;
    }
    if(request.type==='FANDANGO_IMPORT_STATE'&&session){
      if(request.action==='set'){
        const context=session.context??session.read();
        if(!context.confirmed)throw new Error('Enter a profile label and confirm the signed-in account.');
        request={...request,state:{...request.state,scanContext:context}};
      }
      const result=await chrome.runtime.sendMessage(request);
      if(request.action==='get'&&result.state){
        const context=result.state.scanContext;
        if(!context?.confirmed)throw new Error('Start a fresh scan; the previous scan has no confirmed profile.');
        session.context=context;session.resume=context;
      }
      return result;
    }
    return chrome.runtime.sendMessage(request);
  }
  async function failed(provider,error){
    const context=sessions.get(provider)?.context;if(!context?.scanToken)return;
    const message=String(error?.message??''),code=/login|sign.in|401|403|account changed/iu.test(message)?'authentication':/timeout|timed out|abort/iu.test(message)?'timeout':/incomplete|coverage|pagination|count|malformed|unreadable|invalid|limit|bounds/iu.test(message)?'coverage':/fetch|network|offline|connection/iu.test(message)?'network':'other';
    const page=/\bpage\s+([1-9]\d{0,4})\b/iu.exec(message);
    try{await chrome.runtime.sendMessage({type:'REPORT_PROVIDER_SCAN_FAILURE',provider,scanToken:context.scanToken,failure:{code,failedRequestCount:1,failedPages:page?[Number(page[1])]:[],...(provider==='kobo'&&Array.isArray(error?.koboScopes)?{koboScopes:error.koboScopes}:{})}});}catch{}
  }
  // A page-local UI may request one trace without enabling later scans. The
  // explicit console switch remains available for development only.
  async function checkSiteAccess(provider){
    const response=await chrome.runtime.sendMessage({type:'CHECK_PROVIDER_SITE_ACCESS',provider});
    if(!response?.ok)throw Error(response?.error??'Enable site access in Galactic Library → Providers before checking this library.');
  }
  global.GalacticSync={send,failed,checkSiteAccess,setProfiling(value){profiling=value===true;},trace(provider,{once=false}={}){
    if(profiling||once)profilePrefix??=crypto.randomUUID().replace(/-/gu,'').slice(0,12);
    const timing=profiling||once?global.GalacticContentsPerformance?.trace(`lookup-${profilePrefix}-${profileSequence++}`,'provider'):null;
    if(timing){timing.provider=provider;timing.providerPhase='scan';}return timing;
  }};

  const names={steam:'Steam',gog:'GOG',epic:'Epic Games','amazon-games':'Amazon Games',audible:'Audible','libro-fm':'Libro.fm',kindle:'Kindle','amazon-video':'Amazon Video','fandango-at-home':'Fandango at Home',kobo:'Kobo',manning:'Manning',storybundle:'StoryBundle','neon-ichiban':'Neon Ichiban',izneo:'Izneo',fanatical:'Fanatical',humble:'Humble Bundle',xbox:'Xbox',playstation:'PlayStation',nintendo:'Nintendo'};
  const introductions={
    steam:'Import your Steam games and DLC, including applications Steam cannot currently identify.',
    gog:'Import your GOG games, including hidden games.',
    epic:'Import games and add-ons from your Epic Games library.',
    'amazon-games':'Import games delivered to your Amazon Games library. Code claims and deliveries to other stores are excluded.',
    audible:'Import your Audible audiobooks and supported ownership evidence. Owned, subscription, expired and unconfirmed access remain distinct.',
    'libro-fm':'Import your DRM-free Libro.fm audiobooks.',
    kindle:'Import your Kindle library. You can also discover the individual works included in your books.',
    'amazon-video':'Import your Amazon Video movies and TV titles.',
    'fandango-at-home':'Import your Fandango at Home movies and TV shows.',
    kobo:'Import your Kobo books and audiobooks.',
    manning:'Import downloadable ebooks from Your products.',
    storybundle:'Import purchased books from your signed-in StoryBundle account.',
    'neon-ichiban':'Import owned comics and manga from My Collection.',
    izneo:'Import purchased albums and subscription-access labels from your Izneo library.',
    fanatical:'Import supported products from completed Fanatical orders.',
    humble:'Direct Humble importing in Galactic Library is paused because Humble retired its legacy purchase API (/api/v1). Your existing Humble records are preserved. Install or open Humble Library to share new purchases.',
    xbox:'Import your web-visible Xbox Owned catalog. This is not your complete console or lifetime purchase history.',
    playstation:'Import your active PS4/PS5 Purchased web library. Older consoles and complete lifetime purchase history are not included.',
    nintendo:'Check the complete non-hidden Virtual Game Cards list loaded by Nintendo. Scroll to load every card first. Reload Nintendo to discover purchases or changes made elsewhere; GL does not request cards itself.'
  };
  const importHelp={
    steam:'Quick update checks newly added or previously unidentified applications. Full rescan checks the complete supported Steam library. Earlier saved titles stay if Steam cannot identify them.',
    gog:'Quick update reads newest-first purchase pages until it reaches a page already saved in GL. Full rescan checks every available supported page, including the hidden-games pages.',
    epic:'Sync Epic library checks the supported owned listing each time and refreshes saved games and add-ons. It does not stop at previously saved titles. Earlier saved titles stay if Epic cannot confirm a complete listing.',
    'amazon-games':'Quick update checks the past three months of claims. Full rescan checks all available calendar years. Without a complete initial import, or when the last sync is over 70 days old, Quick update automatically checks all years to avoid gaps. Unclear delivery details stay unconfirmed; earlier confirmed access and your corrections are kept.',
    audible:'Quick update stops at previously saved library titles and checks purchase, return and received-gift history for the current and previous calendar years. Without an initial library import, Quick update automatically reads the complete library and all available history years once. Full rescan reads the complete library and all available history years. Both enrich matching saved titles automatically and preserve earlier ownership evidence and acquisition dates. Incomplete history checks leave uncertain access unconfirmed. Readable titles from unfinished library scans are saved without removing earlier records. Run Full rescan to recover unchecked library pages; Quick update also runs Full while library recovery is pending.',
    kindle:'Quick update reads the newest Kindle pages until it reaches a page already saved in your library. Full rescan checks the supported library again.',
    'amazon-video':'Quick update checks recent additions until it reaches an already saved group. Full rescan checks the wider collection and refreshes purchase labels. Earlier saved titles stay when Amazon cannot confirm a complete listing.',
    'fandango-at-home':'Quick update reads newest-first Recently Purchased lists until it reaches known titles. Full rescan checks every available movie and TV card against Fandango’s reported counts. Readable titles from an unfinished scan are saved without removing earlier records. Run Full rescan to recover unchecked titles.',
    kobo:'Quick update reads newest-first My Books pages until it reaches a page already saved in GL. Full rescan also checks Archive and Audiobooks when Kobo exposes them. Without an initial full import, or while library recovery is pending, Quick update checks the wider library. Readable books from unfinished scans are saved without removing earlier records. Your manual corrections remain separate from Kobo’s source evidence.',
    fanatical:'Quick update reads details for new completed orders and skips orders already checked. Full rescan checks all completed orders again and refreshes the saved account library.',
    manning:'Reads ebook titles with EPUB or PDF downloads on the dashboard and keeps earlier imported ebooks.',
    storybundle:'Quick update checks listed purchases not yet saved in GL and skips already-imported bundles. Full rescan checks all listed purchase pages again, including bonus books added later. Without a completed initial import, Quick update automatically checks all listed purchases. Earlier imports are kept.',
    'neon-ichiban':'Quick update and Full rescan both inspect all owned My Collection pages because Neon Ichiban lists collections alphabetically. Quick update saves newly added items without rewriting unchanged records; Full rescan refreshes every owned collection item. Earlier imports are kept.',
    izneo:'Quick update reads newest-first Izneo library pages and checks ownership details for albums not yet saved in GL. Full rescan checks every listed album again and refreshes ownership versus subscription status. Without a completed initial import, Quick update automatically checks all listed albums. Earlier imports are kept.',
    'libro-fm':'Quick update and Full rescan both check readable pages of your signed-in Libro.fm library and enrich earlier CSV imports when edition identity agrees. Because complete Libro.fm pagination coverage is not yet independently verified, both actions perform a full readable-page check and keep earlier records.',
    humble:'Humble retired its legacy /api/v1 purchase API, so Galactic Library no longer requests Humble orders directly. Existing Humble records, history and corrections are preserved. Use Humble Library to import and automatically share new purchases with Galactic Library.',
    xbox:'Quick update and Full rescan both inspect the entire supported web list; Quick update does not traverse less data. Quick update saves additions and changes; Full rescan records a complete supported-list check. Both keep earlier saved items that are absent from this limited view.',
    playstation:'Quick update and Full rescan both inspect the entire supported listing; Quick update does not traverse less data. Quick update saves additions and changes; Full rescan records a complete supported-list check. Both keep earlier saved items that are absent from this limited view.',
    nintendo:'Both actions require the complete loaded Nintendo list. Quick update validates every loaded card and avoids rewriting unchanged records. Full rescan refreshes all loaded cards. Neither scans hidden cards or lifetime purchase history; earlier saved cards are retained. No purchase dates are inferred.'
  };

  const singleActions={epic:'Sync Epic library',manning:'Import Manning ebooks'};
  function render(shadow,provider,{diagnostics='',specialized='',footer='',styles='',onImport}={}){
    if(!Object.hasOwn(names,provider)||!Object.hasOwn(introductions,provider)||!Object.hasOwn(importHelp,provider))throw Error('Unknown provider overlay.');
    shadow.host.style.cssText='position:fixed;right:18px;bottom:18px;z-index:2147483647;color:var(--gh-text);';
    const baseStyle=document.createElement('style');
    baseStyle.textContent=`
      :host { font:14px/1.4 var(--gh-font,system-ui,sans-serif); color:var(--gh-text); }
      .panel { background:var(--gh-surface); color:var(--gh-text); border:1px solid var(--gh-border); box-shadow:var(--gh-shadow); padding:14px; border-radius:8px; }
      p { margin:0 0 10px; } button { border:0; border-radius:5px; background:var(--gh-accent); color:var(--gh-on-accent); cursor:pointer; font:inherit; padding:8px 10px; }
      button:disabled { cursor:wait; opacity:.7; } .status { color:var(--gh-text); margin-top:10px; white-space:pre-line; }
      .status[data-busy="true"]::before { content:'*'; display:inline-block; margin-right:6px; animation:pulse 1s ease-in-out infinite; }
      @keyframes pulse { 50% { opacity:.2; transform:scale(.7); } }
    `+styles;
    const panel=document.createElement('section');panel.className='panel';panel.dataset.providerOverlay=provider;
    const body=document.createElement('div');body.className='panel-body';
    if(specialized){const label=document.createElement('h3');label.textContent='Library import';body.append(label);}
    const intro=document.createElement('p');intro.dataset.importDescription='';intro.textContent=introductions[provider];body.append(intro);
    const actions=[];
    for(const [mode,label] of singleActions[provider]?[[provider==='nintendo'?'full':null,singleActions[provider]]]:[['incremental','Quick update'],['full','Full rescan']]){
      const button=document.createElement('button');button.type='button';button.textContent=label;
      if(mode)button.dataset.mode=mode;else button.dataset.importAction='';
      if(onImport)button.addEventListener('click',()=>onImport(mode));
      body.append(button);actions.push(button);
    }
    const status=document.createElement('p');status.className='status';status.dataset.importStatus='';status.setAttribute('role','status');
    status.textContent={xbox:'Let Xbox Library finish loading before importing.',playstation:'Let the Purchased library finish loading before importing.',nintendo:'Let Nintendo finish loading the card list before importing.'}[provider]??'';
    const help=document.createElement('details'),summary=document.createElement('summary'),text=document.createElement('p');
    help.dataset.importHelp='';summary.textContent='How importing works';text.textContent=importHelp[provider];help.append(summary,text);body.append(status,help);
    // Slots accept only extension-authored markup. They never build common controls.
    const append=(parent,markup)=>{if(markup){const template=document.createElement('template');template.innerHTML=markup;parent.append(template.content);}};
    append(body,specialized);append(body,diagnostics);panel.append(body);append(panel,footer);
    for(const section of body.querySelectorAll('details'))if(/diagnostic/iu.test(section.querySelector('summary')?.textContent??'')){section.dataset.providerDiagnostic='';section.hidden=true;}
    shadow.replaceChildren(baseStyle,panel);
    // Attach completes preference loading before either presentation is shown.
    panel.hidden=true;
    return {panel,body,actions,status};
  }
  function attach(shadow,provider,{optionalSiteAccess=false}={}) {
    const panel = shadow?.querySelector?.('.panel');
    if (!panel || shadow.querySelector('[data-galactic-floating-panel-control]')) return;
    if(provider&&panel.dataset.providerOverlay!==provider)throw Error('Use the shared provider overlay renderer before attaching account controls.');
    if(optionalSiteAccess){
      let revision=0;
      const refresh=async()=>{
        const expected=++revision;
        const allowed=await checkSiteAccess(provider).then(()=>true,()=>false);
        if(revision===expected)shadow.host.hidden=!allowed;
      };
      shadow.host.hidden=true;
      chrome.runtime.onMessage?.addListener((message,sender)=>{
        if(message?.type==='GL_PROVIDER_SITE_ACCESS_CHANGED'&&sender.id===chrome.runtime.id&&!sender.tab)void refresh();
      });
      void refresh();
    }
    panel.dataset.providerDiagnostics='disabled';
    const diagnosticSections=[...panel.querySelectorAll('details')].filter(section=>/diagnostic/iu.test(section.querySelector('summary')?.textContent??''));
    const diagnosticControls=[...panel.querySelectorAll('[data-export-report], [data-export-scan], [data-export-evidence], [data-export-diagnostics], [data-export-timing], [data-export-sample]')];
    for(const element of [...diagnosticSections,...diagnosticControls])element.dataset.providerDiagnostic='';
    for(const control of diagnosticControls)if(!control.closest('details')&&diagnosticSections[0])diagnosticSections[0].append(control);
    for(const section of diagnosticSections)section.hidden=true;
    if(provider)diagnosticsEnabled(provider).then(enabled=>{
      panel.dataset.providerDiagnostics=enabled?'enabled':'disabled';
      for(const section of diagnosticSections)section.hidden=!enabled;
    });
    const oldHeading=[...panel.querySelectorAll('h3, p > strong:first-child')].find(element=>/^(?:Galactic Library|Audible ownership check)/u.test(element.textContent));
    const heading=document.createElement('h2');heading.className='galactic-panel-heading';
    heading.textContent=provider?`Galactic Library · ${names[provider]??provider}`:oldHeading?.textContent??'Galactic Library';
    if(oldHeading){const next=oldHeading.nextSibling;if(next?.nodeName==='BR')next.remove();oldHeading.remove();}
    panel.prepend(heading);
    if(provider){
      const controls=document.createElement('div');
      controls.innerHTML='<p data-profile-status role="status">Loading saved account...</p><div data-profile-summary hidden><button type="button" data-profile-change>Change account</button><p>Using a different account on this site? Select Change account first.</p></div><div data-profile-editor><label data-profile-choice-label hidden>Use saved account <select data-profile-choice></select></label><label>Account nickname <input data-profile-label maxlength="100" placeholder="e.g. Personal" list="galactic-profile-names"></label><datalist id="galactic-profile-names"></datalist><p>This nickname is your label for the website account. GL does not sign you in or verify your login. Use Add account for another account. Rename saved accounts in GL Providers; editing this field does not rename them.</p><p data-profile-new-help hidden>Quick update automatically scans the full library for a new account.</p><label data-profile-confirm-label><input type="checkbox" data-profile-confirm> I checked that the signed-in account matches this nickname</label><br><label><input type="checkbox" data-profile-switch> Confirm switching to this account</label><p><a data-profile-manage target="_blank" rel="noopener">Rename or manage accounts in GL Providers</a></p><button type="button" data-profile-cancel hidden>Cancel account change</button></div>';
      controls.dataset.providerAccount='';
      controls.style.cssText='font-size:12px;margin:10px 0';
      panel.querySelector('button').before(controls);
      let mode='full';
      const input=controls.querySelector('[data-profile-label]');
      let remembered=null,automatic=false,edited=false,hintValue='',resolved=false,lastProfileReply=null;
      const editor=controls.querySelector('[data-profile-editor]'),summary=controls.querySelector('[data-profile-summary]'),choice=controls.querySelector('[data-profile-choice]');
      controls.querySelector('[data-profile-manage]').href=(chrome.runtime.getURL?.('options.html')??'')+'#providers';
      const session={read:()=>({profileLabel:input.value.trim(),confirmed:controls.querySelector('[data-profile-confirm]').checked||automatic&&lastProfileReply?.reuseAllowed!==true,switchProfile:controls.querySelector('[data-profile-switch]').checked,mode,
        ...(choice.value!=='__add__'&&lastProfileReply?.profiles?.some(p=>p.profileId===choice.value)?{profileId:choice.value}:{}),
        ...(remembered&&input.value.trim()===remembered.profileLabel&&!controls.querySelector('[data-profile-switch]').checked?{profileId:remembered.profileId,rememberedProfile:lastProfileReply?.reuseAllowed===true}:{})})};
      session.generation=0;session.status=panel.querySelector('[data-import-status]');
      // Account resolution: shown only for affirmative different-account
      // evidence or an ambiguous multi-account destination. Each choice is
      // explicit, applies to the next start only, and nothing is saved until
      // the restarted scan commits.
      const resolutionBox=document.createElement('div');resolutionBox.dataset.accountResolution='';resolutionBox.hidden=true;resolutionBox.setAttribute('role','alert');resolutionBox.style.cssText='border:1px solid var(--gh-border);border-radius:6px;padding:8px;margin:8px 0';controls.append(resolutionBox);
      let replaceOnce=false,lastAction=null;
      const readContext=session.read;session.read=()=>({...readContext(),...(replaceOnce?{confirmAccountReplace:true}:{})});
      const hideResolution=()=>{resolutionBox.hidden=true;resolutionBox.replaceChildren();};
      const savedName=id=>lastProfileReply?.profiles?.find(p=>p.profileId===id)?.nickname||'Default account';
      const confirmTarget=()=>{controls.querySelector('[data-profile-confirm]').checked=true;};
      const restart=()=>{hideResolution();if(lastAction?.isConnected&&!lastAction.disabled)lastAction.click();};
      const chooseProfile=id=>{choice.value=id;choice.dispatchEvent(new Event('change'));controls.querySelector('[data-profile-switch]').checked=id!==lastProfileReply?.profileId;confirmTarget();};
      const showResolution=resolution=>{
        const site=names[provider]??provider,current=resolution.profileLabel||lastProfileReply?.profileLabel||'Default account',options=new Set(resolution.options??[]);
        const message=document.createElement('p'),actions=document.createElement('p');actions.className='actions';
        const action=(label,run,help)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.addEventListener('click',run);actions.append(b,document.createTextNode(' '));if(help){const h=document.createElement('p');h.textContent=help;resolutionBox.append(h);}};
        resolutionBox.replaceChildren(message);
        if(resolution.code==='matched-other-profile'&&resolution.matchedProfileId){
          message.textContent=`This ${site} account is already saved as “${savedName(resolution.matchedProfileId)}”. Nothing was saved.`;
          action(`Update “${savedName(resolution.matchedProfileId)}” instead`,()=>{chooseProfile(resolution.matchedProfileId);restart();});
        }else if(resolution.code==='account-mismatch'){
          message.textContent=`The signed-in ${site} account is different from the one saved as “${current}”. Nothing was saved, and each saved account keeps its own items.`;
          if(options.has('create-profile'))action('Save as a separate account',()=>{chooseProfile('__add__');input.value='';controls.querySelector('[data-profile-switch]').checked=true;confirmTarget();restart();});
          if(options.has('confirm-replace'))action(`Use “${current}” for this account`,()=>{confirmTarget();replaceOnce=true;restart();},`Choose “Use “${current}”” only if this saved account should now follow the signed-in account. Items already saved there are kept.`);
        }else{
          message.textContent=`More than one ${site} account is saved. Choose which saved account is signed in, then start the update again. Nothing was saved.`;
          action('Choose account',()=>{hideResolution();controls.querySelector('[data-profile-change]').click();});
        }
        action('Cancel',()=>{hideResolution();if(session.status)session.status.textContent='Cancelled. Nothing was saved.';});
        resolutionBox.append(actions);resolutionBox.hidden=false;
      };
      session.resolved=result=>{replaceOnce=false;if(result?.ok)hideResolution();else if(result?.resolution)showResolution(result.resolution);};
      const invalidate=()=>{session.generation++;session.context=null;session.resume=null;};
      input.addEventListener('input',()=>{edited=true;automatic=false;remembered=null;invalidate();editor.hidden=false;summary.hidden=true;controls.querySelector('[data-profile-cancel]').hidden=!lastProfileReply?.profileId;controls.querySelector('[data-profile-confirm]').checked=false;controls.querySelector('[data-profile-confirm-label]').hidden=false;controls.querySelector('[data-profile-status]').textContent='Confirm the account you want to update.';});
      controls.querySelector('[data-profile-switch]').addEventListener('change',invalidate);
      controls.querySelector('[data-profile-change]').addEventListener('click',()=>{invalidate();remembered=null;automatic=false;edited=true;editor.hidden=false;summary.hidden=true;controls.querySelector('[data-profile-confirm-label]').hidden=false;controls.querySelector('[data-profile-confirm]').checked=false;controls.querySelector('[data-profile-cancel]').hidden=false;choice.focus();});
      controls.querySelector('[data-profile-cancel]').addEventListener('click',()=>{invalidate();edited=false;applyProfile(lastProfileReply);if(summary.hidden)input.focus();else controls.querySelector('[data-profile-change]').focus();});
      choice.addEventListener('change',()=>{input.value=choice.value==='__add__'?'':lastProfileReply?.profiles?.find(p=>p.profileId===choice.value)?.nickname??'';input.readOnly=choice.value!=='__add__';controls.querySelector('[data-profile-new-help]').hidden=choice.value!=='__add__';input.dispatchEvent(new Event('input'));if(!input.readOnly)input.focus();});
      function applyProfile(result){
        if(!result?.ok)throw Error(result?.error??'Could not read saved accounts.');
        lastProfileReply=result;
        const profiles=result.profiles??[];
        controls.querySelector('datalist').replaceChildren();choice.replaceChildren();
        for(const profile of profiles){const suggestion=document.createElement('option');suggestion.value=profile.nickname;controls.querySelector('datalist').append(suggestion);const option=document.createElement('option');option.value=profile.profileId;option.textContent=profile.nickname||'Default account';choice.append(option);}
        const add=document.createElement('option');add.value='__add__';add.textContent='Add account';choice.append(add);
        controls.querySelector('[data-profile-choice-label]').hidden=!profiles.length;
        if(!edited){input.value=result.profileLabel??'';choice.value=profiles.some(p=>p.profileId===result.profileId)?result.profileId:'__add__';input.readOnly=choice.value!=='__add__';controls.querySelector('[data-profile-switch]').checked=false;controls.querySelector('[data-profile-confirm]').checked=false;}
        if(!edited&&(profiles.length===0||profiles.length===1&&result.profileId)){
          automatic=true;
          remembered=result.profileId?{profileId:result.profileId,profileLabel:result.profileLabel??''}:null;editor.hidden=true;summary.hidden=false;
          controls.querySelector('[data-profile-confirm-label]').hidden=true;
          controls.querySelector('[data-profile-status]').textContent=`Selected account for updates: ${result.profileLabel||'Default account'}`;
        }else if(!edited){remembered=null;editor.hidden=false;summary.hidden=true;controls.querySelector('[data-profile-confirm-label]').hidden=false;controls.querySelector('[data-profile-status]').textContent='Select and confirm the signed-in account.';}
      }
      session.refresh=async generation=>{
        try{const result=await chrome.runtime.sendMessage({type:'GET_PROVIDER_PROFILE',provider});if(generation!==session.generation||sessions.get(provider)!==session)return;edited=false;applyProfile(result);}
        catch{controls.querySelector('[data-profile-status]').textContent='Library saved. Reload this page to refresh the account controls.';}
      };
      sessions.set(provider,session);
      shadow.addEventListener('click',event=>{const button=event.target.closest('button');if(button&&(['full','incremental'].includes(button.dataset.mode)||button.hasAttribute('data-import-action'))){mode=button.dataset.mode??'full';lastAction=button;invalidate();}},true);
      const performanceApi=provider==='kobo'?global.GalacticContentsPerformance:null;
      const accountTiming=performanceApi?.trace(`lookup-${crypto.randomUUID().replace(/-/gu,'').slice(0,12)}-100`,'provider');
      if(accountTiming)accountTiming.providerPhase='account';
      let hintFinished=provider!=='kobo',profileFinished=false,profileFailed=false;
      const reportAccountTiming=()=>{
        if(!accountTiming||!hintFinished||!profileFinished)return;
        chrome.runtime.sendMessage({type:'GL_PROVIDER_UI_TIMING',provider,timing:performanceApi.clean(accountTiming.finish(profileFailed?'failed':'prepared'))}).catch(()=>{});
      };
      const diagnostic=()=>accountTiming?{diagnosticLookupId:accountTiming.id,diagnosticSentEpochMs:performanceApi.now()}:{};
      const hintEnd=accountTiming?.begin('provider_hint_message');
      if(provider==='kobo')chrome.runtime.sendMessage({type:'GET_PROVIDER_PROFILE_HINT',provider,...diagnostic()}).then(result=>{
        hintEnd?.();performanceApi?.merge(accountTiming,result.performance);
        if(accountTiming&&result.performance?.profileHintStatus)accountTiming.profileHintStatus=result.performance.profileHintStatus;
        if(!resolved&&!edited&&!input.value&&result?.hint){
          hintValue=result.hint.nickname;input.value=hintValue;
          controls.querySelector('[data-profile-status]').textContent='Checking which saved account this import will update...';
          accountTiming?.begin('provider_hint_display')();
        }
      }).catch(()=>{hintEnd?.();}).finally(()=>{hintFinished=true;reportAccountTiming();});
      const profileEnd=accountTiming?.begin('provider_profile_message');
      session.ready=chrome.runtime.sendMessage({type:'GET_PROVIDER_PROFILE',provider,...diagnostic()}).then(result=>{
        profileEnd?.();performanceApi?.merge(accountTiming,result.performance);
        resolved=true;
        applyProfile(result);
        accountTiming?.begin('provider_verified_display')();
      }).catch(error=>{profileFailed=true;profileEnd?.();controls.querySelector('[data-profile-status]').textContent='Could not load saved accounts. Reload this page before updating.';throw error;})
        .finally(()=>{profileFinished=true;reportAccountTiming();});
      // A click during hydration waits for the same account result. Failure
      // keeps scans blocked; never infer consent from an unresolved lookup.
      session.ready.catch(()=>{});
    }
    const body=panel.querySelector('.panel-body')??panel;
    const status=panel.querySelector('.status, [data-import-status]'),help=panel.querySelector('[data-import-help]');
    const contents=panel.querySelector('[data-book-contents-workflow]');
    // The same import order precedes any specialized workflow (Kindle).
    for(const element of [status,help].filter(Boolean)){
      if(contents)contents.before(element);else body.append(element);
    }
    for(const section of diagnosticSections)body.append(section);
    const style = document.createElement('style');
    style.textContent = ':host { color-scheme:var(--gh-color-scheme); } .panel { position:relative; } button:hover:not(:disabled) { background:var(--gh-accent-hover); } button:active:not(:disabled) { background:var(--gh-accent-pressed); } button:disabled { background:var(--gh-disabled); color:var(--gh-disabled-text); cursor:default; } input,select,textarea { background:var(--gh-input); color:var(--gh-text); border:1px solid var(--gh-input-border); accent-color:var(--gh-accent); font:inherit; max-width:100%; } button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,a:focus-visible,summary:focus-visible { outline:2px solid var(--gh-focus); outline-offset:3px; } .galactic-panel-minimize { position:absolute; right:9px; top:9px; padding:3px 7px; font-size:12px; } .galactic-panel-restore { border:1px solid var(--gh-border); border-radius:7px; background:var(--gh-accent); box-shadow:var(--gh-shadow); color:var(--gh-on-accent); cursor:pointer; font:14px/1.4 var(--gh-font); padding:7px 10px; }';
    const minimize = document.createElement('button');
    style.textContent += `
      :host { width:360px!important; max-width:calc(100vw - 36px)!important; font:14px/1.4 var(--gh-font,system-ui,sans-serif)!important; }
      .panel { box-sizing:border-box; width:100%; max-width:100%; max-height:calc(100vh - 36px); overflow:auto; padding:14px; border-radius:8px; overflow-wrap:anywhere; }
      .panel:has(.panel-body) { display:flex; flex-direction:column; overflow:hidden; }
      .panel-body { min-height:0; overflow:auto; padding:5px; margin:-5px; }
      .galactic-panel-heading { flex-shrink:0; font:700 14px/1.4 var(--gh-font,system-ui,sans-serif); margin:0 0 10px; padding-right:76px; overflow-wrap:anywhere; }
      .panel p { margin:0 0 10px; } .panel button { font:inherit; border-radius:5px; padding:8px 10px; margin:3px 2px 3px 0; }
      .panel .galactic-panel-minimize { font-size:12px; padding:3px 7px; margin:0; }
      .panel label { overflow-wrap:anywhere; } .panel input:not([type=checkbox]),.panel select { box-sizing:border-box; max-width:100%; }
      .panel details { margin-top:10px; } .panel summary { cursor:pointer; } .panel .status { margin-top:10px; }
      .contents-controls { flex-shrink:0; } .panel[hidden] { display:none; }
      .panel:not([data-provider-diagnostics="enabled"]) [data-provider-diagnostic] { display:none!important; }
    `;
    minimize.type = 'button';
    minimize.className = 'galactic-panel-minimize';
    minimize.dataset.galacticFloatingPanelControl = 'minimize';
    minimize.textContent = 'Minimize';
    minimize.setAttribute('aria-label', 'Minimize Galactic Library panel');
    const restore = document.createElement('button');
    restore.type = 'button';
    restore.className = 'galactic-panel-restore';
    restore.dataset.galacticFloatingPanelControl = 'restore';
    restore.textContent = 'Galactic Library — Expand';
    restore.hidden = true;
    const state={shadow,provider,key:panelStateKey(provider),helpKey:'galacticLibraryPanelHelp:'+provider,changed:false,helpChanged:false,helpValue:false,applyHelp(open){
      this.helpValue=open;if(help)help.open=open;
    },apply(minimized){
      panel.hidden=minimized;restore.hidden=!minimized;panel.dataset.panelStateReady='true';
    }};
    const choose=minimized=>{
      state.changed=true;state.apply(minimized);
      (minimized?restore:minimize).focus();
      savePanelPreference(provider,{minimized});
    };
    restore.addEventListener('click',()=>choose(false));
    minimize.addEventListener('click',()=>choose(true));
    help?.addEventListener('toggle',()=>{
      if(help.open===state.helpValue)return;
      state.helpChanged=true;state.helpValue=help.open;
      savePanelPreference(provider,{helpOpen:help.open});
    });
    panel.append(minimize);
    shadow.append(style, restore);
    observePanelStates();panelStates.add(state);
    // The panel stays hidden until the saved state arrives. Unavailable preferences show it expanded and write
    // nothing, so a saved choice is never replaced by the fallback; a choice made meanwhile wins.
    readPanelPreferences(provider).then(saved=>{
      if(!state.helpChanged)state.applyHelp(saved?.helpOpen===true);
      if(!state.changed)state.apply(saved?.minimized===true);
    });
  }
  // Ownership is a presentation decision, never a purchase-sharing grant.
  function importerOwnership(host,provider,isBusy=()=>false){
    if(!['humble','fanatical'].includes(provider))return {check:async()=>true,dispose(){}};
    const selector=provider==='humble'?'#hcl-importer':'#fanatical-library-importer';
    const name=provider==='humble'?'Humble Library':'Fanatical Library';
    let disposed=false,pending=null,owner='checking',pageReady,lastCheck=0,seenPeer=null,arrivalTimer;
    const notice=document.createElement('aside');notice.dataset.importerOwnership=provider;
    notice.style.cssText='position:fixed;right:18px;bottom:18px;z-index:2147483647;max-width:320px;padding:14px;background:var(--gh-surface,#202938);color:var(--gh-text,#fff);border:1px solid var(--gh-border,#677);border-radius:8px;font:14px/1.4 system-ui;';
    const text=document.createElement('p'),retry=document.createElement('button'),reload=document.createElement('button');
    text.setAttribute('role','status');retry.textContent='Check importer again';reload.textContent='Reload provider page';
    const noticeStyle=document.createElement('style');noticeStyle.textContent=`
      [data-importer-ownership] p { margin:0 0 12px; }
      [data-importer-ownership] .recovery-actions { display:flex; flex-wrap:wrap; gap:8px; }
      [data-importer-ownership] button { appearance:none; font:inherit; line-height:1.4; padding:8px 10px; border:1px solid transparent; border-radius:5px; cursor:pointer; background:var(--gh-accent,#7c3aed); color:var(--gh-on-accent,#fff); font-weight:500; box-shadow:none; text-transform:none; letter-spacing:normal; }
      [data-importer-ownership] button[data-primary] { font-weight:600; }
      [data-importer-ownership] button:hover:not(:disabled) { background:var(--gh-accent-hover,#6d28d9); }
      [data-importer-ownership] button:active:not(:disabled) { background:var(--gh-accent-pressed,#5b21b6); }
      [data-importer-ownership] button:focus-visible { outline:2px solid var(--gh-focus,#c4b5fd); outline-offset:3px; }
      [data-importer-ownership] button:disabled { background:var(--gh-disabled,#475569); color:var(--gh-disabled-text,#cbd5e1); opacity:1; cursor:wait; }
    `;
    const actions=document.createElement('div');actions.className='recovery-actions';reload.dataset.primary='';
    retry.type=reload.type='button';actions.append(retry,reload);notice.append(noticeStyle,text,actions);notice.hidden=true;host.after(notice);
    const show=(node,visible)=>{if(visible)node.style.removeProperty('display');else node.style.setProperty('display','none','important');};
    function present(){
      if(disposed)return;
      const peer=document.querySelector(selector);
      if(peer!==seenPeer){seenPeer=peer;if(peer){clearTimeout(arrivalTimer);arrivalTimer=setTimeout(()=>check(),250);}}
      // Finish an already-started GL import before changing its interface.
      const running=isBusy();show(host,running||owner==='galactic');
      if(peer)show(peer,!running&&owner!=='galactic'&&pageReady!==false);
      const missing=owner==='companion'&&(!peer||pageReady===false);
      notice.hidden=running||!(missing||owner==='unavailable');
      const message=missing?name+' manages imports. Reload this page to show its importer. Connect and sync in GL Providers to share saved purchases.':'Could not verify '+name+'. No import has started. Check that the extension is enabled, then check again or reload this page.';
      if(text.textContent!==message)text.textContent=message;
    }
    async function check(){
      if(disposed)return false;if(pending)return pending;
      retry.disabled=true;retry.textContent='Checking...';retry.setAttribute('aria-busy','true');
      pending=(async()=>{try{const result=await chrome.runtime.sendMessage({type:'GET_PROVIDER_IMPORTER',provider});if(disposed)return false;owner=result?.ok===true&&['galactic','companion','unavailable'].includes(result.owner)?result.owner:'unavailable';pageReady=result?.pageReady;}
      catch{owner='unavailable';}finally{lastCheck=Date.now();pending=null;retry.disabled=false;retry.textContent='Check importer again';retry.removeAttribute('aria-busy');present();}return owner==='galactic';})();return pending;
    }
    retry.addEventListener('click',check);reload.addEventListener('click',()=>global.location.reload());
    const focus=()=>{if(Date.now()-lastCheck>1000&&!document.hidden)check();};
    global.addEventListener('focus',focus);document.addEventListener('visibilitychange',focus);
    const observer=new MutationObserver(()=>{if(!host.isConnected){dispose();return;}present();});
    observer.observe(document.documentElement,{childList:true,subtree:true});
    // No persisted installed flag. A bounded live check also recovers enable/disable
    // transitions while the provider page stays in the foreground.
    const timer=global.setInterval(()=>{if(!document.hidden&&!isBusy())check();},30000);
    function dispose(){if(disposed)return;disposed=true;clearTimeout(arrivalTimer);clearInterval(timer);observer.disconnect();global.removeEventListener('focus',focus);document.removeEventListener('visibilitychange',focus);notice.remove();const peer=document.querySelector(selector);if(peer)show(peer,true);}
    show(host,false);check();return {check,present,dispose};
  }
  global.GalacticFloatingPanel = { render,attach,diagnosticsEnabled,importerOwnership };
}(globalThis));
