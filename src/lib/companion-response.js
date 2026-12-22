import { PROVIDERS, OWNERSHIP_STATES, normalizeOwnership } from './constants.js';
import { compact, names, validIsbn } from './identity.js';
import { date } from './validation.js';

const SOURCES = new Set(['steam-store-browse-items', 'gog-account-library', 'epic-store-library', 'amazon-games-collection', 'audible-library-page', 'amazon-kindle-content-library', 'amazon-prime-video-purchases-library', 'fandango-at-home-library', 'kobo-my-books-library', 'manning-dashboard', 'fanatical-order-history', 'humble-purchase-library', 'nintendo-virtual-game-cards', 'playstation-web-purchased-library', 'xbox-web-library']);
export const recordReference = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value) ? value : null;
export const publicDate = value => {try{return date(value);}catch{return null;}};
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

// One explicit output projection for every match path, including contents.
// Never serialize internal records, provider IDs, URLs, account or sync state.
export function companionMatch(value) {
  const evidence = value.evidence ?? {};
  const provider = PROVIDERS.includes(value.provider) ? value.provider : 'unknown';
  return {
    provider, itemRef: recordReference(value.itemRef), title: compact(value.title),
    ownership: OWNERSHIP_STATES.includes(normalizeOwnership(value.ownership)) ? normalizeOwnership(value.ownership) : 'unknown',
    confidence: Number.isFinite(value.confidence) ? Math.max(0, Math.min(1, value.confidence)) : 0,
    relationship: ['same-work', 'same-edition', 'contains'].includes(value.relationship) ? value.relationship : 'same-work',
    reason: compact(value.reason),
    evidence: {
      isbn: [...new Set(names(evidence.isbn).map(validIsbn).filter(Boolean))], authors: names(evidence.authors),
      language: compact(evidence.language, 80), edition: compact(evidence.edition), series: names(evidence.series),
      run: compact(evidence.run, 100), unit: compact(evidence.unit, 80),
      source: SOURCES.has(evidence.source) ? evidence.source : provider, checkedAt: publicDate(evidence.checkedAt),
      ...(evidence.ownershipBasis==='dated-manual-confirmation'?{ownershipBasis:evidence.ownershipBasis,ownershipConfirmedAt:publicDate(evidence.ownershipConfirmedAt),accessExpiresAt:publicDate(evidence.accessExpiresAt)}:{}),
      ...(evidence.ownershipBasis==='user-assumed-owned'?{ownershipBasis:evidence.ownershipBasis,
        observedOwnership:OWNERSHIP_STATES.includes(normalizeOwnership(evidence.observedOwnership))?normalizeOwnership(evidence.observedOwnership):'unknown'}:{}),
      ...(evidence.availability==='not-observed-in-last-full-scan'?{availability:evidence.availability}:{}),
      // Structured identity basis: the requested Steam AppID equals this record's validated AppID.
      ...(evidence.identityBasis==='steam-app-id'?{identityBasis:'steam-app-id'}:{}),
      ...(['humble','fanatical'].includes(provider)?{
        purchaseEvidence:evidence.purchaseEvidence==='confirmed'?'confirmed':'unknown',
        activationStatus:evidence.activationStatus==='not-applicable'?'not-applicable':'unknown',
        ...(Object.hasOwn(evidence,'keyStatus')?{keyStatus:['unrevealed','revealed','expired','unavailable'].includes(evidence.keyStatus)?evidence.keyStatus:'unknown',expiresAt:publicDate(evidence.expiresAt)}:{})
      }:{})
    },
    ...(Object.hasOwn(value, 'verifiedAt') ? { verifiedAt: publicDate(value.verifiedAt) } : {})
  };
}

const unit = value => ({series:compact(value.series), run:compact(value.run,100), unitType:compact(value.unitType,20), number:compact(value.number,80), language:compact(value.language,80), completeness:value.completeness === 'excerpt' ? 'excerpt' : 'full'});
export function companionResult(value) {
  const coverage = value.coverage;
  const covered = entries => entries.map(entry => ({...unit(entry), evidence:entry.evidence.map(companionMatch)}));
  return {
    requestId: typeof value.requestId === 'string' ? value.requestId : null,
    owned: value.owned === true, confidence: value.confidence === 1 ? 1 : 0,
    matches:value.matches.map(companionMatch), possibleMatches:value.possibleMatches.map(companionMatch), partialMatches:value.partialMatches.map(companionMatch),
    coverage: coverage ? {total:count(coverage.total), owned:count(coverage.owned), complete:coverage.complete === true, scopeUncertain:coverage.scopeUncertain === true,
      covered:covered(coverage.covered), possibleCovered:covered(coverage.possibleCovered), missing:coverage.missing.map(unit)} : null
  };
}

