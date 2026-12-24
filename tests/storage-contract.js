// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
// One contract for every storage backend. No Node imports: the same file runs in browser pages.
import { StorageInterfaceError, createMonolithStoreAdapter, validateStorageAdapter } from '../src/lib/storage-interface.js';
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from '../src/lib/models.js';
import { newProviderProfile } from '../src/lib/provider-profiles.js';
import { equalStoredJson } from '../src/lib/data-equality.js';
import { bindProfileAccount } from '../src/lib/account-binding.js';
import { DATABASE_STORAGE_KEY } from '../src/lib/constants.js';

/** First difference between two JSON values, so a failure names the record and field. */
export function difference(a, b, path = '') {
  if (equalStoredJson(a, b)) return null;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return `${path || 'value'}: ${JSON.stringify(a)?.slice(0, 200)} / ${JSON.stringify(b)?.slice(0, 200)}`;
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) { const found = difference(a[key], b[key], `${path}/${key}`); if (found) return found; }
  return path;
}
const stop = (message, detail = '') => { throw Error([message, detail].filter(Boolean).join(' — ')); };
export const assert = {
  ok: (value, message = 'Expected a true value') => { if (!value) stop(message); },
  equal: (a, b, message = 'Values differ') => { if (a !== b) stop(message, `${JSON.stringify(a)} / ${JSON.stringify(b)}`); },
  notEqual: (a, b, message = 'Values are equal') => { if (a === b) stop(message); },
  deepEqual: (a, b, message = 'Values differ') => { const found = difference(a, b); if (found) stop(message, found); },
  async rejects(promise, matches, message = 'Unexpected outcome') { let error; try { await promise; } catch (thrown) { error = thrown; } if (!error) stop(message, 'nothing was rejected'); if (!matches(error)) stop(message, `${error.code ?? error.name}: ${error.message}`); return error; },
};
export const rejectsWith = (promise, code, message = code) => assert.rejects(promise, error => error instanceof StorageInterfaceError && error.code === code, message);

export const validReadingState = (status = 'reading', progress = 50, revisionRef = '11111111-1111-4111-8111-111111111111') => ({
  revisionRef,
  status,
  progress,
  access: 'unknown',
  downloaded: false,
  accessCheckedAt: null,
  updatedAt: '2026-12-20T00:00:00.000Z',
});

export function createMemoryStorageArea(initial = {}) {
  const data = structuredClone(initial);
  let setCalls = 0;
  let getCalls = 0;
  return {
    get setCalls() { return setCalls; },
    get getCalls() { return getCalls; },
    resetCounters() { setCalls = 0; getCalls = 0; },
    peek(key) { return data[key]; },
    async get(defaults) {
      getCalls++;
      if (defaults === null || defaults === undefined) return structuredClone(data);
      const keys = Array.isArray(defaults) ? defaults : Object.keys(defaults);
      const out = Array.isArray(defaults) ? {} : structuredClone(defaults);
      for (const k of keys) if (Object.hasOwn(data, k)) out[k] = structuredClone(data[k]);
      return out;
    },
    async set(updates) {
      setCalls++;
      for (const [k, v] of Object.entries(updates)) data[k] = structuredClone(v);
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete data[k];
    },
  };
}

