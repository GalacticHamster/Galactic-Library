import {createConfirmation} from './confirmation.js';
import {createOperation} from './operation-feedback.js';

export const BACKUP_SCOPE_HELP='Backups contain library records, saved accounts, reviews and supported comic coverage preferences when present. API keys, companion pairing, automatic purchase-sync permission, diagnostics settings, appearance and other browser-only preferences are not included.';
export const RESTORE_LOCAL_HELP='Existing API keys, companion pairing and browser preferences are not replaced by the backup. Live purchase-sync relationships are reset and rechecked. Previously verified accounts can reconnect automatically when their saved identities still match. Automatic-sharing preferences stay unchanged; turn sharing off first if you do not want companions to update the restored library.';
export const RECOVERY_REPLACE_HELP='Some saved scan details in this browser could not be verified, so the usual restore is paused to protect them. Replacing your library with this backup replaces the library saved in this browser and sets those unverified details aside: they are kept in this browser but no longer used. It does not merge libraries, and changes made after this backup may be lost. If you might need the current data, export recovery data first.';
const RECOVERY_HELP={
  'newer-format':'The library in this browser was saved by a newer version of Galactic Library, which this version cannot read. Replacing it with this backup permanently removes it from this browser. It does not merge libraries. If you might need the newer library, cancel, install the newer version again and export a backup there first.',
  'database-unreadable':'The library in this browser could not be read. Replacing it with this backup permanently removes it from this browser. It does not merge libraries. If you might need the current data, export recovery data first.',
  'downgrade-prepared':'Your library is prepared for an older version of Galactic Library. Replacing it with this backup ends that preparation, so you keep using this version. It does not merge libraries, and changes made after this backup may be lost.',
};
const RECOVERY_DONE={'newer-format':'Library replaced from the backup. The library saved by the newer version was removed from this browser.','database-unreadable':'Library replaced from the backup. The library that could not be read was removed from this browser.','downgrade-prepared':'Library restored from the backup. It is no longer prepared for an older version.'};
export const CLEAR_LIBRARY_HELP='Clear saved libraries, account labels, reviews, API keys, companion links and local update settings in this browser. Appearance and automatic-sharing preferences stay unchanged. Turn automatic sharing off first if you do not want installed companions to restore their saved purchases. Purchases at your stores are unaffected. A library backup does not include API keys, companion links or browser-only settings.';
export const CLEAR_LIBRARY_UNFINISHED='Your library was cleared. Part of its data is not deleted yet, because another Galactic Library page still uses it. Close the other pages. The rest is deleted when Galactic Library starts again.';
export const CLEAR_LIBRARY_WARNING='Clear Galactic Library in this browser? '+CLEAR_LIBRARY_HELP+' Export a library backup first if you need to recover your library records.';

const MAX_BACKUP_BYTES = 200 * 1024 * 1024;
const DEFAULT_CHUNK_CHARS = 4 * 1024 * 1024;
const utf8Encoder = new TextEncoder();

