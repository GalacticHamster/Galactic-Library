import {enumerateProviderProfiles} from '../lib/profile-management.js';

export const PROVIDER_SITES=[
 ['steam','Steam','https://store.steampowered.com/'],
 ['gog','GOG','https://www.gog.com/account'],
 ['epic','Epic Games','https://store.epicgames.com/'],
 ['amazon-games','Amazon Games','https://luna.amazon.com/claims/my-collection?g=s&offerType=games'],
 ['audible','Audible','https://www.audible.com/library/titles'],
 ['libro-fm','Libro.fm','https://libro.fm/user/library'],
 ['kindle','Kindle','https://www.amazon.com/hz/mycd/digital-console/contentlist/booksAll/dateDsc/'],
 ['amazon-video','Amazon Video','https://www.amazon.com/gp/video/mystuff/library/all'],
 ['fandango-at-home','Fandango at Home','https://athome.fandango.com/content/browse/mylibrary'],
 ['kobo','Kobo','https://www.kobo.com/us/en/library/books'],
 ['manning','Manning','https://www.manning.com/dashboard/index'],
 ['storybundle','StoryBundle','https://storybundle.com/login'],
 ['neon-ichiban','Neon Ichiban','https://neonichiban.com/mycollection'],
 ['izneo','Izneo','https://www.izneo.com/fr/bibliotheque'],
 ['fanatical','Fanatical','https://www.fanatical.com/en/orders'],
 ['humble','Humble Bundle','https://www.humblebundle.com/home/purchases'],
 ['xbox','Xbox','https://play.xbox.com/library?tab=fullLibrary&view=grid&catalog=owned'],
 ['playstation','PlayStation','https://library.playstation.com/recently-purchased'],
 ['nintendo','Nintendo','https://accounts.nintendo.com/portal/vgcs']
].map(([provider,name,url])=>({provider,name,url,
 quickLabel:['epic','manning'].includes(provider)?null:'Quick update',
 fullLabel:({epic:'Sync Epic library',manning:'Import Manning ebooks'})[provider]??'Full rescan',
 scope:provider==='izneo'?'Reads your signed-in Izneo library and verifies per-album ownership versus subscription access. Quick update checks new albums; Full rescan rechecks all listed albums. Earlier imports are kept.':provider==='storybundle'?'Reads the listed purchase pages and saves named books with their bundle history. Quick update checks purchases not yet imported; Full rescan checks every listed purchase again. Earlier imports are kept.':provider==='neon-ichiban'?'Reads owned items in My Collection. Quick update saves newly added items; Full rescan refreshes all owned collection items. Missing items do not establish resale or removal.':provider==='libro-fm'?'Supports automatic session scanning on libro.fm/user/library (with optional site permission) and additive CSV import from libro.fm/user/library/export.csv. Earlier imports and user decisions are preserved.':provider==='humble'?'Direct Humble importing in Galactic Library is paused because Humble retired its legacy /api/v1 purchase API. Existing saved Humble records and history remain preserved. Use Humble Library to import and share new purchases.':provider==='manning'?'Reads ebooks currently listed with a download in Your products. Earlier imports are retained.':provider==='xbox'?'The complete Owned catalog loaded by Xbox Web Library; not the complete console or lifetime purchase history. Earlier saved items are retained.':provider==='playstation'?'The active PS4/PS5 Purchased web library; older consoles and lifetime order history are not included. Earlier saved items are retained.':provider==='nintendo'?'The loaded, non-hidden Switch Virtual Game Cards list, not all Nintendo purchase history. Earlier saved cards are retained.':provider==='amazon-games'?'Games delivered to Amazon Games. Quick update checks the past three months; Full rescan checks all available calendar years. Code claims and deliveries to other stores are excluded.':''
}));
export const providerSite=provider=>PROVIDER_SITES.find(site=>site.provider===provider);
export const providerActionLabel=(provider,mode)=>mode==='quick'?providerSite(provider)?.quickLabel:providerSite(provider)?.fullLabel;

export function providerAccounts(database){
 const profiles=enumerateProviderProfiles(database);
 return PROVIDER_SITES.map(site=>({...site,accounts:profiles.filter(p=>p.provider===site.provider)}))
  .sort((left,right)=>left.name.localeCompare(right.name));
}
export function updateEligibility(profile,state={},now=Date.now()){
 const fullReason=!profile.active?'Select this account for updates first.':profile.syncHealth?.status==='running'?'Check the provider tab for the current update.':'';
 let quickReason=fullReason;
 if(!quickReason&&profile.provider==='epic')quickReason='Use Sync Epic library to check the supported listing.';
 if(!quickReason&&profile.provider==='manning')quickReason='Use Import Manning ebooks on the dashboard.';
 // Baseline and freshness select acquisition mode on the provider page; they
 // do not prevent starting an update. Account and running-scan guards still apply.
 return {quick:!quickReason,full:!fullReason,quickReason,fullReason};
}
export function createProfileManagementActions({read,preview,remove,reset}){
 return {
   preview:profileId=>preview(profileId),
   async remove(profileId,dependencyStamp,confirmed){
     if(confirmed!==true)throw Error('Confirm removal of this account and its saved evidence.');
     if(!read().providerProfiles[profileId])throw Error('This account is no longer available.');
     return remove(profileId,dependencyStamp,true);
   },
   async reset(profileId,confirmed){if(confirmed!==true)throw Error('Confirm resetting this account’s import history.');return reset(profileId,true);}
 };
}
// This controller carries no account storage. Every operation uses the
// privileged writer and its immutable identity/stale-selection checks.
export function createAccountActions({read,select,rename}){
 return {
   async select(profileId,expectedActiveId,confirmed){
     const d=read(),p=d.providerProfiles[profileId];if(!p)throw Error('This saved account is no longer available.');
     if(d.providers[p.provider]?.activeProfileId!==expectedActiveId)throw Error('The selected account changed. Review the selection again.');
     if(confirmed!==true)throw Error('Confirm the account you intend to update.');
     return select(profileId,expectedActiveId,true);
   },
   async rename(profileId,nickname){if(!read().providerProfiles[profileId])throw Error('This saved account is no longer available.');return rename(profileId,nickname.trim());}
 };
}
