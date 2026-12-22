import {combinedProviderStates} from './profile-management.js';
import { EXTERNAL_API_VERSION, PROVIDERS } from './constants.js';
import { companionResult, companionResultV2, companionErrorResultV2 } from './companion-response.js';
import { matchItems,matchItemsAsync } from './matcher.js';
import {libraryReminders,companionReminder} from './reminders.js';
import {committedIdentityView} from './committed-identity.js';
import { validIsbn } from './identity.js';
import { validateContents } from './contents.js';

import {isExtensionId} from './extension-id.js';
export {isExtensionId} from './extension-id.js';
const EXTERNAL_API_V2 = 2;
const SUPPORTED_API_VERSIONS = Object.freeze([EXTERNAL_API_VERSION, EXTERNAL_API_V2]);
const REQUEST_MEDIA_TYPES = new Set(['game', 'book', 'audiobook', 'software']);
const V2_REQUEST_MEDIA_TYPES = new Set(['game', 'game-addon', 'book', 'audiobook', 'software', 'movie', 'tv']);
const V2_IDENTIFIERS = Object.freeze(['isbn', 'asin', 'workId', 'steamAppId']);
const V2_ATTRIBUTES = Object.freeze([
  'authors', 'developers', 'directors', 'narrators', 'translators',
  'abridgement', 'language', 'edition', 'series', 'run', 'volume', 'issue',
  'releaseYear', 'publicationDate', 'containsIssues',
]);
const V2_LIST_ATTRIBUTES = new Set(['authors', 'developers', 'directors', 'narrators', 'translators']);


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

function validStringList(values, maxItems = 50, maxLen = 500) {
  return Array.isArray(values) && values.length <= maxItems && values.every(v => typeof v === 'string' && v.length <= maxLen);
}

/**
 * Validate and normalize a single MATCH_ITEMS v2 item without invalidating
 * sibling items in the same batch.
 */
