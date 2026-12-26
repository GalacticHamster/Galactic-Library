// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Answers companions and pages from the new storage without loading the library.
 *
 * Who owns what is decided by the unchanged matcher (matcher.js, external-api.js). It receives a small
 * library: every record that could matter for the requested titles, with its editions, decisions, reviews
 * and earlier records, all from one moment. title-lookup.js finds these records. When the small library
 * cannot be put together, the complete one is used. A missing index never turns into "not owned".
 *
 * Not part of the packaged extension until the new storage is activated.
 */
import { registerCommittedSnapshot } from '../lib/committed-snapshot.js';
import { proposeContents, validateContents } from '../lib/contents.js';
import { finishWorkAsync } from '../lib/cooperative-work.js';
import { handleExternalApiRequest, handleExternalApiRequestAsync } from '../lib/external-api.js';
import { identityEvidence } from '../lib/identity.js';
import { createEmptyDatabase } from '../lib/models.js';
import { titleKey } from '../lib/normalization.js';
import { libraryReminders } from '../lib/reminders.js';
import { StorageInterfaceError } from '../lib/storage-interface.js';
import { looseBlock } from '../lib/library-blocks.js';
import { groupingKeys, plainEdition, readable } from '../lib/library-records.js';
import { findCandidatesSteps, lookupRequest } from '../lib/title-lookup.js';

/** Titles that are compared together. Small groups keep the comparisons and the pauses short. */
const GROUP = 25, BUDGET = { budgetMs: 12 };
const COUNTS = { game: 'gameCount', audiobook: 'audiobookCount', book: 'bookCount', software: 'softwareCount' };
class Changed extends StorageInterfaceError { constructor() { super('storage-conflict', 'The library was changed meanwhile.', { retryable: true }); } }
const byKey = entries => Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const committed = library => registerCommittedSnapshot(Object.freeze(library));

/** The parts of a valid request that choose records. The matcher reads the request itself. */
function lookupOf(item) {
  if (typeof item?.title !== 'string' || !item.title.trim()) return null;
  const mediaType = String(item.mediaType ?? 'game').trim().toLowerCase(), identifiers = Object.fromEntries(Object.entries(item.identifiers ?? {}).filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, key === 'steamAppId' ? String(value).trim() : value]));
  const evidence = identityEvidence({ title: item.title, mediaType, normalizedTitle: titleKey(item.title), metadata: identifiers }); let { contents } = item;
  if (!contents && mediaType === 'book') { const proposal = proposeContents(item.title); if (!proposal.unparsed.length) contents = proposal.entries; }
  let entries = []; try { entries = contents?.length ? validateContents(contents) : []; } catch { /* the matcher refuses this request */ }
  return lookupRequest({ title: item.title, mediaType, evidence, contents: entries });
}

