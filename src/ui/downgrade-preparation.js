import {createConfirmation} from './confirmation.js';
import {createOperation} from './operation-feedback.js';
import {streamFileChunks} from './backup-restore.js';

const DEFAULT_CHUNK_CHARS=4*1024*1024;
const legacy=version=>version==='1.2.0';
export const olderVersionHelp=version=>legacy(version)?'Some details cannot be stored in that format. They are listed before you confirm.':version==='1.3.1'?'Opens every library this version can hold. Nothing is left out.':'Nothing is left out. Very large libraries may need version 1.3.1.';
export const downgradeConfirmation=version=>legacy(version)
  ?'Your backup matches your current library. Galactic Library will now convert the library in this browser to the format version 1.2.0 reads, and then stop using it until you install that version or choose Keep using this version. Settings, API keys, companion links and automatic-sharing choices stay in this browser. Keep the backup: it is the only complete copy of your current library, and the file you need to get everything back if you change your mind. What the older version will not have:'
  :`Your backup matches your current library. Galactic Library will now save your complete library where version ${version} reads it. Nothing is left out. Settings, API keys, companion links and automatic-sharing choices stay in this browser. You can go on using this version until you install the other one. Changes are saved more slowly meanwhile. Keep the backup in any case.`;
export const downgradeNextSteps=version=>`Your library is prepared for Galactic Library ${version}. Install that version over this one without removing Galactic Library: removing it deletes the saved library. Turn off automatic updates for Galactic Library first, or the browser may install this version again. ${legacy(version)?'If you change your mind, choose Restore full library and select the backup you saved.':'If you change your mind, choose Keep using this version under Library storage.'}`;
export const DOWNGRADE_UNFINISHED='Your library is prepared, but another Galactic Library page is still open. Do not install the older version yet. Close the other pages, then choose Finish under Library storage.';
export const KEEP_WITHOUT_BACKUP='Your titles, accounts, reviews, reading status, settings and companion links return now. The details below were left out when your library was prepared, and this does not bring them back. To get everything back, cancel, choose Restore full library and select the backup you saved. You can also restore that backup later, but changes made in the meantime would be lost.';

/** Page side of Prepare library for downgrade. The worker checks the backup and owns every decision about saved data. */
export function bindDowngradePreparation({input,version=null,help=null,status,keep,restoreInput,restoreControl,api,reload,canStart=()=>true,prompt=createConfirmation,paint,controls=[]}){
  const operation=createOperation({id:'downgrade-preparation',name:'Reading backup...',status,controls:[input,...controls],paint});
  const resume=createOperation({id:'downgrade-cancel',name:'Returning your library to this version...',status,controls:[keep,restoreInput],paint});
  const restoring=createOperation({id:'downgrade-restore',name:'Reading backup...',status,controls:[keep,restoreInput],paint});
  let notIncluded=[];const target=()=>version?.value??'1.2.0',explain=()=>{if(help)help.textContent=olderVersionHelp(target());};version?.addEventListener('change',explain);explain();
  async function refreshState(){
    let state;try{state=await api.state();}catch{return;}
    // Prepared for 1.2.0, this version does not use the library. Prepared for 1.3.x it does, and Library storage has the way back.
    keep.hidden=restoreControl.hidden=!state.prepared||state.paused===false;notIncluded=state.notIncluded??[];
  }
  function choose(){
    const file=input.files?.[0];if(!file||operation.busy)return;
    if(!canStart()){input.value='';status.textContent='Wait for the current backup, restore or clear to finish, then select the file again.';return;}
    const chosen=target();
    return operation.run(async context=>{
      let token=null,committed=false;
      try{
        token=await upload(file,value=>{token=value;});
        await context.phase('Checking that the backup matches your current library...');
        const checked=await api.check(token,chosen);
        context.update('Backup checked. Confirm whether to prepare your library.');
        const accepted=await prompt({title:'Prepare library for an older version?',message:downgradeConfirmation(chosen),details:checked.notIncluded,confirmLabel:'Prepare library'}).result;
        if(!accepted)return {cancelled:true,message:'Preparation cancelled. Your library was not changed.'};
        await context.phase('Preparing your library... Keep this page open until it finishes.');
        const {complete}=await api.prepare(token,{confirmed:true,expectedDigest:checked.digest,version:chosen});committed=true;token=null;
        await refreshState();await reload().catch(()=>{});
        return {complete};
      }finally{if(token&&!committed)api.abort(token).catch(()=>{});input.value='';}
    },{success:result=>result?.cancelled?result.message:result?.complete===false?DOWNGRADE_UNFINISHED:downgradeNextSteps(chosen)}).catch(()=>{});
  }
  async function upload(file,started){
    const {restoreToken,maxChunkBytes}=await api.begin({totalBytes:Math.max(1,file.size)});started(restoreToken);
    await streamFileChunks(file,Math.min(maxChunkBytes??DEFAULT_CHUNK_CHARS,DEFAULT_CHUNK_CHARS),(index,chunk)=>api.append(restoreToken,index,chunk),()=>false);
    return restoreToken;
  }
  function restoreFull(){
    const file=restoreInput.files?.[0];if(!file||restoring.busy||resume.busy)return;
    if(!canStart()){restoreInput.value='';status.textContent='Wait for the current backup, restore or clear to finish, then select the file again.';return;}
    return restoring.run(async context=>{
      let token=null;
      try{
        token=await upload(file,value=>{token=value;});
        await context.phase('Restoring your full library... Keep this page open until it finishes.');
        await api.cancel(token);token=null;
        await refreshState();await reload();
      }finally{if(token)api.abort(token).catch(()=>{});restoreInput.value='';}
    },{success:'Your full library is back and Galactic Library is using it again. It is no longer prepared for an older version.'}).catch(()=>{});
  }
  async function keepWithoutBackup(){
    if(resume.busy||restoring.busy)return;
    const accepted=await prompt({title:'Keep using this version?',message:KEEP_WITHOUT_BACKUP,details:notIncluded,confirmLabel:'Keep using this version'}).result;
    if(!accepted)return;
    return resume.run(async()=>{await api.cancel();await refreshState();await reload();},{success:'Galactic Library is using your library again. Rescan accounts to refresh details that were left out, or restore the backup you saved to bring everything back.'}).catch(()=>{});
  }
  input.addEventListener('change',choose);
  restoreInput.addEventListener('change',restoreFull);
  keep.addEventListener('click',keepWithoutBackup);
  return {refreshState,get busy(){return operation.busy||resume.busy||restoring.busy;}};
}