function validateV2MatchItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return { ok: false, requestId: null, errorCode: 'invalid-item', error: 'Match item must be an object.' };
  }
  const requestId = item.requestId === undefined || item.requestId === null
    ? null
    : (typeof item.requestId === 'string' && item.requestId.length <= 500 ? item.requestId : null);
  if (item.requestId !== undefined && item.requestId !== null && requestId === null) {
    return { ok: false, requestId: null, errorCode: 'invalid-item', error: 'Invalid requestId.' };
  }
  if (typeof item.title !== 'string' || !item.title.trim() || item.title.length > 500) {
    return { ok: false, requestId, errorCode: 'invalid-item', error: 'Title must be a non-empty string up to 500 characters.' };
  }
  if (item.mediaType !== undefined && typeof item.mediaType !== 'string') {
    return { ok: false, requestId, errorCode: 'unsupported-media-type', error: 'Invalid mediaType.' };
  }
  const mediaType = (item.mediaType ?? 'game').trim().toLowerCase();
  if (!V2_REQUEST_MEDIA_TYPES.has(mediaType)) {
    return { ok: false, requestId, errorCode: 'unsupported-media-type', error: `Unsupported mediaType: ${mediaType || '(empty)'}.` };
  }
  if (item.excludeProviders !== undefined && (!Array.isArray(item.excludeProviders) || item.excludeProviders.length > 20 || !item.excludeProviders.every(v => typeof v === 'string' && v.length <= 80))) {
    return { ok: false, requestId, errorCode: 'invalid-item', error: 'Invalid excludeProviders list.' };
  }
  if (item.contentsComplete !== undefined && typeof item.contentsComplete !== 'boolean') {
    return { ok: false, requestId, errorCode: 'invalid-contents', error: 'contentsComplete must be boolean.' };
  }
  if (item.contents !== undefined) {
    try { validateContents(item.contents); } catch {
      return { ok: false, requestId, errorCode: 'invalid-contents', error: 'Invalid contents entries.' };
    }
  }
  const identifiers = {};
  if (item.identifiers !== undefined) {
    if (!item.identifiers || typeof item.identifiers !== 'object' || Array.isArray(item.identifiers)) {
      return { ok: false, requestId, errorCode: 'unsupported-identifier', error: 'identifiers must be an object.' };
    }
    for (const [key, val] of Object.entries(item.identifiers)) {
      if (val === undefined || val === null) continue;
      if (!V2_IDENTIFIERS.includes(key)) {
        return { ok: false, requestId, errorCode: 'unsupported-identifier', error: `Unsupported identifier: ${key}.` };
      }
      if (key === 'isbn') {
        const list = Array.isArray(val) ? val : [val];
        if (!list.length || list.length > 50 || !list.every(v => typeof v === 'string' && Boolean(validIsbn(v)))) {
          return { ok: false, requestId, errorCode: 'unsupported-identifier', error: 'Invalid ISBN identifier.' };
        }
        identifiers.isbn = val;
      } else if (key === 'steamAppId') {
        const raw = typeof val === 'number' && Number.isSafeInteger(val) && val > 0 ? String(val) : typeof val === 'string' ? val.trim() : '';
        if (!/^\d{1,16}$/u.test(raw)) {
          return { ok: false, requestId, errorCode: 'unsupported-identifier', error: 'Invalid steamAppId identifier.' };
        }
        identifiers.steamAppId = raw;
      } else {
        if (typeof val !== 'string' || !val.trim() || val.length > 500) {
          return { ok: false, requestId, errorCode: 'unsupported-identifier', error: `Invalid ${key} identifier.` };
        }
        identifiers[key] = val.trim();
      }
    }
  }

  // Merge v2 `attributes` object and top-level v1-compatible attribute fields.
  const attrs = {};
  if (item.attributes !== undefined) {
    if (!item.attributes || typeof item.attributes !== 'object' || Array.isArray(item.attributes)) {
      return { ok: false, requestId, errorCode: 'invalid-item', error: 'attributes must be an object.' };
    }
    for (const [key, val] of Object.entries(item.attributes)) {
      if (val === undefined || val === null) continue;
      if (!V2_ATTRIBUTES.includes(key)) {
        return { ok: false, requestId, errorCode: 'invalid-item', error: `Unsupported attribute: ${key}.` };
      }
      attrs[key] = val;
    }
  }
  for (const key of ['authors', 'language', 'edition', 'series', 'run', 'volume', 'issue']) {
    if (item[key] !== undefined && attrs[key] === undefined) attrs[key] = item[key];
  }

  const normalized = {
    requestId,
    title: item.title,
    mediaType,
    ...(Object.keys(identifiers).length ? { identifiers } : {}),
    ...(item.contents !== undefined ? { contents: item.contents } : {}),
    ...(item.contentsComplete !== undefined ? { contentsComplete: item.contentsComplete } : {}),
    ...(item.excludeProviders !== undefined ? { excludeProviders: item.excludeProviders } : {}),
  };

  for (const [key, val] of Object.entries(attrs)) {
    if (V2_LIST_ATTRIBUTES.has(key)) {
      if (!validStringList(val, 50, 500)) {
        return { ok: false, requestId, errorCode: 'invalid-item', error: `Invalid ${key} list.` };
      }
      normalized[key] = val;
    } else if (key === 'releaseYear') {
      const year = typeof val === 'number' ? val : Number(val);
      if (!Number.isInteger(year) || year < 1900 || year > 2100) {
        return { ok: false, requestId, errorCode: 'invalid-item', error: 'Invalid releaseYear.' };
      }
      if (normalized.publicationDate === undefined) normalized.publicationDate = String(year);
    } else if (key === 'publicationDate') {
      if (typeof val !== 'string' || val.length > 40) {
        return { ok: false, requestId, errorCode: 'invalid-item', error: 'Invalid publicationDate.' };
      }
      normalized.publicationDate = val;
    } else if (key === 'abridgement') {
      if (typeof val !== 'string' || !['abridged', 'unabridged', ''].includes(val.trim().toLowerCase())) {
        return { ok: false, requestId, errorCode: 'invalid-item', error: 'Invalid abridgement value.' };
      }
      if (val.trim()) normalized.abridgement = val.trim().toLowerCase();
    } else if (key === 'containsIssues') {
      if (typeof val !== 'string' || val.length > 200) {
        return { ok: false, requestId, errorCode: 'invalid-item', error: 'Invalid containsIssues.' };
      }
      normalized.containsIssues = val;
    } else {
      if (typeof val !== 'string' || val.length > 500) {
        return { ok: false, requestId, errorCode: 'invalid-item', error: `Invalid ${key} value.` };
      }
      normalized[key] = val;
    }
  }

  return { ok: true, requestId, item: normalized };
}

function prepareV2Batch(request) {
  if (!Array.isArray(request.items) || !request.items.length || request.items.length > 500) {
    return { error: { ok: false, apiVersion: EXTERNAL_API_V2, error: 'MATCH_ITEMS v2 needs 1–500 items.' } };
  }
  const validated = request.items.map(validateV2MatchItem);
  const validEntries = [];
  let totalContents = 0;
  for (let i = 0; i < validated.length; i++) {
    if (validated[i].ok) {
      totalContents += validated[i].item.contents?.length ?? 0;
      validEntries.push({ index: i, item: validated[i].item });
    }
  }
  if (totalContents > 20000) {
    return { error: { ok: false, apiVersion: EXTERNAL_API_V2, error: 'The batch contains too many contents entries.' } };
  }
  return { validated, validEntries };
}

