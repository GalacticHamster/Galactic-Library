import {providerLabel,formatDate} from './formatters.js';
import {PROVIDER_SITES} from './provider-accounts.js';
import {syncHealthRows} from '../lib/sync-health.js';

const node=(tag,text='')=>Object.assign(document.createElement(tag),{textContent:text});
export const PROVIDER_SYNC_URLS=Object.freeze(Object.fromEntries(PROVIDER_SITES.map(site=>[site.provider,site.url])));
export function safeProviderUrl(provider){
  const url=PROVIDER_SYNC_URLS[provider];
  if(typeof url==='string'&&/^https?:\/\//i.test(url))return url;
  return null;
}
const urls=PROVIDER_SYNC_URLS;
export function createSyncHealthView(database,actions){
  const root=node('details');root.id='sync-health-dashboard';root.className='tool-card';root.append(node('summary','Advanced update details and coverage'));let ready=false;
  root.addEventListener('toggle',()=>{
    if(!root.open||ready)return;ready=true;root.append(node('p','Full rescans check the complete supported listing, which may not include lifetime purchases. Quick update scope varies by provider: Xbox and PlayStation check the same supported web list; other providers use their saved update history. Epic uses Sync Epic library and Nintendo uses Import Nintendo cards. Technical details below use safe failure categories.'));
    const status=node('p');status.setAttribute('role','status');root.append(status);
    for(const {provider,state,health,fullAgeDays,historicalCount,longRunning}of syncHealthRows(database)){
      const section=node('section');section.append(node('h4',providerLabel(provider)),node('p',`Selected update account: ${state.profileLabel||'Unnamed account'}; ${state.recordCount??0} imported items; ${historicalCount} historical records.`),node('p',`Last full scan: ${state.fullSyncAt?formatDate(state.fullSyncAt):'never'}${fullAgeDays===null?'':` (${fullAgeDays} days ago)`}; last successful quick check: ${state.quickSyncAt?formatDate(state.quickSyncAt):'never'}.`));
      if(health){
        section.append(node('p',`Last attempt: ${health.status}, ${health.mode}, profile ${health.attemptedProfileLabel||'unassigned'}; started ${health.startedAt||'unknown'}; finished ${health.finishedAt||'not reported'}.`));
        if(longRunning)section.append(node('p','This attempt has been running for over ten minutes. Check the provider tab; it may still be scanning or may have been interrupted.'));
        section.append(node('p',`Failure category: ${health.failureCode||'none'}; failed requests: ${health.failedRequestCount}; failed pages: ${health.failedPages.join(', ')||'not reported'}; retries: ${health.retries??'not reported'}; retry ${health.retryable?'available from provider controls':'not requested'}.`));
        if(health.coverageLimit)section.append(node('p','The order index supplied no pagination metadata or total. Silent server truncation cannot be independently ruled out.'));
        if(health.differences)section.append(node('p',`Latest ${health.mode} differences: ${health.differences.added} added, ${health.differences.missing} missing, ${health.differences.ownershipChanged} provider ownership changes, ${health.differences.observed} observed. Each remembered account keeps its own import history.`));
        if(health.status==='running'){
          const cancel=node('button','Prevent this import from saving');cancel.type='button';cancel.addEventListener('click',async()=>{cancel.disabled=true;try{await actions.cancel(provider,health.attemptRef);actions.refresh();}catch(error){status.textContent=error.message;cancel.disabled=false;}});section.append(node('p','This cancels the pending save. It does not stop requests in the provider tab; stop or close that tab separately.'),cancel);
        }
      }else section.append(node('p','No attempt diagnostics have been recorded.'));
      const snapshot=state.snapshotValidation;
      if(snapshot){section.append(node('p',`Last validated full coverage: ${snapshot.itemCount} records; validated ${formatDate(snapshot.validatedAt)}.`));const scopes=node('ul');for(const scope of snapshot.scopes)scopes.append(node('li',`${scope.id}: ${scope.readCount}/${scope.expectedCount??'unknown total'} source entries, ${scope.pagesRead} page(s), reached ${scope.end}.`));section.append(scopes);}
      const destination=safeProviderUrl(provider);
      if(destination){
        const link=node('a','Open provider to sync or retry');link.href=destination;link.target='_blank';link.rel='noreferrer';section.append(link);
      }else{
        section.append(node('p','No web library destination configured for this provider.'));
      }
      root.append(section);
    }
  });return root;
}