export async function runAdapterContractSuite(name, buildAdapter) {
  const { adapter, seed } = await buildAdapter();
  assert.equal(validateStorageAdapter(adapter), true, `${name}: valid adapter`);

  const rev0 = await adapter.getRevision();
  assert.equal(Number.isSafeInteger(rev0.epoch), true, `${name}: integer epoch`);

  // Accounts & item reads
  const accounts = await adapter.listAccounts('steam');
  assert.equal(accounts.length, 1, `${name}: listAccounts`);
  const item = await adapter.getItem(seed.itemA.recordRef);
  assert.equal(item.title, 'Portal 2', `${name}: getItem by stable recordRef`);
  const byKey = await adapter.getItemByProviderKey('steam', seed.steamProfile.profileId, '620');
  assert.equal(byKey.recordRef, seed.itemA.recordRef, `${name}: getItemByProviderKey`);

  // Keyset pagination
  const page1 = await adapter.queryItems({ provider: 'steam' }, null, 1);
  assert.equal(page1.items.length, 1, `${name}: page1 length`);
  assert.ok(page1.nextCursor, `${name}: page1 has nextCursor`);
  const page2 = await adapter.queryItems({ provider: 'steam' }, page1.nextCursor, 1);
  assert.equal(page2.items.length, 1, `${name}: page2 length`);
  assert.notEqual(page1.items[0].recordRef, page2.items[0].recordRef, `${name}: distinct cursor pages`);

  // Identifier query
  const bySteam = await adapter.queryByIdentifier('game', 'steamAppId', '620');
  assert.equal(bySteam.length, 1, `${name}: queryByIdentifier steamAppId`);
  const byIsbn = await adapter.queryByIdentifier('book', 'isbn', '9781234567890');
  assert.equal(byIsbn.length, 1, `${name}: queryByIdentifier isbn`);

  // Concurrent transactions serialize FIFO without lost updates
  const order = [];
  await Promise.all([
    adapter.runTransaction({ stores: ['userData'], reason: 't1' }, async tx => {
      order.push('t1-start');
      await new Promise(r => setTimeout(r, 15));
      await tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState('reading', 40, '11111111-1111-4111-8111-111111111111') });
      order.push('t1-end');
    }),
    adapter.runTransaction({ stores: ['userData'], reason: 't2' }, async tx => {
      order.push('t2-start');
      await tx.put('userData', { kind: 'ownershipReviews', ref: seed.itemA.recordRef, value: { reviewRef: '22222222-2222-4222-8222-222222222222', ownership: 'owned', source: 'user-correction', note: 'Receipt check', evidenceDate: null, confirmedAt: '2026-12-20T00:00:00.000Z', sourceUrl: '', expiresAt: null } });
      order.push('t2-end');
    }),
  ]);
  assert.deepEqual(order, ['t1-start', 't1-end', 't2-start', 't2-end'], `${name}: FIFO transaction ordering`);
  assert.equal((await adapter.getUserData('readingStates', seed.itemC.recordRef))?.status, 'reading', `${name}: t1 persisted`);
  assert.equal((await adapter.getUserData('ownershipReviews', seed.itemA.recordRef))?.ownership, 'owned', `${name}: t2 persisted`);

  // Failed transaction aborts cleanly with zero partial writes
  const revBeforeFail = await adapter.getRevision();
  await assert.rejects(
    adapter.runTransaction({ stores: ['userData'], reason: 'abort-test' }, async tx => {
      await tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState('completed', 100, '33333333-3333-4333-8333-333333333333') });
      throw new Error('simulated crash');
    }),
    error => error instanceof StorageInterfaceError && error.code === 'storage-aborted'
  );
  assert.equal((await adapter.getUserData('readingStates', seed.itemC.recordRef))?.status, 'reading', `${name}: rollback preserved prior state`);
  assert.equal((await adapter.getRevision()).epoch, revBeforeFail.epoch, `${name}: aborted tx did not bump epoch`);

  // Stale revision returns storage-conflict without overwriting newer data
  await assert.rejects(
    adapter.runTransaction({ stores: ['userData'], expectedRevision: rev0, reason: 'stale-write' }, async tx => {
      await tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState('unread', 0, '44444444-4444-4444-8444-444444444444') });
    }),
    error => error instanceof StorageInterfaceError && error.code === 'storage-conflict' && error.retryable === true
  );
  assert.equal((await adapter.getUserData('readingStates', seed.itemC.recordRef))?.status, 'reading', `${name}: stale write blocked`);

  // Undeclared store access is rejected
  await assert.rejects(
    adapter.runTransaction({ stores: ['accounts'], reason: 'undeclared' }, async tx => {
      await tx.get('providerItems', seed.itemA.recordRef);
    }),
    error => error instanceof StorageInterfaceError && error.code === 'storage-validation'
  );

  // Staged scan abort leaves authoritative items untouched; commit publishes atomically
  const stagedItem = normalizeProviderItem({
    provider: 'steam',
    profileId: seed.steamProfile.profileId,
    providerItemId: '400',
    title: 'Portal',
    mediaType: 'game',
    ownership: 'owned',
    metadata: { steamAppId: '400' },
  }, '2026-12-20T00:00:00.000Z', { profileKeySpace: seed.steamProfile.keySpace });

  await adapter.runTransaction({ stores: ['syncStaging', 'providerItems'], reason: 'stage-abort' }, async tx => {
    await tx.stageBatch('scan-abort', [stagedItem]);
    await tx.abortStagedScan('scan-abort');
  });
  assert.equal(await adapter.getItem(stagedItem.recordRef), null, `${name}: aborted staged scan not visible`);

  await adapter.runTransaction({ stores: ['syncStaging', 'providerItems'], reason: 'stage-commit' }, async tx => {
    await tx.stageBatch('scan-ok', [stagedItem]);
    await tx.commitStagedScan('scan-ok');
  });
  assert.equal((await adapter.getItem(stagedItem.recordRef))?.title, 'Portal', `${name}: committed staged scan visible`);
}

export function makeSeed() {
  const steamProfile = newProviderProfile('steam', 'Main');
  const koboProfile = newProviderProfile('kobo', 'Books');
  const itemA = normalizeProviderItem({
    provider: 'steam',
    profileId: steamProfile.profileId,
    providerItemId: '620',
    title: 'Portal 2',
    mediaType: 'game',
    ownership: 'owned',
    metadata: { steamAppId: '620' },
  }, '2026-12-20T00:00:00.000Z', { profileKeySpace: steamProfile.keySpace });
  const itemB = normalizeProviderItem({
    provider: 'steam',
    profileId: steamProfile.profileId,
    providerItemId: '440',
    title: 'Team Fortress 2',
    mediaType: 'game',
    ownership: 'owned',
    metadata: { steamAppId: '440' },
  }, '2026-12-20T00:00:00.000Z', { profileKeySpace: steamProfile.keySpace });
  const itemC = normalizeProviderItem({
    provider: 'kobo',
    profileId: koboProfile.profileId,
    providerItemId: 'book-1',
    title: 'Dune',
    mediaType: 'book',
    ownership: 'owned',
    metadata: { isbn: '9781234567890' },
  }, '2026-12-20T00:00:00.000Z', { profileKeySpace: koboProfile.keySpace });
  return { steamProfile, koboProfile, itemA, itemB, itemC };
}

