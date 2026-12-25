// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/** Single records checked with the unchanged format 14 validator, for the adapter and for repairs. */
import { createEmptyDatabase, normalizeProviderItem, validateDatabase } from './models.js';
import { profileItemKey, validateProviderProfiles } from './provider-profiles.js';
import { readable } from './library-records.js';

export const normalizedTitle = (item, account) => normalizeProviderItem({ ...item, observedAt: item?.observedAt ?? null }, typeof item?.updatedAt === 'string' ? item.updatedAt : new Date().toISOString(), { profileKeySpace: account.keySpace });

/** Would the complete validator accept this record on its own? */
export function soundRecord(store, row, accounts) {
  if (!readable(store, row)) return false;
  try {
    if (store === 'items') { const account = accounts.get(row.profileId); return Boolean(account) && account.provider === row.provider && normalizedTitle(row, account).id === row.id; }
    const probe = createEmptyDatabase();
    if (store === 'accounts') { validateProviderProfiles({ [row.profileId]: row }); return true; }
    if (store === 'editions') probe.canonicalItems = { [row.id]: row };
    else if (store === 'userData') probe[row.kind] = { [row.ref]: row.value };
    else if (store === 'history') {
      if (row.kind === 'providerHistory') { const account = accounts.get(row.value.item.profileId); return Boolean(account) && account.provider === row.value.item.provider && normalizedTitle(row.value.item, account).recordRef === row.ref; }
      probe[row.kind] = { [row.ref]: row.value };
    }
    validateDatabase(probe); return true;
  } catch { return false; }
}
/** Takes the place of a damaged account, so that its titles keep their identity. */
export const standInAccount = (id, items) => { const item = items.find(row => row.profileId === id); return { profileId: id, provider: item.provider, nickname: '', keySpace: item.id === profileItemKey(item.provider, item.providerItemId, id) ? id : '', state: {}, lastSelectedAt: null, provenance: 'unassigned' }; };
