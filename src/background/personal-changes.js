// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Everything a person decides about their library, written once for both backends of the logical
 * storage interface: reading, reminders, ownership, other titles, matching, editions and contents.
 *
 * The checks, their order and their messages are those of the existing operations in
 * storage-writer.js. The difference is what is read and written: only the records a change names,
 * and only the changed records are returned. Two changes compare contents across all books and say
 * so below (`acrossBooks`); they still write a single record.
 *
 * Not part of the packaged extension until the new storage is activated.
 */
import '../../shared/purchase-snapshot.js';
import { comicCoverage } from '../lib/comic-coverage.js';
import { addSeriesMerge, continuityProblem, mergeCoverageGroups } from '../lib/comic-series-merges.js';
import { comicCoverageNameKey } from '../lib/comic-series-names.js';
import { contentsSourceBaseline, validateContentReview } from '../lib/contents.js';
import { contentsConfirmation, contentsConfirmationToken, sameConfirmedContents } from '../lib/contents-confirmation.js';
import { applyCoverageReferenceDecision, applyCoverageResolutions } from '../lib/coverage-resolution.js';
import { equalStoredJson } from '../lib/data-equality.js';
import { identityConflicts } from '../lib/identity.js';
import { collectionContents } from '../lib/inferred-coverage.js';
import { rebuildCanonicalItems } from '../lib/models.js';
import { MUTATION_DELTA_FORMAT } from '../lib/mutation-delta.js';
import { validateOwnershipPolicy } from '../lib/ownership.js';
import { validateOwnershipReview } from '../lib/ownership-review.js';
import { READING_MEDIA, validateReadingOrder, validateReadingState } from '../lib/reading.js';
import { validateEditionSeparations } from '../lib/relationships.js';
import { fanaticalKeyOrigins, libraryReminders } from '../lib/reminders.js';
import { validateTitleAliases } from '../lib/title-aliases.js';
import { UI_PREFERENCES_KEY, defaultUiPreferences, validateUiPreferences } from '../lib/ui-preferences.js';
import { date } from '../lib/validation.js';

/** Changes that can move a title to another edition and may therefore wait for the lookup keys. */
export const GROUPING_CHANGES = Object.freeze(['saveManualMatchDecision', 'removeManualMatchDecision', 'separateEdition', 'undoEditionSeparation']);
/** Changes whose result depends on the contents of every book. */
export const BROAD_CHANGES = Object.freeze(['saveCoverageResolutions', 'saveComicCoverageMerge']);
export const PERSONAL_CHANGES = Object.freeze([
  'saveReadingState', 'removeReadingState', 'saveReadingOrder', 'removeReadingOrder', 'saveReminderReview',
  'saveOwnershipPolicy', 'saveOwnershipReview', 'removeOwnershipReview', 'saveOwnershipCorrections', 'saveTitleAliases', 'savePreferredDisplayTitle',
  ...GROUPING_CHANGES, 'saveContentReview', 'confirmContentsSuggestions', 'removeContentReview', 'saveCoverageReferenceDecision', ...BROAD_CHANGES, 'removeComicCoverageMerge',
]);