const AT = '2026-12-20T00:00:00.000Z', uuid = () => crypto.randomUUID();
const byKey = value => Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
/** Identifier order, the order in which Chrome returns the stored library (decision D8). */
export const inOrder = library => Object.fromEntries(Object.entries(library).map(([name, value]) => [name, value && typeof value === 'object' && !Array.isArray(value) ? byKey(value) : value]));

/** The existing backend on synthetic storage, with the complete unchanged validator. */
export function monolithBackend(library, { settings = {} } = {}) {
  const area = createMemoryStorageArea({ [DATABASE_STORAGE_KEY]: inOrder(library), ...settings });
  let tail = Promise.resolve();
  const adapter = createMonolithStoreAdapter({
    storageArea: area, getReadSnapshot: async () => null,
    runExclusive: work => { const result = tail.then(work); tail = result.catch(() => {}); return result; },
    validateBeforeCommit: value => inOrder(validateDatabase(inOrder(value))),
  });
  return { adapter, area, read: async () => structuredClone(area.peek(DATABASE_STORAGE_KEY)) };
}
export const seedLibrary = () => {
  const seed = makeSeed(), database = createEmptyDatabase();
  for (const profile of [seed.steamProfile, seed.koboProfile]) database.providerProfiles[profile.profileId] = profile;
  for (const item of [seed.itemA, seed.itemB, seed.itemC]) database.providerItems[item.id] = item;
  return { seed, library: inOrder(validateDatabase(database)) };
};

const change = (adapter, stores, work, extra = {}) => adapter.runTransaction({ stores: [stores].flat(), reason: 'contract', ...extra }, work);
const title = (account, native, name, mediaType, metadata = {}, extra = {}) => normalizeProviderItem({ provider: account.provider, profileId: account.profileId, providerItemId: native, title: name, mediaType, ownership: 'owned', metadata, ...extra }, AT, { profileKeySpace: account.keySpace });
const decision = (a, b, value) => ({ kind: 'manualMatchDecisions', ref: [a.id, b.id].sort().join('\u0000'), value: { decision: value, itemIds: [a.id, b.id].sort(), updatedAt: AT } });

/**
 * Detailed behavior shared by the existing and the new backend. `open(library, options)` returns
 * `{ adapter, read }`; `read()` is the complete library in format 14.
 */
