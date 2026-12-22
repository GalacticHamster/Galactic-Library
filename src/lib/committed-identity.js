/**
 * Committed-identity policy.
 *
 * A repair that could not be saved leaves a provisional view of the last saved
 * library (see enterProvisional in the storage writer). Validating it mints
 * record and profile identities that were never stored: the next worker, or the
 * eventual repair, assigns different ones. Such an identity must never leave as
 * a durable reference, on its own or inside a derived one.
 *
 * The policy is applied to the data, not to responses. Anything that gives
 * library data to another extension, or stores part of it elsewhere, reads
 * `committedIdentityView(database)`. In that view a record without a committed
 * identity has no `recordRef`: it still answers searches and ownership, but
 * nothing can be derived from a reference that is not there. Accounts are shared
 * only when `hasCommittedProfile` is true. Committed libraries are returned as is.
 */
const provisional = new WeakMap();
const UUID = /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/giu;

const feedReferences = database => [database?.companionFeeds, database?.unresolvedProfileState?.companionFeeds]
  .flatMap(feeds => Object.values(feeds ?? {})).flatMap(feed => Array.isArray(feed?.entries) ? feed.entries.map(entry => entry?.localRef) : []);
const recordReferences = database => [
  ...Object.values(database?.providerItems ?? {}).map(item => item?.recordRef),
  // A repair can move an earlier record back; its reference is already durable.
  ...Object.keys(database?.providerHistory ?? {}), ...Object.values(database?.providerHistory ?? {}).map(entry => entry?.item?.recordRef),
  ...feedReferences(database)].filter(ref => typeof ref === 'string');

/** Identities present in a repaired view but not in the stored catalog. */
export function uncommittedIdentitySets(stored, view) {
  const records = new Set(recordReferences(stored)), canonical = new Set(Object.keys(stored?.canonicalItems ?? {})), profiles = new Set(Object.keys(stored?.providerProfiles ?? {}));
  return Object.freeze({
    records: new Set(recordReferences(view).filter(ref => !records.has(ref))),
    canonical: new Set(Object.keys(view.canonicalItems).filter(id => !canonical.has(id))),
    profiles: new Set(Object.keys(view.providerProfiles).filter(id => !profiles.has(id))),
  });
}
export function registerProvisionalView(view, stored) { provisional.set(view, { identities: uncommittedIdentitySets(stored, view), projection: null }); }
/** Identities in a provisional view that were never committed, or null. */
export const uncommittedIdentities = view => provisional.get(view)?.identities ?? null;
export const isProvisionalView = view => provisional.has(view);

export function committedIdentityView(database) {
  const entry = provisional.get(database);
  if (!entry) return database;
  if (entry.projection) return entry.projection;
  const { records } = entry.identities;
  const withoutReference = item => { if (!records.has(item?.recordRef)) return item; const { recordRef, ...rest } = item; return Object.freeze(rest); };
  const map = (value, project) => Object.freeze(Object.fromEntries(Object.entries(value ?? {}).map(([key, child]) => [key, project(child)])));
  const projection = Object.freeze({
    ...database,
    providerItems: map(database.providerItems, withoutReference),
    providerHistory: map(database.providerHistory, history => { const item = withoutReference(history.item); return item === history.item ? history : Object.freeze({ ...history, item }); }),
    companionFeeds: map(database.companionFeeds, feed => feed.entries.some(row => records.has(row.localRef)) ? Object.freeze({ ...feed, entries: Object.freeze(feed.entries.filter(row => !records.has(row.localRef))) }) : feed),
  });
  entry.projection = projection;
  provisional.set(projection, { identities: entry.identities, projection });
  return projection;
}
export const hasCommittedProfile = (database, profileId) => Boolean(database.providerProfiles?.[profileId]) && !uncommittedIdentities(database)?.profiles.has(profileId);

/** Whether every identity named in a saved value exists in this stored catalog. */
export function namesOnlyCommittedIdentities(value, stored) {
  const named = String(value ?? '').match(UUID);
  if (!named) return true;
  const known = new Set([...recordReferences(stored), ...Object.keys(stored?.providerProfiles ?? {}), ...Object.values(stored?.providerProfiles ?? {}).map(profile => profile?.keySpace)].filter(Boolean).map(ref => ref.toLowerCase()));
  return named.every(ref => known.has(ref.toLowerCase()));
}
