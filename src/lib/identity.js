import './matching-policy.js';
import { createBoundedCache } from './normalization-cache.js';
const policy = globalThis.LibraryMatchingPolicy;
const compactCache = createBoundedCache();
const identityKeyCache = createBoundedCache();
const titleIdentityCache = createBoundedCache();
/** Identity evidence is separate from title similarity and entitlement. */
export const compact = (value, max = 500) => {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  if (max === 500 && typeof value === 'string' && value.length <= 512) {
    const cached = compactCache.get(value);
    if (cached !== undefined) return cached;
    const computed = value.normalize('NFKC').replace(/\s+/gu, ' ').trim().slice(0, max);
    return compactCache.set(value, computed);
  }
  return String(value).normalize('NFKC').replace(/\s+/gu, ' ').trim().slice(0, max);
};
export const names = (value) => [...new Set((Array.isArray(value) ? value : [value]).map((entry) => compact(typeof entry === 'object' ? entry?.name : entry)).filter(Boolean))].slice(0, 50);
export const identityKey = (value) => {
  if (typeof value === 'string' && value.length <= 512) {
    const cached = identityKeyCache.get(value);
    if (cached !== undefined) return cached;
    const computed = String(value).replace(/[\u2122\u2120\u00ae\u00a9]/gu, ' ').normalize('NFKC').replace(/\s+/gu, ' ').trim().slice(0, 500).toLocaleLowerCase().replace(/&/gu, ' and ').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
    return identityKeyCache.set(value, computed);
  }
  return String(value ?? '').replace(/[\u2122\u2120\u00ae\u00a9]/gu, ' ').normalize('NFKC').replace(/\s+/gu, ' ').trim().slice(0, 500).toLocaleLowerCase().replace(/&/gu, ' and ').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
};

export function validIsbn(value) {
  const isbn = compact(value).toUpperCase().replace(/[-\s]/gu, '');
  if (/^\d{9}[\dX]$/u.test(isbn)) {
    if ([...isbn].reduce((sum, digit, index) => sum + (digit === 'X' ? 10 : Number(digit)) * (10 - index), 0) % 11) return '';
    const base = `978${isbn.slice(0, 9)}`;
    const check = (10 - [...base].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10) % 10;
    return `${base}${check}`;
  }
  if (!/^97[89]\d{10}$/u.test(isbn)) return '';
  return [...isbn].reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0) % 10 === 0 ? isbn : '';
}