const ref = value => (typeof value === 'string' && value ? value : null);
const inOrder = rows => Object.fromEntries(rows.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
const answer = delta => ({ format: MUTATION_DELTA_FORMAT, delta });

/**
 * Related records through the indexes of the new storage. The existing storage holds one library in
 * memory, so there the same questions are answered from it.
 */
function relatedRecords(storage, tx) {
  if (typeof tx.editionChanges === 'function') return tx;
  // The editions as saved, remembered before the change touches them.
  let editionsBefore = null; const remember = async () => { if (tx.stores.includes('canonical')) editionsBefore ??= await tx.getAll('canonical'); return editionsBefore; };
  return {
    async itemsById(ids) { await remember(); const items = new Map((await tx.getAll('providerItems')).map(item => [item.id, item])); return ids.map(id => items.get(id) ?? null); },
    async editionsOf(ids) { const editions = await remember(); return ids.map(id => editions.find(edition => edition.providerItemIds.includes(id)) ?? null); },
    async feedEntries(localRef) { return (await storage.listCompanionFeeds()).filter(feed => feed.entries.some(entry => entry.localRef === localRef)).map(({ id, ...feed }) => [id, { ...feed, entries: feed.entries.filter(entry => entry.localRef === localRef) }]); },
    async editionChanges(changed) {
      const saved = await remember(), decisions = {}; for (const kind of ['manualMatchDecisions', 'editionSeparations']) decisions[kind] = Object.fromEntries((await storage.listUserData(kind)).map(entry => [entry.ref, entry.value]));
      for (const [kind, key] of changed) { const value = await tx.get('userData', { kind, ref: key }); if (value) decisions[kind][key] = value; else delete decisions[kind][key]; }
      const before = Object.fromEntries((await tx.getAll('canonical')).map(edition => [edition.id, edition])), items = Object.fromEntries((await tx.getAll('providerItems')).map(item => [item.id, item]));
      const after = rebuildCanonicalItems(items, inOrder(Object.entries(decisions.manualMatchDecisions)), before, inOrder(Object.entries(decisions.editionSeparations)));
      // The result becomes part of the change. Otherwise saving would group again and could choose another new ID than the one reported.
      for (const [id, edition] of Object.entries(after)) if (!before[id] || !equalStoredJson(before[id], edition)) await tx.put('canonical', edition);
      for (const id of Object.keys(before)) if (!after[id]) await tx.delete('canonical', id);
      return { before: new Map(saved.map(edition => [edition.id, edition])), after: new Map(Object.entries(after)) };
    },
  };
}
/** The short answer for editions: every edition that is new or different, and `null` for each that is gone. */
function editionDelta({ before, after }) {
  const changed = {}; for (const [id, edition] of after) if (!before.has(id) || !equalStoredJson(before.get(id), edition)) changed[id] = edition;
  for (const id of before.keys()) if (!after.has(id)) changed[id] = null; return changed;
}

/** `area` holds the display settings, which stay outside the library on both backends. */
export function createPersonalChanges({ storage, area }) {
  /**
   * One change. When another page or background saved something in between, nothing was written, and
   * the change is prepared again from the current library with all its checks.
   */
  async function change(stores, work, spec = {}) {
    for (let tries = 0; ; tries++) try { const { result, revision } = await storage.runTransaction({ stores, reason: 'personal-change', ...spec }, tx => work(tx, relatedRecords(storage, tx))); return result?.delta ? { ...result, revision } : result; }
    catch (error) { if (error?.code !== 'storage-conflict' || !error.retryable || spec.expectedRevision || tries >= 4) throw error; await new Promise(done => setTimeout(done, 20 * tries)); }
  }
  const item = (tx, key) => (ref(key) ? tx.get('providerItems', key) : null), saved = (tx, kind, key) => (ref(key) ? tx.get('userData', { kind, ref: key }) : null);
  const save = (tx, kind, key, value) => tx.put('userData', { kind, ref: key, value }), forget = (tx, kind, key) => tx.delete('userData', { kind, ref: key });
  const now = () => new Date().toISOString();

  // --- Reading -------------------------------------------------------------------------------

  async function readingRecord(tx, key, expected) {
    const [record, state] = await Promise.all([item(tx, key), saved(tx, 'readingStates', key)]);
    if (!record || !READING_MEDIA.includes(record.mediaType)) throw new Error('This reading record is not in the current library.');
    if ((state?.revisionRef ?? null) !== expected) throw new Error('Reading state changed. Refresh before saving.'); return state;
  }
  const saveReadingState = (key, value, expected = null) => change(['providerItems', 'userData'], async tx => {
    await readingRecord(tx, key, expected);
    const state = validateReadingState({ ...value, revisionRef: crypto.randomUUID(), accessCheckedAt: value.access === 'unknown' ? null : now(), updatedAt: now() });
    await save(tx, 'readingStates', key, state); return answer({ readingStates: { [key]: state } });
  });
  const removeReadingState = (key, expected) => change(['providerItems', 'userData'], async tx => { if (await readingRecord(tx, key, expected)) await forget(tx, 'readingStates', key); return answer({ readingStates: { [key]: null } }); });
  const saveReadingOrder = (key, title, recordRefs, expected = null) => change(['providerItems', 'userData'], async tx => {
    const previous = key ? await saved(tx, 'readingOrders', key) : null;
    if (key && !previous || (previous?.revisionRef ?? null) !== expected) throw new Error('Reading order changed. Refresh before saving.');
    const order = validateReadingOrder({ title, recordRefs, revisionRef: crypto.randomUUID(), updatedAt: now() }), added = order.recordRefs.filter(entry => !previous?.recordRefs.includes(entry));
    if ((await tx.getMany('providerItems', added)).some(record => !record || !READING_MEDIA.includes(record.mediaType))) throw new Error('New order entries must be current books or audiobooks.');
    const orderRef = key ?? crypto.randomUUID(); await save(tx, 'readingOrders', orderRef, order); return { ...answer({ readingOrders: { [orderRef]: order } }), orderRef };
  });
  const removeReadingOrder = (key, expected) => change(['userData'], async tx => {
    const order = await saved(tx, 'readingOrders', key); if (!order || order.revisionRef !== expected) throw new Error('Reading order changed. Refresh before deleting.');
    await forget(tx, 'readingOrders', key); return answer({ readingOrders: { [key]: null } });
  });

  // --- Reminders -----------------------------------------------------------------------------

  function snoozeEnd(action, until) {
    const deadline = date(until); if (action === 'snoozed' && (!deadline || Date.parse(deadline) <= Date.now() || Date.parse(deadline) > Date.now() + 366 * 86400000)) throw new Error('Snooze must end within the next year.');
    return action === 'snoozed' ? deadline : null;
  }
  async function saveReminderReview(key, action, basis, until = null) {
    const { delta, changedTitle, revision } = await change(['providerItems', 'userData', 'accounts', 'settings'], async (tx, related) => {
      const subject = ref(key)?.split(':')[0], native = await item(tx, subject), activation = `${subject}:activation`;
      const [review, own, legacy, ownershipPolicy, feeds] = await Promise.all([saved(tx, 'ownershipReviews', subject), saved(tx, 'reminderReviews', key), saved(tx, 'reminderReviews', subject && activation), tx.get('settings', 'ownershipPolicy'), native || !subject ? [] : related.feedEntries(subject)]);
      const accounts = (await tx.getMany('accounts', feeds.map(([, feed]) => feed.profileId).filter(Boolean))).filter(Boolean);
      // The reminders of this one title, or of this one entry of a companion.
      const database = {
        providerItems: native ? { [native.id]: native } : {}, ownershipReviews: review ? { [subject]: review } : {}, ownershipPolicy: ownershipPolicy ?? undefined, reminderReviews: { ...(legacy ? { [activation]: legacy } : {}), ...(own ? { [key]: own } : {}) },
        companionFeeds: inOrder(feeds), providerProfiles: Object.fromEntries(accounts.map(account => [account.profileId, account])), providers: {},
      };
      const entry = libraryReminders(database, Date.now(), true).find(reminder => reminder.reminderRef === key);
      if (!entry || entry.basis !== basis) throw new Error('This reminder changed. Refresh before reviewing.');
      const origins = native?.provider === 'fanatical' && entry.kind === 'activation' ? fanaticalKeyOrigins(native, database) : [];
      if (origins.some(origin => origin.keyCheckedAt)) {
        if (!['restore', 'dismissed', 'snoozed'].includes(action)) throw Error('Invalid reminder action.');
        const deadline = snoozeEnd(action, until), updatedAt = new Date(Math.max(Date.now(), ...origins.map(origin => Date.parse(origin.keyReview?.updatedAt ?? '') + 1 || 0))).toISOString();
        const purchaseOrigins = origins.map(origin => (!origin.keyCheckedAt ? origin : { ...origin, keyReview: globalThis.GalacticPurchaseSnapshot.keyReview({ action: action === 'restore' ? 'active' : action, basis: origin.keyStatus, until: deadline, updatedAt }) }));
        await tx.put('providerItems', { ...native, metadata: { ...native.metadata, purchaseOrigins } }); if (own) await forget(tx, 'reminderReviews', key);
        return { delta: { reminderReviews: { [key]: null } }, changedTitle: native.recordRef };
      }
      if (action === 'restore') { if (own) await forget(tx, 'reminderReviews', key); return { delta: { reminderReviews: { [key]: null } } }; }
      if (!['dismissed', 'snoozed'].includes(action)) throw new Error('Invalid reminder action.');
      const value = { action, basis, until: snoozeEnd(action, until), updatedAt: now() }; await save(tx, 'reminderReviews', key, value); return { delta: { reminderReviews: { [key]: value } } };
    });
    const title = changedTitle ? await storage.getItem(changedTitle) : null; return { ...answer({ ...delta, ...(title ? { providerItems: { [title.id]: title } } : {}) }), revision };
  }

  // --- Ownership -----------------------------------------------------------------------------

  async function saveOwnershipPolicy(patch) {
    validateOwnershipPolicy(patch); if (patch === undefined) throw Error('Choose an ownership preference to save.');
    return change(['settings'], async tx => {
      const current = await tx.get('settings', 'ownershipPolicy'), value = validateOwnershipPolicy({ ...current, ...patch, providers: { ...current?.providers, ...patch.providers } });
      await tx.put('settings', { key: 'ownershipPolicy', value }); return answer({ ownershipPolicy: value });
    });
  }
  function checkOwnershipRecord(record, review, expected) {
    if (!record) throw new Error('This record is no longer in the active library.');
    if ((review?.reviewRef ?? null) !== expected) throw new Error('Ownership evidence changed. Reload this record before reviewing it.'); return record;
  }
  const saveOwnershipReview = (key, value, expected = null) => change(['providerItems', 'userData'], async tx => {
    checkOwnershipRecord(await item(tx, key), await saved(tx, 'ownershipReviews', key), expected);
    const review = validateOwnershipReview({ ...value, source: 'manual-confirmation', reviewRef: crypto.randomUUID(), confirmedAt: now() });
    await save(tx, 'ownershipReviews', key, review); return answer({ ownershipReviews: { [key]: review } });
  });
  const removeOwnershipReview = (key, expected) => change(['providerItems', 'userData'], async tx => {
    const review = await saved(tx, 'ownershipReviews', key); checkOwnershipRecord(await item(tx, key), review, expected);
    if (review) await forget(tx, 'ownershipReviews', key); return answer({ ownershipReviews: { [key]: null } });
  });
  async function saveOwnershipCorrections(targets, value) {
    if (!Array.isArray(targets) || !targets.length || targets.length > 500 || new Set(targets.map(target => target?.recordRef)).size !== targets.length) throw Error('Choose 1–500 distinct account records.');
    if (!value || !Object.hasOwn(value, 'ownership')) throw Error('Choose an access status.');
    const review = value.ownership === null ? null : validateOwnershipReview({ ownership: value.ownership, note: value.note ?? '', source: 'user-correction', evidenceDate: null, sourceUrl: '', expiresAt: null, confirmedAt: now(), reviewRef: crypto.randomUUID() });
    return change(['providerItems', 'userData'], async tx => {
      const refs = targets.map(target => ref(target?.recordRef)).filter(Boolean), [records, reviews] = await Promise.all([tx.getMany('providerItems', refs), tx.getMany('userData', refs.map(key => ({ kind: 'ownershipReviews', ref: key })))]), recordOf = new Map(refs.map((key, index) => [key, records[index]])), reviewOf = new Map(refs.map((key, index) => [key, reviews[index]]));
      // The whole selection is checked before anything is changed.
      for (const target of targets) {
        if (!target || !Object.hasOwn(target, 'expectedReviewRef')) throw Error('Reload the selected records before changing access.');
        const record = checkOwnershipRecord(recordOf.get(target.recordRef), reviewOf.get(target.recordRef), target.expectedReviewRef);
        if (record.provider !== target.provider || record.profileId !== target.profileId) throw Error('A selected account changed. Reload before changing access.');
      }
      const delta = {};
      for (const { recordRef } of targets) {
        delta[recordRef] = review ? { ...review, reviewRef: crypto.randomUUID() } : null;
        if (review) await save(tx, 'ownershipReviews', recordRef, delta[recordRef]); else if (reviewOf.get(recordRef)) await forget(tx, 'ownershipReviews', recordRef);
      }
      return answer({ ownershipReviews: delta });
    });
  }

  // --- Titles and editions -------------------------------------------------------------------

  const saveTitleAliases = (key, titles, note = '') => change(['providerItems', 'userData'], async tx => {
    const [record, before] = await Promise.all([item(tx, key), saved(tx, 'titleAliases', key)]); if (!record) throw new Error('This record is no longer in the active library.');
    if (!Array.isArray(titles)) throw new Error('Alternate titles must be a list.');
    const value = titles.length ? validateTitleAliases({ [key]: { titles, note, updatedAt: now() } })[key] : null;
    if (value) await save(tx, 'titleAliases', key, value); else if (before) await forget(tx, 'titleAliases', key); return answer({ titleAliases: { [key]: value } });
  });
  /** `records` are the titles of the edition. Returns the edition with the chosen title. */
  function withPreferredTitle(edition, records, choice) {
    const record = records.find(entry => entry && entry.recordRef === choice?.recordRef);
    if (!record || typeof choice.title !== 'string' || record.title !== choice.title) throw Error('This source title changed or no longer belongs to this edition. Reload and choose again.');
    const last = Object.values(edition.displayTitlePreferences ?? {}).reduce((latest, value) => Math.max(latest, Date.parse(value.updatedAt) || 0), 0);
    return { ...edition, displayTitlePreferences: { ...(edition.displayTitlePreferences ?? {}), [record.recordRef]: { title: record.title, updatedAt: new Date(Math.max(Date.now(), last + 1)).toISOString() } } };
  }
  const savePreferredDisplayTitle = (id, choice) => change(['providerItems', 'canonical', 'userData'], async (tx, related) => {
    const edition = ref(id) ? await tx.get('canonical', id) : null, next = withPreferredTitle(edition ?? {}, edition ? await related.itemsById(edition.providerItemIds) : [], choice);
    await tx.put('canonical', next); return answer({ canonicalItems: editionDelta(await related.editionChanges([])) });
  });

  const GROUPING = ['providerItems', 'canonical', 'userData'];
  async function saveManualMatchDecision(candidate, decision, preferredTitle = null) {
    if (!candidate || !Array.isArray(candidate.itemIds) || candidate.itemIds.length !== 2 || !['same', 'same-work', 'same-edition', 'different'].includes(decision)) throw new Error('Invalid duplicate-review decision.');
    return change(GROUPING, async (tx, related) => {
      const itemIds = [...candidate.itemIds].sort(), records = await related.itemsById(itemIds), key = itemIds.join('\u0000'), changed = [['manualMatchDecisions', key]];
      if (!records.every(Boolean)) throw new Error('One of the reviewed library items no longer exists.');
      if (itemIds[0] === itemIds[1] || records[0].mediaType !== records[1].mediaType) throw new Error('Review two different records of the same media type.');
      let together = itemIds;
      if (decision === 'same-edition') {
        const [left, right] = await related.editionsOf(itemIds); if (left && left.id === right?.id) throw Error('These records already belong to the same edition. Change its preferred title instead.');
        if (identityConflicts(...records).length) throw new Error('These records have conflicting edition evidence. Use Same work instead.');
        // Decisions are applied in the order of their keys. A new one must not displace an earlier one by coming
        // first: it is accepted only when everything that already belongs to either edition stays together.
        if (!await saved(tx, 'manualMatchDecisions', key)) together = [...new Set([...itemIds, ...(left?.providerItemIds ?? []), ...(right?.providerItemIds ?? [])])];
      }
      const value = { decision, itemIds, updatedAt: now() }; await save(tx, 'manualMatchDecisions', key, value);
      let editions = await related.editionChanges(changed);
      if (decision === 'same-edition') {
        const joined = [...editions.after.values()].find(edition => itemIds.every(id => edition.providerItemIds.includes(id)));
        if (!joined || !together.every(id => joined.providerItemIds.includes(id))) throw new Error('An indirect identity conflict or Different works decision prevents this edition merge. Review those relationships first.');
        if (preferredTitle) {
          const next = withPreferredTitle(joined, await related.itemsById(joined.providerItemIds), preferredTitle);
          for (const [id, edition] of Object.entries(editionDelta(editions))) if (edition) await tx.put('canonical', edition); else await tx.delete('canonical', id);
          await tx.put('canonical', next); editions = await related.editionChanges(changed);
        }
      }
      return answer({ manualMatchDecisions: { [key]: value }, canonicalItems: editionDelta(editions) });
    });
  }
  /** Takes back a saved decision; the titles are grouped again from what remains. */
  async function withdraw(tx, related, kind, key) { await forget(tx, kind, key); return answer({ [kind]: { [key]: null }, canonicalItems: editionDelta(await related.editionChanges([[kind, key]])) }); }
  const removeManualMatchDecision = key => change(GROUPING, async (tx, related) => (await saved(tx, 'manualMatchDecisions', key) ? withdraw(tx, related, 'manualMatchDecisions', key) : answer({ manualMatchDecisions: { [key]: null } })));
  const separateEdition = itemId => change(GROUPING, async (tx, related) => {
    const [group] = await related.editionsOf([itemId]); if (!group || group.providerItemIds.length < 2) throw new Error('This record is already a separate edition.');
    const key = crypto.randomUUID(), value = validateEditionSeparations({ [key]: { itemId, otherItemIds: group.providerItemIds.filter(id => id !== itemId), updatedAt: now() } })[key];
    await save(tx, 'editionSeparations', key, value); return answer({ editionSeparations: { [key]: value }, canonicalItems: editionDelta(await related.editionChanges([['editionSeparations', key]])) });
  });
  const undoEditionSeparation = key => change(GROUPING, async (tx, related) => { if (!await saved(tx, 'editionSeparations', key)) throw new Error('This edition separation no longer exists.'); return withdraw(tx, related, 'editionSeparations', key); });

  // --- Contents and coverage -----------------------------------------------------------------

  function contentReview(record, before, value) {
    if (!record || !['book', 'game'].includes(record.mediaType)) throw new Error('Contents can be reviewed only for a current book or game record.');
    return validateContentReview({ ...value, referenceDecisions: before?.referenceDecisions, sourceBaseline: contentsSourceBaseline(record), verifiedAt: now() });
  }
  const checkReviewId = id => { if (typeof id !== 'string' || id.length > 600) throw new Error('Contents review ID exceeds its bounds.'); };
  const saveContentReview = (id, value) => change(['providerItems', 'userData'], async (tx, related) => {
    checkReviewId(id); const [record] = await related.itemsById([id]), review = contentReview(record, await saved(tx, 'contentReviews', id), value);
    await save(tx, 'contentReviews', id, review); return answer({ contentReviews: { [id]: review } });
  });
  async function confirmContentsSuggestions(requests) {
    if (!Array.isArray(requests) || !requests.length || requests.length > 50 || new Set(requests.map(request => request?.recordRef)).size !== requests.length) throw Error('Select 1-50 distinct book records.');
    return change(['providerItems', 'userData'], async (tx, related) => {
      const records = await related.itemsById(requests.map(request => request?.itemId)), results = [], delta = {};
      for (const [index, request] of requests.entries()) {
        const record = records[index], before = record ? delta[record.id] ?? await saved(tx, 'contentReviews', record.id) : null; let review = null;
        try {
          if (request?.confirmed !== true || typeof request.token !== 'string' || !/^[a-f0-9]{64}$/u.test(request.token)) throw Error('Preview and confirm this issue list first.');
          if (!record || record.recordRef !== request.recordRef) throw Error('This book or account changed. Review the current list before retrying.');
          const candidate = contentsConfirmation(record, { contentReviews: {} }); if (!candidate.eligible) throw Error(candidate.reason);
          if (await contentsConfirmationToken(record, candidate.value) !== request.token) throw Error('This book, source or proposed list changed. Review the current list before retrying.');
          if (!before) review = contentReview(record, null, candidate.value);
          else if (!sameConfirmedContents(before, record, candidate.value)) throw Error('A contents review or correction was saved meanwhile. Open Review details.');
          results.push({ itemId: record.id, recordRef: record.recordRef, status: before ? 'already-confirmed' : 'confirmed' });
        } catch (error) { results.push({ itemId: request?.itemId, recordRef: request?.recordRef, status: 'failed', message: error.message }); }
        // Outside the handling above: a storage problem must never appear as the problem of one book.
        if (review) { delta[record.id] = review; await save(tx, 'contentReviews', record.id, review); }
      }
      return { ...answer({ contentReviews: delta }), results };
    });
  }
  const removeContentReview = id => change(['userData'], async tx => {
    const before = await saved(tx, 'contentReviews', id), decisions = before?.referenceDecisions; let kept = null;
    if (decisions?.length) { checkReviewId(id); kept = validateContentReview({ referenceOnly: true, entries: [], referenceDecisions: decisions, statement: '', source: 'coverage-reference-decisions' }); await save(tx, 'contentReviews', id, kept); } else if (before) await forget(tx, 'contentReviews', id);
    return answer({ contentReviews: { [id]: kept } });
  });

  /** All books with what was decided about them, read in small steps. The largest read of a personal change. */
  async function readBooks(ownershipPolicy) {
    const books = []; for (let cursor = null; ;) { const page = await storage.queryItems({ mediaType: 'book' }, cursor, 500); books.push(...page.items); if (!(cursor = page.nextCursor)) break; }
    const decisions = async kind => inOrder((await storage.listUserData(kind)).map(({ ref: key, value }) => [key, value])), [contentReviews, ownershipReviews] = await Promise.all([decisions('contentReviews'), decisions('ownershipReviews')]);
    return { providerItems: inOrder(books.map(book => [book.id, book])), contentReviews, ownershipReviews, ownershipPolicy: ownershipPolicy ?? undefined };
  }
  /**
   * A change that compares contents across all books. Reading happens beside other changes; saving
   * requires that nothing was saved since. In a busy library the last attempt reads inside the change.
   */
  async function acrossBooks(work) {
    for (let tries = 0; tries < 2; tries++) {
      const { result: policy, revision } = await storage.runTransaction({ stores: ['settings'], reason: 'personal-change' }, tx => tx.get('settings', 'ownershipPolicy')), books = await readBooks(policy);
      const moved = await storage.getRevision(); if (moved.epoch !== revision.epoch || moved.digest !== revision.digest) continue;
      try { return await change(['userData', 'settings'], tx => work(tx, books), { expectedRevision: revision }); } catch (error) { if (error?.code !== 'storage-conflict' || !error.retryable) throw error; }
    }
    return change(['userData', 'settings'], async tx => work(tx, await readBooks(await tx.get('settings', 'ownershipPolicy'))));
  }
  /** Saves the contents reviews in which two versions of the library differ. */
  async function saveReviews(tx, before, after) {
    const delta = {}; for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[id] !== after[id]) { delta[id] = after[id] ?? null; if (after[id]) await save(tx, 'contentReviews', id, after[id]); else await forget(tx, 'contentReviews', id); }
    return answer({ contentReviews: delta });
  }
  const saveCoverageResolutions = request => acrossBooks(async (tx, books) => { const { comicCoverageMerges } = await getUiPreferences(); return saveReviews(tx, books.contentReviews, applyCoverageResolutions(books, request, { merges: comicCoverageMerges ?? {} }).database.contentReviews); });
  async function saveCoverageReferenceDecision(request) {
    const decide = async (tx, database) => saveReviews(tx, database.contentReviews, applyCoverageReferenceDecision(database, request).contentReviews);
    const result = await change(['providerItems', 'userData', 'settings'], async tx => {
      const record = await item(tx, request?.recordRef), [review, ownership, ownershipPolicy] = await Promise.all([saved(tx, 'contentReviews', record?.id), saved(tx, 'ownershipReviews', record?.recordRef), tx.get('settings', 'ownershipPolicy')]);
      const database = { providerItems: record ? { [record.id]: record } : {}, contentReviews: review ? { [record.id]: review } : {}, ownershipReviews: ownership ? { [record.recordRef]: ownership } : {}, ownershipPolicy: ownershipPolicy ?? undefined };
      // An annual without a known run takes its run from other books.
      if (record?.mediaType === 'book' && collectionContents(record, database, { ignoreScoped: true }).annualRunHints?.some(hint => !hint.resolvedRun)) return null;
      return decide(tx, database);
    });
    return result ?? acrossBooks(decide);
  }

  // The merges of series are display settings: they are read and saved in the queue of the library.
  async function getUiPreferences() { const stored = await area.get({ [UI_PREFERENCES_KEY]: defaultUiPreferences() }); try { return validateUiPreferences(stored[UI_PREFERENCES_KEY]); } catch { return defaultUiPreferences(); } }
  async function saveMerges(current, comicCoverageMerges, members = null) {
    const next = validateUiPreferences({ ...current, comicCoverageMerges });
    // The name chosen for the new group wins. Names of its members and of earlier groups stay.
    const combined = members && Object.entries(next.comicCoverageMerges).find(([, merge]) => members.every(member => merge.members.includes(member)));
    if (combined) delete next.comicCoverageNames[comicCoverageNameKey({ id: combined[0], members: combined[1].members })];
    await area.set({ [UI_PREFERENCES_KEY]: next }); return next;
  }
  async function saveComicCoverageMerge(source, target, title, continuity = false) {
    const merge = async (books = null) => {
      const current = await getUiPreferences(), merges = current.comicCoverageMerges;
      if (continuity || merges[source]?.continuity || merges[target]?.continuity) {
        if (!books) return null;
        const groups = mergeCoverageGroups(comicCoverage(books, { runInferenceExclusions: Object.values(merges).flatMap(entry => entry.members) }).groups, merges, () => 1), left = groups.find(group => group.id === source), right = groups.find(group => group.id === target);
        if (left && right) { const problem = continuityProblem(left, right); if (problem) throw Error(problem); }
      }
      return saveMerges(current, addSeriesMerge(merges, source, target, title, continuity), [source, target]);
    };
    return await change(['settings'], () => merge()) ?? acrossBooks((tx, books) => merge(books));
  }
  const removeComicCoverageMerge = id => change(['settings'], async () => {
    const current = await getUiPreferences(); if (!Object.hasOwn(current.comicCoverageMerges, id)) throw Error('This merge no longer exists.');
    const merges = { ...current.comicCoverageMerges }; delete merges[id]; return saveMerges(current, merges);
  });

  const operations = {
    saveReadingState, removeReadingState, saveReadingOrder, removeReadingOrder, saveReminderReview, saveOwnershipPolicy, saveOwnershipReview, removeOwnershipReview, saveOwnershipCorrections, saveTitleAliases, savePreferredDisplayTitle,
    saveManualMatchDecision, removeManualMatchDecision, separateEdition, undoEditionSeparation, saveContentReview, confirmContentsSuggestions, removeContentReview, saveCoverageReferenceDecision, saveCoverageResolutions, saveComicCoverageMerge, removeComicCoverageMerge,
  };
  return Object.freeze({
    execute(operation, args = []) { return PERSONAL_CHANGES.includes(operation) && Array.isArray(args) ? Promise.resolve().then(() => operations[operation](...args)) : Promise.reject(Error('This is not a personal change.')); },
  });
}
