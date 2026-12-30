import {validateProductDetailsEvidence} from './kindle-product-details.js';
import { object, text, strings, date, url, count } from './validation.js';
import {validatePurchaseOrigins} from './purchase-origins.js';
import {validateManifest} from './kindle-manifest.js';
import {validateKindleCategoryPaths} from './kindle-categories.js';
import {audiblePurchaseEvidence,audibleCalendarDate} from './audible-ownership.js';

export const PROVIDER_SOURCES = Object.freeze({steam:'steam-store-browse-items',gog:'gog-account-library',epic:'epic-store-library','amazon-games':'amazon-games-collection',audible:'audible-library-page','libro-fm':'libro-fm-library',kindle:'amazon-kindle-content-library','amazon-video':'amazon-prime-video-purchases-library','fandango-at-home':'fandango-at-home-library',kobo:'kobo-my-books-library',manning:'manning-dashboard',storybundle:'storybundle-library','neon-ichiban':'neon-ichiban-collection',izneo:'izneo-library',fanatical:'fanatical-order-history',humble:'humble-purchase-library',nintendo:'nintendo-virtual-game-cards',playstation:'playstation-web-purchased-library',xbox:'xbox-web-library'});
const HOSTS = {steam:['steampowered.com'],gog:['gog.com'],epic:['epicgames.com'],'amazon-games':['gaming.amazon.com','luna.amazon.com'],audible:['audible.com','audible.fr','audible.co.uk','audible.de','audible.ca','audible.com.au','audible.co.jp','audible.it','audible.es','audible.in','audible.com.br'],'libro-fm':['libro.fm'],'kindle':['amazon.com'],'amazon-video':['amazon.com'],'fandango-at-home':['athome.fandango.com'],kobo:['kobo.com'],manning:['manning.com'],storybundle:['storybundle.com'],'neon-ichiban':['neonichiban.com'],izneo:['izneo.com'],fanatical:['fanatical.com'],humble:['humblebundle.com'],nintendo:['nintendo.com'],playstation:['playstation.com'],xbox:['xbox.com','microsoft.com']};
const FIELDS = {
  steam:['parentProviderItemId','ownershipBasis','steamAppId','steamAppType','steamPackageIds','licenseAcquisitionMethod','steamMetadataSource'],gog:['parentProviderItemId','slug','isHidden','gogDiscoverySource'],epic:['parentProviderItemId','epicNamespace'],'amazon-games':['delivery','collectedOn','claimKey','claimProductKey','claimBasis','observationIds','deliveryDestination'],
  audible:['marketplace','libraryAction','libraryAvailability','audibleOwnershipBasis','audiblePurchaseEvidence','audibleRefundDates','audibleAcquiredOn'],'libro-fm':['csvImportKey','audiobookIsbn13'],kindle:['collections','originType','contentType','itemStatus','libraryCategory','ownershipBasis'],
  'amazon-video':['entityType','libraryView','ownershipEvidence'],'fandango-at-home':['cardType'],kobo:['librarySection','ownershipBasis','titleEvidence','genres'],manning:['formats'],storybundle:['storyBundleOrigins','formats'],'neon-ichiban':['neonVariant','neonRemarqued'],izneo:['ownershipBasis'],
  fanatical:['bundleId','bundleTitle','bundleSlug','slug','drm','formats','steamAppId','steamAppIdVerified','purchaseOrigins','keyStatus','keyCheckedAt'],humble:['sourceBundle','purchaseId','entitlement','keyType','keyStatus','keyCheckedAt','expiresAt','steamAppId'],
  xbox:['productId','accessBasis','accessTypes','productKind','supportedPlatforms'],
  playstation:['productId','titleId','conceptId','accessBasis','membership','subscriptionService','isActive','isTrial'],
  nintendo:['cardId','applicationId','accessBasis','productKind','lendingExpiresAt','isHidden','isLending','isPartialLending','hasApplication','hasAddOnContents','hasReleasedApplication','hasReleasedAddOnContents','hasReleasedUpgrade']
};
const COMMON = ['acquisitionMethod','source','authors','contributors','developers','directors','narrators','translators','abridgement','containsIssues','series','isbn','isbns','asin','workId','publisher','language','edition','volume','issue','unitType','run','seriesYear','publicationDate','format','collects','contentsStatement','detailUrl','imageUrl'];
/** Every provider metadata field name, for projections that must recognize them. */
export const METADATA_FIELDS = Object.freeze([...new Set([...COMMON, ...Object.values(FIELDS).flat(), 'enrichment'])]);
const LISTS = new Set(['authors','developers','directors','narrators','translators','series','collections','drm','formats','genres']);
const LIMITS = {language:80,marketplace:16,csvImportKey:128,audiobookIsbn13:32,run:100,seriesYear:100,volume:80,issue:80,unitType:20,abridgement:40,containsIssues:200,asin:32,source:100,collects:10000,contentsStatement:10000,steamAppId:16,steamAppType:24,licenseAcquisitionMethod:24,steamMetadataSource:32,gogDiscoverySource:32,epicNamespace:128,purchaseId:256,bundleId:256,parentProviderItemId:500};

