import {createOperation} from './operation-feedback.js';
import {DATABASE_SCHEMA_VERSION,DOWNGRADE_PAUSED} from '../lib/constants.js';

/** Plain explanation of a load failure that has its own remedy, or null. */
export function explainLoadFailure(error){
  const text=String(error?.message??'');
  const format=/^Unsupported database schema version: (\d+)\.$/u.exec(text);
  if(format&&Number(format[1])>DATABASE_SCHEMA_VERSION)return 'Your library was saved by a newer version of Galactic Library, which this version cannot read. Nothing was changed. To use it again, install the newer version. To continue with this version instead, open Settings and choose Restore backup with a backup this version can read, or Clear local library.';
  return null;
}
export function createLibraryLoader({panel,message,retry,rawExport,content,load,paint}) {
  const operation=createOperation({id:'library-load',name:'Loading your library...',status:message,controls:[retry],paint});
  function refresh(...args){
    if(operation.busy)return operation.run(()=>{});
    panel.hidden=false;retry.hidden=true;if(rawExport)rawExport.hidden=true;content?.setAttribute?.('aria-busy','true');
    // A library prepared for an older version is a chosen state with its own next step, not a failure.
    const attempt=async context=>{try{return await load(context,...args);}catch(error){if(error?.message===DOWNGRADE_PAUSED)return {prepared:true};throw error;}};
    return operation.run(attempt,{success:result=>result?.prepared?DOWNGRADE_PAUSED:'Library loaded.'}).then(result=>{
      panel.hidden=!result?.prepared;return result;
    },error=>{
      panel.hidden=false;retry.hidden=false;if(rawExport)rawExport.hidden=false;message.textContent=explainLoadFailure(error)??'Could not load library: '+error.message+(rawExport?' Your saved data was not changed. You can export recovery data, a private as-stored copy for investigation; it is not a backup and cannot be restored.':'');throw error;
    }).finally(()=>content?.setAttribute?.('aria-busy','false'));
  }
  return {refresh,async reload(){if(operation.busy)await operation.run(()=>{}).catch(()=>{});return refresh();},get busy(){return operation.busy;}};
}
