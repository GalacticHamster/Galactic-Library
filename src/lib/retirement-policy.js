// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// Shared completeness verdicts and retirement safeguards (F-P2-03).
//
// Only a genuinely complete, eligible Full scan is absence evidence. A record
// missing from one such scan stays active and is marked; it is retired (moved
// to Earlier imports, never deleted) only when a later, distinct eligible scan
// misses it again. A scan that would retire a large share of an account's
// records is held: nothing is retired and no miss is counted, because a sudden
// large shrink is more likely a provider or page failure than real removals.
import { object, date } from './validation.js';

export const SHRINK_HOLD_MIN_RECORDS = 5;
export const SHRINK_HOLD_RATIO = 0.2;
export const MAX_MISSING_CANDIDATES = 50000;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;

export const COMPLETENESS_VERDICTS = Object.freeze(['complete', 'partial', 'failed', 'aborted']);
export const COMPLETENESS_REASONS = Object.freeze([
  'complete', 'incremental-not-exhaustive', 'coverage-limited', 'failed-requests', 'reported-incomplete',
  'shrink-hold', 'authentication', 'network', 'timeout', 'coverage', 'other', 'cancelled', 'running',
]);

// Informational limits describe an index shape, not missing coverage.
const INFORMATIONAL_LIMITS = Object.freeze({ fanatical: ['array-only-index-without-total'] });

/** Verdict for scan diagnostics submitted with a commit. */
export function commitCompleteness(provider, { full, diagnostics = {} } = {}) {
  if (!full) return { verdict: 'partial', reason: 'incremental-not-exhaustive' };
  if ((diagnostics.failedRequestCount ?? 0) > 0) return { verdict: 'partial', reason: 'failed-requests' };
  if (diagnostics.incomplete === true) return { verdict: 'partial', reason: 'reported-incomplete' };
  if (diagnostics.coverageLimit && !(INFORMATIONAL_LIMITS[provider] ?? []).includes(diagnostics.coverageLimit)) return { verdict: 'partial', reason: 'coverage-limited' };
  return { verdict: 'complete', reason: 'complete' };
}

/** Verdict derived from a saved sync health record (no stored schema change). */
export function healthCompleteness(health) {
  if (!health) return null;
  if (health.status === 'running') return { verdict: 'aborted', reason: 'running' };
  if (health.status === 'cancelled') return { verdict: 'aborted', reason: 'cancelled' };
  if (health.status === 'failed') return { verdict: 'failed', reason: COMPLETENESS_REASONS.includes(health.failureCode) ? health.failureCode : 'other' };
  if (health.coverageLimit === 'shrink-hold') return { verdict: 'partial', reason: 'shrink-hold' };
  if (health.status === 'partial') return { verdict: 'partial', reason: health.failedRequestCount ? 'failed-requests' : 'coverage-limited' };
  return health.mode === 'full' ? { verdict: 'complete', reason: 'complete' } : { verdict: 'partial', reason: 'incremental-not-exhaustive' };
}

export function validateMissingCandidates(value) {
  object(value, 'Missing record candidates');
  const entries = Object.entries(value);
  if (entries.length > MAX_MISSING_CANDIDATES) throw Error('Too many missing record candidates.');
  return Object.fromEntries(entries.map(([ref, mark]) => {
    if (!UUID.test(ref)) throw Error('Invalid missing record reference.');
    object(mark, 'Missing record candidate');
    if (Object.keys(mark).some(key => !['since', 'attemptRef'].includes(key)) || typeof mark.attemptRef !== 'string' || !UUID.test(mark.attemptRef)) throw Error('Invalid missing record candidate.');
    return [ref, { since: date(mark.since, 'Missing since'), attemptRef: mark.attemptRef }];
  }));
}

/**
 * Plan retirement for one Full scan of one account.
 * @param active   records previously active for the account
 * @param observed Set of record IDs present in this scan
 * @param prior    previous missingCandidates map
 * @returns {{ keep, retire, candidates, held, eligible }}
 */
export function planRetirement({ active, observed, prior = {}, eligible, attemptRef, now }) {
  const missing = active.filter(item => !observed.has(item.id));
  const held = eligible && missing.length >= SHRINK_HOLD_MIN_RECORDS && missing.length >= active.length * SHRINK_HOLD_RATIO;
  const activeRefs = new Set(active.map(item => item.recordRef));
  // Drop marks for records that reappeared or are no longer active.
  const candidates = Object.fromEntries(Object.entries(prior).filter(([ref]) => activeRefs.has(ref) && missing.some(item => item.recordRef === ref)));
  const keep = [], retire = [];
  for (const item of missing) {
    const mark = candidates[item.recordRef];
    if (!eligible || held) { keep.push(item); continue; }
    if (mark && mark.attemptRef !== attemptRef) { retire.push({ item, since: mark.since }); delete candidates[item.recordRef]; continue; }
    keep.push(item);
    candidates[item.recordRef] = mark ?? { since: now, attemptRef };
  }
  return { keep, retire, candidates, held, eligible };
}