export const ENRICHMENT_FIELDS = Object.freeze({
    openLibrary:['source','workKey','sourceUrl','title','authors','publishers','approved','matchBasis','subjects','firstPublishYear','isbn','editionKeys','appliedAt'],
    googleBooks:['source','volumeId','sourceUrl','title','subtitle','authors','categories','isbn','publisher','publishedDate','pageCount','language','appliedAt','approved','matchBasis'],
    googleBooksGenreHint:['source','confidence','candidateVolumeId','candidateTitle','sourceUrl','categories','appliedAt'],
    kindleProductComicContents:['source','sourceUrl','statement','manifest','availability','parseStatus','parseOutcome','parserVersion','extractorVersion','filterVersion','quality','qualityReason','descriptionMayBeIncomplete','parseBinding','parseInput','failureCode','checkedAt','categoryPaths','categoriesCheckedAt','productDetailsEvidence'],
    localMetadata:['source','sourceId','sourceUrl','fileName','editionKey','workKey','title','authors','contributors','isbn','publisher','series','volume','issue','unitType','run','edition','language','format','categories','publishedDate','pageCount','statement','approved','matchBasis','retrievedAt']
});
export function validateEnrichment(kind, value) {
  object(value, 'Enrichment');
  const fields = Object.hasOwn(ENRICHMENT_FIELDS, kind) ? ENRICHMENT_FIELDS[kind] : null;
  if (!fields) throw new Error('Unsupported enrichment source.');
  const result = {};
  for (const key of [...fields,'selectionRef','retrievedAt','approved','matchBasis']) {
    if (!Object.hasOwn(value,key)) continue;
    if(key==='productDetailsEvidence')result[key]=validateProductDetailsEvidence(value[key]);
    else if(key==='categoryPaths')result[key]=validateKindleCategoryPaths(value[key]);
    else if(key==='manifest')result[key]=validateManifest(value[key]);
    else if (['authors','publishers','series','subjects','categories','isbn','editionKeys'].includes(key)) result[key]=strings(value[key],50,key==='isbn'?32:500,`Enrichment ${key}`);
    else if(key==='contributors'){if(!Array.isArray(value[key])||value[key].length>50)throw new Error('Invalid enrichment contributors.');result[key]=value[key].map(entry=>{object(entry,'Contributor');return {name:text(entry.name,500,'Name'),role:text(entry.role,80,'Role')};});}
    else if(['approved','descriptionMayBeIncomplete'].includes(key)){if(typeof value[key]!=='boolean')throw new Error('Invalid enrichment approval or incomplete-description flag.');result[key]=value[key];}
    else if (['appliedAt','checkedAt','retrievedAt','categoriesCheckedAt'].includes(key)) result[key]=date(value[key]);
    else if (key==='sourceUrl') result[key]=url(value[key],kind==='localMetadata'?{}:{hosts:kind==='openLibrary'?['openlibrary.org']:kind==='kindleProductComicContents'?['amazon.com']:['books.google.com'],googleId:kind!=='openLibrary'&&kind!=='kindleProductComicContents'});
    else if (['parserVersion','extractorVersion','filterVersion'].includes(key)) {result[key]=count(value[key],key,1000);if(!result[key])throw new Error('Invalid contents version.');}
    else if (['pageCount','firstPublishYear'].includes(key)) result[key]=value[key]===null?null:count(value[key],key,key==='pageCount'?1000000:9999);
    else result[key]=text(value[key],['statement','parseInput'].includes(key)?10000:key==='source'?100:500,`Enrichment ${key}`);
  }
  if(kind==='kindleProductComicContents'&&result.productDetailsEvidence&&result.productDetailsEvidence.sourceUrl!==result.sourceUrl)throw Error('Product Details and contents source association disagree.');
  // A generation-5 selected clause is exact bounded source evidence, including
  // DOM lines. Restore it only after validating both the text bounds and its
  // independently recomputed source-backed window. Parser copies stay compact;
  // legacy statements and edited/free text retain their existing normalization.
  if(kind==='kindleProductComicContents'&&result.extractorVersion>=5&&result.manifest){
    const selected=result.manifest.candidates[result.manifest.selected];
    if(selected?.raw===value.statement&&selected.raw.length<=10000)result.statement=selected.raw;
  }
  if(kind==='localMetadata'&&!['comicinfo','epub','publisher','open-library-edition'].includes(result.source))throw new Error('Invalid local/source adapter.');
  const source = kind==='localMetadata'?result.source:kind==='openLibrary'?'open-library':kind==='kindleProductComicContents'?'amazon-product-page':'google-books';
  if (result.source && result.source!==source) throw new Error('Conflicting enrichment source.');
  if (result.workKey && !/^\/works\/OL\d+W$/u.test(result.workKey)) throw new Error('Invalid Open Library work key.');
  if (result.editionKeys?.some(key=>!/^OL\d+M$/u.test(key))) throw new Error('Invalid Open Library edition key.');
  if(result.editionKey&&!/^\/books\/OL\d+M$/u.test(result.editionKey))throw new Error('Invalid edition key.');
  if (kind==='googleBooksGenreHint' && result.confidence && result.confidence!=='author-and-title-stem') throw new Error('Invalid genre hint confidence.');
  if (kind==='kindleProductComicContents' && result.availability && !['available','statement-found','no-statement','unavailable','temporary-failure'].includes(result.availability)) throw new Error('Invalid contents availability.');
  if(result.parseStatus&&!['parsed','unparsed','not-attempted'].includes(result.parseStatus))throw new Error('Invalid contents parsing state.');
  if(result.parseOutcome&&!['full','partial','failed','filtered','uncertain','not-attempted'].includes(result.parseOutcome))throw new Error('Invalid contents parsing outcome.');
  if(result.quality&&!['containment','filtered','uncertain'].includes(result.quality))throw new Error('Invalid contents quality.');
  if(result.failureCode&&!['captcha','sign-in','http','network','unknown'].includes(result.failureCode))throw new Error('Invalid contents failure code.');
  return result;
}

