/* ISOLATED world: source account binding, ordinary GL lease and atomic save. */
(function(){
  'use strict';
  if(location.origin!=='https://library.playstation.com'||document.getElementById('galactic-library-playstation-importer'))return;
  const host=document.createElement('div');host.id='galactic-library-playstation-importer';
  const shadow=host.attachShadow({mode:'open'});
  globalThis.GalacticFloatingPanel.render(shadow,'playstation',{});
  document.documentElement.append(host);globalThis.GalacticFloatingPanel?.attach?.(shadow,'playstation');
  const buttons=[...shadow.querySelectorAll('[data-mode]')],status=shadow.querySelector('[data-import-status]');
  function bridge(action){
    const nonce=[...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{removeEventListener('message',receive);reject(Error('The PlayStation check timed out. Saved GL items are unchanged; reload and retry.'));},130000);
      // F-P2-08: the capture script answers exactly once per nonce. A second answer means another
      // page script saw the request and replied; treat it as interference and save nothing.
      let first=null,extra=false;
      function receive(event){
        const r=event.data;if(event.source!==window||event.origin!==location.origin||r?.channel!=='gl-playstation-response'||r.nonce!==nonce)return;
        if(r.progress===true){if(Number.isSafeInteger(r.pagesRead)&&r.pagesRead>0&&r.pagesRead<=500&&Number.isSafeInteger(r.itemsRead)&&r.itemsRead>=0&&r.itemsRead<=50000)status.textContent=`Checking PlayStation purchases… ${r.itemsRead} titles read across ${r.pagesRead} pages.`;return;}
        if(first){extra=true;return;}first=r;clearTimeout(timer);
        setTimeout(()=>{removeEventListener('message',receive);if(extra){reject(Error('Another script on this page answered the Galactic Library request. Nothing was saved; reload the page and retry.'));return;}handle(first);},50);
      }
      function handle(r){
        if(r.ok!==true){reject(Error(typeof r.error==='string'?r.error.slice(0,500):'PlayStation could not complete this check.'));return;}
        if(typeof r.sourceAccountFingerprint!=='string'||!/^[a-f0-9]{64}$/u.test(r.sourceAccountFingerprint)||action!=='identify'&&(!Number.isSafeInteger(r.captureVersion)||r.captureVersion<0)||action==='prepare'&&(!Array.isArray(r.items)||r.items.length>50000||r.snapshot?.provider!=='playstation')){reject(Error('PlayStation returned an invalid library result. Saved items are unchanged.'));return;}
        resolve(r);
      }
      addEventListener('message',receive);window.postMessage({channel:'gl-playstation-request',nonce,action},location.origin);
    });
  }
  for(const button of buttons)button.addEventListener('click',async()=>{
    if(button.disabled)return;for(const b of buttons)b.disabled=true;status.setAttribute('aria-busy','true');
    try{
      status.textContent='Confirming the signed-in PlayStation account…';const actor=await bridge('identify');
      const start=await GalacticSync.send({type:'GET_PROVIDER_SYNC_STATE',provider:'playstation',mode:button.dataset.mode,sourceAccountFingerprint:actor.sourceAccountFingerprint});
      if(!start.ok)throw Error(start.error??'Could not confirm the target saved account.');
      const mode=start.forceFull?'full':button.dataset.mode;
      status.textContent='Reading the complete supported PlayStation purchase list…';const captured=await bridge('prepare');
      if(captured.sourceAccountFingerprint!==actor.sourceAccountFingerprint)throw Error('The signed-in PlayStation account changed. No items were saved.');
      status.textContent=`Checking the account before saving ${captured.items.length} titles…`;const current=await bridge('verify');
      if(current.sourceAccountFingerprint!==captured.sourceAccountFingerprint||current.captureVersion!==captured.captureVersion)throw Error('The PlayStation account or purchase list changed. Start a fresh import.');
      status.textContent=`Saving ${captured.items.length} titles to Galactic Library…`;
      const result=await GalacticSync.send({type:'IMPORT_PROVIDER_ITEMS',provider:'playstation',mode,items:captured.items,snapshot:captured.snapshot,sourceAccountFingerprint:captured.sourceAccountFingerprint});
      if(!result.ok)throw Error(result.error??'Could not save PlayStation titles.');
      const products=new Set(captured.items.map(i=>i.metadata.productId)).size,unknown=captured.items.filter(i=>i.ownership==='unknown').length,subscriptions=captured.items.filter(i=>i.ownership==='subscription').length;
      status.textContent=`Saved ${captured.items.length} checked titles · ${products} products · ${result.changes?.added??0} new · ${result.changes?.ownershipChanged??0} access changes${subscriptions?` · ${subscriptions} subscription`:''}${unknown?` · ${unknown} with unconfirmed access`:''}. Complete supported listing; earlier saved items retained.`;
    }catch(error){status.textContent=error.message;await globalThis.GalacticSync?.failed?.('playstation',error);}
    finally{for(const b of buttons)b.disabled=false;status.setAttribute('aria-busy','false');}
  });
}());
