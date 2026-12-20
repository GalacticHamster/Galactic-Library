import {combinedProviderStates} from './profile-management.js';
import { EXTERNAL_API_VERSION, PROVIDERS } from './constants.js';
import { companionResult } from './companion-response.js';
import { matchItems,matchItemsAsync } from './matcher.js';
import {libraryReminders,companionReminder} from './reminders.js';
import { validIsbn } from './identity.js';
import { validateContents } from './contents.js';

import {isExtensionId} from './extension-id.js';
export {isExtensionId} from './extension-id.js';
const REQUEST_MEDIA_TYPES = new Set(['game', 'book', 'audiobook', 'software']);


export function normaliseExternalClientIds(values) {
  const candidates = Array.isArray(values) ? values : [];
  return [...new Set(candidates.map((value) => String(value ?? '').trim()).filter(isExtensionId))].sort();
}

function providerStatus(providers) {
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  return Object.fromEntries(PROVIDERS.filter(id => Object.hasOwn(providers ?? {}, id)).map(id => { const state = providers[id]; return [id, {
    connected: Boolean(state?.connected),
    gameCount: count(state?.itemCount),
    audiobookCount: count(state?.audiobookCount),
    bookCount: count(state?.bookCount)
    ,softwareCount:count(state?.softwareCount)
  }]; }));
}

function validMatchRequest(item) {
  if (!item || typeof item !== 'object') return false;
  if(item.mediaType!==undefined&&typeof item.mediaType!=='string')return false;
  const mediaType = (item.mediaType ?? 'game').trim().toLowerCase();
  if(item.requestId!==undefined&&item.requestId!==null&&(typeof item.requestId!=='string'||item.requestId.length>500))return false;
  if(item.identifiers!==undefined){
    if(!item.identifiers||typeof item.identifiers!=='object'||Array.isArray(item.identifiers))return false;
    if(Object.keys(item.identifiers).some(key=>!['isbn','asin','workId'].includes(key)))return false;
    const isbn=item.identifiers.isbn;
    if(isbn!==undefined&&(!(typeof isbn==='string'||Array.isArray(isbn))||(Array.isArray(isbn)&&(!isbn.length||isbn.length>50))||!(Array.isArray(isbn)?isbn:[isbn]).every(value=>typeof value==='string'&&Boolean(validIsbn(value)))))return false;
    for(const key of ['asin','workId'])if(item.identifiers[key]!==undefined&&(typeof item.identifiers[key]!=='string'||!item.identifiers[key].trim()||item.identifiers[key].length>500))return false;
  }
  if(item.contentsComplete!==undefined&&typeof item.contentsComplete!=='boolean')return false;
  if(item.contents!==undefined){try{validateContents(item.contents);}catch{return false;}}
  if(item.excludeProviders!==undefined&&(!Array.isArray(item.excludeProviders)||item.excludeProviders.length>20||!item.excludeProviders.every(value=>typeof value==='string'&&value.length<=80)))return false;
  for(const key of ['language','edition','series','run','volume','issue'])if(item[key]!==undefined&&(typeof item[key]!=='string'||item[key].length>500))return false;
  if(item.authors!==undefined&&(!Array.isArray(item.authors)||item.authors.length>50||!item.authors.every(author=>typeof author==='string'&&author.length<=500)))return false;
  return REQUEST_MEDIA_TYPES.has(mediaType)
    && typeof item.title === 'string'
    && item.title.trim().length > 0
    && item.title.length <= 500;
}

// MATCH_ITEMS v1 fields. Other keys are ignored rather than rejected (older
// companions may send extras), and are not passed to the matcher, so they
// cannot change v1 results. Release years, other creators and Steam AppIDs
// are not part of v1.
const MATCH_REQUEST_FIELDS = ['requestId', 'title', 'mediaType', 'identifiers', 'authors', 'language', 'edition', 'series', 'run', 'volume', 'issue', 'contents', 'contentsComplete', 'excludeProviders'];
const matchRequestItems = items => items.map(item => Object.fromEntries(MATCH_REQUEST_FIELDS.filter(key => item[key] !== undefined).map(key => [key, item[key]])));