export function storyBundleOrigins(value) {
  if (!Array.isArray(value) || value.length > 1000) throw Error('Invalid StoryBundle purchase list.');
  const origins = new Map();
  for (const entry of value) {
    object(entry, 'StoryBundle purchase');
    const title = text(entry.title, 500, 'StoryBundle purchase title');
    if (!title) throw Error('StoryBundle purchase title is missing.');
    const acquiredAt = date(entry.acquiredAt);
    origins.set(JSON.stringify([title, acquiredAt]), { title, acquiredAt });
  }
  if (origins.size > 500) throw Error('Too many StoryBundle purchase observations for one book.');
  return [...origins.values()];
}

/** Drop unknown fields without traversing arbitrary provider objects. Known
 * fields have explicit types/bounds; malformed input rejects the entire write. */
export function validateMetadata(provider, value, {allowEnrichment = true} = {}) {
  if (value === undefined || value === null) return {};
  object(value, 'Provider metadata');
  const result = {};
  for (const key of [...COMMON,...(FIELDS[provider]??[])]) {
    if (!Object.hasOwn(value,key)) continue;
    if(provider==='storybundle'&&key==='storyBundleOrigins'){result[key]=storyBundleOrigins(value[key]);continue;}
    if(provider==='neon-ichiban'&&key==='neonRemarqued'){
      if(typeof value[key]!=='boolean')throw Error('Invalid Neon Ichiban remarque flag.');
      result[key]=value[key];continue;
    }
    if(provider==='neon-ichiban'&&key==='imageUrl'){
      const cover=value[key];
      if(typeof cover==='string'&&/^https:\/\/assets\.neonichiban\.com\/[^?#]+$/u.test(cover))result[key]=url(cover);
      continue;
    }
    if(provider==='storybundle'&&key==='imageUrl'){
      const cover=value[key];
      if(typeof cover==='string'&&/^https:\/\/storybundle\.com\/system\/book_covers\/\d+\/(?:profile|featured)\/[\w.%+()-]+\.(?:jpg|jpeg|png|webp)$/iu.test(cover))result[key]=url(cover);
      continue;
    }
    if(provider==='audible'&&key==='audiblePurchaseEvidence'){result[key]=audiblePurchaseEvidence(value[key]);continue;}
    if(provider==='audible'&&key==='audibleRefundDates'){result[key]=strings(value[key],10000,10,key).map(audibleCalendarDate).sort();continue;}
    if(provider==='audible'&&key==='audibleAcquiredOn'){result[key]=audibleCalendarDate(value[key]);continue;}
    if(provider==='amazon-games'&&key==='observationIds'){result[key]=strings(value[key],10000,500,key);continue;}
    if(provider==='amazon-games'&&key==='collectedOn'){const parsed=date(value[key],key);if(parsed)result[key]=parsed.slice(0,10);continue;}
    if(provider==='amazon-games'&&['claimKey','claimProductKey'].includes(key)){if(!/^[a-f0-9]{64}$/u.test(value[key]))throw Error('Invalid Amazon Games evidence key.');result[key]=value[key];continue;}
    if(provider==='amazon-games'&&key==='claimBasis'){if(!['dated-evidence','undated-evidence'].includes(value[key]))throw Error('Invalid Amazon Games evidence basis.');result[key]=value[key];continue;}
    if(provider==='xbox'&&['accessTypes','supportedPlatforms'].includes(key)){if(!Array.isArray(value[key])||value[key].length>64||value[key].some(n=>!Number.isSafeInteger(n)||n<1||n>2147483647))throw Error('Invalid Xbox access/platform flags.');result[key]=[...new Set(value[key])].sort((a,b)=>a-b);}
    else if(key==='purchaseOrigins')result[key]=validatePurchaseOrigins(value[key]);
    else if(provider==='playstation'&&['isActive','isTrial'].includes(key)){if(typeof value[key]!=='boolean')throw Error('Invalid PlayStation access flag.');result[key]=value[key];}
    else if(provider==='fanatical'&&key==='steamAppIdVerified'){if(typeof value[key]!=='boolean')throw Error('Invalid Fanatical Steam AppID verification flag.');if(value[key]===true)result[key]=true;}
    else if(provider==='nintendo'&&['isHidden','isLending','isPartialLending','hasApplication','hasAddOnContents','hasReleasedApplication','hasReleasedAddOnContents','hasReleasedUpgrade'].includes(key)){if(typeof value[key]!=='boolean')throw Error('Invalid Nintendo card flag.');result[key]=value[key];}
    else if(provider==='gog'&&key==='isHidden'){if(typeof value[key]!=='boolean')throw Error('Invalid GOG hidden flag.');if(value[key]===true)result[key]=true;}
    else if(provider==='steam'&&key==='steamPackageIds'){const ids=strings(value[key],50,10,'Steam package IDs');if(ids.some(id=>!/^\d+$/u.test(id)||String(Number(id))!==id||Number(id)<1||Number(id)>0xffffffff))throw Error('Invalid Steam package IDs.');if(ids.length)result[key]=[...new Set(ids)].sort((a,b)=>Number(a)-Number(b));}
    else if (LISTS.has(key)) result[key]=strings(value[key],50,500,key);
    else if (['isbn','isbns'].includes(key)) result[key]=Array.isArray(value[key])?strings(value[key],50,32,key):text(value[key],32,key);
    else if (key==='contributors') {
      if (!Array.isArray(value[key]) || value[key].length>50) throw new Error('Contributors must be a bounded list.');
      result[key]=value[key].map(entry=>{object(entry,'Contributor');return {name:text(entry.name,500,'Contributor name'),role:text(entry.role,80,'Contributor role')};}).filter(entry=>entry.name);
    } else if (key==='detailUrl'||key==='imageUrl') result[key]=url(value[key],key==='detailUrl'?{hosts:HOSTS[provider]}:{});
    else if(key==='keyCheckedAt'||key==='expiresAt'||provider==='nintendo'&&key==='lendingExpiresAt')result[key]=date(value[key]);
    else result[key]=text(value[key],LIMITS[key]??500,key);
  }
  if(result.acquisitionMethod && result.acquisitionMethod!=='permanent-claim')throw Error('Invalid acquisition method.');
  if(provider==='audible'&&result.audibleOwnershipBasis&&!['audible-purchase-history','audible-refund-history','audible-library-action'].includes(result.audibleOwnershipBasis))throw Error('Invalid Audible ownership basis.');
  if(provider==='audible'&&result.libraryAvailability!==undefined&&result.libraryAvailability!=='unavailable')throw Error('Invalid Audible library availability.');
  if(provider==='steam'&&result.ownershipBasis&&!['owned-app-index','owned-package-index','master-subscription','auto-grant'].includes(result.ownershipBasis))throw Error('Invalid Steam access basis.');
  if(provider==='steam'&&result.steamAppType&&!['game','dlc','software','movie','music','expansion'].includes(result.steamAppType))throw Error('Invalid Steam application type.');
  if(provider==='steam'&&result.licenseAcquisitionMethod&&!['retail','steam-store','complimentary','gift'].includes(result.licenseAcquisitionMethod))throw Error('Invalid Steam license acquisition method.');
  if(provider==='steam'&&result.steamMetadataSource&&result.steamMetadataSource!=='steam-community-games')throw Error('Invalid Steam metadata source.');
  if(provider==='gog'&&result.gogDiscoverySource&&!['filtered-library','owned-index'].includes(result.gogDiscoverySource))throw Error('Invalid GOG discovery source.');
  if (result.steamAppId && !/^\d{1,16}$/u.test(result.steamAppId)) throw new Error('Invalid Steam App ID.');
  if(provider==='fanatical'&&result.keyCheckedAt&&(!['unknown','unrevealed'].includes(result.keyStatus)))throw Error('Invalid key observation.');
  if(result.keyStatus&&!['unknown','unrevealed','revealed','expired','unavailable'].includes(result.keyStatus))throw new Error('Invalid key status.');
  if(provider==='kobo'&&result.ownershipBasis&&!['purchase-attribute','purchase-label','kobo-plus-subscription','kobo-plus-availability','library-presence-only','conflicting-evidence','borrowed','rental','free-claim','free-availability','not-purchased'].includes(result.ownershipBasis))throw new Error('Invalid Kobo ownership basis.');
  if(provider==='kobo'&&result.titleEvidence&&!['title-attribute','title-element','cover-alt','action-label'].includes(result.titleEvidence))throw new Error('Invalid Kobo title evidence.');
  if(provider==='izneo'&&result.ownershipBasis&&!['izneo-owned-album','izneo-subscription-access','izneo-temporary-read','izneo-free-library-claim','izneo-unconfirmed'].includes(result.ownershipBasis))throw Error('Invalid Izneo ownership basis.');
  if (allowEnrichment && value.enrichment !== undefined && value.enrichment !== null) {
    object(value.enrichment,'Enrichment metadata'); const entries={};
    for (const kind of ['openLibrary','googleBooks','googleBooksGenreHint','kindleProductComicContents','localMetadata']) {
      if (!Object.hasOwn(value.enrichment,kind)) continue;
      if (kind==='kindleProductComicContents' && provider!=='kindle') continue;
      entries[kind]=validateEnrichment(kind,value.enrichment[kind]);
    }
    if (Object.keys(entries).length) result.enrichment=entries;
  }
  // Fanatical purchase evidence already has its own 500-entry budget and
  // field bounds. Charging it to the descriptive metadata budget would
  // reject ordinary histories below the documented occurrence limit.
  const {purchaseOrigins,...descriptiveMetadata}=result;
  if (JSON.stringify(descriptiveMetadata).length>100000) throw new Error('Provider metadata exceeds the per-record limit.');
  return result;
}