export function createLibraryMatching(storage, { onTiming = () => {} } = {}) {
  const rest = () => finishWorkAsync((function* () { yield; })(), { budgetMs: 0 });

  /** Saved decisions connect titles in both directions. They are few, so all of them are kept. */
  let decisions = null, past = null;
  async function savedDecisions(mark) {
    if (decisions?.mark === mark) return decisions;
    const { saved, apart } = await storage.readMany({ saved: (tx, answer, range) => answer(tx.objectStore('userData').getAll(range('manualMatchDecisions'))), apart: (tx, answer, range) => answer(tx.objectStore('userData').getAll(range('editionSeparations'))) }, ['userData']);
    const collect = rows => byKey(rows.filter(row => readable('userData', row)).map(row => [row.ref, row.value])), links = new Map(), link = (a, b) => { for (const [from, to] of [[a, b], [b, a]]) { const list = links.get(from); if (list) list.push(to); else links.set(from, [to]); } };
    const result = { mark, manualMatchDecisions: collect(saved), editionSeparations: collect(apart), links };
    for (const { decision, itemIds } of Object.values(result.manualMatchDecisions)) if (decision !== 'different' && itemIds?.length === 2) link(...itemIds);
    for (const { itemId, otherItemIds } of Object.values(result.editionSeparations)) for (const other of otherItemIds) link(itemId, other);
    return decisions = result;
  }
  /**
   * Earlier records that a complete scan no longer found. The matcher groups them by itself, so records
   * that share a title or identifier are always kept together.
   */
  async function earlierRecords(mark) {
    if (past?.mark === mark) return past;
    const { rows } = await storage.readMany({ rows: (tx, answer, range) => answer(tx.objectStore('history').getAll(range('providerHistory'))) }, ['history']);
    const entries = rows.filter(row => readable('history', row) && row.value.reason === 'missing-from-complete-scan' && readable('items', row.value.item)), groups = [], byGroup = new Map();
    for (let at = 0; at < entries.length; at += 256) { groups.push(looseBlock(entries.slice(at, at + 256).map(row => ({ item: row.value.item })))); await rest(); }
    entries.forEach((row, index) => { row.groups = groupingKeys(row.value.item); for (const key of row.groups) { const list = byGroup.get(key); if (list) list.push(index); else byGroup.set(key, [index]); } });
    const byId = new Map(); entries.forEach((row, index) => { const { id } = row.value.item, list = byId.get(id); if (list) list.push(index); else byId.set(id, [index]); });
    return past = { mark, entries, groups, byGroup, byId };
  }
  function pastTogether(earlier, found, links) {
    const all = new Set(found), waiting = [...found], add = index => { if (!all.has(index)) { all.add(index); waiting.push(index); } };
    while (waiting.length) { const row = earlier.entries[waiting.pop()]; for (const key of row.groups) for (const index of earlier.byGroup.get(key)) add(index); for (const id of links.get(row.value.item.id) ?? []) for (const index of earlier.byId.get(id) ?? []) add(index); }
    return [...all].map(index => earlier.entries[index]);
  }

  /** The small library for some requests, from one moment. `known` keeps records that were read already. */
  function smallLibrary({ refs, earlier, coverage }, { sequence, saved, known }) {
    return storage.readMany({ library: async (tx, answer, _range, dated) => {
      const at = name => tx.objectStore(name), [state, policy, accounts, providers] = await Promise.all([answer(at('meta').get('library')), answer(at('meta').get('part:ownershipPolicy')), answer(at('accounts').getAll()), answer(at('providers').getAll())]);
      if (state.sequence !== sequence) throw new Changed();
      const items = new Map(), editions = new Map(), idToRef = known.ids;
      const loadRef = async ref => { let item = known.items.get(ref); if (item === undefined) { const row = await answer(at('items').get(ref)); item = row !== undefined && readable('items', row) ? Object.freeze((await dated([row]))[0]) : null; known.items.set(ref, item); if (item) idToRef.set(item.id, ref); } if (item) items.set(item.id, item); return item; };
      const loadId = async id => { if (items.has(id)) return; let ref = idToRef.get(id); if (ref === undefined) { ref = await answer(at('items').index('id').getKey(id)) ?? null; idToRef.set(id, ref); } if (ref !== null) await loadRef(ref); };
      const found = (await Promise.all(refs.map(loadRef))).filter(Boolean);
      // Titles connected by decisions, over any number of steps.
      const linked = new Set(found.map(item => item.id)); for (const id of linked) for (const other of saved.links.get(id) ?? []) linked.add(other);
      // The editions of the titles found, with all their members, and the current record of an earlier one.
      await Promise.all([...found.map(async item => { let edition = known.editions.get(item.id); if (edition === undefined) { const row = await answer(at('editions').index('member').get(item.id)); edition = row !== undefined && readable('editions', row) ? row : null; known.editions.set(item.id, edition); } if (edition) { editions.set(edition.id, edition); await Promise.all(edition.providerItemIds.map(loadId)); } }), ...[...linked].map(loadId), ...earlier.map(row => loadId(row.value.item.id))]);
      const titleAliases = {}, ownershipReviews = {}, contentReviews = {}, one = async (kind, ref, into) => { const row = await answer(at('userData').get([kind, ref])); if (row !== undefined && readable('userData', row)) into[ref] = row.value; };
      await Promise.all([...items.values()].flatMap(item => [...(state.totals.titleAliases ? [one('titleAliases', item.recordRef, titleAliases)] : []), ...(state.totals.ownershipReviews ? [one('ownershipReviews', item.recordRef, ownershipReviews)] : []), ...(coverage && state.totals.contentReviews ? [one('contentReviews', item.id, contentReviews)] : [])]));
      const held = new Set([...editions.values()].flatMap(edition => edition.providerItemIds)); for (const item of items.values()) if (!held.has(item.id) && item.mediaType !== 'game-addon') { const edition = plainEdition(item); editions.set(edition.id, edition); }
      return committed({
        ...createEmptyDatabase(), ...(policy ? { ownershipPolicy: policy.value } : {}), manualMatchDecisions: saved.manualMatchDecisions, editionSeparations: saved.editionSeparations, titleAliases, ownershipReviews, contentReviews: byKey(Object.entries(contentReviews)),
        providerProfiles: Object.fromEntries(accounts.filter(row => readable('accounts', row)).map(row => [row.profileId, row])), providers: Object.fromEntries(providers.filter(row => readable('providers', row)).map(row => [row.provider, row.state])),
        providerItems: Object.freeze(byKey([...items])), canonicalItems: byKey([...editions]), providerHistory: byKey(earlier.map(row => [row.ref, row.value])),
      });
    } }, ['meta', 'accounts', 'providers', 'items', 'editions', 'userData']).then(({ library }) => library);
  }

  async function fromIndex(request, options) {
    const started = performance.now(), timing = { path: 'index', candidates: 0, retrievalMs: 0, comparisonMs: 0 }, blocks = await storage.matchBlocks({ pause: rest }), saved = await savedDecisions(blocks.decided), earlier = await earlierRecords(blocks.past);
    timing.loadMs = performance.now() - started; let from = performance.now();
    const lookups = request.items.map(lookupOf), asked = lookups.filter(Boolean), groups = blocks.rows.map(row => row.opened), search = async list => { const found = await finishWorkAsync(findCandidatesSteps(list, asked), BUDGET); return lookups.map(entry => (entry ? found.shift() : new Set())); };
    const current = await search(groups), former = earlier.entries.length ? await search(earlier.groups) : null; timing.retrievalMs += performance.now() - from;
    const starts = []; let total = 0; for (const group of groups) { starts.push(total); total += group.refs.length; }
    const refOf = id => { let low = 0, high = starts.length - 1; while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= id) low = middle; else high = middle - 1; } return groups[low].refs[id - starts[low]]; };
    const known = { items: new Map(), ids: new Map(), editions: new Map() }, results = []; let answered = null;
    for (let at = 0; at < request.items.length; at += GROUP) {
      from = performance.now(); const range = [at, at + GROUP], refs = [...new Set(current.slice(...range).flatMap(set => [...set]))].map(refOf);
      const library = await smallLibrary({ refs, earlier: former ? pastTogether(earlier, new Set(former.slice(...range).flatMap(set => [...set])), saved.links) : [], coverage: lookups.slice(...range).some(entry => entry?.contents.length) }, { sequence: blocks.sequence, saved, known });
      timing.candidates += Object.keys(library.providerItems).length; timing.retrievalMs += performance.now() - from; from = performance.now();
      answered = await handleExternalApiRequestAsync(library, { ...request, items: request.items.slice(...range) }, { ...options, ...BUDGET, cacheImmutableRecords: true, cacheCommittedProjection: true }); timing.comparisonMs += performance.now() - from;
      if (!answered.ok) throw Error('The request was refused in part.'); results.push(...answered.results);
    }
    timing.totalMs = performance.now() - started; onTiming(timing); return { ...answered, results };
  }
  async function fromLibrary(request, options) {
    const started = performance.now(), { library } = await storage.readLibrary(), loadMs = performance.now() - started, answer = await handleExternalApiRequestAsync(committed(library), request, { ...options, cacheImmutableRecords: true, cacheCommittedProjection: true });
    onTiming({ path: 'library', loadMs, totalMs: performance.now() - started }); return answer;
  }
  async function match(request, options) {
    // The complete checks of the request, on an empty library. An invalid one is answered as before.
    const checked = handleExternalApiRequest(createEmptyDatabase(), request, options); if (!checked.ok) return checked;
    for (let tries = 0; tries < 3; tries++) {
      try { return await fromIndex(request, options); }
      catch (error) { if (error instanceof StorageInterfaceError && error.retryable) continue; if (error instanceof StorageInterfaceError && error.code === 'storage-not-found') throw error; break; }
    }
    return fromLibrary(request, options);
  }

  /** How many titles of each kind every store has. */
  async function counts() {
    const { rows } = await storage.matchBlocks({ pause: rest }), found = new Map();
    for (const { opened: { info, media } } of rows) for (let index = 0; index < info.length; index++) { if (!info[index]) continue; const provider = info[index][0] === '!' ? info[index].slice(1) : info[index], kinds = found.get(provider) ?? {}; kinds[media[index]] = (kinds[media[index]] ?? 0) + 1; found.set(provider, kinds); }
    return found;
  }
  async function status(request, options) {
    const [found, library] = await Promise.all([counts(), accountsOnly()]), answer = handleExternalApiRequest(library, request, options); if (!answer.ok) return answer;
    for (const [provider, entry] of Object.entries(answer.providers)) for (const [kind, field] of Object.entries(COUNTS)) entry[field] = found.get(provider)?.[kind] ?? 0;
    return answer;
  }
  const accountsOnly = async () => { const { accounts, providers } = await storage.readMany({ accounts: (tx, answer) => answer(tx.objectStore('accounts').getAll()), providers: (tx, answer) => answer(tx.objectStore('providers').getAll()) }, ['accounts', 'providers']); return { ...createEmptyDatabase(), providerProfiles: Object.fromEntries(accounts.filter(row => readable('accounts', row)).map(row => [row.profileId, row])), providers: Object.fromEntries(providers.filter(row => readable('providers', row)).map(row => [row.provider, row.state])) }; };
  /** The library reduced to the records that can lead to a reminder. */
  async function reminderLibrary() {
    for (let tries = 0; tries < 5; tries++) {
      const { rows, sequence } = await storage.matchBlocks({ pause: rest }), refs = rows.flatMap(({ opened }) => opened.refs.filter((_, index) => opened.info[index][0] === '!'));
      try {
        const [base, feeds, { read }] = await Promise.all([accountsOnly(), storage.listCompanionFeeds(), storage.readMany({ read: async (tx, answer, range, dated) => {
          if ((await answer(tx.objectStore('meta').get('library'))).sequence !== sequence) throw new Changed();
          const all = async kind => (await answer(tx.objectStore('userData').getAll(range(kind)))).filter(row => readable('userData', row)), [reviews, dismissed] = await Promise.all([all('ownershipReviews'), all('reminderReviews')]);
          const items = (await Promise.all([...new Set([...refs, ...reviews.map(row => row.ref)])].map(ref => answer(tx.objectStore('items').get(ref))))).filter(item => item !== undefined && readable('items', item)), current = await dated(items);
          return { providerItems: Object.fromEntries(current.map(item => [item.id, item])), ownershipReviews: Object.fromEntries(reviews.map(row => [row.ref, row.value])), reminderReviews: Object.fromEntries(dismissed.map(row => [row.ref, row.value])) };
        } }, ['meta', 'items', 'userData'])]);
        return { ...base, ...read, companionFeeds: Object.fromEntries(feeds.map(({ id, ...feed }) => [id, feed])) };
      } catch (error) { if (!(error instanceof Changed)) break; }
    }
    return (await storage.readLibrary()).library;
  }

  return Object.freeze({
    /** Every request of the companion interface that only reads. */
    async handle(request, options) {
      if (request?.type === 'MATCH_ITEMS') return match(request, options);
      if (request?.type === 'GET_STATUS') return status(request, options);
      return handleExternalApiRequest(request?.type === 'GET_REMINDERS' ? await reminderLibrary() : createEmptyDatabase(), request, options);
    },
    reminders: async now => libraryReminders(await reminderLibrary(), now), reminderLibrary, counts,
  });
}
