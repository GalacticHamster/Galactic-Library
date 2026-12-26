// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * `indexeddb-v1`: the logical storage interface on one database with a record per
 * title, account, decision and history entry.
 *
 * A transaction runs in two parts. The caller's work, validation and regrouping happen
 * first and may wait for anything. The result is then written in one short database
 * transaction, which first checks that nothing was saved in between. Either everything
 * is saved or nothing is, and an unexpected change is reported as `storage-conflict`.
 */
import { DATABASE_SCHEMA_VERSION, DATABASE_STORAGE_KEY } from '../lib/constants.js';
import { equalStoredJson } from '../lib/data-equality.js';
import { createEmptyDatabase, validateDatabase } from '../lib/models.js';
import { normalizedTitle, soundRecord, standInAccount } from '../lib/library-check.js';
import { profileItemKey } from '../lib/provider-profiles.js';
import { INSTALL_SECRET_META_KEY } from '../lib/account-binding.js';
import { LOGICAL_STORES, StorageInterfaceError, USER_DATA_KINDS, validateStorageAdapter } from '../lib/storage-interface.js';
import { LIBRARY_STORES, LIMITS, LOOKUP_KEYS_VERSION, STATE_KEY, countRow, createAssembler, groupingKeys, historyRow, isPlainEdition, keyRow, plainEdition, providerRow, readable, SEEN, userRow, withSeen } from '../lib/library-records.js';
import { BLOCK_PARTS, BLOCK_SIZE, blocksVersion, changeBlock, listEntries, matchEntry, openBlock, packBlock } from '../lib/library-blocks.js';
import { BATCH, LAST, answer, eachRow, fail, libraryDatabaseName, openExisting, primary, storageError, transact } from './library-database.js';

export { deleteLibraryDatabase, libraryDatabaseName, storageError, writeLibraryGeneration } from './library-database.js';

/** Above this number of titles in one change the prepared blocks are built again in the background. */
const MANY = 2000;
/** Work rows that name lookup keys without a title. */
export const STALE_KEYS = 'stale-keys';
/** References begin with a hexadecimal digit. Asking for all parts at once is faster in Firefox, and the outer parts are open. */
const REF_PARTS = [...'0123456789abcdef'].map((digit, index, all) => [index ? digit : null, all[index + 1] ?? null]);
const clone = value => (value === undefined ? null : structuredClone(value));
const LOGICAL = Object.freeze({ accounts: 'accounts', providerItems: 'items', userData: 'userData', canonical: 'editions', history: 'history' });
/** Not an error for the caller: the change is repeated when the keys are complete. */
class LookupKeysMissing extends StorageInterfaceError { constructor() { super('storage-conflict', 'Your library is still being indexed. Try this change again in a moment.', { retryable: true }); } }
const validation = message => fail('storage-validation', message);
function userKey(key) {
  if (typeof key === 'string') { const at = key.indexOf(':'); key = at > 0 ? { kind: key.slice(0, at), ref: key.slice(at + 1) } : null; }
  if (!key || !USER_DATA_KINDS.includes(key.kind) || typeof key.ref !== 'string' || !key.ref) validation('userData key must be "<kind>:<ref>" or { kind, ref }.');
  return { kind: key.kind, ref: key.ref };
}
const addressOf = (store, key) => `${store}\u0000${JSON.stringify(key)}`;
/** These decisions keep two titles apart (editionBarriers in relationships.js). */
const APART = new Set(['different', 'same', 'same-work']);
const without = (value, ...names) => Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name)));
/** Everything about a title except what never decides which edition it belongs to. */
const groupingView = item => ({ ...without(item, 'observedAt', 'updatedAt'), metadata: without(item.metadata ?? {}, 'purchaseOrigins') });
const byId = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
const sorted = entries => Object.fromEntries([...entries].sort(byId));

/**
 * `runExclusive` is the queue shared with the rest of the background worker.
 * `settingsArea` keeps the few values that stay outside the library; they cannot be
 * saved together with library records, because no write covers both places.
 */
