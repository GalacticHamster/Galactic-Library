import {createConfirmation} from './confirmation.js';
import {createOperation} from './operation-feedback.js';
import {streamFileChunks} from './backup-restore.js';

const DEFAULT_CHUNK_CHARS=4*1024*1024;
export const DOWNGRADE_CONFIRMATION='Your backup matches your current library. Galactic Library will now convert the library in this browser to the format version 1.2.0 reads, and then stop using it until you install that version or choose Keep using this version. Settings, API keys, companion links and automatic-sharing choices stay in this browser. Keep the backup: it is the complete copy of your current library.';
export const DOWNGRADE_NEXT_STEPS='Your library is prepared for Galactic Library 1.2.0. Install that version over this one without removing Galactic Library: removing it deletes the saved library. Turn off automatic updates for Galactic Library first, or the browser may install this version again. If you changed your mind, choose Keep using this version.';

/** Page side of Prepare library for downgrade. The worker checks the backup and owns every decision about saved data. */
export function bindDowngradePreparation({input,status,keep,api,reload,canStart=()=>true,prompt=createConfirmation,paint,controls=[]}){
  const operation=createOperation({id:'downgrade-preparation',name:'Reading backup...',status,controls:[input,...controls],paint});
  const resume=createOperation({id:'downgrade-cancel',name:'Returning your library to this version...',status,controls:[keep],paint});
  async function refreshState(){
    let state;try{state=await api.state();}catch{return;}
    keep.hidden=!state.prepared;
  }
  function choose(){
    const file=input.files?.[0];if(!file||operation.busy)return;
    if(!canStart()){input.value='';status.textContent='Wait for the current backup, restore or clear to finish, then select the file again.';return;}
    return operation.run(async context=>{
      let token=null,committed=false;
      try{
        const started=await api.begin({totalBytes:Math.max(1,file.size)});token=started.restoreToken;
        await streamFileChunks(file,Math.min(started.maxChunkBytes??DEFAULT_CHUNK_CHARS,DEFAULT_CHUNK_CHARS),(index,chunk)=>api.append(token,index,chunk),()=>false);
        await context.phase('Checking that the backup matches your current library...');
        const checked=await api.check(token);
        context.update('Backup checked. Confirm whether to prepare your library.');
        const accepted=await prompt({title:'Prepare library for an older version?',message:DOWNGRADE_CONFIRMATION+' What the older version will not have:',details:checked.notIncluded,confirmLabel:'Prepare library'}).result;
        if(!accepted)return {cancelled:true,message:'Preparation cancelled. Your library was not changed.'};
        await context.phase('Preparing your library... Keep this page open until it finishes.');
        await api.prepare(token,{confirmed:true,expectedDigest:checked.digest});committed=true;token=null;
        await refreshState();await reload().catch(()=>{});
        return {};
      }finally{if(token&&!committed)api.abort(token).catch(()=>{});input.value='';}
    },{success:result=>result?.cancelled?result.message:DOWNGRADE_NEXT_STEPS}).catch(()=>{});
  }
  input.addEventListener('change',choose);
  keep.addEventListener('click',()=>resume.run(async()=>{await api.cancel();await refreshState();await reload();},{success:'Galactic Library is using your library again. Rescan accounts to refresh details an older version does not store, or restore the backup you saved.'}).catch(()=>{}));
  return {refreshState,get busy(){return operation.busy||resume.busy;}};
}
