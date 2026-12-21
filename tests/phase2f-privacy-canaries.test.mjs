// SPDX-License-Identifier: GPL-3.0-or-later
// Phase 2F privacy canaries: account values never leave the worker through
// backups, committed views, companion responses, storage-change notifications,
// scan replies or diagnostics.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withWorker } from './storage.js';
import { createBackup } from '../src/lib/storage.js';
import { completeProviderSnapshot, completedScope } from '../src/lib/provider-snapshot.js';
import { INSTALL_SECRET_META_KEY } from '../src/lib/account-binding.js';

const FINGERPRINT = 'cafe'.repeat(16), OTHER = 'beef'.repeat(16);
const companion = 'abcdefghijklmnopabcdefghijklmnop';
const xbox = n => ({ provider: 'xbox', providerItemId: '9N00000000' + String(n).padStart(2, '0'), title: 'Canary title ' + n, mediaType: 'game', ownership: 'owned',
  metadata: { productId: '9N00000000' + String(n).padStart(2, '0'), source: 'xbox-web-library', accessBasis: 'personal-owned-web-catalog', accessTypes: [1] } });
const snap = items => completeProviderSnapshot('xbox', items, [completedScope('owned-web-library', items.length, items.length, 'reported-count')]);

test('Phase 2F: console account values and install secrets never appear on any outward surface', () => withWorker(async ({ dispatch, dispatchExternal, pageA, memory }) => {
  const notices = [];const send = chrome.runtime.sendMessage;chrome.runtime.sendMessage = async message => { notices.push(message); return { ok: true }; };
  const sender = { id: chrome.runtime.id, url: 'https://play.xbox.com/library', tab: { id: 9 } };
  const replies = [];
  const start = await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'xbox', beginScan: true, confirmed: true, profileLabel: 'Canary', mode: 'full', sourceAccountFingerprint: FINGERPRINT }, sender);
  replies.push(start); assert.equal(start.ok, true, start.error);
  const items = [xbox(1), xbox(2)];
  const commit = await dispatch({ type: 'COMMIT_PROVIDER_SCAN', provider: 'xbox', items, snapshot: snap(items), scanToken: start.scanToken, sourceAccountFingerprint: FINGERPRINT, mode: 'full' }, sender);
  replies.push(commit); assert.equal(commit.ok, true, commit.error);
  // Affirmative mismatch reply.
  replies.push(await dispatch({ type: 'GET_PROVIDER_SYNC_STATE', provider: 'xbox', beginScan: true, confirmed: true, profileLabel: 'Canary', mode: 'full', sourceAccountFingerprint: OTHER }, sender));
  assert.equal(replies.at(-1).resolution.code, 'account-mismatch');
  const secret = memory.values[INSTALL_SECRET_META_KEY];
  assert.match(secret.secretHex, /^[a-f0-9]{64}$/u);
  const database = await pageA.getDatabase();
  const hmac = Object.values(memory.values.galacticLibraryDatabase.providerProfiles).find(p => p.provider === 'xbox').accountBinding.hmac;
  // Raw page fingerprints are never persisted anywhere, including leases and observation records.
  const stored = JSON.stringify(memory.values);
  for (const raw of [FINGERPRINT, OTHER]) assert(!stored.includes(raw), 'raw console fingerprint persisted');
  await pageA.saveAllowedExternalClientIds([companion]);
  const surfaces = {
    backup: createBackup(database),
    committedView: await pageA.getCommittedLibraryView(),
    replies,
    status: await dispatchExternal({ type: 'GET_STATUS', apiVersion: 1 }, { id: companion }),
    matchV1: await dispatchExternal({ type: 'MATCH_ITEMS', apiVersion: 1, items: [{ title: 'Canary title 1', mediaType: 'game' }] }, { id: companion }),
    matchV2: await dispatchExternal({ type: 'MATCH_ITEMS', apiVersion: 2, items: [{ title: 'Canary title 1', mediaType: 'game' }] }, { id: companion }),
    notices,
  };
  for (const [name, value] of Object.entries(surfaces)) {
    const text = JSON.stringify(value);
    for (const canary of [FINGERPRINT, OTHER, secret.secretHex, secret.secretId, hmac]) assert(!text.includes(canary), `${name} exposes an account value or secret`);
  }
  assert(surfaces.matchV1.results[0].owned && surfaces.matchV2.results[0].badgeOwned !== false, 'canary title still matches');
  chrome.runtime.sendMessage = send;
}, { storageEvents: true, concurrentQueries: true }));