export const DETAILED_CONTRACT = [
  ['records can be created, read, changed and deleted in every library store', async open => {
    const { seed, library } = seedLibrary(), { adapter, read } = await open(library), { itemA, itemC, steamProfile } = seed;
    const added = title(steamProfile, '70', 'Half-Life', 'game', { steamAppId: '70' });
    await change(adapter, 'providerItems', tx => tx.put('providerItems', added));
    assert.deepEqual(await adapter.getItem(added.recordRef), added, 'created title');
    assert.equal((await adapter.queryByIdentifier('game', 'steamAppId', '70'))[0]?.recordRef, added.recordRef, 'found by identifier');
    assert.deepEqual((await adapter.getCanonicalView(added.recordRef)).providerItemIds, [added.id], 'its edition exists');
    const renamed = title(steamProfile, '70', 'Half-Life Source', 'game', { steamAppId: '280' }, { recordRef: added.recordRef });
    await change(adapter, 'providerItems', tx => tx.put('providerItems', renamed));
    assert.equal((await adapter.getItem(added.recordRef)).title, 'Half-Life Source', 'changed title');
    assert.equal((await adapter.queryByIdentifier('game', 'steamAppId', '70')).length, 0, 'old identifier no longer finds it');
    assert.equal((await adapter.getCanonicalView(added.recordRef)).title, 'Half-Life Source', 'edition follows');
    await change(adapter, 'providerItems', tx => tx.delete('providerItems', added.recordRef));
    assert.equal(await adapter.getItem(added.recordRef), null, 'deleted title'); assert.equal(await adapter.getCanonicalView(added.recordRef), null, 'its edition is gone');
    await change(adapter, ['userData', 'settings', 'accounts'], async tx => {
      await tx.put('userData', { kind: 'readingStates', ref: itemC.recordRef, value: validReadingState() });
      await tx.put('settings', { key: 'ownershipPolicy', value: { ...library.ownershipPolicy, allOwned: true } });
      await tx.put('accounts', { ...await tx.get('accounts', steamProfile.profileId), nickname: 'Renamed' });
    });
    const saved = await read(); assert.equal(saved.readingStates[itemC.recordRef].progress, 50); assert.equal(saved.ownershipPolicy.allOwned, true); assert.equal(saved.providerProfiles[steamProfile.profileId].nickname, 'Renamed');
    await change(adapter, 'userData', tx => tx.delete('userData', `readingStates:${itemC.recordRef}`)); assert.equal(await adapter.getUserData('readingStates', itemC.recordRef), null, 'deleted reading state');
    // A title that disappeared from a scan moves to history; its reading state stays.
    await change(adapter, ['providerItems', 'history'], async tx => { await tx.delete('providerItems', itemA.recordRef); await tx.put('history', { item: itemA, profileLabel: 'Renamed', missingSince: AT, reason: 'missing-from-complete-scan' }); });
    assert.equal((await adapter.listHistory()).items[0].ref, itemA.recordRef, 'history entry'); assert.equal(await adapter.getItem(itemA.recordRef), null);
    await change(adapter, ['providerItems', 'history'], async tx => { await tx.delete('history', itemA.recordRef); await tx.put('providerItems', itemA); });
    assert.equal((await adapter.listHistory(itemA.recordRef)).items.length, 0); assert.deepEqual(await adapter.getItem(itemA.recordRef), itemA, 'the same record returned');
  }],
  ['a transaction sees its own changes and hides them until it is complete', async open => {
    const { seed, library } = seedLibrary(), { adapter } = await open(library), key = { kind: 'readingStates', ref: seed.itemC.recordRef };
    await change(adapter, ['userData', 'providerItems', 'accounts'], async tx => {
      await tx.put('userData', { ...key, value: validReadingState('reading', 7) }); assert.equal((await tx.get('userData', key)).progress, 7, 'own change');
      assert.equal(await adapter.getUserData(key.kind, key.ref), null, 'not visible outside');
      await tx.delete('userData', key); assert.equal(await tx.get('userData', key), null, 'own removal');
      await tx.put('userData', { ...key, value: validReadingState('reading', 9) });
      await tx.delete('providerItems', seed.itemB.recordRef); assert.equal((await tx.getAll('providerItems')).length, 2, 'whole-store read includes own changes');
      assert.deepEqual((await tx.getMany('providerItems', [seed.itemB.recordRef, seed.itemA.recordRef])).map(item => item?.title ?? null), [null, 'Portal 2'], 'group read');
    });
    assert.equal((await adapter.getUserData(key.kind, key.ref)).progress, 9);
  }],
  ['results are detached copies', async open => {
    const { seed, library } = seedLibrary(), { adapter } = await open(library), item = await adapter.getItem(seed.itemA.recordRef); item.title = 'changed'; item.metadata.steamAppId = '1';
    assert.deepEqual(await adapter.getItem(seed.itemA.recordRef), seed.itemA);
    await change(adapter, 'userData', async tx => { const value = validReadingState(); await tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value }); value.progress = 99; });
    assert.equal((await adapter.getUserData('readingStates', seed.itemC.recordRef)).progress, 50, 'later changes to the argument are not saved');
  }],
  ['one identity has one record: a new reference replaces the old one', async open => {
    const { seed, library } = seedLibrary(), { adapter, read } = await open(library), next = { ...seed.itemA, recordRef: uuid() };
    await change(adapter, 'providerItems', async tx => { await tx.put('providerItems', next); assert.equal(await tx.get('providerItems', seed.itemA.recordRef), null, 'replaced inside the transaction'); });
    assert.equal(await adapter.getItem(seed.itemA.recordRef), null); assert.equal((await adapter.getItem(next.recordRef)).id, seed.itemA.id); assert.equal(Object.keys((await read()).providerItems).length, 3);
  }],
  ['titles, decisions and editions stay related', async open => {
    const { seed, library } = seedLibrary(), { adapter } = await open(library), { koboProfile } = seed;
    const a = title(koboProfile, 'a', 'First Book', 'book'), b = title(koboProfile, 'b', 'Second Book', 'book'), c = title(koboProfile, 'c', 'Third Book', 'book');
    await change(adapter, 'providerItems', tx => tx.putMany('providerItems', [a, b, c]));
    const group = async item => (await adapter.getCanonicalView(item.recordRef))?.providerItemIds.length ?? 0;
    await change(adapter, 'userData', tx => tx.putMany('userData', [decision(a, b, 'same-edition'), decision(b, c, 'same-edition')])); assert.equal(await group(a), 3, 'connected through two decisions');
    await change(adapter, 'userData', tx => tx.put('userData', decision(a, c, 'different'))); assert.equal(await group(a), 2, 'a barrier is respected');
    await change(adapter, 'userData', tx => tx.delete('userData', decision(a, b, '').kind + ':' + decision(a, b, '').ref)); assert.equal(await group(a), 1, 'separated again');
    const game = title(seed.steamProfile, 'g', 'A Game', 'game'); await change(adapter, 'providerItems', tx => tx.put('providerItems', game));
    await rejectsWith(change(adapter, 'userData', tx => tx.put('userData', decision(a, game, 'same-edition'))), 'storage-validation', 'a decision cannot cross media types');
    await rejectsWith(change(adapter, 'providerItems', tx => tx.put('providerItems', { ...c, mediaType: 'audiobook' })), 'storage-validation', 'a title cannot change its media type against a decision');
  }],
  ['relationships without a shared title or edition are still followed', async open => {
    const { seed, library } = seedLibrary(), humble = newProviderProfile('humble', 'Main'), amazon = newProviderProfile('amazon-games', 'Main'); for (const account of [humble, amazon]) library.providerProfiles[account.profileId] = account;
    const { adapter, read } = await open(inOrder(validateDatabase(library))), { koboProfile } = seed, book = (id, name, metadata = {}, extra = {}) => title(koboProfile, id, name, 'book', metadata, extra), save = (...items) => change(adapter, 'providerItems', tx => tx.putMany('providerItems', items)), group = async item => (await adapter.getCanonicalView(item.recordRef))?.providerItemIds ?? [];
    // A decision that could not take effect becomes effective when a contradiction disappears.
    const a = book('d1', 'First Name', { isbn: '9780306406157' }), b = book('d2', 'Other Name', { isbn: '9780140328721' }); await save(a, b); await change(adapter, 'userData', tx => tx.put('userData', decision(a, b, 'same-edition'))); assert.equal((await group(a)).length, 1, 'different ISBNs contradict');
    await save(book('d1', 'First Name', {}, { recordRef: a.recordRef })); assert.equal(Object.values((await read()).canonicalItems).find(edition => edition.providerItemIds.includes(a.id)).providerItemIds.length, 2, 'the decision takes effect');
    // An edition keeps the ID of a title that left. When the title returns, no other title may lose its edition.
    const [c, d, e] = ['h1', 'h2', 'h3'].map(id => book(id, 'Shared Name', { authors: ['Same Author'] })); await save(c, d, e); assert.equal((await group(c)).length, 3, 'one edition'); const kept = Object.values((await read()).canonicalItems).find(edition => edition.providerItemIds.includes(c.id)), first = [c, d, e].find(item => kept.id === `edition:${item.recordRef}`), rest = [c, d, e].filter(item => item !== first);
    await change(adapter, 'providerItems', tx => tx.delete('providerItems', first.recordRef)); await save(book(first.providerItemId, 'Quite Different', {}, { recordRef: first.recordRef }));
    const after = Object.values((await read()).canonicalItems); assert.deepEqual(after.find(edition => edition.providerItemIds.includes(rest[0].id))?.providerItemIds, rest.map(item => item.id), 'the remaining titles stay together'); assert.equal(after.filter(edition => edition.providerItemIds.includes(first.id)).length, 1, 'the returned title has its own edition');
    // A key that expired says something about the direct download of the same purchase, across media types.
    const direct = title(humble, 'p1', 'Bundle Name', 'game', { purchaseId: 'order', entitlement: 'direct-download' }), key = title(humble, 'p2', 'Bundle Name', 'software', { purchaseId: 'order', entitlement: 'third-party-key', keyType: 'Steam', keyStatus: 'expired' }); await save(direct); assert.equal((await adapter.getItem(direct.recordRef)).ownership, 'owned');
    await save(key); assert.equal((await adapter.getItem(direct.recordRef)).ownership, 'unknown', 'ownership is no longer claimed');
    // A decision between titles that are not in one edition still protects their media type.
    const f = book('m1', 'Media One'), g = book('m2', 'Media Two'); await save(f, g); await change(adapter, 'userData', tx => tx.put('userData', decision(f, g, 'different'))); await rejectsWith(save({ ...g, mediaType: 'audiobook' }), 'storage-validation', 'media type against a "different" decision');
    // History that names a title needs that title.
    const [x, y] = ['one', 'two'].map(id => title(amazon, id, 'Repeated Game', 'game')); await save(x); await change(adapter, 'history', tx => tx.put('history', { item: y, profileLabel: '', missingSince: AT, reason: 'duplicate-observation', duplicateOf: x.recordRef }));
    await rejectsWith(change(adapter, 'providerItems', tx => tx.delete('providerItems', x.recordRef)), 'storage-validation', 'a title named by history stays');
  }],
  ['invalid changes are refused completely', async open => {
    const { seed, library } = seedLibrary(), { adapter, read } = await open(library), before = await read(), good = tx => tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: validReadingState() });
    const invalid = [
      ['userData', tx => tx.put('userData', { kind: 'readingStates', ref: seed.itemC.recordRef, value: { ...validReadingState(), progress: 900 } })],
      ['userData', tx => tx.put('userData', { kind: 'readingStates', ref: 'not-a-reference', value: validReadingState() })],
      ['userData', tx => tx.put('userData', { kind: 'unknownKind', ref: 'x', value: {} })],
      ['providerItems', tx => tx.put('providerItems', { ...seed.itemA, title: '' })],
      ['providerItems', tx => tx.put('providerItems', { ...seed.itemA, profileId: uuid() })],
      ['providerItems', tx => tx.put('providerItems', { title: 'No identity' })],
      ['accounts', tx => tx.delete('accounts', seed.steamProfile.profileId)],
      ['accounts', tx => tx.put('accounts', { ...seed.koboProfile, state: { ...seed.koboProfile.state }, sourceAccountFingerprint: 'x' })],
      ['history', tx => tx.put('history', { item: seed.itemA, profileLabel: '', missingSince: AT, reason: 'missing-from-complete-scan' })],
      ['settings', tx => tx.put('settings', { key: 'other', value: 1 })],
      ['meta', tx => tx.put('meta', { key: DATABASE_STORAGE_KEY, value: {} })],
    ];
    for (const [store, work] of invalid) await rejectsWith(change(adapter, ['userData', store], async tx => { await good(tx); await work(tx); }), 'storage-validation', `${store} ${work}`);
    assert.deepEqual(await read(), before, 'nothing of the refused changes was kept');
    await rejectsWith(adapter.runTransaction({ stores: [] }, () => {}), 'storage-validation'); await rejectsWith(adapter.runTransaction({ stores: ['nothing'] }, () => {}), 'storage-validation'); await rejectsWith(adapter.runTransaction({ stores: ['meta'] }, null), 'storage-validation');
  }],
  ['paging returns every title once for every filter', async open => {
    const { seed, library } = seedLibrary(), { adapter } = await open(library), more = Array.from({ length: 57 }, (_, i) => title(i % 3 ? seed.steamProfile : seed.koboProfile, 'n' + i, 'Paging ' + i, i % 3 ? 'game' : 'book', {}, { ownership: i % 5 ? 'owned' : 'subscription' }));
    await change(adapter, 'providerItems', tx => tx.putMany('providerItems', more));
    const everything = [...more, seed.itemA, seed.itemB, seed.itemC];
    for (const filter of [{}, { provider: 'steam' }, { accountId: seed.koboProfile.profileId }, { mediaType: 'game' }, { ownership: 'subscription' }, { provider: 'steam', ownership: 'subscription' }, { mediaType: 'book', provider: 'steam' }]) {
      const seen = []; let cursor = null, pages = 0; do { const page = await adapter.queryItems(filter, cursor, 7); seen.push(...page.items.map(item => item.recordRef)); cursor = page.nextCursor; if (++pages > 20) stop('paging does not end'); } while (cursor);
      const expected = everything.filter(item => (!filter.provider || item.provider === filter.provider) && (!filter.accountId || item.profileId === filter.accountId) && (!filter.mediaType || item.mediaType === filter.mediaType) && (!filter.ownership || item.ownership === filter.ownership)).map(item => item.recordRef).sort();
      assert.deepEqual(seen, expected, JSON.stringify(filter));
    }
  }],
  ['account links are saved and checked through the same interface', async open => {
    const { seed, library } = seedLibrary(), second = newProviderProfile('steam', 'Second'); library.providerProfiles[second.profileId] = second;
    const { adapter, area } = await open(inOrder(validateDatabase(library))), { steamProfile } = seed;
    const { result } = await bindProfileAccount(adapter, { profileId: steamProfile.profileId, provider: 'steam', rawAccountId: 'synthetic-account', now: AT });
    assert.equal(result.accountBinding.status, 'verified'); assert.equal((await adapter.getAccount(steamProfile.profileId)).accountBinding.hmac, result.accountBinding.hmac);
    assert.ok(area.peek('galacticLibraryInstallSecret'), 'the installation secret stays in extension storage');
    await rejectsWith(bindProfileAccount(adapter, { profileId: second.profileId, provider: 'steam', rawAccountId: 'synthetic-account', now: AT }), 'storage-conflict', 'one account cannot be linked twice');
  }],
];

