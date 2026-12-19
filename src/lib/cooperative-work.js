// Sync callers and the worker consume exactly the same checked computation.
// MessageChannel yields as a macrotask so queued runtime messages and timers
// remain fair without hitting Chromium/Gecko setTimeout(0) background clamping.
// In Node.js, MessagePort callbacks can run ahead of libuv timers and keep the
// process alive, so Node keeps setTimeout(0) while browsers use MessageChannel.
let sharedChannel=null;
const channelQueue=[];
function yieldViaMessageChannel(){
  if(!sharedChannel){
    sharedChannel=new MessageChannel();
    sharedChannel.port1.onmessage=()=>{const next=channelQueue.shift();if(next)next();};
    sharedChannel.port1.unref?.();
    sharedChannel.port2.unref?.();
  }
  return new Promise(resolve=>{channelQueue.push(resolve);sharedChannel.port2.postMessage(0);});
}
const isNode=typeof globalThis.process?.versions?.node==='string';
export const defaultYieldScheduler=typeof MessageChannel==='function'&&!isNode?'MessageChannel':'setTimeout';
export const defaultYieldTask=defaultYieldScheduler==='MessageChannel'
  ?yieldViaMessageChannel
  :()=>new Promise(resolve=>setTimeout(resolve,0));

export function finishWork(steps){let next;do{next=steps.next();}while(!next.done);return next.value;}
export async function finishWorkAsync(steps,{budgetMs=8,clock=()=>performance.now(),yieldTask=defaultYieldTask,signal=null,onStage=()=>{},onSlice=()=>{},onWait=()=>{}}={}){
  const checkAborted=()=>{if(signal?.aborted)throw signal.reason??Object.assign(new Error('Operation cancelled.'),{name:'AbortError'});};
  let started=clock();
  for(;;){
    checkAborted();
    const next=steps.next();if(next.done){onSlice(clock()-started,false);return next.value;}
    if(typeof next.value==='string')onStage(next.value);
    const duration=clock()-started;
    if(duration>=budgetMs){onSlice(duration,true);const waiting=clock();await yieldTask();onWait(clock()-waiting);started=clock();}
  }
}