function assembleV2Results(validated, validEntries, matched) {
  const results = new Array(validated.length);
  for (let i = 0; i < validated.length; i++) {
    if (!validated[i].ok) {
      results[i] = companionErrorResultV2(validated[i].requestId, validated[i].errorCode, validated[i].error);
    }
  }
  for (let j = 0; j < validEntries.length; j++) {
    results[validEntries[j].index] = companionResultV2(matched[j]);
  }
  return results;
}

/** A deliberately narrow, JSON-only API for an explicitly allow-listed
 * companion extension. It never exposes the raw Galactic Library database. */
const FALLBACK_APP_VERSION = '1.2.0';
function resolveAppVersion(options) {
  if (typeof options?.appVersion === 'string' && options.appVersion.trim()) return options.appVersion.trim();
  const runtimeVersion = globalThis.chrome?.runtime?.getManifest?.()?.version;
  return typeof runtimeVersion === 'string' && runtimeVersion.trim() ? runtimeVersion.trim() : FALLBACK_APP_VERSION;
}
export function handleExternalApiRequest(database, request, options) {
  database = committedIdentityView(database);
  if (!request || typeof request !== 'object' || Array.isArray(request)) return { ok: false, error: 'Invalid Galactic Library API request.' };
  if(['PING','GET_STATUS'].includes(request.type)&&request.apiVersion!==undefined&&!SUPPORTED_API_VERSIONS.includes(request.apiVersion))return {ok:false,apiVersion:EXTERNAL_API_VERSION,error:'Unsupported Galactic Library API version.'};
  if (request.type === 'PING') return { ok: true, apiVersion: EXTERNAL_API_VERSION, apiVersions: [...SUPPORTED_API_VERSIONS], appVersion: resolveAppVersion(options) };
  if (request.type === 'GET_STATUS') return {
    ok: true,
    apiVersion: EXTERNAL_API_VERSION,
    apiVersions: [...SUPPORTED_API_VERSIONS],
    ready: true,
    providers: providerStatus(combinedProviderStates(database)),
    capabilities: {
      mediaTypes: [...REQUEST_MEDIA_TYPES],
      v2MediaTypes: [...V2_REQUEST_MEDIA_TYPES],
      identifiers: [...V2_IDENTIFIERS],
      attributes: [...V2_ATTRIBUTES],
      relationships: ['same-work', 'same-edition', 'contains'],
      reviewedContents: true,
      opaqueItemReferences: true,
      entitlementReminders: true,
      entitlementFeed: true,
      centralReview: true,
      perItemErrors: true,
      separatedEntitlement: true,
    }
  };
  if(request.type==='GET_REMINDERS'){
    if(request.apiVersion!==EXTERNAL_API_VERSION)return {ok:false,error:'Unsupported Galactic Library API version.'};
    const offset=request.offset??0,limit=request.limit??100;
    if(!Number.isSafeInteger(offset)||offset<0||offset>1000000||!Number.isSafeInteger(limit)||limit<1||limit>200||request.provider!==undefined&&!PROVIDERS.includes(request.provider))return {ok:false,error:'Invalid reminder page or provider.'};
    const reminders=libraryReminders(database).filter(item=>!request.provider||item.provider===request.provider);
    return {ok:true,apiVersion:EXTERNAL_API_VERSION,total:reminders.length,nextOffset:offset+limit<reminders.length?offset+limit:null,reminders:reminders.slice(offset,offset+limit).map(companionReminder)};
  }
  if (request.type !== 'MATCH_ITEMS') return { ok: false, error: 'Unsupported Galactic Library API request.' };
  if (request.apiVersion === EXTERNAL_API_V2) {
    const batch = prepareV2Batch(request);
    if (batch.error) return batch.error;
    const matched = batch.validEntries.length
      ? matchItems(database.providerItems, batch.validEntries.map(e => e.item), database)
      : [];
    return { ok: true, apiVersion: EXTERNAL_API_V2, results: assembleV2Results(batch.validated, batch.validEntries, matched) };
  }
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
  database=committedIdentityView(database);
  if(request?.type!=='MATCH_ITEMS')return handleExternalApiRequest(database,request,options);
  if (request.apiVersion === EXTERNAL_API_V2) {
    const batch = prepareV2Batch(request);
    if (batch.error) return batch.error;
    const matched = batch.validEntries.length
      ? await matchItemsAsync(database.providerItems, batch.validEntries.map(e => e.item), database, options)
      : [];
    return { ok: true, apiVersion: EXTERNAL_API_V2, results: assembleV2Results(batch.validated, batch.validEntries, matched) };
  }
  const invalid=invalidMatchRequest(request);if(invalid)return invalid;
  const results=await matchItemsAsync(database.providerItems,matchRequestItems(request.items),database,options);
  return {ok:true,apiVersion:EXTERNAL_API_VERSION,results:results.map(companionResult)};
}