/** Deterministic random numbers. */
export function random(seed) { let s = (seed * 2654435761) >>> 0; const next = () => { s = (Math.imul(1664525, s) + 1013904223) >>> 0; return s / 4294967296; }; return { next, pick: list => list[Math.floor(next() * list.length)], chance: p => next() < p }; }
const WORDS = ['Shadow', 'Crystal', 'Iron', 'Silent', 'Ember', 'Fallen'], ISBNS = ['9780306406157', '9780140328721', '9780261103573', '9780547928227'];
export function randomLibrary(r, count) {
  const accounts = ['steam', 'gog', 'humble', 'kobo', 'kindle', 'audible', 'amazon-games'].flatMap(provider => [newProviderProfile(provider, 'Main', r.chance(0.5)), ...(r.chance(0.4) ? [newProviderProfile(provider, 'Second')] : [])]);
  const database = createEmptyDatabase(); for (const account of accounts) database.providerProfiles[account.profileId] = account;
  for (let i = 0; i < count; i++) { const item = randomTitle(r, accounts, 'n' + i); database.providerItems[item.id] = item; }
  return { accounts, library: inOrder(validateDatabase(inOrder(database))) };
}
function randomTitle(r, accounts, native) {
  const account = r.pick(accounts), media = { steam: ['game', 'game', 'game-addon'], gog: ['game'], humble: ['game', 'book', 'software'], kobo: ['book'], kindle: ['book'], audible: ['audiobook'], 'amazon-games': ['game'] }[account.provider], mediaType = r.pick(media);
  const key = account.provider === 'humble' && mediaType !== 'book' ? { purchaseId: r.pick(['order-1', 'order-2']), ...(r.chance(0.5) ? { entitlement: 'third-party-key', keyType: 'Steam', keyStatus: r.pick(['expired', 'revealed', 'unrevealed']), keyCheckedAt: AT } : { entitlement: 'direct-download' }) } : {};
  return title(account, native, `${r.pick(WORDS)} ${r.pick(WORDS)}${r.chance(0.3) ? ` Vol. ${1 + Math.floor(r.next() * 3)}` : ''}`, mediaType, { ...key, ...(mediaType === 'book' && r.chance(0.4) ? { isbn: r.pick(ISBNS) } : {}), ...(mediaType === 'game' && r.chance(0.3) ? { steamAppId: String(600 + Math.floor(r.next() * 9)) } : {}), ...(mediaType !== 'game' && r.chance(0.7) ? { authors: [r.pick(['A One', 'B Two'])] } : {}) });
}