function publicEntitlementV2(summary) {
  if (!summary || typeof summary !== 'object') return null;
  const ent = summary.entitlement ?? summary;
  return {
    access: typeof ent.access === 'string' ? ent.access : 'unknown',
    status: typeof ent.status === 'string' ? ent.status : 'unknown',
    method: typeof ent.method === 'string' ? ent.method : 'unknown',
    legacyState: OWNERSHIP_STATES.includes(normalizeOwnership(summary.legacyState ?? summary.ownership))
      ? normalizeOwnership(summary.legacyState ?? summary.ownership)
      : 'unknown',
    subscriptionService: ent.subscriptionService && ent.subscriptionService !== 'none' ? String(ent.subscriptionService) : null,
    expiresAt: publicDate(ent.expiresAt),
  };
}

/**
 * MATCH_ITEMS v2 result projection: preserves v1 compatibility fields alongside
 * separated identity, relationship, entitlement, and practical badge status.
 * Never exposes raw provider IDs, URLs, account fingerprints, or secrets.
 */
export function companionResultV2(value) {
  const base = companionResult(value);
  const badgeOwned = base.owned === true;
  const hasPartial = base.partialMatches.length > 0 || Boolean(base.coverage && base.coverage.owned > 0 && !base.coverage.complete);
  const indicator = badgeOwned
    ? 'Owned'
    : hasPartial
      ? 'Partial'
      : base.possibleMatches.length > 0
        ? 'Possible'
        : base.matches.length > 0
          ? 'Check ownership'
          : 'New';
  const identityConfidence = base.matches.length > 0
    ? 'exact'
    : base.partialMatches.length > 0
      ? 'high'
      : base.possibleMatches.length > 0
        ? 'medium'
        : 'none';
  const relationship = base.matches[0]?.relationship
    ?? base.partialMatches[0]?.relationship
    ?? base.possibleMatches[0]?.relationship
    ?? 'none';
  const contradictions = Array.isArray(value.contradictions)
    ? [...new Set(value.contradictions.map(c => compact(c, 80)).filter(Boolean))]
    : [];
  return {
    ...base,
    status: 'ok',
    indicator,
    badgeOwned,
    identity: {
      confidence: identityConfidence,
      relationship,
      contradictions,
    },
    ownership: base.matches.length > 0 ? publicEntitlementV2(value.primaryEntitlement) : null,
  };
}

export function companionErrorResultV2(requestId, errorCode, error) {
  return {
    requestId: typeof requestId === 'string' && requestId.length <= 500 ? requestId : null,
    status: 'error',
    errorCode: compact(errorCode, 60) || 'invalid-item',
    error: compact(error, 200) || 'Invalid match request item.',
    indicator: 'Check incomplete',
    owned: false,
    badgeOwned: false,
    confidence: 0,
    identity: { confidence: 'none', relationship: 'none', contradictions: [] },
    ownership: null,
    matches: [],
    possibleMatches: [],
    partialMatches: [],
    coverage: null,
  };
}

// A record reference minted by a repair that has not been committed is not a
// durable identity: a later commit or worker restart assigns a different one.
// Ownership answers stay available; such references are withdrawn (itemRef null,
// which every protocol version already permits) so no companion stores them.
export function withdrawUncommittedReferences(response, identities) {
  const refs = identities?.records;
  if (!refs?.size || !Array.isArray(response?.results)) return response;
  const strip = match => match && refs.has(match.itemRef) ? { ...match, itemRef: null } : match;
  const list = value => Array.isArray(value) ? value.map(strip) : value;
  const covered = value => Array.isArray(value) ? value.map(entry => Array.isArray(entry?.evidence) ? { ...entry, evidence: entry.evidence.map(strip) } : entry) : value;
  return {
    ...response,
    results: response.results.map(result => !result || typeof result !== 'object' ? result : {
      ...result,
      ...(Array.isArray(result.matches) ? { matches: list(result.matches) } : {}),
      ...(Array.isArray(result.possibleMatches) ? { possibleMatches: list(result.possibleMatches) } : {}),
      ...(Array.isArray(result.partialMatches) ? { partialMatches: list(result.partialMatches) } : {}),
      ...(result.coverage && typeof result.coverage === 'object' ? { coverage: { ...result.coverage, covered: covered(result.coverage.covered), possibleCovered: covered(result.coverage.possibleCovered) } } : {}),
    })
  };
}
