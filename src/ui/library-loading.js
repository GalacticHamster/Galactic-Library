import {createOperation} from './operation-feedback.js';

export function createLibraryLoader({panel,message,retry,rawExport,content,load,paint}) {
  const operation=createOperation({id:'library-load',name:'Loading your library...',status:message,controls:[retry],paint});
  function refresh(...args){
    if(operation.busy)return operation.run(()=>{});
    panel.hidden=false;retry.hidden=true;if(rawExport)rawExport.hidden=true;content?.setAttribute?.('aria-busy','true');
    return operation.run(context=>load(context,...args),{success:'Library loaded.'}).then(result=>{
      panel.hidden=true;return result;
    },error=>{
      panel.hidden=false;retry.hidden=false;if(rawExport)rawExport.hidden=false;message.textContent='Could not load library: '+error.message+(rawExport?' Your saved data was not changed. You can export recovery data, a private as-stored copy for investigation; it is not a backup and cannot be restored.':'');throw error;
    }).finally(()=>content?.setAttribute?.('aria-busy','false'));
  }
  return {refresh,async reload(){if(operation.busy)await operation.run(()=>{}).catch(()=>{});return refresh();},get busy(){return operation.busy;}};
}
