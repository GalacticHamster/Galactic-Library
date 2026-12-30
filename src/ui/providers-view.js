import {providerLogo} from './provider-logo.js';
import {formatDate,countLabel} from './formatters.js';
import {afterFeedbackPaint} from './operation-feedback.js';
import {providerAccounts,createAccountActions,updateEligibility,createProfileManagementActions,providerActionLabel} from './provider-accounts.js';
import {AUDIBLE_MARKETPLACES} from '../lib/provider-i18n.js';
import {getOptionalTarget,hasOptionalHostPermission,requestOptionalHostPermission,revokeOptionalHostPermission} from '../lib/optional-provider-hosts.js';

const node=(tag,text)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
const date=value=>value?formatDate(value):'Not yet';
const nickname=p=>p.nickname||(['humble','fanatical'].includes(p.provider)?'Default account':'Unnamed account');
const health=p=>({running:'Update in progress',succeeded:'Last update completed',failed:'Last update failed',partial:'Last update incomplete',cancelled:'Update cancelled'})[p.syncHealth?.status]??'No recent update details';

export function createProvidersView({select,rename,preview,remove,reset,openProvider,onDatabase}){
 let database=null,busy=false;
 const element=node('div');element.id='provider-accounts';
 const status=node('p');status.setAttribute('role','status');
 const cards=node('div');cards.className='provider-cards';element.append(status,cards);
 const openCards=new Set();
 const companionCards=new Map(['humble','fanatical'].map(provider=>[provider,document.querySelector('#purchase-sharing-'+provider)]));
 const actions=createAccountActions({read:()=>database,select,rename});
 const management=createProfileManagementActions({read:()=>database,preview,remove,reset});
 async function enableSite(site,target){
   const permission=await requestOptionalHostPermission(target.id,globalThis.chrome);
   if(!permission.granted)throw Error(`Site access for ${site.name} was not granted. Your saved library was not changed.`+(site.provider==='libro-fm'?' Import Libro.fm CSV works without site access.':''));
   const outcome=await globalThis.chrome?.runtime?.sendMessage?.({type:'SYNC_OPTIONAL_PROVIDER_HOST',targetId:target.id,injectOpenTabs:true});
   if(!outcome?.ok||!outcome.granted)throw Error(outcome?.error??`Could not enable the ${site.name} importer.`);
 }
 function button(label,run){const b=node('button',label);b.type='button';b.disabled=busy;b.addEventListener('click',()=>{if(!busy)run();});return b;}
 function dialog(title){
   const root=node('dialog');root.className='account-dialog';const heading=node('h3',title);root.setAttribute('aria-label',title);root.append(heading);
   const feedback=node('p');feedback.setAttribute('role','status');
   const controls=node('p');controls.className='actions';const cancel=button('Cancel',()=>{root.close();root.remove();});controls.append(cancel);
   root.append(feedback,controls);element.append(root);
   root.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
   return {root,feedback,controls,cancel};
 }
 async function commit(d,run,message='Saved. Other remembered accounts remain in Library.'){
   if(busy)return;busy=true;for(const b of d.root.querySelectorAll('button,input'))b.disabled=true;
   d.feedback.textContent='Saving account changes...';d.feedback.setAttribute('aria-busy','true');d.feedback.classList.add('operation-status');
   try{await afterFeedbackPaint();const next=await run();database=next;d.root.close();d.root.remove();busy=false;onDatabase(next);status.textContent=message;}
   catch(error){d.feedback.textContent=error.message;for(const b of d.root.querySelectorAll('button,input'))b.disabled=false;}
   finally{busy=false;d.feedback.setAttribute('aria-busy','false');}
 }
 function selectAccount(site,p){
   const expected=database.providers[site.provider]?.activeProfileId;
   const d=dialog('Select '+nickname(p)+' for updates');
   const description=node('p',`Select this ${site.name} account for future updates. Its saved import progress will be restored. No scan starts, and other accounts stay in Library.`);
   const label=node('label');label.className='ownership-choice';const confirm=node('input');confirm.type='checkbox';label.append(confirm,document.createTextNode('I will verify this is the account signed in on the provider website before updating.'));
   d.root.insertBefore(description,d.feedback);d.root.insertBefore(label,d.feedback);
   const submit=button('Select account',()=>{if(!confirm.checked){d.feedback.textContent='Confirm which account you intend to update.';return;}commit(d,()=>actions.select(p.profileId,expected,true));});
   d.controls.append(submit);d.root.showModal();
 }
 function renameAccount(site,p){
   const d=dialog(p.nickname?'Rename account':'Name this account');
   const label=node('label','Account nickname');label.className='stacked-label';const input=node('input');input.maxLength=100;input.value=p.nickname;input.placeholder='For example, Personal';label.append(input);
   d.root.insertBefore(node('p','Choose a name you recognize for this '+site.name+' account. This is your label, not a verified website login. Naming does not reimport items or change their ownership.'),d.feedback);d.root.insertBefore(label,d.feedback);
   d.controls.append(button('Save nickname',()=>{if(!input.value.trim()){d.feedback.textContent='Enter an account nickname.';return;}commit(d,()=>actions.rename(p.profileId,input.value));}));d.root.showModal();input.focus();
 }
 function updateAccount(site,p,mode){
   const current=database.providerProfiles[p.profileId];
   if(!current||database.providers[site.provider]?.activeProfileId!==p.profileId){status.textContent='The selected update account changed. Review its current controls.';return;}
   const permission=updateEligibility({...p,nickname:current.nickname,syncHealth:current.state.syncHealth},current.state);
   const allowed=mode==='quick'?permission.quick:permission.full;
   if(!allowed){status.textContent=mode==='quick'?permission.quickReason:permission.fullReason;return;}
   const label=providerActionLabel(site.provider,mode),d=dialog(label+' · '+site.name);p={...p,nickname:current.nickname};
   if(['humble','fanatical'].includes(site.provider)){
     d.root.insertBefore(node('p',site.provider==='humble'?'Direct Humble importing in Galactic Library is paused because Humble retired its legacy /api/v1 purchase API. Existing saved Humble records and history remain preserved. Install or open Humble Library to share new purchases; supported saved purchases share automatically by default.':'Open the provider page to import. A responsive Fanatical Library handles its own purchases; otherwise use Galactic Library. Check the signed-in store account in the active importer. Supported saved purchases share automatically by default. Use the sharing setting to turn this off; account choices stay in Advanced.'),d.feedback);
     d.controls.append(button('Open importer',async()=>{try{const result=await openProvider(site.url);d.feedback.textContent=result?.owner==='companion'?result.name+' handles this import. Use its progress, retry and diagnostic controls on the provider page.':'Provider page opened. No import has started.';}catch(error){d.feedback.textContent=error.message;}}));d.root.showModal();return;
   }
   d.root.insertBefore(node('p',site.scope||(mode==='quick'?'Quick update uses saved import history when available; otherwise it scans the complete supported library automatically. See the provider panel for what is checked.':'Check the complete supported listing for this saved account. Missing items may move to Earlier imports; captured contents, reviews and other saved accounts are retained.')),d.feedback);
   const unambiguous=site.accounts.length===1&&current.state.connected&&current.state.lastSync;
   d.root.insertBefore(node('p',`On ${site.name}, sign in to ${nickname(p)}. ${unambiguous?'The panel remembers this saved account; choose another nickname before updating a different store account.':'Check the account nickname on the Galactic Library panel and confirm the signed-in account.'} Then choose ${label}. Opening the site does not start an import.`),d.feedback);
   if(site.provider==='fandango-at-home'&&mode==='quick')d.root.insertBefore(node('p','Fandango Quick update uses Recently Purchased View All grids when available. Otherwise it checks the full library using the reported totals. Full rescan always checks the complete supported listing.'),d.feedback);
   const open=button('Open '+site.name+' website',async()=>{try{const target=getOptionalTarget('gl-opt-'+site.provider);if(target)await enableSite(site,target);await openProvider(site.url);d.feedback.textContent='Provider page opened. Check the selected account and start the update there.';}catch(error){d.feedback.textContent=error.message;}});d.controls.append(open);d.root.showModal();
 }
 function resetAccount(site,p){
   const d=dialog('Reset import history · '+nickname(p));
   d.root.insertBefore(node('p',`Recovery only: forget the saved update position and coverage for this ${site.name} account. Imported items, acquired contents, source history and your reviews stay saved. The next import scans the complete supported library automatically. No scan starts now.`),d.feedback);
   const label=node('label');label.className='ownership-choice';const confirm=node('input');confirm.type='checkbox';label.append(confirm,document.createTextNode('I understand the next import requires a complete scan.'));d.root.insertBefore(label,d.feedback);
   d.controls.append(button('Reset import history',()=>{if(!confirm.checked){d.feedback.textContent='Confirm the reset before continuing.';return;}commit(d,()=>management.reset(p.profileId,true),`Import history reset. Existing records and captured evidence are retained; the next import scans the complete supported library.`);}));d.root.showModal();
 }
 async function removeAccount(site,p){
   const d=dialog('Remove saved account · '+nickname(p));d.root.insertBefore(node('p','Loading the current removal preview…'),d.feedback);d.root.showModal();
   try{
     const plan=await management.preview(p.profileId);if(!d.root.isConnected)return;
     const intro=d.root.querySelector('p');intro.textContent=`Permanently remove ${nickname(p)} from ${site.name}: ${plan.records} imported items and ${plan.historicalRecords} earlier records. Other accounts remain saved. This is not disconnecting or temporarily hiding an account.`;
     const deps=node('ul');
     const labels={contentReviews:'contents reviews',manualMatchDecisions:'saved title relationships',editionSeparations:'edition separations',enrichmentHistory:'source/history entries',enrichmentReviews:'book reviews',titleAliases:'alternate-title records',ownershipReviews:'ownership confirmations',ownershipProposals:'purchase proposals',readingStates:'reading states',readingOrders:'reading orders affected',reminderReviews:'reminder decisions',kindleContentsObservations:'Kindle source-observation records',companionFeeds:'companion reminder feeds'};
     for(const [key,n]of Object.entries(plan.dependencies))if(n)deps.append(node('li',`${n} ${labels[key]??'related saved entries'}`));
     deps.append(node('li',`${plan.canonicalGroups} Library groups affected; shared groups retain other accounts’ records.`));
     if(plan.jobs.kindle)deps.append(node('li',`Kindle contents progress will be removed: ${plan.jobs.kindle.cursor}/${plan.jobs.kindle.total} completed.`));
     if(plan.jobs.googleAffectedTargets)deps.append(node('li',`${plan.jobs.googleAffectedTargets} book lookup targets affected.`));
     if(plan.jobs.purchaseSync)deps.append(node('li','Automatic purchase sync for this account will be disconnected. Other accounts remain unchanged.'));
     if(plan.jobs.scan)deps.append(node('li','A dependent in-progress import will lose permission to save.'));
     if(plan.jobs.fandangoNavigationContexts||plan.jobs.pendingCompanionUploads)deps.append(node('li','Related pending provider/companion work will be cancelled.'));
     d.root.insertBefore(deps,d.feedback);d.root.insertBefore(node('p','This deletes the account’s acquired source evidence and reviews listed above. Export a backup in Settings first if you may need them. Changes since this preview require a fresh preview.'),d.feedback);
     const label=node('label');label.className='ownership-choice';const confirm=node('input');confirm.type='checkbox';label.append(confirm,document.createTextNode('Permanently remove this account and its affected saved evidence.'));d.root.insertBefore(label,d.feedback);
     const submit=button('Remove account permanently',()=>{if(!confirm.checked){d.feedback.textContent='Confirm permanent removal before continuing.';return;}commit(d,()=>management.remove(p.profileId,plan.dependencyStamp,true),'Account removed. Other accounts and their records remain saved.');});submit.className='danger';d.controls.append(submit);
   }catch(error){d.feedback.textContent='Could not load the removal preview: '+error.message;}
 }
 function update(next){
   database=next;if(busy)return;
   cards.replaceChildren(...providerAccounts(database).map(site=>{
     const card=companionCards.get(site.provider)??node('details');card.className='tool-card provider-card';card.dataset.provider=site.provider;card.open=openCards.has(site.provider)||card.open;
     const selected=site.accounts.find(p=>p.active),summary=card.querySelector(':scope > summary')??node('summary');summary.replaceChildren();const title=node('strong',site.name);title.className='provider-card-title';const logo=providerLogo(site.provider);if(logo)title.prepend(logo);summary.append(title,node('span',site.accounts.length?`${site.accounts.length} saved account${site.accounts.length===1?'':'s'} · ${countLabel(site.accounts.reduce((n,p)=>n+p.recordCount,0),'item')}`:'Not imported'));card.prepend(summary);
     if(!card.dataset.accountEvents){card.dataset.accountEvents='true';card.addEventListener('toggle',()=>{if(!card.isConnected)return;if(card.open)openCards.add(site.provider);else openCards.delete(site.provider);});}
     card.querySelector(':scope > .provider-account-body')?.remove();const body=node('div');body.className='provider-account-body';card.append(body);
     const companion=['humble','fanatical'].includes(site.provider),accountTools=node('details');
     if(companion){
       body.append(node('p','Saved accounts and store imports below are separate from the purchase-sync connection above. Connecting does not start a website scan.'));
       accountTools.append(node('summary','Saved accounts and store imports'));body.append(accountTools);
     }
     const accountHost=companion?accountTools:body;if(site.scope)accountHost.append(node('p',site.scope));
     accountHost.append(node('p',selected?`Selected for updates: ${nickname(selected)}.`:'No account selected for updates.'));
     const link=node('a',companion?'Open importer':site.accounts.length?'Open provider website':'Open '+site.name+' to import');link.href=site.url;link.target='_blank';link.rel='noreferrer';if(site.provider==='xbox'||companion)link.addEventListener('click',async event=>{event.preventDefault();try{const result=await openProvider(site.url);if(companion)status.textContent=result?.owner==='companion'?`${result.name} manages imports. Use its importer on the provider page. Saved purchases share automatically unless sharing is turned off.`:'Provider page opened. Use the available importer there; no import has started.';}catch(error){status.textContent=error.message;}});
     if(site.provider==='audible'){
       const row=node('p');row.className='actions';
       const label=node('label','Marketplace ');const select=node('select');select.setAttribute('aria-label','Audible marketplace');
       for(const market of AUDIBLE_MARKETPLACES){const opt=node('option',`${market.host.replace(/^www\./u,'')} (${market.code.toUpperCase()})`);opt.value=market.code;select.append(opt);}
       label.append(select);
       const revoke=button('Revoke site access',async()=>{
         const targetId=`gl-opt-audible-${select.value}`;
         const res=await revokeOptionalHostPermission(targetId,globalThis.chrome);
         revoke.hidden=true;
         status.textContent=res.removed?'Removed optional site access for this Audible marketplace. Previously imported audiobooks remain in your library.':'Optional site access was already inactive.';
       });
       revoke.hidden=true;
       const refreshAudibleControls=async()=>{
         const market=AUDIBLE_MARKETPLACES.find(m=>m.code===select.value)??AUDIBLE_MARKETPLACES[0];
         link.href=`${market.origin}/library/titles`;
         if(!market.optional){revoke.hidden=true;return;}
         const perm=await hasOptionalHostPermission(`gl-opt-audible-${market.code}`,globalThis.chrome);
         revoke.hidden=!perm.granted;
       };
       select.addEventListener('change',()=>{refreshAudibleControls().catch(()=>{});});
       link.addEventListener('click',async event=>{
         const market=AUDIBLE_MARKETPLACES.find(m=>m.code===select.value)??AUDIBLE_MARKETPLACES[0];
         if(!market.optional)return;
         event.preventDefault();
         const targetId=`gl-opt-audible-${market.code}`;
         const perm=await requestOptionalHostPermission(targetId,globalThis.chrome);
         if(!perm.granted){status.textContent=`Site access for ${market.host} was not granted. Your saved library was not changed.`;return;}
         try{await globalThis.chrome?.runtime?.sendMessage?.({type:'SYNC_OPTIONAL_PROVIDER_HOST',targetId,injectOpenTabs:true});}catch{}
         revoke.hidden=false;
         await openProvider(`${market.origin}/library/titles`);
         status.textContent=`Enabled ${market.host} and opened your Audible library.`;
       });
       row.append(label,revoke);accountHost.append(row);
       refreshAudibleControls().catch(()=>{});
     }
     if(site.provider==='steam'){
       const communityTarget=getOptionalTarget('gl-opt-steam-community');
       if(communityTarget){
         accountHost.append(node('p','Optional: allow Steam Community access to recover delisted Steam games missing from Steam Store. Ordinary Steam imports work without it.'));
         const communityRow=node('p');communityRow.className='actions';
         const enableCommunity=button('Enable Steam Community fallback',async()=>{
           const perm=await requestOptionalHostPermission(communityTarget.id,globalThis.chrome);
           if(!perm.granted){status.textContent='Optional Steam Community access was not granted. Ordinary Steam imports continue to work without it.';return;}
           enableCommunity.hidden=true;revokeCommunity.hidden=false;
           status.textContent='Enabled optional Steam Community access. The next Steam Quick update or Full rescan will check for delisted games.';
         });
         const revokeCommunity=button('Revoke Steam Community access',async()=>{
           const res=await revokeOptionalHostPermission(communityTarget.id,globalThis.chrome);
           revokeCommunity.hidden=true;enableCommunity.hidden=false;
           status.textContent=res.removed?'Removed optional Steam Community access. Previously imported Steam games remain in your library.':'Optional Steam Community access was already inactive.';
         });
         enableCommunity.hidden=false;revokeCommunity.hidden=true;
         hasOptionalHostPermission(communityTarget.id,globalThis.chrome).then(perm=>{
           enableCommunity.hidden=perm.granted;
           revokeCommunity.hidden=!perm.granted;
         }).catch(()=>{});
         communityRow.append(enableCommunity,revokeCommunity);
         accountHost.append(communityRow);
       }
     }
     const target=getOptionalTarget('gl-opt-'+site.provider);
     if(target){
       const controls=node('p');controls.className='actions';
       if(site.provider==='libro-fm'){
       const csvInput=node('input');csvInput.type='file';csvInput.accept='.csv,text/csv';csvInput.hidden=true;
       const csvButton=button('Import Libro.fm CSV',()=>csvInput.click());
       csvInput.addEventListener('change',async()=>{
         const file=csvInput.files?.[0];csvInput.value='';if(!file)return;
         try{
           const csvText=await file.text();
           const res=await globalThis.chrome?.runtime?.sendMessage?.({type:'IMPORT_LIBRO_FM_CSV',csvText});
           if(!res?.ok)throw Error(res?.error??'Libro.fm CSV import failed.');
           status.textContent=`Imported ${res.importedCount} Libro.fm audiobook${res.importedCount===1?'':'s'} from CSV (${res.audiobookCount} stored locally). Earlier records were preserved.`;
         }catch(error){status.textContent=error.message;}
       });
         controls.append(csvButton,csvInput);
       }
       const revoke=button('Revoke site access',async()=>{
         const res=await revokeOptionalHostPermission(target.id,globalThis.chrome);
         revoke.hidden=true;
         status.textContent=res.removed?`Removed site access for ${site.name}. Previous imports remain in your library.`:`Site access for ${site.name} was already inactive.`;
       });
       revoke.hidden=true;
       hasOptionalHostPermission(target.id,globalThis.chrome).then(perm=>{revoke.hidden=!perm.granted;}).catch(()=>{});
       link.addEventListener('click',async event=>{
         event.preventDefault();
         try{
           await enableSite(site,target);
           revoke.hidden=false;
           await openProvider(site.url);
           status.textContent=`Enabled site access for ${site.name} and opened its website.`;
         }catch(error){status.textContent=error.message;}
       });
       controls.append(revoke);accountHost.append(controls);
     }
     accountHost.append(link);
     if(companion)accountHost.append(node('p','When Humble Library or Fanatical Library is available, it handles its own store imports. Supported saved purchases share automatically with Galactic Library by default; the sharing setting above lets you turn this off. Otherwise use the Galactic Library importer on the website.'));
     if(!site.accounts.length)accountHost.append(node('p','Sign in on the provider website, then choose '+site.fullLabel+'.'));
     else accountHost.append(node('p',companion?'To import another account, sign in on the store website and use Advanced accounts in the active importer. If saved accounts cannot be identified safely, choose their relationship once in Advanced. Existing GL accounts and purchases remain saved.':`To import another account, open the website, sign in to that account, enter a new nickname and explicitly confirm switching on the Galactic Library panel. Choose ${site.quickLabel||site.fullLabel}; a new account gets a complete supported-library scan and these remembered accounts remain saved.`));
     for(const p of site.accounts){
       const account=node('article');account.className='saved-account';account.dataset.account=p.profileId;
       account.append(node('h4',nickname(p)+(p.active?' · Selected for updates':'')),node('p',`${countLabel(p.recordCount,'imported item')} · Last updated: ${date(p.lastSuccessfulUpdate)}${site.provider==='manning'?'':' · Last full scan: '+date(p.lastCompleteScan)}`),node('p',health(p)));
       if(site.provider!=='manning')account.append(node('p',p.baselineComplete?'Full import saved.':p.lastCompleteScan?'Earlier full import saved.':site.quickLabel?'Quick update will perform the initial full import.':'No completed import saved yet.'));
       const controls=node('p');controls.className='actions';if(!p.active)controls.append(button('Select for updates',()=>selectAccount(site,p)));controls.append(button(p.nickname?'Rename account':'Name this account',()=>renameAccount(site,p)));account.append(controls);accountHost.append(account);
       const eligibility=updateEligibility(p,database.providerProfiles[p.profileId].state),updates=node('p');updates.className='actions';
       const quick=site.quickLabel?button(site.quickLabel,()=>updateAccount(site,p,'quick')):null,full=button(site.fullLabel,()=>updateAccount(site,p,'full'));
       if(quick){quick.disabled=!eligibility.quick;updates.append(quick);}full.disabled=!eligibility.full;updates.append(full);account.append(updates);
       if(quick&&eligibility.quickReason)account.append(node('p',eligibility.quickReason));
       const advanced=node('details');advanced.append(node('summary','Advanced account recovery and removal'),node('p','Reset import history keeps saved evidence. Remove account deletes its records and related evidence. Neither starts an import.'));
       const managementButtons=node('p');managementButtons.className='actions';managementButtons.append(button('Reset import history',()=>resetAccount(site,p)),button('Remove saved account',()=>removeAccount(site,p)));advanced.append(managementButtons);account.append(advanced);
     }
     return card;
   }));
 }
 return {element,update,get busy(){return busy;}};
}