/** One to four random changes, applied to both backends in one transaction. */
function randomChange(r, state, accounts, step) {
  const items = Object.values(state.providerItems), refs = items.map(item => item.recordRef), work = [], stores = new Set(), add = (store, method, value) => { stores.add(store); work.push([store, method, value]); };
  const kinds = [
    () => add('userData', 'put', { kind: 'readingStates', ref: r.pick(refs), value: validReadingState(r.pick(['reading', 'completed', 'unread']), Math.floor(r.next() * 101), uuid()) }),
    () => add('userData', 'delete', `readingStates:${r.pick([...Object.keys(state.readingStates), r.pick(refs)])}`),
    () => add('userData', 'put', { kind: 'titleAliases', ref: r.pick(refs), value: { titles: [r.pick(WORDS)], note: '', updatedAt: AT } }),
    () => add('userData', 'put', { kind: 'readingOrders', ref: r.pick([...Object.keys(state.readingOrders), uuid()]), value: { title: 'Order', revisionRef: uuid(), recordRefs: [...new Set([r.pick(refs), r.pick(refs)])], updatedAt: AT } }),
    () => add('userData', 'put', { kind: 'reminderReviews', ref: `${r.pick(refs)}:activation`, value: { action: 'dismissed', basis: 'x', until: null, updatedAt: AT } }),
    () => add('userData', 'put', { kind: 'ownershipReviews', ref: r.pick(refs), value: { reviewRef: uuid(), ownership: 'owned', source: 'user-correction', note: '', evidenceDate: null, confirmedAt: AT, sourceUrl: '', expiresAt: null } }),
    ...Array(4).fill(() => { const a = r.pick(items), b = r.pick(r.chance(0.95) ? items.filter(item => item.mediaType === a.mediaType) : items); if (a !== b) add('userData', 'put', decision(a, b, r.pick(['same-edition', 'same-edition', 'different', 'same-work']))); }),
    ...Array(2).fill(() => { const key = r.pick(Object.keys(state.manualMatchDecisions)); if (key) add('userData', 'delete', { kind: 'manualMatchDecisions', ref: key }); }),
    () => { const edition = r.pick(Object.values(state.canonicalItems).filter(entry => entry.providerItemIds.length > 1)); if (edition) add('userData', 'put', { kind: 'editionSeparations', ref: uuid(), value: { itemId: edition.providerItemIds[0], otherItemIds: edition.providerItemIds.slice(1), updatedAt: AT } }); },
    () => { const key = r.pick(Object.keys(state.editionSeparations)); if (key) add('userData', 'delete', { kind: 'editionSeparations', ref: key }); },
    ...Array(3).fill(() => add('providerItems', 'put', randomTitle(r, accounts, `s${step}-${work.length}`))),
    ...Array(4).fill(() => { const old = r.pick(items), next = randomTitle(r, [accounts.find(a => a.profileId === old.profileId)], old.providerItemId); add('providerItems', 'put', { ...next, recordRef: old.recordRef, ...(r.chance(0.9) && next.mediaType !== old.mediaType ? { mediaType: old.mediaType, metadata: old.metadata } : {}) }); }),
    () => add('providerItems', 'delete', r.pick(refs)),
    () => { const item = r.pick(items); add('providerItems', 'delete', item.recordRef); add('history', 'put', { item, profileLabel: 'Main', missingSince: AT, reason: r.pick(['missing-from-complete-scan', 'profile-switch']) }); },
    () => { const games = items.filter(item => item.provider === 'amazon-games'), item = r.pick(games), target = r.pick(games.filter(other => other !== item && other.profileId === item?.profileId)); if (target) { add('providerItems', 'delete', item.recordRef); add('history', 'put', { item, profileLabel: '', missingSince: AT, reason: 'duplicate-observation', duplicateOf: target.recordRef }); } },
    () => { const [ref, entry] = r.pick(Object.entries(state.providerHistory)) ?? []; if (ref) { add('history', 'delete', ref); if (r.chance(0.7)) add('providerItems', 'put', entry.item); } },
    () => { const item = r.pick(items); add('providerItems', 'put', { ...item, recordRef: uuid() }); },
    () => { const account = state.providerProfiles[r.pick(accounts).profileId]; if (account) add('accounts', 'put', { ...account, nickname: r.pick(['Main', 'Second', 'Third']), state: { ...account.state, connected: r.chance(0.5) } }); },
    () => add('accounts', 'put', newProviderProfile(r.pick(['epic', 'steam']), r.pick(['Main', `Account ${step}`]))),
    () => { const id = r.pick(Object.keys(state.providerProfiles)); add('accounts', 'delete', id); },
    () => { const edition = r.pick(Object.values(state.canonicalItems)), item = state.providerItems[edition.providerItemIds[0]]; add('canonical', 'put', { ...edition, displayTitlePreferences: { [item.recordRef]: { title: 'Chosen title', updatedAt: AT } } }); },
    () => { const edition = r.pick(Object.values(state.canonicalItems)); add('canonical', 'delete', edition.id); },
    () => add('settings', 'put', { key: 'ownershipPolicy', value: { ...state.ownershipPolicy, allOwned: r.chance(0.5) } }),
    () => add('userData', 'put', { kind: 'readingStates', ref: r.pick(refs), value: { status: 'invalid' } }),
  ];
  for (let n = r.chance(0.6) ? 1 : 2 + Math.floor(r.next() * 3); n > 0; n--) r.pick(kinds)();
  const staged = r.chance(0.06) ? Array.from({ length: 12 }, (_, i) => randomTitle(r, accounts, `t${step}-${i}`)) : null;
  return { stores: [...stores, ...(staged ? ['syncStaging', 'providerItems'] : [])], work, staged, scan: `scan-${step}`, crash: r.chance(0.04) };
}
async function apply(adapter, { stores, work, staged, scan, crash }, step) {
  if (!stores.length) return 'nothing';
  // In a rare case the grouping code draws a random edition ID. Both backends get the same one.
  const original = crypto.randomUUID; let drawn = 0;
  crypto.randomUUID = () => `${String(step).padStart(8, '0')}-0000-4000-8000-${String(++drawn).padStart(12, '0')}`;
  try {
    if (staged) for (let i = 0; i < staged.length; i += 5) await change(adapter, 'syncStaging', tx => tx.stageBatch(scan, staged.slice(i, i + 5)));
    await change(adapter, [...new Set(stores)], async tx => { for (const [store, method, value] of work) await tx[method](store, value); if (staged) await tx.commitStagedScan(scan); if (crash) throw Error('stopped'); }); return 'saved';
  } catch (error) { return error.code ?? `unexpected ${error.stack}`; }
  finally { crypto.randomUUID = original; }
}
/** After every random change both backends must give the same answer and hold the same library. */
export async function compareBackends({ seed, steps, titles, open, inspect = async () => {} }) {
  const r = random(seed), { accounts, library } = randomLibrary(r, titles), old = monolithBackend(library), next = await open(library), outcomes = {}; let state = library, widest = 0;
  assert.deepEqual(await next.read(), library, 'the divided library equals its source');
  for (let step = 0; step < steps; step++) {
    const planned = randomChange(r, state, accounts, step), expected = await apply(old.adapter, structuredClone(planned), step), actual = await apply(next.adapter, structuredClone(planned), step), about = `seed ${seed}, step ${step}: ${planned.work.map(([store, method, value]) => `${method} ${store} ${value?.kind ?? ''}`).join(', ')}`;
    assert.equal(actual, expected, about); outcomes[expected] = (outcomes[expected] ?? 0) + 1;
    state = await old.read(); const now = await next.read(); assert.deepEqual(now, state, about);
    for (const edition of Object.values(state.canonicalItems)) widest = Math.max(widest, edition.providerItemIds.length);
    if (step % 10 === 0) {
      const item = r.pick(Object.values(state.providerItems)), filter = r.pick([{}, { provider: item.provider }, { accountId: item.profileId }, { mediaType: item.mediaType, ownership: item.ownership }]);
      for (const ask of [a => a.getItem(item.recordRef), a => a.getItemByProviderKey(item.provider, item.profileId, item.providerItemId), a => a.queryByIdentifier('book', 'isbn', ISBNS[0]), a => a.queryByIdentifier(null, 'steamAppId', '604'), a => a.listUserData('readingStates'), a => a.listHistory(undefined, null, 5), a => a.getCanonicalView(item.recordRef), a => a.listAccounts(item.provider)]) assert.deepEqual(await ask(next.adapter), await ask(old.adapter), `${about}; ${ask}`);
      for (const cursor of [null, item.recordRef]) assert.deepEqual(await next.adapter.queryItems(filter, cursor, 9), await old.adapter.queryItems(filter, cursor, 9), about);
      await inspect(next);
    }
  }
  await inspect(next);
  return { steps, titles: Object.keys(state.providerItems).length, outcomes, widestEdition: widest };
}