export function createIndexedDbStoreAdapter({ indexedDB: factory = globalThis.indexedDB, generation, runExclusive = null, settingsArea = null, settingsKeys = [INSTALL_SECRET_META_KEY], limits = LIMITS, appVersion = null, onCommitted = () => {}, onDamaged = () => {} } = {}) {
  const Range = globalThis.IDBKeyRange, name = libraryDatabaseName(generation), external = new Set(settingsKeys);
  let opening = null, tail = Promise.resolve();
  const exclusive = runExclusive ?? (work => { const result = tail.then(work); tail = result.catch(() => {}); return result; });
  const range = (...prefix) => Range.bound(prefix, [...prefix, LAST]);
  const partRange = (from, to) => (!from ? Range.upperBound(to, true) : !to ? Range.lowerBound(from) : Range.bound(from, to, false, true));

  const connect = () => opening ??= (async () => {
    const database = await openExisting(factory, name), forget = () => { opening = null; };
    database.onversionchange = () => { database.close(); forget(); }; database.onclose = forget;
    const state = await transact(database, ['meta'], 'readonly', tx => answer(tx.objectStore('meta').get(STATE_KEY))).catch(error => { database.close(); throw error; });
    if (!state?.ready || state.generation !== generation) { database.close(); fail('storage-not-found', 'The library database is incomplete.'); }
    return database;
  })().catch(error => { opening = null; throw error; });
  async function run(stores, mode, work, durability) {
    const database = await connect();
    try { return await transact(database, stores, mode, work, durability); }
    catch (error) {
      // Two cases in which nothing was saved and a second attempt is safe: the browser closed the connection
      // while it was idle, or it is Firefox after a full storage, where the next write may only delete.
      if ((error?.cause ?? error)?.name !== 'InvalidStateError') throw storageError(error);
      // A read that already delivered records is not repeated, because its caller has collected them.
      if (error instanceof StorageInterfaceError && mode !== 'readwrite') throw error;
      if (!(error instanceof StorageInterfaceError)) opening = null;
      return transact(await connect(), stores, mode, work, durability).catch(again => { throw storageError(again); });
    }
  }
  const read = (stores, work) => run([stores].flat(), 'readonly', work);
  const readState = tx => answer(tx.objectStore('meta').get(STATE_KEY));
  const revisionOf = state => ({ epoch: state.revision, digest: `${generation}:${state.revision}`, schemaVersion: state.schemaVersion });

  /** A damaged record never hides the others. Asked for directly, it is reported instead of passing as "not found". */
  const usable = (store, row) => { if (row === undefined) return false; if (readable(store, row)) return true; try { onDamaged({ store, key: primary(store)(row) }); } catch { /* a listener cannot break reading */ } return false; };
  const direct = (store, row) => { if (row === undefined) return null; if (!usable(store, row)) fail('storage-corrupt', 'This saved record is damaged. Its content was kept.'); return row; };
  /** Titles with the date of the latest scan, inside a transaction that covers `meta`. */
  async function dated(tx, rows) {
    const accounts = [...new Set(rows.filter(Boolean).map(row => row.profileId).filter(id => typeof id === 'string'))]; if (!accounts.length) return rows;
    const seen = new Map(await Promise.all(accounts.map(async id => [id, await answer(tx.objectStore('meta').get(SEEN + id))]))); return rows.map(row => (row ? withSeen(row, seen.get(row.profileId)) : row));
  }
  const datedItems = (tx, requests) => Promise.all(requests).then(rows => dated(tx, rows));
  const shown = (store, row) => { if (!row) return null; return store === 'userData' || store === 'history' ? row.value : row; };
  const physicalKey = (store, key) => {
    if (store === 'userData') { const { kind, ref } = userKey(key); return [kind, ref]; }
    if (typeof key !== 'string' || !key) validation('A record key must be a non-empty string.');
    return store === 'history' ? ['providerHistory', key] : key;
  };
  async function page(store, index, bounds, wanted, cursor, limit, position, show = row => row, covered = true) {
    const size = Math.max(1, Math.min(500, Number.isSafeInteger(limit) ? limit : 100)), found = [];
    const start = typeof cursor === 'string' && cursor ? cursor : null;
    await read(store === 'items' ? ['items', 'meta'] : store, async tx => {
      const base = tx.objectStore(store), source = index ? base.index(index) : base, prefix = bounds ?? [];
      const keyed = prefix.length || store === 'history', from = start === null ? prefix : [...prefix, start];
      const area = keyed ? Range.bound(from, [...prefix, LAST], start !== null) : start === null ? null : Range.lowerBound(start, true);
      await eachRow(source, area, row => { if (usable(store, row) && wanted(row)) found.push(row); return found.length <= size; }, covered ? size + 1 : BATCH, row => (keyed ? [...prefix, position(row)] : position(row)), Range);
      if (store === 'items') found.splice(0, found.length, ...await dated(tx, found));
    });
    const items = found.slice(0, size);
    return { items: items.map(show), nextCursor: found.length > size ? position(items.at(-1)) : null };
  }

  // --- Preparing a change -------------------------------------------------------------

  const accountStores = ['accounts', 'providers', 'meta'];
  async function loadAccounts(tx) {
    const [accounts, providers, spaces] = await Promise.all([answer(tx.objectStore('accounts').getAll()), answer(tx.objectStore('providers').getAll()), answer(tx.objectStore('meta').get('part:legacyProfileNamespaces'))]);
    return { accounts: new Map(accounts.map(row => [row.profileId, row])), providers: new Map(providers.map(row => [row.provider, row])), spaces: spaces?.value ?? {} };
  }
  /**
   * An edition that only repeats its single title is not stored (see plainEdition).
   * `null` when the title is unknown, damaged, or belongs to a stored edition.
   */
  async function impliedEdition(tx, id) {
    if (typeof id !== 'string' || !id.startsWith('edition:')) return null;
    const item = await answer(tx.objectStore('items').get(id.slice('edition:'.length)));
    if (item === undefined || !readable('items', item) || item.mediaType === 'game-addon') return null;
    return await answer(tx.objectStore('editions').index('member').getKey(item.id)) === undefined ? plainEdition(item) : null;
  }
  const editionById = async id => { const key = physicalKey('canonical', id), row = await read(['editions', 'items'], async tx => await answer(tx.objectStore('editions').get(key)) ?? await impliedEdition(tx, key) ?? undefined); return direct('editions', row); };

  /**
   * True when a change cannot move any title to another edition: titles of different editions are kept
   * apart, a preferred title is chosen, or details of a title change that grouping does not use. The
   * titles of the editions concerned then form the same editions again, whatever else is in the library,
   * so the search for similar titles, and the lookup keys it needs, can be left out. Any doubt means false.
   */
  const staysInPlace = pending => (pending.accounts.size || pending.history.size ? Promise.resolve(false) : read(['meta', 'items', 'editions', 'userData'], async tx => {
    const at = store => tx.objectStore(store);
    if (await answer(at('meta').getKey('editionsLost')) !== undefined) return false;
    for (const { kind, ref, row } of pending.userData.values()) {
      if (kind === 'editionSeparations') return false;
      if (kind !== 'manualMatchDecisions') continue;
      const ids = row?.value?.itemIds; if (!APART.has(row?.value?.decision) || !Array.isArray(ids) || ids.length !== 2 || ids.join('\u0000') !== ref) return false;
      const before = await answer(at('userData').get([kind, ref])); if (before && !(readable('userData', before) && APART.has(before.value.decision) && equalStoredJson(before.subjects, row.subjects))) return false;
      const [left, right] = await Promise.all(ids.map(id => answer(at('items').index('id').get(id)))); if (!left || !right || left.id === right.id || !readable('items', left) || !readable('items', right)) return false;
      const [one, other] = await Promise.all([left, right].map(async item => await answer(at('editions').index('member').getKey(item.id)) ?? `edition:${item.recordRef}`)); if (one === other) return false;
    }
    for (const [id, value] of pending.canonical) {
      const before = value ? await answer(at('editions').get(id)) ?? await impliedEdition(tx, id) : null; if (!before || !readable('editions', before) || !equalStoredJson(without(before, 'displayTitlePreferences'), without(value, 'displayTitlePreferences'))) return false;
    }
    for (const [ref, value] of pending.providerItems) {
      const before = value ? await answer(at('items').get(ref)) : null; if (!before || !readable('items', before) || !equalStoredJson(groupingView(before), groupingView(value))) return false;
    }
    return true;
  }));

  // The groups of an import hold neighbouring references. One request about the range between them replaces one per title,
  // unless too much else lies in between. Below this number single requests are as fast.
  const TOGETHER = 50;
  /** Which of these primary keys exist. */
  async function present(store, keys) {
    if (keys.length >= TOGETHER) { const order = keys.toSorted(), limit = 10 * keys.length, found = await answer(store.getAllKeys(Range.bound(order[0], order.at(-1)), limit)); if (found.length < limit) return new Set(found); }
    return new Set((await Promise.all(keys.map(key => answer(store.getKey(key))))).filter(key => key !== undefined));
  }
  /** The records an index holds for each of these keys. `names`: the keys of a record in this index. */
  async function rowsFor(index, keys, names) {
    if (keys.length >= TOGETHER) {
      const order = keys.toSorted(), limit = 2 * keys.length, rows = await answer(index.getAll(Range.bound(order[0], order.at(-1)), limit));
      if (rows.length < limit) { const found = new Map(keys.map(key => [key, []])), seen = new Set(); for (const row of rows) { const id = JSON.stringify(primary(index.objectStore.name)(row)); if (seen.has(id)) continue; seen.add(id); for (const key of new Set(names(row))) found.get(key)?.push(row); } return found; }
    }
    return new Map(await Promise.all(keys.map(async key => [key, await answer(index.getAll(key))])));
  }

  /** Everything whose edition can change together with the given titles, found through indexes only. */
  async function related(tx, pending, seeds, mediaChanged, setAside, inPlace, fresh, gone, ahead) {
    // After editions were lost, a title without one may have belonged to a group. Its former edition is then unknown.
    const certain = await answer(tx.objectStore('meta').getKey('editionsLost')) === undefined && ![...setAside].some(address => address.startsWith('editions\u0000')), implied = new Set();
    const items = tx.objectStore('items'), keys = tx.objectStore('keys'), editions = tx.objectStore('editions'), decisions = tx.objectStore('userData').index('subject');
    const stored = new Map(), current = new Map(), refOf = new Map(), pendingKeys = new Map(), foundEditions = new Map(), foundDecisions = new Map(), damaged = [], seenEditions = new Set(), seenKeys = new Set(), done = new Set(gone), waiting = new Set(seeds);
    const pendingItems = pending.providerItems;
    for (const [ref, item] of pendingItems) if (item) { refOf.set(item.id, ref); for (const key of groupingKeys(item)) pendingKeys.set(key, [...(pendingKeys.get(key) ?? []), ref]); }
    const pendingDecisions = [...pending.userData.values()].filter(entry => entry.row && ['manualMatchDecisions', 'editionSeparations'].includes(entry.kind));
    const addIds = ids => Promise.all(ids.map(async id => { const ref = refOf.get(id) ?? await answer(items.index('id').getKey(id)); if (ref !== undefined && !done.has(ref)) waiting.add(ref); }));
    const addEdition = async edition => {
      if (!edition || seenEditions.has(edition.id)) return;
      seenEditions.add(edition.id);
      if (setAside.has(addressOf('editions', edition.id))) return;
      if (!readable('editions', edition)) { damaged.push(['editions', edition]); return; }
      foundEditions.set(edition.id, edition); await addIds(edition.providerItemIds);
    };
    const addDecision = async (row, all) => {
      const address = addressOf('userData', [row.kind, row.ref]);
      if (pending.userData.has(`${row.kind}:${row.ref}`) || setAside.has(address)) return;
      if (!readable('userData', row)) { damaged.push(['userData', row]); return; }
      foundDecisions.set(address, row);
      if (all || row.value.decision === 'same-edition') await addIds(row.subjects);
    };
    while (waiting.size) {
      const wave = [...waiting]; waiting.clear(); wave.forEach(ref => done.add(ref));
      await Promise.all(wave.map(async ref => {
        // A title that was not saved before has no saved keys.
        const [before, lookup, holder] = await Promise.all([fresh.has(ref) ? undefined : answer(items.get(ref)), fresh.has(ref) ? undefined : answer(keys.get(ref)), ahead && pendingItems.has(ref) && !ahead.holders.has(`edition:${ref}`) ? undefined : answer(editions.get(`edition:${ref}`))]);
        const aside = setAside.has(addressOf('items', ref)), broken = before && (aside || !readable('items', before));
        if (before) stored.set(ref, before);
        // A damaged record that is being replaced or removed is kept by prepare(); any other is set aside first.
        if (broken && !aside && !pendingItems.has(ref)) damaged.push(['items', before]);
        const now = pendingItems.has(ref) ? pendingItems.get(ref) : broken ? null : before;
        if (now) current.set(ref, now);
        const wanted = new Set(inPlace ? [] : [...(lookup?.keys ?? []).filter(key => !key.startsWith('id:')), ...(now ? groupingKeys(now) : [])]), ids = new Set([before?.id, now?.id].filter(id => typeof id === 'string'));
        await Promise.all([
          ...[...wanted].filter(key => !seenKeys.has(key)).map(async key => { seenKeys.add(key); for (const other of [...await answer(keys.index('key').getAllKeys(key)), ...(pendingKeys.get(key) ?? [])]) if (!done.has(other)) waiting.add(other); }),
          ...[...ids].map(async id => {
            const edition = ahead?.members.has(id) ? ahead.members.get(id)[0] : await answer(editions.index('member').get(id));
            await addEdition(edition);
            if (!edition && !holder && certain && id === before?.id && !broken && before.mediaType !== 'game-addon') { const plain = plainEdition(before); implied.add(plain.id); await addEdition(plain); }
            for (const row of ahead?.decisions.get(id) ?? await answer(decisions.getAll(id))) if (row.kind === 'manualMatchDecisions' || row.kind === 'editionSeparations') await addDecision(row, mediaChanged.has(ref));
            for (const { row } of pendingDecisions) if (row.subjects.includes(id)) await addIds(row.subjects);
          }),
          addEdition(holder),
        ]);
      }));
    }
    return { stored, current, editions: foundEditions, implied, decisions: foundDecisions, damaged };
  }

  /**
   * Validate a change with the unchanged format 14 validator, on the affected records only. `regroup`: titles whose
   * edition is decided again. `gone`: titles that the caller deletes in the same change; here they no longer exist.
   */
  async function prepare(pending, aside = new Map(), regroup = [], gone = new Set()) {
    const writes = new Map(), deletes = new Map(), before = new Map(), quarantine = new Map();
    const set = (store, row) => writes.set(addressOf(store, primary(store)(row)), [store, row]);
    const remove = (store, key) => deletes.set(addressOf(store, key), [store, key]);
    const setAside = (store, row, reason) => { const key = primary(store)(row); quarantine.set(addressOf(store, key), { store, key, reason, value: row }); before.set(addressOf(store, key), row); };
    const remember = (store, key, row) => { before.set(addressOf(store, key), row ?? null); return row; };
    for (const [, [store, row]] of aside) { setAside(store, row, 'Did not pass validation'); if (store !== 'accounts') remove(store, primary(store)(row)); }

    const touchesTitles = regroup.length || pending.providerItems.size || pending.canonical.size || [...pending.userData.values()].some(entry => ['manualMatchDecisions', 'editionSeparations'].includes(entry.kind)) || [...aside.values()].some(([store]) => ['items', 'editions', 'userData'].includes(store));
    const needsAccounts = touchesTitles || pending.accounts.size || pending.history.size;
    const inPlace = Boolean(touchesTitles) && !aside.size && !regroup.length && await staysInPlace(pending);
    if (touchesTitles && !inPlace && !await lookupKeysReady()) throw new LookupKeysMissing();
    const mini = createEmptyDatabase();
    let accountData = null, scope = null, untouched = [], editions = { before: new Map(), after: new Map() };
    const seeds = new Set([...pending.providerItems.keys(), ...regroup]), mediaChanged = new Set();

    await read(['meta', 'accounts', 'providers', 'items', 'keys', 'editions', 'userData', 'history', 'feeds'], async tx => {
      const at = store => tx.objectStore(store), rowsById = ids => Promise.all(ids.map(async id => { const ref = await answer(at('items').index('id').getKey(id)); if (ref !== undefined) seeds.add(ref); }));
      if (needsAccounts) accountData = await loadAccounts(tx);
      // What the changed records looked like before.
      await Promise.all([
        ...[...pending.userData.values()].map(async ({ kind, ref }) => { const row = remember('userData', [kind, ref], await answer(at('userData').get([kind, ref]))); if (['manualMatchDecisions', 'editionSeparations'].includes(kind)) await rowsById(row?.subjects ?? []); }),
        ...[...pending.history.keys()].map(async ref => remember('history', ['providerHistory', ref], await answer(at('history').get(['providerHistory', ref])))),
        ...[...pending.accounts.keys()].map(async id => remember('accounts', id, accountData.accounts.get(id))),
        ...[...pending.canonical].map(async ([id, value]) => { const row = remember('editions', id, await answer(at('editions').get(id))); await rowsById([...(readable('editions', row) ? row.providerItemIds : []), ...(value?.providerItemIds ?? [])]); if (!row && id.startsWith('edition:')) seeds.add(id.slice('edition:'.length)); }),
      ]);
      for (const [store, row] of aside.values()) { if (store === 'items') seeds.add(row.recordRef); if (store === 'userData') await rowsById((row.subjects ?? []).filter(value => typeof value === 'string')); if (store === 'editions') seeds.add(String(row.id).slice('edition:'.length)); if (store === 'editions') await rowsById((Array.isArray(row.providerItemIds) ? row.providerItemIds : []).filter(value => typeof value === 'string')); }

      // Accounts
      const accounts = new Map(accountData?.accounts ?? []);
      for (const [id, value] of pending.accounts) { if (value) accounts.set(id, value); else accounts.delete(id); }
      for (const [id, value] of pending.accounts) {
        const old = accountData.accounts.get(id);
        if (value && old && readable('accounts', old) && (old.provider !== value.provider || old.keySpace !== value.keySpace)) validation('The store and identity of a saved account cannot change.');
        if (!value) {
          const [item, history, feed, proposal] = await Promise.all([answer(at('items').index('account').getKey(range(id))), answer(at('history').index('account').getKey(id)), answer(at('feeds').index('account').getKey(id)), answer(at('userData').index('subject').getAll(id))]);
          if (item !== undefined || history !== undefined) validation('Record belongs to an unknown provider profile.');
          if (feed !== undefined) validation('Companion feed belongs to an unknown Humble profile.');
          if (proposal.some(row => row.kind === 'ownershipProposals')) validation('Receipt belongs to an unknown provider profile.');
        }
      }
      if (accountData) accountData.current = accounts;

      // Titles: complete them the way the validator does, before their keys are used.
      const titleRefs = [...pending.providerItems.keys()], held = await present(at('items'), titleRefs), savedTitles = new Map(await Promise.all(titleRefs.map(async ref => [ref, held.has(ref) ? await answer(at('items').get(ref)) : undefined])));
      for (const [ref, item] of pending.providerItems) {
        const old = remember('items', ref, savedTitles.get(ref));
        if (!item) continue;
        const account = accounts.get(item.profileId);
        if (!account || account.provider !== item.provider) validation('Record belongs to an unknown provider profile.');
        if (!soundRecord('accounts', account, accounts)) fail('storage-corrupt', 'The account of this title is damaged. Its content was kept.');
        let next; try { next = normalizedTitle(item, account); } catch (error) { fail('storage-validation', error.message, { cause: error }); }
        if (next.recordRef !== ref) validation('Provider item requires a valid recordRef.');
        if (next.id !== item.id) validation('Provider item id does not match its account.');
        pending.providerItems.set(ref, next);
        if (old && old.mediaType !== next.mediaType) mediaChanged.add(ref);
      }
      const identities = [...pending.providerItems.values()].filter(Boolean).map(item => item.id);
      if (new Set(identities).size !== identities.length) validation('Backup contains duplicate provider identities.');

      if (touchesTitles) {
        const changedIds = [...pending.userData.values()].filter(entry => entry.row && ['manualMatchDecisions', 'editionSeparations'].includes(entry.kind)).flatMap(entry => entry.row.subjects);
        await rowsById(changedIds); for (const [ref, item] of pending.providerItems) if (item && changedIds.includes(item.id)) seeds.add(ref);
        for (const ref of gone) seeds.delete(ref);
        // Read before the search instead of once per title.
        const own = [...new Set([...pending.providerItems.values()].filter(Boolean).map(item => item.id))], ahead = own.length < TOGETHER ? null : await Promise.all([present(at('editions'), titleRefs.map(ref => `edition:${ref}`)), rowsFor(at('editions').index('member'), own, row => row.providerItemIds), rowsFor(at('userData').index('subject'), own, row => row.subjects)]).then(([holders, members, decisions]) => ({ holders, members, decisions }));
        scope = await related(tx, pending, seeds, mediaChanged, new Set(aside.keys()), inPlace, new Set(titleRefs.filter(ref => !savedTitles.get(ref))), gone, ahead);
        for (const [ref, row] of scope.stored) if (!before.has(addressOf('items', ref))) remember('items', ref, row);
        for (const row of scope.editions.values()) if (!scope.implied.has(row.id) && !before.has(addressOf('editions', row.id))) remember('editions', row.id, row);
        for (const row of scope.decisions.values()) remember('userData', [row.kind, row.ref], row);
      }
      // History entries that name a changed record, and records a changed entry names.
      for (const row of pending.history.values()) if (row?.value?.item) {
        const { item } = row.value, account = accounts.get(item.profileId);
        if (account && item.id !== profileItemKey(item.provider, item.providerItemId, account.keySpace)) validation('Provider item id does not match its account.');
      }
      const histories = new Map([...pending.history].filter(([, row]) => row)), named = new Set();
      const nearby = [...new Set([...pending.providerItems.keys(), ...pending.history.keys()])], earlier = await rowsFor(at('history').index('subject'), nearby, row => row.subjects);
      for (const ref of nearby) {
        for (const row of earlier.get(ref)) if (row.kind === 'providerHistory' && row.ref !== ref && row.value?.duplicateOf === ref && !pending.history.has(row.ref)) histories.set(row.ref, row);
      }
      for (const row of histories.values()) if (row.value?.duplicateOf) named.add(row.value.duplicateOf);
      for (const ref of new Set([...named, ...histories.keys()])) {
        const item = pending.providerItems.has(ref) ? pending.providerItems.get(ref) : await answer(at('items').get(ref));
        if (item && histories.has(ref)) validation('Historical and current records share a reference.');
        if (item && !scope?.current.has(ref)) (accountData.witnesses ??= new Map()).set(ref, item);
        if (!histories.has(ref) && named.has(ref)) { const row = pending.history.has(ref) ? pending.history.get(ref) : await answer(at('history').get(['providerHistory', ref])); if (row) histories.set(ref, row); }
      }
      const feeds = pending.providerItems.size > 0 && (await answer(at('feeds').getAllKeys(null, 1))).length > 0;
      await Promise.all([...pending.providerItems].filter(([, item]) => item).map(async ([ref, item]) => {
        const own = kind => earlier.get(ref).find(row => row.kind === kind && row.ref === ref), history = own('providerHistory'), observation = own('kindleContentsObservations'), feed = feeds ? await answer(at('feeds').index('ref').getKey(ref)) : undefined;
        if (history !== undefined && !pending.history.has(ref) || pending.history.get(ref)) validation('Historical and current records share a reference.');
        if (feed !== undefined) validation('A companion reminder reference collides with a library record.');
        if (observation && (item.provider !== 'kindle' || item.id !== observation.value?.providerItemId)) validation('Contents history belongs to another provider record.');
      }));
      for (const [ref, row] of pending.history) if (row) {
        if (await answer(at('feeds').index('ref').getKey(ref)) !== undefined) validation('A companion reminder reference collides with a library record.');
      }
      mini.providerHistory = sorted([...histories].map(([ref, row]) => [ref, row.value]));
      untouched = [...histories.values()].filter(row => !pending.history.has(row.ref)).map(row => ['history', row]);
      if (pending.settings.has('ownershipPolicy')) { mini.ownershipPolicy = pending.settings.get('ownershipPolicy'); remember('meta', 'part:ownershipPolicy', await answer(at('meta').get('part:ownershipPolicy'))); }
    });

    if (scope?.damaged.length) return { again: scope.damaged };
    const witnesses = [...(accountData?.witnesses?.values() ?? [])], titles = [...(scope?.current.values() ?? []), ...witnesses];
    if (needsAccounts) {
      const accounts = accountData.current, used = new Set([...titles.map(item => item.profileId), ...Object.values(mini.providerHistory).map(entry => entry.item?.profileId)]);
      const damagedAccounts = [...accounts.values()].filter(row => !pending.accounts.has(row.profileId) && !soundRecord('accounts', row, accounts));
      for (const row of damagedAccounts) { accounts.delete(row.profileId); if (titles.some(item => item.profileId === row.profileId)) accounts.set(row.profileId, standInAccount(row.profileId, titles)); else if (used.has(row.profileId)) fail('storage-corrupt', 'The account of this record is damaged. Its content was kept.'); }
      accountData.excluded = new Set(damagedAccounts.map(row => row.profileId));
      mini.providerProfiles = sorted(accounts);
      mini.providers = sorted([...accountData.providers].filter(([, row]) => readable('providers', row) && !accountData.excluded.has(row.state.activeProfileId)).map(([provider, row]) => [provider, row.state]));
      if (!pending.accounts.size) mini.providers = {};
      mini.legacyProfileNamespaces = accountData.excluded.size ? {} : accountData.spaces;
    }
    mini.providerItems = sorted(titles.map(item => [item.id, item]));
    for (const { kind, ref, row } of pending.userData.values()) if (row) (mini[kind] ??= {})[ref] = row.value;
    if (scope) {
      const editions = new Map([...scope.editions].map(([id, row]) => [id, row]));
      for (const [id, value] of pending.canonical) { if (value) editions.set(id, value); else editions.delete(id); }
      mini.canonicalItems = sorted(editions);
      for (const row of scope.decisions.values()) mini[row.kind][row.ref] = row.value;
      for (const kind of ['manualMatchDecisions', 'editionSeparations']) mini[kind] = sorted(Object.entries(mini[kind]));
      for (const [ref, row] of scope.stored) if (!pending.providerItems.has(ref)) untouched.push(['items', row]);
      for (const row of scope.editions.values()) if (!pending.canonical.has(row.id) && !scope.implied.has(row.id)) untouched.push(['editions', row]);
      for (const row of scope.decisions.values()) untouched.push(['userData', row]);
    }
    let valid;
    try { valid = validateDatabase(mini); }
    catch (error) {
      // A damaged neighbour must not block this change. It is set aside with its content; damaged input is still refused.
      const accounts = new Map(Object.entries(mini.providerProfiles)), broken = untouched.filter(([store, row]) => !soundRecord(store, row, accounts));
      if (broken.length) return { again: broken };
      fail('storage-validation', error?.message ?? 'Transaction failed schema validation.', { cause: error });
    }

    // Only differences are written.
    const compare = (store, row, shape = value => value) => { const known = before.get(addressOf(store, primary(store)(row))); if (!known || !equalStoredJson(shape(known), shape(row))) set(store, row); };
    if (scope) {
      const own = new Set(witnesses.map(item => item.id));
      for (const item of Object.values(valid.providerItems)) {
        if (own.has(item.id)) continue;
        const known = scope.stored.get(item.recordRef);
        if (known && known.id !== item.id) remove('items', item.recordRef);
        compare('items', item);
        if (writes.has(addressOf('items', item.recordRef))) set('keys', keyRow(item));
      }
      for (const ref of scope.stored.keys()) if (!scope.current.has(ref)) { remove('items', ref); remove('keys', ref); }
      const witnessEditions = new Set(Object.values(valid.canonicalItems).filter(edition => edition.providerItemIds.every(id => own.has(id))).map(edition => edition.id));
      for (const edition of Object.values(valid.canonicalItems)) if (!witnessEditions.has(edition.id)) {
        if (!isPlainEdition(edition, valid.providerItems)) compare('editions', edition);
        else if (before.get(addressOf('editions', edition.id))) remove('editions', edition.id);
      }
      editions = { before: scope.editions, after: new Map(Object.entries(valid.canonicalItems).filter(([id]) => !witnessEditions.has(id))) };
      for (const id of [...scope.editions.keys(), ...pending.canonical.keys()]) if (!Object.hasOwn(valid.canonicalItems, id) && before.get(addressOf('editions', id))) remove('editions', id);
    }
    for (const kind of new Set([...pending.userData.values()].map(entry => entry.kind))) for (const [ref, value] of Object.entries(valid[kind])) compare('userData', userRow(kind, ref, value), row => row.value);
    for (const { kind, ref } of pending.userData.values()) if (!Object.hasOwn(valid[kind], ref)) remove('userData', [kind, ref]);
    for (const [ref, row] of pending.history) { if (row) compare('history', historyRow('providerHistory', ref, valid.providerHistory[ref]), value => value.value); else remove('history', ['providerHistory', ref]); }
    if (pending.accounts.size) {
      for (const [id, value] of pending.accounts) { if (value) compare('accounts', valid.providerProfiles[id]); else remove('accounts', id); }
      for (const [provider, state] of Object.entries(valid.providers)) { remember('providers', provider, accountData.providers.get(provider)); compare('providers', providerRow(provider, state)); }
      if (!accountData.excluded.size && !equalStoredJson(valid.legacyProfileNamespaces, accountData.spaces)) set('meta', { key: 'part:legacyProfileNamespaces', value: valid.legacyProfileNamespaces });
    }
    if (pending.settings.has('ownershipPolicy')) compare('meta', { key: 'part:ownershipPolicy', value: valid.ownershipPolicy });
    // Replacing or removing a damaged record keeps the original.
    for (const address of new Set([...writes.keys(), ...deletes.keys()])) { const old = before.get(address), store = address.split('\u0000')[0]; if (old && ['items', 'accounts', 'editions', 'userData', 'history'].includes(store) && !readable(store, old) && !quarantine.has(address)) setAside(store, old, 'Damaged record was replaced'); }
    // The validator can move a decision to its normal key; that place may be taken.
    const unknown = [...writes].filter(([address, [store]]) => (store === 'userData' || store === 'items') && !before.has(address));
    if (unknown.length) await read(['userData', 'items'], tx => Promise.all(unknown.map(async ([, [store, row]]) => remember(store, primary(store)(row), await answer(tx.objectStore(store).get(primary(store)(row)))))));
    return { writes, deletes, before, quarantine, editions, usesKeys: Boolean(touchesTitles) && !inPlace, affected: scope?.current.size ?? 0 };
  }

  /**
   * One step of building the lookup keys. The position is saved with the keys, so the work can stop at
   * any time and continue in another background. Titles are read separately from the short write, and
   * nothing here touches the stores of ordinary changes, so those are saved meanwhile. Changes that
   * could alter a key wait for the end; no change can fall behind the position.
   */
  const LOOKUP_WORK = ['lookup', 'keys', 0, 0], lookupReady = row => row?.version === LOOKUP_KEYS_VERSION && !row.building;
  const lookupPosition = (after, done) => ({ kind: LOOKUP_WORK[0], id: LOOKUP_WORK[1], batch: LOOKUP_WORK[2], part: LOOKUP_WORK[3], version: LOOKUP_KEYS_VERSION, after, done });
  const lookupKeysReady = async () => lookupReady(await read('meta', tx => answer(tx.objectStore('meta').get('lookupKeys'))));
  async function buildLookupKeys(limit = 500) {
    let { ready, position } = await read(['meta', 'work'], async tx => ({ ready: lookupReady(await answer(tx.objectStore('meta').get('lookupKeys'))), position: await answer(tx.objectStore('work').get(LOOKUP_WORK)) }));
    if (ready) return { done: true, built: 0 };
    if (position?.version !== LOOKUP_KEYS_VERSION) {
      position = lookupPosition(null, 0);
      if (await run(['meta', 'keys', 'work'], 'readwrite', async tx => {
        if (lookupReady(await answer(tx.objectStore('meta').get('lookupKeys')))) return true;
        const other = await answer(tx.objectStore('work').get(LOOKUP_WORK)); if (other?.version === LOOKUP_KEYS_VERSION) { position = other; return false; }
        tx.objectStore('keys').clear(); tx.objectStore('work').put(position); return false;
      })) return { done: true, built: 0 };
    }
    const group = await read('items', tx => answer(tx.objectStore('items').getAll(position.after === null ? null : Range.lowerBound(position.after, true), limit))), last = group.length < limit, rows = group.filter(item => readable('items', item)).map(keyRow);
    return run(last ? ['meta', 'keys', 'work'] : ['keys', 'work'], 'readwrite', async tx => {
      // Another background may have continued from the same position. Its result stands.
      const now = await answer(tx.objectStore('work').get(LOOKUP_WORK)); if (now?.after !== position.after || now.version !== LOOKUP_KEYS_VERSION) return { done: false, built: 0 };
      for (const row of rows) tx.objectStore('keys').put(row);
      if (last) { tx.objectStore('work').delete(LOOKUP_WORK); tx.objectStore('meta').put({ key: 'lookupKeys', version: LOOKUP_KEYS_VERSION }); } else tx.objectStore('work').put(lookupPosition(group.at(-1).recordRef, position.done + group.length));
      return { done: last, built: group.length };
    }, 'relaxed');
  }
  /** Everyone who needs the keys waits for the same work. */
  let finishing = null;
  /**
   * The keys of a removed account are deleted right after it, in small steps. Until then they point to titles that do not
   * exist and lead nowhere. A row saved together with the removal names them, so that the next start finishes the work.
   */
  const dropStaleKeys = async () => { while (await run(['items', 'keys', 'work'], 'readwrite', async tx => {
    const [row] = await answer(tx.objectStore('work').getAll(range(STALE_KEYS), 1)); if (!row) return false;
    const held = await present(tx.objectStore('items'), row.refs); for (const ref of row.refs) if (!held.has(ref)) tx.objectStore('keys').delete(ref); tx.objectStore('work').delete(primary('work')(row)); return true;
  }, 'relaxed')); };
  const finishLookupKeys = () => finishing ??= (async () => { let built = 0; await dropStaleKeys(); for (;;) { const step = await buildLookupKeys(); built += step.built; if (step.done) return { built }; } })().finally(() => { finishing = null; });
  /** Lookup keys that are missing, unfinished or built by other rules are completed before they are trusted. */
  const ensureLookupKeys = async () => { if (!await lookupKeysReady()) await finishLookupKeys(); };
  /**
   * A change that needs unfinished keys leaves the queue, so that other changes are not held up, waits
   * for the keys, and is then prepared again from the current library. Nothing was saved before that.
   */
  let waitingForKeys = 0;
  async function changing(work) {
    for (let tries = 0; ; tries++) try { return await exclusive(work); }
    catch (error) {
      if (!(error instanceof LookupKeysMissing) || tries > 4) throw error;
      waitingForKeys++; try { await finishLookupKeys(); } finally { waitingForKeys--; }
    }
  }

  // --- Prepared blocks for browsing and matching ------------------------------------------
  //
  // Saved together with the change they follow from. While they are being built, or when they are missing,
  // outdated or damaged, the titles concerned are prepared from their records instead.
  const BLOCKS = 'blocks', version = blocksVersion(appVersion), usableBlocks = row => (row?.version === version ? row : null);
  const blockAt = (tx, part, ref) => new Promise((resolve, reject) => { const request = tx.objectStore(BLOCKS).openCursor(Range.bound([part], [part, ref]), 'prev'); request.onsuccess = () => resolve(request.result?.value ?? null); request.onerror = () => reject(request.error); });
  /** Titles with what their prepared entries depend on, inside the caller's transaction. */
  const withDetails = async (tx, items) => {
    const notes = async (kind, names) => {
      const store = tx.objectStore('userData');
      if (names.length >= TOGETHER) { const order = names.toSorted(), limit = 2 * names.length, rows = await answer(store.getAll(Range.bound([kind, order[0]], [kind, order.at(-1)]), limit)); if (rows.length < limit) return new Map(rows.map(row => [row.ref, row])); }
      return new Map((await Promise.all(names.map(name => answer(store.get([kind, name]))))).filter(row => row !== undefined).map(row => [row.ref, row]));
    };
    const [aliases, reviews] = await Promise.all([notes('titleAliases', items.map(item => item.recordRef)), notes('contentReviews', items.map(item => item.id))]), known = row => (row !== undefined && readable('userData', row) ? row.value : null);
    return items.map(item => ({ item, aliases: known(aliases.get(item.recordRef)), review: known(reviews.get(item.id)) }));
  };
  const entriesFor = (part, rows) => (part === 'list' ? listEntries(rows) : rows.map(matchEntry));
  /** A damaged title keeps its place, so that the number of entries can be compared with the number of titles. */
  const emptyEntry = (part, ref) => (part === 'list' ? [ref, '', [], [], [], [], '', [], 0, '', [], '', ''] : { ref, media: '', base: '', own: '', info: '', mask: 0, length: 0, keys: new Uint32Array(0) });
  const allEntries = (part, items, rows) => { const known = new Map(entriesFor(part, rows).map((entry, index) => [rows[index].item.recordRef, entry])); return items.map(item => known.get(item.recordRef) ?? emptyEntry(part, item.recordRef)); };

  /**
   * One step of building the blocks. It can stop at any time and continue in another background. Opening a transaction that
   * writes takes Chrome tens of milliseconds in a large database, so a step saves several blocks and lets others work between them.
   */
  const STEP_BLOCKS = 4;
  async function buildBlocks() {
    const { state, sequence, items, rows } = await read(['meta', 'items', 'userData'], async tx => {
      const state = usableBlocks(await answer(tx.objectStore('meta').get(BLOCKS))), { sequence } = await readState(tx); if (state?.complete) return { state };
      const items = await answer(tx.objectStore('items').getAll(state?.after ? Range.lowerBound(state.after, true) : null, BLOCK_SIZE * STEP_BLOCKS)); return { state, sequence, items, rows: await withDetails(tx, items.filter(item => readable('items', item))) };
    });
    if (state?.complete) return { done: true, built: 0 };
    const last = items.length < BLOCK_SIZE * STEP_BLOCKS, blocks = [], details = new Map(rows.map(row => [row.item.recordRef, row]));
    for (let at = 0; at < items.length || at === 0 && !state; at += BLOCK_SIZE) {
      if (at) await new Promise(done => setTimeout(done)); const group = items.slice(at, at + BLOCK_SIZE), known = group.map(item => details.get(item.recordRef)).filter(Boolean), start = state?.after || at ? group[0].recordRef : '';
      blocks.push(...BLOCK_PARTS.map(part => packBlock(part, start, allEntries(part, group, known))));
    }
    return run(['meta', BLOCKS], 'readwrite', async tx => {
      const meta = tx.objectStore('meta'), now = usableBlocks(await answer(meta.get(BLOCKS)));
      // A change or another background was faster. The step is simply repeated from the current state.
      if ((await readState(tx)).sequence !== sequence || now?.after !== state?.after || Boolean(now) !== Boolean(state)) return { done: Boolean(now?.complete), built: 0 };
      if (!state) tx.objectStore(BLOCKS).clear();
      for (const block of blocks) tx.objectStore(BLOCKS).put(block);
      meta.put({ key: BLOCKS, version, after: items.at(-1)?.recordRef ?? state?.after ?? '', done: (state?.done ?? 0) + items.length, complete: last }); return { done: last, built: items.length };
    }, 'relaxed');
  }
  let building = null, holding = 0;
  /** While a large import is saved, building would start over after every group. Whoever holds it back calls finishBlocks afterwards. */
  const holdBlocks = () => { holding++; let held = true; return () => { if (held) holding--; held = false; }; };
  const finishBlocks = () => building ??= (async () => { let built = 0; for (;;) { if (holding) return { built }; const step = await buildBlocks(); built += step.built; if (step.done) return { built }; } })().finally(() => { building = null; });
  /** Forget the blocks. They are built again; nothing else is affected. */
  const dropBlocks = async () => { matchCache = null; await run(['meta', BLOCKS], 'readwrite', async tx => { tx.objectStore(BLOCKS).clear(); tx.objectStore('meta').delete(BLOCKS); }); };

  /**
   * New entries of the titles a change concerns, calculated before the short write: `null` when it concerns
   * none, `false` when nothing prepared exists or it could not be calculated. The change itself is saved either way.
   */
  async function changedEntries(plan) {
    const refs = new Set(), reviewed = new Set(), final = (store, key) => plan.writes.get(addressOf(store, key))?.[1] ?? (plan.deletes.has(addressOf(store, key)) ? null : undefined);
    for (const [store, row] of [...plan.writes.values(), ...[...plan.deletes.values()].map(([store, key]) => [store, store === 'items' ? { recordRef: key } : { kind: key[0], ref: key[1] }])]) {
      if (store === 'items') refs.add(row.recordRef); if (store !== 'userData') continue; if (row.kind === 'titleAliases') refs.add(row.ref); if (row.kind === 'contentReviews') reviewed.add(row.ref);
    }
    if (!refs.size && !reviewed.size) return null; if (refs.size + reviewed.size > MANY) return false;
    try {
    const rows = await read(['meta', 'items', 'userData'], async tx => {
      if (!matchCache && !usableBlocks(await answer(tx.objectStore('meta').get(BLOCKS)))) return null;
      for (const ref of await Promise.all([...reviewed].map(id => answer(tx.objectStore('items').index('id').getKey(id))))) if (ref !== undefined) refs.add(ref);
      const items = (await Promise.all([...refs].map(async ref => { const now = final('items', ref); return now === undefined ? answer(tx.objectStore('items').get(ref)) : now; }))).filter(item => item && readable('items', item));
      return (await withDetails(tx, items)).map(row => { const aliases = final('userData', ['titleAliases', row.item.recordRef]), review = final('userData', ['contentReviews', row.item.id]); return { item: row.item, aliases: aliases === undefined ? row.aliases : aliases?.value ?? null, review: review === undefined ? row.review : review?.value ?? null }; });
    });
    if (!rows) return false;
    const removed = [...refs].filter(ref => final('items', ref) === null);
    return Object.fromEntries(BLOCK_PARTS.map(part => [part, new Map([...entriesFor(part, rows).map((entry, index) => [rows[index].item.recordRef, entry]), ...removed.map(ref => [ref, null])])]));
    } catch { return false; }
  }
  /** Replaces entries in the blocks that hold them. `false` when a block is missing or damaged. In order, so that a block is not read again for each of its titles. */
  async function replaceEntries(entries, find, save) {
    const groups = new Map(); let row = null; for (const [ref, entry] of entries.toSorted(([a], [b]) => (a < b ? -1 : 1))) { if (!(row && ref >= row.start && ref <= row.refs?.at(-1))) row = await find(ref); if (!row) return false; const group = groups.get(row.start) ?? { row, changes: new Map() }; group.changes.set(ref, entry); groups.set(row.start, group); }
    const changed = []; for (const { row, changes } of groups.values()) { const blocks = changeBlock(row, changes); if (!blocks) return false; changed.push(...blocks); } for (const block of changed) save(block); return true;
  }
  async function saveEntries(tx, prepared) {
    const state = usableBlocks(await answer(tx.objectStore('meta').get(BLOCKS))), drop = () => { tx.objectStore(BLOCKS).clear(); tx.objectStore('meta').delete(BLOCKS); }; if (!state) return;
    if (!prepared) { drop(); return; }
    for (const part of BLOCK_PARTS) {
      const covered = [...prepared[part]].filter(([ref]) => state.complete || ref <= state.after);
      if (!await replaceEntries(covered, ref => blockAt(tx, part, ref), block => tx.objectStore(BLOCKS).put(block))) { drop(); return; }
    }
  }

  /**
   * The match part in memory: blocks in the order of their references. It follows every change of this
   * background. `past` and `decided` are replaced when earlier records or saved decisions change.
   */
  let matchCache = null;
  function followChange(prepared, before, after, touched) {
    if (!matchCache) return; if (touched.has('history')) matchCache.past = {}; if (touched.has('userData')) matchCache.decided = {}; if (matchCache.sequence !== before || prepared === false) { matchCache = null; return; }
    if (prepared) {
      const { rows } = matchCache, find = ref => { let low = 0, high = rows.length - 1; while (low < high) { const middle = (low + high + 1) >> 1; if (rows[middle].start <= ref) low = middle; else high = middle - 1; } return rows[low]; }, changed = [];
      const groups = new Map(); for (const [ref, entry] of prepared.match) { const row = find(ref), group = groups.get(row) ?? new Map(); group.set(ref, entry); groups.set(row, group); }
      for (const [row, changes] of groups) { const blocks = changeBlock(row, changes); if (!blocks) { matchCache = null; return; } changed.push([rows.indexOf(row), blocks]); }
      for (const [at, blocks] of changed.sort((a, b) => b[0] - a[0])) rows.splice(at, 1, ...blocks.map(row => ({ ...row, opened: openBlock(row) })));
    }
    matchCache.sequence = after;
  }
  let loadingMatch = null;
  /** The lookup data of every title. What has no saved block is prepared here from its records. */
  async function matchBlocks({ pause = async () => {} } = {}) {
    const state = await read('meta', readState); if (matchCache?.sequence === state.sequence) return { ...matchCache, loaded: 0 };
    return loadingMatch ??= (async () => {
      for (let tries = 0; ; tries++) {
        let prepared = 0, damaged = false;
        const { now, saved, blocks } = await read(['meta', BLOCKS], async tx => { const saved = tries < 2 ? usableBlocks(await answer(tx.objectStore('meta').get(BLOCKS))) : null; return { now: await readState(tx), saved, blocks: saved ? await answer(tx.objectStore(BLOCKS).getAll(range('match'))) : [] }; });
        const rows = blocks.map(row => ({ ...row, opened: openBlock(row) })); damaged = rows.some(row => !row.opened) || saved && rows[0]?.start !== '';
        const held = rows.reduce((sum, row) => sum + row.refs.length, 0), expected = !saved ? 0 : saved.complete ? now.totals.items : await read('items', tx => answer(tx.objectStore('items').count(Range.upperBound(saved.after))));
        if (saved && (damaged || held !== expected)) { if ((await read('meta', readState)).sequence === now.sequence) await dropBlocks(); continue; }
        let after = saved?.after ?? '', more = !saved?.complete;
        while (more) {
          const { items, details } = await read(['items', 'userData'], async tx => { const items = await answer(tx.objectStore('items').getAll(after ? Range.lowerBound(after, true) : null, BLOCK_SIZE)); return { items, details: await withDetails(tx, items.filter(item => readable('items', item))) }; });
          if (items.length || !rows.length) { const row = packBlock('match', rows.length ? items[0].recordRef : '', allEntries('match', items, details)); rows.push({ ...row, opened: openBlock(row) }); }
          after = items.at(-1)?.recordRef ?? after; more = items.length === BLOCK_SIZE; prepared += items.length; await pause();
        }
        // Titles were read in several steps. Only an unchanged library makes them one consistent whole.
        const { sequence } = await read('meta', readState); if (sequence !== now.sequence && prepared && tries < 5) continue; if (sequence !== now.sequence && prepared) fail('storage-conflict', 'The library keeps changing.', { retryable: true });
        matchCache = { sequence: now.sequence, rows, past: {}, decided: {} }; return { ...matchCache, loaded: held, prepared };
      }
    })().finally(() => { loadingMatch = null; });
  }

  // --- Saving a change ----------------------------------------------------------------

  /** Damaged neighbours are set aside one round after the other until the rest is sound. */
  async function planChange(pending, first = new Map(), regroup = [], gone = new Set()) {
    for (const aside = new Map(first); ;) {
      const plan = await prepare(pending, aside, regroup, gone); if (!plan.again) return plan;
      const known = aside.size; for (const [store, row] of plan.again) aside.set(addressOf(store, primary(store)(row)), [store, row]);
      if (aside.size === known) fail('storage-corrupt', 'Damaged records next to this change could not be set aside.');
    }
  }
  async function commit(pending, base, extra) {
    const libraryChanged = ['accounts', 'providerItems', 'userData', 'canonical', 'history', 'settings'].some(store => pending[store].size) || extra.aside.size > 0 || extra.regroup?.length > 0 || Boolean(extra.direct);
    const plan = libraryChanged ? extra.plan ?? await planChange(pending, extra.aside, extra.regroup) : { writes: new Map(), deletes: new Map(), before: new Map(), quarantine: new Map(), affected: 0 };
    for (const [key, value] of pending.meta) { const address = addressOf('meta', `app:${key}`); if (value === undefined) plan.deletes.set(address, ['meta', `app:${key}`]); else plan.writes.set(address, ['meta', { key: `app:${key}`, value }]); }
    const totals = structuredClone(base.totals), touched = new Set([...plan.writes.values(), ...plan.deletes.values()].map(([store]) => store));
    for (const address of new Set([...plan.writes.keys(), ...plan.deletes.keys()])) { const [store] = plan.writes.get(address) ?? plan.deletes.get(address); countRow(totals, store, plan.before.get(address), -1); countRow(totals, store, plan.writes.get(address)?.[1], 1); }
    for (const [part, [most, message]] of Object.entries(limits)) if (totals[part] > most && totals[part] > base.totals[part]) validation(message);
    const stages = extra.staged.size || extra.finishedScans.size || extra.work?.length;
    if (!touched.size && !stages && (!libraryChanged || extra.direct)) return { state: base, revision: revisionOf(base), changed: [], records: 0, affected: 0 };

    const prepared = libraryChanged ? await changedEntries(plan) : null, state = { ...base, totals, sequence: base.sequence + 1, revision: base.revision + (libraryChanged ? 1 : 0) }, setAsideAt = new Date().toISOString();
    await run([...new Set(['meta', ...touched, ...(plan.quarantine.size || extra.forget ? ['quarantine'] : []), ...(prepared !== null ? [BLOCKS] : []), ...(stages ? ['work'] : [])])], 'readwrite', async tx => {
      const now = await readState(tx);
      if (now?.frozen) fail('storage-conflict', 'The library is being replaced or prepared for an older version.', { retryable: true });
      if (!now?.ready || now.generation !== base.generation || now.sequence !== base.sequence) fail('storage-conflict', 'The library was changed by another page or background process.', { retryable: true });
      if (plan.usesKeys && !lookupReady(await answer(tx.objectStore('meta').get('lookupKeys')))) fail('storage-conflict', 'The lookup keys are being rebuilt.', { retryable: true });
      for (const { store, key, reason, value } of plan.quarantine.values()) tx.objectStore('quarantine').add({ store, key, reason, setAsideAt, value });
      // Removals first: a title may take over the identity of the record it replaces.
      for (const [store, key] of plan.deletes.values()) tx.objectStore(store).delete(key);
      for (const [store, row] of plan.writes.values()) tx.objectStore(store).put(row);
      if (prepared !== null) await saveEntries(tx, prepared);
      for (const scan of extra.finishedScans) tx.objectStore('work').delete(range('staged', scan));
      for (const [scan, rows] of extra.staged) for (let part = 0; part * BATCH < rows.length; part++) tx.objectStore('work').put({ kind: 'staged', id: scan, batch: state.sequence, part, rows: rows.slice(part * BATCH, (part + 1) * BATCH) });
      for (const [method, value] of extra.work ?? []) tx.objectStore('work')[method](value);
      if (extra.forget) await forgetSetAside(tx, extra.forget);
      if ([...plan.quarantine.values()].some(({ store }) => store === 'editions')) tx.objectStore('meta').put({ key: 'editionsLost' });
      // Administrative values come from the current state: a lock lifted meanwhile must not return.
      tx.objectStore('meta').put({ ...now, totals, sequence: state.sequence, revision: state.revision });
    });
    followChange(prepared, base.sequence, state.sequence, touched);
    const revision = revisionOf(state), changed = libraryChanged ? [...plan.writes.values()].map(([store, row]) => [store, primary(store)(row)]).concat([...plan.deletes.values()]).filter(([store, key]) => store !== 'keys' && !(store === 'meta' && key.startsWith('app:'))) : [];
    if (libraryChanged) try { onCommitted({ revision, changed }, new Set([...plan.writes].flatMap(([address, [store, row]]) => (store === 'items' ? [row.provider, plan.before.get(address)?.provider] : [])).concat([...plan.deletes.keys()].map(address => plan.before.get(address)?.provider)).filter(Boolean))); } catch { /* a listener cannot undo a saved change */ }
    return { state, revision, changed, records: plan.writes.size + plan.deletes.size, affected: plan.affected, setAside: plan.quarantine.size };
  }

  const emptyChange = () => ({ accounts: new Map(), providerItems: new Map(), userData: new Map(), canonical: new Map(), history: new Map(), settings: new Map(), meta: new Map() });
  const requireSettings = () => settingsArea ?? validation('This value is kept outside the library, but no settings storage was provided.');
  const readSetting = async key => clone((await requireSettings().get({ [key]: null }))[key] ?? null);
  const metaKey = key => { if (typeof key !== 'string' || !key || key === DATABASE_STORAGE_KEY) validation('Meta key must be a non-empty non-database key.'); return key; };

  async function transaction(spec, work) {
    const allowed = new Set(spec.stores), base = await read('meta', readState), expected = spec.expectedRevision;
    if (expected !== undefined && expected !== null) {
      const now = revisionOf(base);
      if (Number.isSafeInteger(expected.epoch) && expected.epoch !== now.epoch || typeof expected.digest === 'string' && expected.digest && expected.digest !== now.digest) fail('storage-conflict', 'The library was changed in the meantime.', { retryable: true });
    }
    let planned = null; const pending = emptyChange(), pendingRefs = new Map(), settings = new Map(), staged = new Map(), finishedScans = new Set();
    let open = true;
    const guard = store => { if (!open) fail('storage-aborted', 'This transaction has already finished.'); if (!allowed.has(store)) validation(`Store "${store}" was not declared in transaction.`); };
    const library = store => LOGICAL[store] ?? validation(`Store "${store}" is not available in a library transaction.`);
    const visible = (store, value) => (value ? clone(store === 'userData' ? value.row?.value : store === 'history' ? value.value : value) : null);
    const pendingKey = (store, key) => (store === 'userData' ? (({ kind, ref }) => `${kind}:${ref}`)(userKey(key)) : key);
    async function getMany(store, keys) {
      guard(store);
      if (store === 'meta') return Promise.all(keys.map(async key => { metaKey(key); const local = external.has(key) ? settings : pending.meta; if (local.has(key)) return clone(local.get(key)); return external.has(key) ? readSetting(key) : clone((await read('meta', tx => answer(tx.objectStore('meta').get(`app:${key}`))))?.value ?? null); }));
      if (store === 'settings') return Promise.all(keys.map(async key => (key !== 'ownershipPolicy' ? null : pending.settings.has(key) ? clone(pending.settings.get(key)) : (await read('meta', tx => answer(tx.objectStore('meta').get('part:ownershipPolicy'))))?.value ?? null)));
      const physical = library(store), rows = store === 'canonical' ? await Promise.all(keys.map(key => (pending.canonical.has(key) ? undefined : editionById(key)))) : await read(physical === 'items' ? ['items', 'meta'] : physical, tx => { const found = Promise.all(keys.map(key => (pending[store].has(pendingKey(store, key)) ? undefined : answer(tx.objectStore(physical).get(physicalKey(store, key)))))); return physical === 'items' ? found.then(rows => dated(tx, rows)) : found; });
      return keys.map((key, index) => (pending[store].has(pendingKey(store, key)) ? visible(store, pending[store].get(pendingKey(store, key))) : clone(shown(physical, direct(physical, rows[index] ?? undefined)) ?? undefined)));
    }
    async function putMany(store, values) {
      guard(store); planned = null;
      if (store === 'meta') { for (const value of values) (external.has(metaKey(value?.key)) ? settings : pending.meta).set(value.key, clone(value.value)); return; }
      if (store === 'settings') { for (const value of values) { if (value?.key !== 'ownershipPolicy') validation('Only settings key "ownershipPolicy" is writable in a library transaction.'); pending.settings.set(value.key, clone(value.value)); } return; }
      library(store);
      if (store === 'accounts') for (const value of values) { const id = value?.profileId ?? value?.accountId; if (!id) validation('Account record requires profileId.'); pending.accounts.set(id, clone(value)); }
      if (store === 'canonical') for (const value of values) { if (!value?.id) validation('Canonical item requires id.'); pending.canonical.set(value.id, clone(value)); }
      if (store === 'history') for (const value of values) { const key = value?.key ?? value?.item?.recordRef; if (!key) validation('History record requires key or item.recordRef.'); pending.history.set(key, historyRow('providerHistory', key, clone(value))); }
      if (store === 'userData') for (const value of values) { const { kind, ref } = userKey(value); pending.userData.set(`${kind}:${ref}`, { kind, ref, row: userRow(kind, ref, clone(value.data ?? value.value)) }); }
      if (store === 'providerItems') {
        for (const value of values) if (!value?.id || !value?.recordRef) validation('Provider item requires id and recordRef.');
        // One identity has one record: a new reference takes the place of the old one.
        const holders = await read('items', tx => Promise.all(values.map(value => answer(tx.objectStore('items').index('id').getKey(value.id)))));
        values.forEach((value, index) => {
          if (holders[index] !== undefined && holders[index] !== value.recordRef && pending.providerItems.get(holders[index])?.id === undefined) pending.providerItems.set(holders[index], null);
          const earlier = pendingRefs.get(value.id);
          if (earlier !== undefined && earlier !== value.recordRef && pending.providerItems.get(earlier)?.id === value.id) pending.providerItems.set(earlier, null);
          pendingRefs.set(value.id, value.recordRef); pending.providerItems.set(value.recordRef, clone(value));
        });
      }
    }
    async function stagedRows(scan) {
      const saved = []; if (!finishedScans.has(scan)) await read('work', tx => eachRow(tx.objectStore('work'), range('staged', scan), row => { saved.push(...row.rows); }, 20, primary('work'), Range));
      return [...saved, ...(staged.get(scan) ?? [])];
    }
    const tx = {
      stores: Object.freeze([...allowed]),
      get: async (store, key) => (await getMany(store, [key]))[0],
      getMany,
      put: (store, value) => putMany(store, [value]),
      putMany,
      async delete(store, key) {
        guard(store); planned = null;
        if (store === 'meta') { (external.has(metaKey(key)) ? settings : pending.meta).set(key, undefined); return; }
        if (store === 'settings') validation('Library settings cannot be deleted.');
        library(store);
        if (store === 'userData') { const { kind, ref } = userKey(key); pending.userData.set(`${kind}:${ref}`, { kind, ref, row: null }); } else { physicalKey(store, key); pending[store].set(key, null); }
      },
      /** Reads a whole store. Offered for small stores and complete exports, not for single changes. */
      async getAll(store) {
        guard(store);
        if (!['accounts', 'providerItems', 'canonical', 'history'].includes(store)) validation(`getAll is not supported for store "${store}".`);
        const physical = library(store), rows = new Map();
        await read(physical === 'items' ? ['items', 'meta'] : physical, async inner => { await eachRow(inner.objectStore(physical), store === 'history' ? range('providerHistory') : null, row => { if (usable(physical, row)) rows.set(store === 'history' ? row.ref : primary(physical)(row), row); }, BATCH, primary(physical), Range); if (physical === 'items') for (const row of await dated(inner, [...rows.values()])) rows.set(row.recordRef, row); });
        if (store === 'canonical') { const held = new Set([...rows.values()].flatMap(row => row.providerItemIds)); await read('items', inner => eachRow(inner.objectStore('items'), null, item => { if (item.mediaType !== 'game-addon' && !held.has(item.id) && usable('items', item)) { const row = plainEdition(item); rows.set(row.id, row); } }, BATCH, primary('items'), Range)); }
        for (const [key, value] of pending[store]) { if (value) rows.set(key, value); else rows.delete(key); }
        return [...rows].map(([ref, row]) => (store === 'history' ? { ref, ...clone(row.value) } : clone(row)));
      },
      // --- Beyond the logical interface: related records through an index, and the result of a change ---
      /** Titles by their identity. `null` where there is none. */
      async itemsById(ids) {
        guard('providerItems'); const usual = ids.map(id => typeof id === 'string' && id), changed = new Map([...pending.providerItems.values()].filter(Boolean).map(item => [item.id, item]));
        const rows = await read(['items', 'meta'], inner => datedItems(inner, usual.map(id => (id ? answer(inner.objectStore('items').index('id').get(id)) : undefined))));
        return rows.map((row, index) => (changed.has(usual[index]) ? clone(changed.get(usual[index])) : row && pending.providerItems.has(row.recordRef) ? null : direct('items', row)));
      },
      /** The saved edition each title belongs to, also when it is the only member. */
      async editionsOf(ids) {
        guard('canonical');
        return read(['items', 'editions'], inner => Promise.all(ids.map(async id => {
          if (typeof id !== 'string') return null; const row = await answer(inner.objectStore('editions').index('member').get(id)); if (row) return direct('editions', row);
          const ref = await answer(inner.objectStore('items').index('id').getKey(id)); return ref === undefined ? null : impliedEdition(inner, `edition:${ref}`);
        })));
      },
      /** The reminders of a companion with this reference, each with the head of its list. */
      async feedEntries(ref) {
        guard('userData'); if (typeof ref !== 'string' || !ref) return [];
        const pairs = await read('feeds', async inner => Promise.all((await answer(inner.objectStore('feeds').index('ref').getAll(ref))).map(async row => [row, await answer(inner.objectStore('feeds').get([row.client, '']))])));
        return pairs.filter(([row, head]) => head && usable('feeds', row) && usable('feeds', head)).map(([row, head]) => [row.client, { ...head.value, entries: [row.value] }]);
      },
      /** The editions around the change before it and after it, as they will be saved. */
      async editionChanges() { guard('canonical'); planned ??= await planChange(pending); return { before: clone(planned.editions.before), after: clone(planned.editions.after) }; },
      async stageBatch(scan, rows) { guard('syncStaging'); if (typeof scan !== 'string' || !scan) validation('stageBatch requires a scanId.'); staged.set(scan, [...(staged.get(scan) ?? []), ...rows.map(clone)]); },
      async commitStagedScan(scan) { guard('syncStaging'); guard('providerItems'); const rows = await stagedRows(scan); if (rows.length) await putMany('providerItems', rows); staged.delete(scan); finishedScans.add(scan); },
      async abortStagedScan(scan) { guard('syncStaging'); staged.delete(scan); finishedScans.add(scan); },
    };
    let result;
    try { result = await work(tx); }
    catch (error) { throw error instanceof StorageInterfaceError ? error : new StorageInterfaceError('storage-aborted', error?.message ?? 'Transaction aborted.', { cause: error }); }
    finally { open = false; }

    const inLibrary = Object.values(pending).some(changes => changes.size) || staged.size || finishedScans.size;
    if (settings.size) {
      // No write covers both places, so such a change is refused instead of being half saved.
      if (inLibrary) validation('Library records and values kept outside the library cannot be saved together.');
      const area = requireSettings(), removed = [...settings].filter(([, value]) => value === undefined).map(([key]) => key), saved = Object.fromEntries([...settings].filter(([, value]) => value !== undefined));
      if (removed.length && Object.keys(saved).length) validation('Values kept outside the library are saved or removed in separate steps.');
      try { if (removed.length) await area.remove(removed); else await area.set(saved); } catch (error) { throw storageError(error); }
      return { result, revision: revisionOf(base) };
    }
    const { state } = await commit(pending, base, { staged, finishedScans, aside: new Map(), plan: planned });
    return { result, revision: revisionOf(state) };
  }

  // --- Results of the existing operations ------------------------------------------------------
  //
  // library-operations.js lets the released rules calculate on the records an operation concerns and
  // hands over the differences. They have passed the complete validator there. Titles still go through
  // `prepare`, because which edition they belong to can depend on titles the operation did not read.

  /** Original content that was set aside may belong to an account that is removed. */
  async function forgetSetAside(tx, { profileId, refs }) {
    const store = tx.objectStore('quarantine'), rows = await answer(store.getAll());
    for (const { number, key, value } of rows) if ([value?.profileId, value?.value?.item?.profileId, value?.account].includes(profileId) || [key, value?.ref, value?.recordRef].flat().some(name => refs.has(name) || typeof name === 'string' && refs.has(name.split(':')[0])) || [value?.subjects ?? [], value?.providerItemIds ?? []].flat().some(name => refs.has(name))) store.delete(number);
  }
  /**
   * Saves one result in one transaction. To be called inside the shared queue. `sequence` is the state the
   * result was calculated from; without it the caller has compared the current records itself.
   * `complete`: the rows contain every consequence, also for editions, because the whole library was read.
   * `gone`: references of titles that `removals` deletes, with `regroup`, the other titles whose edition can change by it, and
   * `related`, changed decisions about both. `known`: saved records of that state the caller has read, so that they are not read again.
   */
  async function saveResult({ sequence = null, items = new Map(), accounts = new Map(), decisions = [], history = new Map(), rows = [], removals = [], meta = new Map(), work = [], forget = null, complete = false, resting = false, gone = new Set(), regroup = [], related = [], known = [] }) {
    const base = await read('meta', readState); if (sequence !== null && base.sequence !== sequence) fail('storage-conflict', 'The library was changed in the meantime.', { retryable: true });
    if (complete && !resting && !await lookupKeysReady()) throw new LookupKeysMissing();
    const pending = emptyChange(); pending.providerItems = items; pending.accounts = accounts; pending.meta = meta;
    for (const [ref, value] of history) pending.history.set(ref, value && historyRow('providerHistory', ref, value));
    for (const [kind, ref] of decisions) pending.userData.set(`${kind}:${ref}`, { kind, ref, row: null });
    for (const { kind, ref, row } of related) pending.userData.set(`${kind}:${ref}`, { kind, ref, row });
    const plan = items.size || accounts.size || pending.userData.size || history.size || regroup.length ? await planChange(pending, new Map(), regroup, gone) : { writes: new Map(), deletes: new Map(), before: new Map(), quarantine: new Map(), affected: 0 };
    for (const [store, row] of rows) { const address = addressOf(store, primary(store)(row)); plan.deletes.delete(address); plan.writes.set(address, [store, row]); }
    for (const [store, key] of removals) { const address = addressOf(store, key); plan.writes.delete(address); plan.deletes.set(address, [store, key]); }
    const direct = [...rows.map(([store, row]) => [store, primary(store)(row)]), ...removals]; plan.usesKeys ||= complete && !resting;
    for (const [store, row] of known) plan.before.set(addressOf(store, primary(store)(row)), row);
    const unread = known.length ? direct.filter(([store, key]) => store !== 'keys' && !plan.before.has(addressOf(store, key))) : direct;
    if (unread.length) await read([...new Set(unread.map(([store]) => store))], tx => Promise.all(unread.map(async ([store, key]) => { const address = addressOf(store, key), row = await answer(tx.objectStore(store).get(key)); if (row === undefined && plan.deletes.has(address)) plan.deletes.delete(address); plan.before.set(address, row ?? null); })));
    return commit(pending, base, { staged: new Map(), finishedScans: new Set(), aside: new Map(), plan, direct: plan.writes.size + plan.deletes.size > 0, work, forget });
  }

  const adapter = Object.freeze({
    backend: 'indexeddb-v1',
    saveResult,
    /** Other titles that share a lookup key with these: only their editions can change when these are deleted. */
    async sharingKeys(items) {
      if (!await lookupKeysReady()) throw new LookupKeysMissing();
      const own = new Set(items.map(item => item.recordRef)), wanted = new Set(items.flatMap(groupingKeys)), found = [];
      await read('keys', tx => Promise.all(REF_PARTS.map(async ([from, to]) => { for (const { ref, keys } of await answer(tx.objectStore('keys').getAll(partRange(from, to)))) if (!own.has(ref) && keys.some(key => wanted.has(key))) found.push(ref); }))); return found;
    },
    /** Work in the shared queue. A result that needs unfinished lookup keys is calculated again when they are ready. */
    exclusively: changing,
    getRevision: async () => revisionOf(await read('meta', readState)),
    async getMeta(key) {
      if (typeof key !== 'string' || !key) validation('Meta key must be a non-empty string.');
      return external.has(key) ? readSetting(key) : (await read('meta', tx => answer(tx.objectStore('meta').get(`app:${key}`))))?.value ?? null;
    },
    getAccount: async id => direct('accounts', await read('accounts', tx => answer(tx.objectStore('accounts').get(physicalKey('accounts', id))))),
    listAccounts: async provider => (await read('accounts', tx => answer(provider ? tx.objectStore('accounts').index('provider').getAll(provider) : tx.objectStore('accounts').getAll()))).filter(row => usable('accounts', row)),
    getItem: async ref => direct('items', (await read(['items', 'meta'], tx => datedItems(tx, [answer(tx.objectStore('items').get(physicalKey('providerItems', ref)))])))[0]),
    async getItemByProviderKey(provider, profileId, providerItemId) {
      const row = await read(['accounts', 'items', 'meta'], async tx => { const account = await answer(tx.objectStore('accounts').get(physicalKey('accounts', profileId))); return typeof account?.keySpace !== 'string' ? undefined : (await datedItems(tx, [answer(tx.objectStore('items').index('id').get(profileItemKey(provider, providerItemId, account.keySpace)))]))[0]; });
      return row && (row.provider !== provider || row.profileId !== profileId) ? null : direct('items', row);
    },
    async queryItems(filter = {}, cursor = null, limit = 100) {
      const [index, prefix] = filter.accountId ? ['account', filter.accountId] : [];
      const wanted = item => (!filter.provider || item.provider === filter.provider) && (!filter.accountId || item.profileId === filter.accountId) && (!filter.mediaType || item.mediaType === filter.mediaType) && (!filter.ownership || item.ownership === filter.ownership);
      return page('items', index, prefix === undefined ? [] : [prefix], wanted, cursor, limit, item => item.recordRef, undefined, Object.entries(filter).every(([name, value]) => !value || name === 'accountId'));
    },
    async queryByIdentifier(mediaType, namespace, value) {
      if (!value || !['isbn', 'asin', 'steamAppId', 'workId'].includes(namespace)) return [];
      await ensureLookupKeys();
      const rows = await read(['keys', 'items', 'meta'], async tx => datedItems(tx, (await answer(tx.objectStore('keys').index('key').getAllKeys(`id:${namespace}:${value}`))).map(ref => answer(tx.objectStore('items').get(ref)))));
      return rows.filter(row => usable('items', row) && (!mediaType || row.mediaType === mediaType)).sort((a, b) => byId([a.id], [b.id]));
    },
    async getUserData(kind, ref) { if (!USER_DATA_KINDS.includes(kind)) validation(`Unknown userData kind: ${kind}`); return typeof ref === 'string' && ref ? direct('userData', await read('userData', tx => answer(tx.objectStore('userData').get([kind, ref]))))?.value ?? null : null; },
    async listUserData(kind, filter = {}) {
      if (!USER_DATA_KINDS.includes(kind)) validation(`Unknown userData kind: ${kind}`);
      const rows = await read('userData', tx => answer(tx.objectStore('userData').getAll(filter.recordRef ? Range.only([kind, filter.recordRef]) : range(kind))));
      return rows.filter(row => usable('userData', row)).map(({ ref, value }) => ({ kind, ref, value }));
    },
    async listHistory(recordRef, cursor = null, limit = 100) {
      const show = ({ ref, value }) => ({ ref, ...value });
      if (!recordRef) return page('history', null, ['providerHistory'], () => true, cursor, limit, row => row.ref, show);
      const row = await read('history', tx => answer(tx.objectStore('history').get(['providerHistory', recordRef])));
      return { items: usable('history', row) && !(cursor && row.ref <= cursor) ? [show(row)] : [], nextCursor: null };
    },
    async listScanRuns(accountId, limit = 20) {
      return (await read('work', tx => answer(tx.objectStore('work').getAll(range('scan'))))).filter(({ value }) => !accountId || value?.profileId === accountId).slice(0, Math.max(1, Math.min(100, limit))).map(({ id, value }) => ({ provider: id, ...value }));
    },
    async listCompanionFeeds(provider) {
      const build = createAssembler(), rows = await read('feeds', tx => answer(tx.objectStore('feeds').getAll()));
      for (const row of rows) if (usable('feeds', row)) build.add('feeds', row);
      return Object.entries(build.finish().companionFeeds ?? {}).filter(([, feed]) => !provider || feed.provider === provider).map(([id, feed]) => ({ id, ...feed }));
    },
    getCanonicalView: ref => editionById(`edition:${ref}`),
    runTransaction(spec, work) {
      if (!Array.isArray(spec?.stores) || !spec.stores.length) return Promise.reject(new StorageInterfaceError('storage-validation', 'Transaction must declare at least one logical store.'));
      const unknown = spec.stores.find(store => !LOGICAL_STORES.includes(store));
      if (unknown !== undefined) return Promise.reject(new StorageInterfaceError('storage-validation', `Unknown logical store: ${unknown}`));
      if (typeof work !== 'function') return Promise.reject(new StorageInterfaceError('storage-validation', 'Transaction work callback must be a function.'));
      return changing(() => transaction(spec, work));
    },

    // --- Beyond the logical interface: whole-library steps for migration, backup and maintenance ---

    /** The complete library in format 14, from one consistent view. Damaged records are left out and reported. */
    async readLibrary() {
      const build = createAssembler(), damaged = []; let sequence;
      await read(LIBRARY_STORES, async tx => { ({ sequence } = await readState(tx)); for (const store of LIBRARY_STORES) await eachRow(tx.objectStore(store), null, row => { if (readable(store, row)) build.add(store, row); else damaged.push({ store, key: primary(store)(row), value: row }); }, BATCH, primary(store), Range); });
      return { library: build.finish({ partial: damaged.length > 0 }), damaged, sequence };
    },
    /** For a page: the library and the prepared list entries of the same moment. Titles without an entry are prepared by the page. */
    async readView() {
      const build = createAssembler(), entries = new Map(); let damaged = 0, state;
      await read([...LIBRARY_STORES, BLOCKS], async tx => {
        const meta = tx.objectStore('meta'), saved = usableBlocks(await answer(meta.get(BLOCKS))); state = await readState(tx);
        const add = (store, rows) => { for (const row of rows) if (readable(store, row)) build.add(store, row); else damaged++; };
        const parts = state.totals.items > BATCH ? REF_PARTS.map(([from, to]) => partRange(from, to)) : [null];
        await Promise.all([
          ...parts.map(async part => add('items', await answer(tx.objectStore('items').getAll(part)))),
          ...LIBRARY_STORES.filter(store => store !== 'items').map(store => eachRow(tx.objectStore(store), null, row => add(store, [row]), BATCH, primary(store), Range)),
          ...(saved ? [answer(tx.objectStore(BLOCKS).getAll(range('list'))).then(rows => { for (const row of rows) for (const entry of openBlock(row) ?? []) entries.set(entry[0], entry); })] : []),
        ]);
      });
      return { library: build.finish({ partial: damaged > 0 }), entries, damaged, revision: revisionOf(state), sequence: state.sequence };
    },
    /** The current form of named records, for a page that already shows the library. Missing ones are `null`. */
    async readRecords(addresses) {
      return read([...new Set(['meta', 'items', 'editions', ...addresses.map(([store]) => store)])], async tx => {
        const rows = await Promise.all(addresses.map(async ([store, key]) => { const row = await answer(tx.objectStore(store).get(key)); return row !== undefined && readable(store, row) ? store === 'items' ? (await dated(tx, [row]))[0] : row : null; }));
        // Titles can enter or leave an edition that is not stored because it has one title only.
        const ids = new Set(), changedItems = new Map(); addresses.forEach(([store], index) => { if (store === 'items' && rows[index]) { ids.add(rows[index].id); changedItems.set(rows[index].id, rows[index]); } if (store === 'editions') for (const id of rows[index]?.providerItemIds ?? []) ids.add(id); });
        for (const [store, key] of addresses) if (store === 'editions' && key.startsWith('edition:')) { const item = await answer(tx.objectStore('items').get(key.slice(8))); if (item) ids.add(item.id); }
        const implied = (await Promise.all([...ids].map(async id => { const ref = await answer(tx.objectStore('items').index('id').getKey(id)); return ref === undefined ? null : impliedEdition(tx, `edition:${ref}`); }))).filter(Boolean);
        return { rows, implied, revision: revisionOf(await readState(tx)) };
      });
    },
    /** One request reads many records at once. Used for the titles a match concerns. */
    readMany: (requests, stores) => read([...new Set([...stores, ...(stores.includes('items') ? ['meta'] : [])])], async tx => Object.fromEntries(await Promise.all(Object.entries(requests).map(async ([name, work]) => [name, await work(tx, answer, range, rows => dated(tx, rows), present)])))),
    buildBlocks, finishBlocks, holdBlocks, dropBlocks, matchBlocks,
    /** Titles and editions by media type for the popup, from the prepared blocks. `null` while they are not complete. */
    readCounts: () => read(['meta', 'accounts', 'editions', BLOCKS], async tx => {
      const [saved, state, rows, accounts, editions] = await Promise.all([answer(tx.objectStore('meta').get(BLOCKS)).then(usableBlocks), readState(tx), answer(tx.objectStore(BLOCKS).getAll(range('match'))), answer(tx.objectStore('accounts').getAll()), answer(tx.objectStore('editions').getAll())]);
      const items = {}, opened = rows.map(openBlock); if (!saved?.complete || opened.some(block => !block) || opened.reduce((sum, block) => sum + block.refs.length, 0) !== state.totals.items) return null;
      for (const { media } of opened) for (const type of media) items[type] = (items[type] ?? 0) + 1;
      const unique = Object.fromEntries(Object.entries(items).filter(([type]) => type !== 'game-addon')); for (const { mediaType, providerItemIds } of editions) unique[mediaType] -= providerItemIds.length - 1; return { items, editions: unique, accounts: Object.fromEntries(accounts.map(row => [row.profileId, true])) };
    }),
    blocksState: () => read('meta', async tx => { const saved = usableBlocks(await answer(tx.objectStore('meta').get(BLOCKS))), total = (await readState(tx)).totals.items; return { ready: Boolean(saved?.complete), done: saved?.complete ? total : saved?.done ?? 0, total }; }),
    /**
     * One small step of a complete check. Records that fail are set aside with their original content,
     * and titles without an edition get one. Editions are checked before titles for that reason.
     */
    checkRecords({ store = 'items', after = null, limit = 200 } = {}) {
      if (!['items', 'editions', 'userData', 'history'].includes(store)) return Promise.reject(new StorageInterfaceError('storage-validation', `Store "${store}" cannot be checked in steps.`));
      return changing(async () => {
        // Editions that disappeared are noticed by their number; a single title has none by design.
        if (store === 'items' && after === null) await run(['meta', 'editions'], 'readwrite', async tx => {
          const state = await readState(tx), stored = await answer(tx.objectStore('editions').count());
          if (stored !== state.totals.editions) { tx.objectStore('meta').put({ key: 'editionsLost' }); tx.objectStore('meta').put({ ...state, sequence: state.sequence + 1, totals: { ...state.totals, editions: stored } }); }
        });
        const lost = await read('meta', tx => answer(tx.objectStore('meta').getKey('editionsLost'))) !== undefined;
        const base = await read('meta', readState), { rows, accounts } = await read([...new Set([store, ...accountStores])], async tx => ({ accounts: (await loadAccounts(tx)).accounts, rows: await answer(tx.objectStore(store).getAll(after === null ? null : Range.lowerBound(after, true), limit)) }));
        // Titles of a damaged account stay where they are; the account is the problem.
        const blamed = row => { const id = store === 'items' ? row.profileId : store === 'history' ? row.value?.item?.profileId : undefined; return id !== undefined && accounts.has(id) && !soundRecord('accounts', accounts.get(id), accounts); };
        const broken = rows.filter(row => !soundRecord(store, row, accounts) && !(readable(store, row) && blamed(row)));
        const alone = store !== 'items' || !lost ? [] : (await read('editions', tx => Promise.all(rows.map(async row => (broken.includes(row) || row.mediaType === 'game-addon' || await answer(tx.objectStore('editions').index('member').getKey(row.id)) !== undefined ? null : row.recordRef))))).filter(Boolean);
        if (broken.length || alone.length) await commit(emptyChange(), base, { staged: new Map(), finishedScans: new Set(), regroup: alone, aside: new Map(broken.map(row => [addressOf(store, primary(store)(row)), [store, row]])) });
        if (store === 'items' && lost && rows.length < limit) await run('meta', 'readwrite', async tx => { tx.objectStore('meta').delete('editionsLost'); });
        return { checked: rows.length, setAside: broken.map(primary(store)), regrouped: alone.length, next: rows.length < limit ? null : primary(store)(rows.at(-1)) };
      });
    },
    /** Builds the lookup keys in the background after a migration or restore. Safe to stop and repeat. */
    buildLookupKeys, finishLookupKeys, dropStaleKeys,
    /** What a page can show while the keys are unfinished. */
    lookupState: () => read(['meta', 'work'], async tx => { const meta = tx.objectStore('meta'), ready = lookupReady(await answer(meta.get('lookupKeys'))), total = (await readState(tx)).totals.items; return { ready, done: ready ? total : (await answer(tx.objectStore('work').get(LOOKUP_WORK)))?.done ?? 0, total, waiting: waitingForKeys }; }),
    listQuarantine: (limit = 100) => read('quarantine', tx => answer(tx.objectStore('quarantine').getAll(null, limit))),
    async close() { const current = opening; opening = null; (await current?.catch(() => null))?.close(); },
  });
  validateStorageAdapter(adapter);
  return adapter;
}
