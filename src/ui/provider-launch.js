export async function openProviderPage(url,browser=chrome){
 const target=new URL(url);
 const provider=target.origin==='https://www.humblebundle.com'&&target.pathname.startsWith('/home/purchases')?'humble':target.origin==='https://www.fanatical.com'&&/\/orders\/?$/u.test(target.pathname)?'fanatical':null;
 if(provider){const result=await browser.runtime.sendMessage({type:'OPEN_PURCHASE_IMPORTER',provider});if(!result?.ok)throw Error(result?.error??'Could not open the purchase importer.');return result;}
 if(target.origin==='https://play.xbox.com'&&target.pathname==='/library'){
  const result=await browser.runtime.sendMessage({type:'OPEN_XBOX_IMPORT'});
  if(!result?.ok)throw Error(result?.error??'Could not open Xbox Library.');
  return result;
 }
 if(target.origin==='https://storybundle.com'&&/^\/login\/?$/u.test(target.pathname)){
  const result=await browser.runtime.sendMessage({type:'OPEN_PROVIDER_NAVIGATION',provider:'storybundle',url:target.href});
  if(!result?.ok)throw Error(result?.error??'Could not open StoryBundle.');
  return result;
 }
 if(target.origin==='https://www.izneo.com'&&/^\/(?:fr|en|de|nl|it)\/(?:bibliotheque|library|bibliothek|bibliotheek|libreria)(?:\/|$)/u.test(target.pathname)){
  const result=await browser.runtime.sendMessage({type:'OPEN_PROVIDER_NAVIGATION',provider:'izneo',url:target.href});
  if(!result?.ok)throw Error(result?.error??'Could not open Izneo.');
  return result;
 }
 return browser.tabs.create({url});
}