export function titleIdentity(title, mediaType = 'book') {
  const canCache = typeof title === 'string' && title.length <= 512 && typeof mediaType === 'string' && mediaType.length <= 40;
  const cacheKey = canCache ? mediaType + '\u0000' + title : '';
  if (canCache) {
    const cached = titleIdentityCache.get(cacheKey);
    if (cached !== undefined) return cached;
  }
  let base = compact(title);
  // Provider presentation labels are candidates, never edition identity.
  base = base.replace(/\s*:\s*[^:]*\b(?:book|volume|vol\.?)\s*\d+\s*$/iu, (suffix, offset) => /\b(?:vol(?:ume)?\.?|book)\s*\d+/iu.test(base.slice(0, offset)) ? '' : suffix);
  let edition = '';
  const bookEdition = /(?:\s*[,;:\u2013\u2014-]\s*|\s+\(?|\s*\()((?:(?:\d+(?:st|nd|rd|th)?|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+(?:(?:revised|updated|anniversary)\s+)?|(?:revised|updated|expanded|annotated|deluxe|definitive|anniversary|limited)\s+)?(?:edition|ed\.?))\)?\s*$/iu;
  if (mediaType === 'game'||mediaType==='software') {
    const suffix = /(?:\s*[:\u2013\u2014-]?\s+)((?:game of the year|digital deluxe|deluxe|gold|platinum|ultimate|complete|standard|premium|definitive|legendary|anniversary|collector['’]?s|enhanced)(?:\s+edition)?|(?:[\p{L}\p{N}]+\s+)?edition|remastered|remake|goty)\s*$/iu.exec(base);
    if (suffix) { edition = identityKey(suffix[1]).replace(/\s+edition$/u, ''); base = base.slice(0, suffix.index); }
  } else {
    const suffix = bookEdition.exec(base);
    if (suffix && suffix.index > 0) { edition = identityKey(suffix[1]); base = base.slice(0, suffix.index); }
  }
  base = base.replace(/\s*\((?:pdf|epub|digital|paperback|hardcover)[^)]*\)\s*$/iu, '').replace(/\s+(?:tpb|trade paperback)\s*$/iu, '');
  const unitMatch = /^(.*?)\s*(?:[:,-]\s*)?(?:(vol(?:ume)?s?\.?|books?)\s*|(#)\s*)([\d]+(?:\.\d+)?|\d+\/\d+)(?:\s*[:,-].*)?$/iu.exec(base);
  const result = Object.freeze({
    base: identityKey(base), edition,
    series: unitMatch ? compact(unitMatch[1]) : '',
    unitType: unitMatch ? (unitMatch[3] ? 'issue' : 'volume') : '',
    unit: unitMatch?.[4] ?? ''
  });
  return canCache ? titleIdentityCache.set(cacheKey, result) : result;
}

const parseReleaseYear = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const match = /(?:^|\D)((?:19|20)\d{2})(?:\D|$)/u.exec(String(value));
  if (!match) return null;
  const year = Number(match[1]);
  return year >= 1900 && year <= 2100 ? year : null;
};

const parseIssueRangeSet = (value) => {
  if (typeof value !== 'string') return '';
  const cleaned = value.trim();
  if (!cleaned || cleaned.length > 200 || !/^\d+(?:\s*[-–—]\s*\d+)?(?:\s*,\s*\d+(?:\s*[-–—]\s*\d+)?)*$/u.test(cleaned)) return '';
  const numbers = new Set();
  for (const part of cleaned.split(',')) {
    const range = /^(\d+)\s*[-–—]\s*(\d+)$/u.exec(part.trim());
    if (range) {
      const start = Number(range[1]), end = Number(range[2]);
      if (end < start || end - start > 1000) return '';
      for (let n = start; n <= end; n++) numbers.add(n);
    } else {
      numbers.add(Number(part.trim()));
    }
    if (numbers.size > 1000) return '';
  }
  return numbers.size ? [...numbers].sort((a, b) => a - b).join(',') : '';
};

const normalizedAbridgement = (value) => {
  const text = compact(value, 40).toLowerCase();
  return text === 'abridged' || text === 'unabridged' ? text : '';
};

const EMPTY_LIST = Object.freeze([]);
const optionalNames = (list, single) => list?.length ? names(list) : single ? names(single) : EMPTY_LIST;

export function identityEvidence(item) {
  const metadata = item?.metadata ?? {};
  const google = metadata.enrichment?.googleBooks ?? {};
  const open = metadata.enrichment?.openLibrary ?? {};
  const local = metadata.enrichment?.localMetadata?.approved===true?metadata.enrichment.localMetadata:{};
  const parts = titleIdentity(item?.title, item?.mediaType);
  // Work-level Open Library ISBN lists must never identify the owned edition.
  const hasIsbn = metadata.isbn || metadata.isbns?.length || google.isbn?.length || local.isbn?.length;
  const isbn = hasIsbn ? [...new Set(names([...(names(metadata.isbn)), ...(names(metadata.isbns)), ...(names(google.isbn)),...names(local.isbn)]).map(validIsbn).filter(Boolean))] : EMPTY_LIST;
  const explicitSteamAppId = metadata.steamAppId && /^\d{1,16}$/u.test(String(metadata.steamAppId))
    && (item?.provider !== 'fanatical' || metadata.steamAppIdVerified === true)
    ? String(metadata.steamAppId)
    : '';
  const steamAppId = explicitSteamAppId
    || (item?.provider === 'steam' && item?.mediaType === 'game' && !metadata.parentProviderItemId && item?.providerItemId && /^\d{1,16}$/u.test(String(item.providerItemId)) ? String(item.providerItemId) : '');
  const rawYear = metadata.releaseYear ?? metadata.publicationYear ?? metadata.firstAired ?? metadata.publicationDate ?? google.publishedDate ?? local.publishedDate;
  const releaseYear = rawYear ? parseReleaseYear(rawYear) : null;
  const developers = optionalNames(metadata.developers, metadata.developer);
  const directors = optionalNames(metadata.directors, metadata.director);
  const narrators = optionalNames(metadata.narrators, metadata.narrator);
  const translators = optionalNames(metadata.translators, metadata.translator);
  const abridgement = metadata.abridgement ? normalizedAbridgement(metadata.abridgement) : '';
  const containsIssues = (metadata.containsIssues ?? metadata.collects) ? parseIssueRangeSet(metadata.containsIssues ?? metadata.collects) : '';
  return {
    isbn,
    asin: compact(metadata.asin || (item?.provider === 'kindle' ? item.providerItemId : ''), 32),
    steamAppId,
    workIds: names([metadata.workId, open.workKey,local.workKey]),
    authors: names(policy.authorNames(metadata.authors?.length ? metadata.authors : google.authors?.length ? google.authors :local.authors?.length?local.authors:open.approved===true?open.authors:[],
      metadata.contributors?.length ? metadata.contributors : local.contributors)),
    developers,
    directors,
    narrators,
    translators,
    abridgement,
    releaseYear,
    containsIssues,
    contributors: (Array.isArray(metadata.contributors)&&metadata.contributors.length ? metadata.contributors : local.contributors??[]).slice(0, 50).map((entry) => ({name: compact(entry?.name), role: compact(entry?.role, 80)})).filter((entry) => entry.name),
    language: compact(metadata.language || google.language||local.language, 80).toLowerCase(),
    publisher: compact(metadata.publisher || google.publisher||local.publisher),
    series: names(metadata.series?.length ? metadata.series : local.series?.length?local.series:parts.series),
    run: compact(metadata.run || metadata.seriesYear||local.run, 100),
    unitType: compact(metadata.unitType || parts.unitType||local.unitType, 20),
    unit: compact(metadata.volume ?? metadata.issue ?? (parts.unit||local.volume||local.issue), 40),
    edition: compact(metadata.edition || parts.edition||local.edition),
    candidateKey: parts.base,
    source: compact(metadata.source || item?.provider, 100)
  };
}

const overlap = (left, right) => left.some((value) => right.includes(value));
export function identityConflicts(left, right, { edition = true, companion = false, leftEvidence = null, rightEvidence = null } = {}) {
  const a = leftEvidence ?? identityEvidence(left); const b = rightEvidence ?? identityEvidence(right); const conflicts = [];
  if (left.mediaType !== right.mediaType) conflicts.push('media type');
  const authors = policy.authorRelation(a.authors, b.authors);
  if (authors === 'different') conflicts.push('authors');
  const sharedSteamApp = left.mediaType === 'game' && right.mediaType === 'game' && Boolean(a.steamAppId) && a.steamAppId === b.steamAppId;
  const sharedEdition = a.isbn.length && overlap(a.isbn, b.isbn) || a.asin && a.asin === b.asin || sharedSteamApp;
  if (authors === 'variant' && !(companion && sharedEdition)) conflicts.push('author name variation');
  if (left.mediaType === 'game' && right.mediaType === 'game' && a.steamAppId && b.steamAppId && a.steamAppId !== b.steamAppId) conflicts.push('Steam AppID');
  if (companion && left.metadata?.series && right.metadata?.series && a.series.length && b.series.length && !overlap(a.series.map(identityKey), b.series.map(identityKey))) conflicts.push('series');
  for (const key of ['language', 'run', 'unitType', 'unit']) {
    const normalize = key === 'unit' ? policy.unitKey : identityKey;
    if (a[key] && b[key] && normalize(a[key]) !== normalize(b[key])) conflicts.push(key);
  }
  // Provider dates describe a printing, port or regional release; a shared validated edition
  // identifier (ISBN, ASIN or Steam AppID) already identifies the product, so dates cannot split it.
  if (!sharedEdition && a.releaseYear !== null && b.releaseYear !== null) {
    const tolerance = ['game', 'movie', 'tv'].includes(left.mediaType) ? 1 : ['book', 'audiobook'].includes(left.mediaType) ? 2 : 0;
    if (Math.abs(a.releaseYear - b.releaseYear) > tolerance) conflicts.push('release year');
  }
  if (!sharedSteamApp && left.mediaType === 'game' && a.developers.length && b.developers.length && !overlap(a.developers.map(identityKey), b.developers.map(identityKey))) conflicts.push('developer');
  if (['movie', 'tv'].includes(left.mediaType) && a.directors.length && b.directors.length && policy.authorRelation(a.directors, b.directors) === 'different') conflicts.push('director');
  if (left.mediaType === 'audiobook' && a.narrators.length && b.narrators.length && policy.authorRelation(a.narrators, b.narrators) === 'different') conflicts.push('narrator');
  if (['book', 'audiobook'].includes(left.mediaType) && a.translators.length && b.translators.length && policy.authorRelation(a.translators, b.translators) === 'different') conflicts.push('translator');
  if (['book', 'audiobook'].includes(left.mediaType) && a.abridgement && b.abridgement && a.abridgement !== b.abridgement) conflicts.push('abridgement');
  if (edition && left.mediaType === 'book' && a.containsIssues && b.containsIssues && a.containsIssues !== b.containsIssues) conflicts.push('included issues');
  if (edition && identityKey(a.edition) !== identityKey(b.edition) && (companion ? a.edition && b.edition : a.edition || b.edition)) conflicts.push('edition');
  if (edition) {
    if (companion && policy.revisionWordingConflict(left.title, right.title, left.mediaType)) conflicts.push('revision wording');
    const preview = title => /\b(?:preview|sample|excerpt|read\s+now|demo|trial)\b/iu.test(title);
    if (preview(left.title) !== preview(right.title)) conflicts.push('preview/full access');
    const l = titleIdentity(left.title, left.mediaType).edition, r = titleIdentity(right.title, right.mediaType).edition;
    if (companion && identityKey(l) !== identityKey(r) && (l || r)) conflicts.push('edition wording');
  }
  if (edition && a.isbn.length && b.isbn.length && !overlap(a.isbn, b.isbn)) conflicts.push('ISBN');
  if (edition && a.asin && b.asin && a.asin!==b.asin) conflicts.push('ASIN');
  return conflicts;
}

export function sameEditionEvidence(left, right) {
  if (identityConflicts(left, right).length) return '';
  const a = identityEvidence(left); const b = identityEvidence(right);
  if (a.isbn.length && overlap(a.isbn, b.isbn)) return 'shared validated ISBN';
  if (a.asin && a.asin === b.asin) return 'shared ASIN';
  if (left.mediaType === 'game' && right.mediaType === 'game' && a.steamAppId && a.steamAppId === b.steamAppId) return 'shared validated Steam AppID';
  if (policy.presentationTitle(left.title, left.mediaType) !== policy.presentationTitle(right.title, right.mediaType)) return '';
  if (['game', 'game-addon', 'software'].includes(left.mediaType)) return 'matching product title and compatible edition';
  if (policy.authorRelation(a.authors, b.authors) === 'same') return 'matching title and author';
  if (['movie', 'tv'].includes(left.mediaType) && policy.authorRelation(a.directors, b.directors) === 'same') return 'matching title and director';
  return '';
}

/** Compare sources individually: a union of two conflicting ISBN lists must not
 * conceal a disagreement with the provider or an already selected edition. */
export function editionEnrichmentConflicts(record,candidate){
  const provider={...record,metadata:{...record.metadata,enrichment:{}}};
  const evidence=[provider,record];
  for(const [kind,entry]of Object.entries(record.metadata?.enrichment??{})){
    if(kind!=='googleBooks'&&!(kind==='localMetadata'&&entry.approved===true))continue;
    evidence.push({title:[entry.title||record.title,entry.subtitle].filter(Boolean).join(': '),mediaType:record.mediaType,metadata:entry});
  }
  return [...new Set(evidence.flatMap(source=>identityConflicts(source,candidate)))];
}

export function relationshipReason(left, right) {
  if (left.mediaType !== right.mediaType) return '';
  const a = identityEvidence(left); const b = identityEvidence(right);
  if (identityConflicts(left, right, {edition:false}).some((key) => ['authors', 'unit', 'unitType', 'run'].includes(key))) return '';
  if (a.workIds.length && overlap(a.workIds, b.workIds)) return 'Shared work identity; edition ownership is not established.';
  if (a.candidateKey && a.candidateKey === b.candidateKey) return 'Related title or edition; compare the owned and offered titles.';
  return '';
}