/** A deliberately narrow, JSON-only API for an explicitly allow-listed
 * companion extension. It never exposes the raw Galactic Library database. */
const FALLBACK_APP_VERSION = '1.1.0';
function resolveAppVersion(options) {
  if (typeof options?.appVersion === 'string' && options.appVersion.trim()) return options.appVersion.trim();
  const runtimeVersion = globalThis.chrome?.runtime?.getManifest?.()?.version;
  return typeof runtimeVersion === 'string' && runtimeVersion.trim() ? runtimeVersion.trim() : FALLBACK_APP_VERSION;
}
export function handleExternalApiRequest(database, request, options) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return { ok: false, error: 'Invalid Galactic Library API request.' };
  if(['PING','GET_STATUS'].includes(request.type)&&request.apiVersion!==undefined&&request.apiVersion!==EXTERNAL_API_VERSION)return {ok:false,apiVersion:EXTERNAL_API_VERSION,error:'Unsupported Galactic Library API version.'};
  if (request.type === 'PING') return { ok: true, apiVersion: EXTERNAL_API_VERSION, appVersion: resolveAppVersion(options) };
  if (request.type === 'GET_STATUS') return { ok: true, apiVersion: EXTERNAL_API_VERSION, ready: true, providers: providerStatus(combinedProviderStates(database)), capabilities:{mediaTypes:[...REQUEST_MEDIA_TYPES],relationships:['same-work','same-edition','contains'],reviewedContents:true,opaqueItemReferences:true,entitlementReminders:true,entitlementFeed:true,centralReview:true} };
  if(request.type==='GET_REMINDERS'){
    if(request.apiVersion!==EXTERNAL_API_VERSION)return {ok:false,error:'Unsupported Galactic Library API version.'};
    const offset=request.offset??0,limit=request.limit??100;
    if(!Number.isSafeInteger(offset)||offset<0||offset>1000000||!Number.isSafeInteger(limit)||limit<1||limit>200||request.provider!==undefined&&!PROVIDERS.includes(request.provider))return {ok:false,error:'Invalid reminder page or provider.'};
    const reminders=libraryReminders(database).filter(item=>!request.provider||item.provider===request.provider);
    return {ok:true,apiVersion:EXTERNAL_API_VERSION,total:reminders.length,nextOffset:offset+limit<reminders.length?offset+limit:null,reminders:reminders.slice(offset,offset+limit).map(companionReminder)};
  }
  if (request.type !== 'MATCH_ITEMS') return { ok: false, error: 'Unsupported Galactic Library API request.' };
  const invalid=invalidMatchRequest(request);if(invalid)return invalid;
  return { ok: true, apiVersion: EXTERNAL_API_VERSION, results: matchItems(database.providerItems, matchRequestItems(request.items), database).map(companionResult) };
}
function invalidMatchRequest(request){
  if (request.apiVersion !== EXTERNAL_API_VERSION) return { ok: false, error: `Unsupported Galactic Library API version: ${request.apiVersion ?? '(missing)'}.` };
  if (!Array.isArray(request.items) || !request.items.length || request.items.length > 500 || !request.items.every(validMatchRequest)) {
    return { ok: false, error: 'MATCH_ITEMS needs 1–500 valid game, book, audiobook, or software titles.' };
  }
  if(request.items.reduce((sum,item)=>sum+(item.contents?.length??0),0)>20000)return {ok:false,error:'The batch contains too many contents entries.'};
  return null;
}
export async function handleExternalApiRequestAsync(database,request,options){
  if(request?.type!=='MATCH_ITEMS')return handleExternalApiRequest(database,request,options);
  const invalid=invalidMatchRequest(request);if(invalid)return invalid;
  const results=await matchItemsAsync(database.providerItems,matchRequestItems(request.items),database,options);
  return {ok:true,apiVersion:EXTERNAL_API_VERSION,results:results.map(companionResult)};
}
