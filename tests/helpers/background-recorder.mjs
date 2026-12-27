// SPDX-License-Identifier: GPL-3.0-or-later
// Finds out what a background waits for when a test does not continue. Off unless RECORD_HANGS names a file:
//   RECORD_HANGS=hangs.json [RECORD_AFTER_MS=60000] node tests/library-interruptions.mjs
// The background of the tested copy then notes every storage, database and lock request. When an answer takes longer
// than the limit, the open requests, the last finished ones and the state of the page are added to that file. Chrome only.
import { appendFileSync } from 'node:fs';
import { setTimeout as pause } from 'node:timers/promises';

export const recording = process.env.RECORD_HANGS ?? null, LIMIT_MS = Number(process.env.RECORD_AFTER_MS ?? 60000);
const trace = `const T0=Date.now(),open=new Map(),done=[];let n=0;globalThis.__trace={T0,open,done,note(x){done.push([Date.now()-T0,x]);if(done.length>400)done.shift();}};
const wrap=(name,call)=>{const id=++n;open.set(id,[Date.now()-T0,name]);const end=how=>{open.delete(id);__trace.note(name+' '+how);};return {end,p:Promise.resolve(call).then(v=>{end('ok');return v;},e=>{end('failed '+e?.message);throw e;})};};globalThis.__trace.wrap=wrap;
for(const a of ['local','session'])for(const m of ['get','set','remove']){const o=chrome.storage[a][m].bind(chrome.storage[a]);chrome.storage[a][m]=(...x)=>wrap('storage.'+a+'.'+m+' '+JSON.stringify(Array.isArray(x[0])?x[0]:x[0]&&typeof x[0]==='object'?Object.keys(x[0]):x[0]).slice(0,160),o(...x)).p;}
for(const m of ['open','deleteDatabase']){const o=IDBFactory.prototype[m];IDBFactory.prototype[m]=function(...x){const r=o.apply(this,x);const id=++n;open.set(id,[Date.now()-T0,'idb.'+m+' '+x[0]]);for(const e of ['success','error','blocked'])r.addEventListener(e,()=>{__trace.note('idb.'+m+' '+x[0]+' '+e);if(e!=='blocked')open.delete(id);});return r;};}
const tx=IDBDatabase.prototype.transaction;IDBDatabase.prototype.transaction=function(...x){const r=tx.apply(this,x),id=++n;open.set(id,[Date.now()-T0,'tx '+this.name.slice(-6)+' '+JSON.stringify(x[0]).slice(0,60)+' '+(x[1]??'')]);for(const e of ['complete','abort'])r.addEventListener(e,()=>open.delete(id));return r;};
chrome.runtime.onMessage.addListener(m=>{if(m?.operation!=='state')__trace.note('message '+m?.type+' '+m?.operation);});\n`;
/** The same extension with a background that takes notes. */
export function traced(files) { files = new Map(files); const sw = 'src/background/service-worker.js'; if (!files.has(sw)) return files;
  files.set('src/background/tmp-trace.js', Buffer.from(trace)); files.set(sw, Buffer.concat([Buffer.from("import './tmp-trace.js';\n"), Buffer.from(files.get(sw))]));
  const p = 'src/background/library-lifecycle.js'; if (files.has(p)) files.set(p, Buffer.from(files.get(p).toString().replace('busy = name;', "busy = name; globalThis.__trace?.note('alone '+name);").replace('finally { busy = null; progress = null; }', "finally { globalThis.__trace?.note('alone end '+name); busy = null; progress = null; }")));
  const w = 'src/background/storage-writer.js', at = 'function runExclusive(work) {'; if (files.has(w)) files.set(w, Buffer.from(files.get(w).toString().replace(at, "function runExclusive(work) { if(globalThis.__trace){ const w=work,l=__trace.wrap('exclusive '+String(w).slice(0,140).replace(/\\s+/g,' '),new Promise(()=>{})); work=async(...a)=>{__trace.note('exclusive begins');try{return await w(...a);}finally{l.end('left');}}; }")));
  return files; }
/** What the page and the background are doing now. */
export async function recordHang(driver, id, code, began, page) {
  const out = { began, at: new Date().toISOString(), id, code: code.slice(0, 300) };
  const look = async (sessionId, expression) => { const reply = await Promise.race([driver.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId), pause(8000, null)]).catch(e => ({ result: { value: 'failed ' + e.message } })); return reply ? reply.result.value : 'no answer'; };
  out.page = await look(page, 'location.href+" | "+document.body.innerText.slice(0,200)+" | visible "+document.visibilityState');
  out.ping = await look(page, "Promise.race([chrome.runtime.sendMessage({type:'GL_LIBRARY_STORAGE',operation:'state',args:[]}).then(x=>JSON.stringify(x).slice(0,600),e=>'error '+e.message),new Promise(d=>setTimeout(()=>d('no answer in 5 s'),5000))])");
  try { const { targetInfos } = await driver.send('Target.getTargets'); out.targets = targetInfos.map(t => t.type + ' ' + t.url); for (const t of targetInfos.filter(t => t.type === 'service_worker')) { const { sessionId } = await driver.send('Target.attachToTarget', { targetId: t.targetId, flatten: true }); out.worker = await look(sessionId, 'JSON.stringify({now:Date.now()-__trace.T0,open:[...__trace.open.values()],done:__trace.done.slice(-150)})'); } } catch (e) { out.targets = 'failed ' + e.message; }
  appendFileSync(recording, JSON.stringify(out, null, 1) + '\n');
}