function takeUtf8BoundedPrefix(buffer, maxBytes) {
  let end = Math.min(buffer.length, maxBytes);
  // Fast path: if worst-case UTF-8 expansion (3 bytes/code unit) fits, skip encoding.
  if (end * 3 > maxBytes) {
    while (end > 1 && utf8Encoder.encode(buffer.slice(0, end)).length > maxBytes) {
      end = Math.max(1, Math.floor(end * 0.75));
    }
  }
  // Avoid splitting a UTF-16 surrogate pair across chunk boundaries.
  if (end < buffer.length && end > 1) {
    const code = buffer.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return end;
}

export async function streamFileChunks(file, maxBytes, onChunk, isCancelled) {
  if (typeof file.stream === 'function' && typeof TextDecoderStream === 'function') {
    const reader = file.stream().pipeThrough(new TextDecoderStream('utf-8')).getReader();
    let buffer = '';
    let index = 0;
    try {
      for (;;) {
        if (isCancelled()) return false;
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        while (buffer.length >= maxBytes || (buffer.length * 3 > maxBytes && utf8Encoder.encode(buffer).length >= maxBytes)) {
          const cut = takeUtf8BoundedPrefix(buffer, maxBytes);
          const piece = buffer.slice(0, cut);
          buffer = buffer.slice(cut);
          await onChunk(index++, piece);
          if (isCancelled()) return false;
        }
      }
      if (buffer.length || index === 0) {
        let rest = buffer;
        while (rest.length) {
          const cut = takeUtf8BoundedPrefix(rest, maxBytes);
          await onChunk(index++, rest.slice(0, cut));
          rest = rest.slice(cut);
          if (isCancelled()) return false;
        }
        if (index === 0) await onChunk(0, '');
      }
      return true;
    } finally {
      reader.cancel().catch(() => {});
    }
  }
  let rest = await file.text();
  if (isCancelled()) return false;
  let index = 0;
  do {
    const cut = rest.length ? takeUtf8BoundedPrefix(rest, maxBytes) : 0;
    await onChunk(index++, rest.slice(0, cut));
    rest = rest.slice(cut);
    if (isCancelled()) return false;
  } while (rest.length);
  return true;
}

// Page-local state; full validation and authoritative stale confirmation remain.
export function bindBackupRestore({input,status,parse,read,restore,chunkedRestore=null,refresh,exportCurrent,exportRecovery=null,canLeave=()=>true,prompt=createConfirmation,paint,criticalControls=[]}){
  let generation=0,pending=null,saving=false,processingFile=null,processing=null,criticalBaseline=null,activeRestoreToken=null;
  const unlock=()=>{for(const [control,disabled]of criticalBaseline??[])control.disabled=disabled;criticalBaseline=null;};
  const abortStaged=()=>{if(activeRestoreToken&&chunkedRestore?.abort){const token=activeRestoreToken;activeRestoreToken=null;chunkedRestore.abort(token).catch(()=>{});}};
  const invalidate=()=>{generation++;pending?.cancel();pending=null;abortStaged();};
  function change(){
    if(saving)return processing;
    const file=input.files?.[0];if(processingFile===file&&processing)return processing;
    invalidate();const ownGeneration=generation;if(!file)return;
    const current=()=>ownGeneration===generation&&input.files?.[0]===file;
    processingFile=file;input.disabled=true;
    criticalBaseline??=criticalControls.map(control=>[control,control.disabled]);for(const [control]of criticalBaseline)control.disabled=true;
    const feedback={set textContent(value){if(current())status.textContent=value;},setAttribute(...args){if(current())status.setAttribute?.(...args);},classList:status.classList};
    const operation=createOperation({id:'backup-restore',name:'Reading backup...',status:feedback,paint});
    processing=operation.run(async context=>{
      let backup,committed=false,phase='read',restoreToken=null;
      try{
        if (file.size > MAX_BACKUP_BYTES) throw Error('Choose a Galactic Library backup of 200 MiB or less.');
        if (chunkedRestore) {
          const started = await chunkedRestore.begin({ totalBytes: Math.max(1, file.size) });
          restoreToken = started.restoreToken;
          activeRestoreToken = restoreToken;
          const maxChars = Math.min(chunkedRestore.chunkBytes ?? DEFAULT_CHUNK_CHARS, started.maxChunkBytes ?? DEFAULT_CHUNK_CHARS);
          const estimatedChunks = Math.max(1, Math.ceil(file.size / maxChars));
          const streamed = await streamFileChunks(file, maxChars, async (index, chunk) => {
            if (estimatedChunks > 1) await context.phase(`Sending backup (${index + 1}/${Math.max(estimatedChunks, index + 1)})...`);
            await chunkedRestore.append(restoreToken, index, chunk);
          }, () => !current());
          if (!streamed || !current()) { abortStaged(); return { cancelled: true }; }
          phase = 'validation'; await context.phase('Validating backup...'); if (!current()) { abortStaged(); return { cancelled: true }; }
          await chunkedRestore.validate(restoreToken);
          phase = 'comparison'; await context.phase('Checking your current library before confirmation...'); if (!current()) { abortStaged(); return { cancelled: true }; }
          // A library whose saved scan details cannot be verified uses the confirmed
          // recovery replacement; every other library uses the ordinary restore.
          const recovery = chunkedRestore.recoveryState ? await chunkedRestore.recoveryState() : null; if (!current()) { abortStaged(); return { cancelled: true }; }
          const recovering = recovery?.eligible === true && typeof chunkedRestore.commitRecovery === 'function';
          const revision = async () => recovering ? (await chunkedRestore.recoveryState()).sourceDigest : (await chunkedRestore.getDigest()).digest;
          const before = await revision(); if (!current()) { abortStaged(); return { cancelled: true }; }
          if (!canLeave()) { abortStaged(); return { cancelled: true, message: 'Restoration cancelled. Your library was not changed.' }; }
          context.update('Backup checked. Confirm whether to replace your current library.');
          const decision = recovering
            ? prompt({ title: recovery.condition === 'observations-unverified' ? 'Replace library to recover it?' : 'Replace library from backup?', message: (RECOVERY_HELP[recovery.condition] ?? RECOVERY_REPLACE_HELP) + ' ' + BACKUP_SCOPE_HELP + ' ' + RESTORE_LOCAL_HELP + ' Keep this page open until it finishes.', confirmLabel: 'Replace library', ...(exportRecovery ? { extraLabel: 'Export recovery data', extraAction: exportRecovery, extraMessages: { busy: 'Preparing recovery data...', done: 'Recovery data download handed to your browser. It is not a backup and cannot be restored. You can still cancel.', failed: 'Could not export recovery data. Cancel and try again, or continue without it.' } } : {}) })
            : prompt({ title: 'Replace library from backup?', message: 'Restoration replaces the library saved in this browser. It does not merge libraries. Changes made after this backup may be lost. ' + BACKUP_SCOPE_HELP + ' ' + RESTORE_LOCAL_HELP + ' Keep this page open until restoration finishes.', confirmLabel: 'Replace library', extraLabel: 'Export current backup', extraAction: exportCurrent }); pending = decision;
          const accepted = await decision.result; if (pending === decision) pending = null;
          if (!current()) { abortStaged(); return { cancelled: true }; }
          if (!accepted) { abortStaged(); return { cancelled: true, message: 'Restoration cancelled. Your library was not changed.' }; }
          await context.phase('Checking that your library has not changed...'); if (!current()) { abortStaged(); return { cancelled: true }; }
          const now = await revision(); if (!current()) { abortStaged(); return { cancelled: true }; }
          if (now !== before) { abortStaged(); return { cancelled: true, message: 'Your saved library changed while the backup was being reviewed. Select the backup again to confirm the current replacement.' }; }
          saving = true; phase = 'persistence';
          await context.phase('Restoring library... Keep this page open until it finishes.');
          activeRestoreToken = null;
          if (recovering) await chunkedRestore.commitRecovery(restoreToken, { expectedSourceDigest: before, confirmed: true });
          else await chunkedRestore.commit(restoreToken, { expectedDigest: before });
          committed = true;
          await context.phase('Reloading restored library...');
          await refresh(); return { message: recovering ? RECOVERY_DONE[recovery.condition] ?? 'Library replaced from the backup. The scan details that could not be verified were set aside and kept in this browser.' : 'Backup restored.' };
        }
        const text=await file.text();if(!current())return {cancelled:true};
        phase='validation';await context.phase('Validating backup...');if(!current())return {cancelled:true};
        backup=parse(JSON.parse(text));
        phase='comparison';await context.phase('Checking your current library before confirmation...');if(!current())return {cancelled:true};
        const before=JSON.stringify(await read());if(!current())return {cancelled:true};
        if(!canLeave())return {cancelled:true,message:'Restoration cancelled. Your library was not changed.'};
        context.update('Backup checked. Confirm whether to replace your current library.');
        const decision=prompt({title:'Replace library from backup?',message:'Restoration replaces the library saved in this browser. It does not merge libraries. Changes made after this backup may be lost. '+BACKUP_SCOPE_HELP+' '+RESTORE_LOCAL_HELP+' Keep this page open until restoration finishes.',confirmLabel:'Replace library',extraLabel:'Export current backup',extraAction:exportCurrent});pending=decision;
        const accepted=await decision.result;if(pending===decision)pending=null;
        if(!current())return {cancelled:true};
        if(!accepted)return {cancelled:true,message:'Restoration cancelled. Your library was not changed.'};
        await context.phase('Checking that your library has not changed...');if(!current())return {cancelled:true};
        const now=JSON.stringify(await read());if(!current())return {cancelled:true};
        if(now!==before)return {cancelled:true,message:'Your saved library changed while the backup was being reviewed. Select the backup again to confirm the current replacement.'};
        saving=true;phase='persistence';
        await context.phase('Restoring library... Keep this page open until it finishes.');
        await restore(backup);committed=true;
        await context.phase('Reloading restored library...');
        await refresh();return {message:'Backup restored.'};
      }catch(error){
        abortStaged();
        if(committed)throw Error('Backup was restored, but the Library view could not reload: '+error.message+'. Try loading the Library again; do not repeat the restore.');
        const prefix={read:'Could not read backup',validation:'Backup validation failed',comparison:'Could not check current library',persistence:'Restore completion could not be confirmed; reload the Library to check its state before retrying'}[phase];
        throw Error(prefix+': '+error.message);
      }
    },{success:result=>result?.message??'Restoration cancelled.'}).catch(()=>{}).finally(()=>{
      if(ownGeneration===generation){input.value='';input.disabled=false;processingFile=null;processing=null;unlock();saving=false;}
    });
    return processing;
  }
  input.addEventListener('change',change);
  return {get saving(){return saving;},get busy(){return !!processing;},abort:abortStaged,changed(){
    if(!pending)return;invalidate();input.value='';input.disabled=false;processingFile=null;processing=null;
    unlock();
    status.setAttribute?.('aria-busy','false');status.textContent='Your saved library changed. Select the backup again before replacing it.';
  }};
}
