// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Connects the new library storage to the background of a development build
 * (scripts/package-development.mjs). The packaged extension contains no part of it.
 */
import { createLibraryLifecycle } from './library-lifecycle.js';
import { PERSONAL_CHANGES } from './personal-changes.js';

export const DEVELOPMENT_STORAGE_MESSAGE = 'GL_DEVELOPMENT_STORAGE', DEVELOPMENT_PAGE = 'library-storage.html';
/** Sent to the pages after every saved change: the revision and which records changed, never their content. */
export const LIBRARY_CHANGED_MESSAGE = 'GL_LIBRARY_CHANGED', MAX_NAMED_CHANGES = 1000;
const OPERATIONS = ['state', 'migrate', 'beginRestore', 'appendRestore', 'checkRestore', 'restore', 'currentToken', 'clear', 'deletePrevious', 'restorePrevious', 'restoreLeftover', 'deleteLeftover', 'previewRepair', 'repair', 'prepareForOlderVersion', 'finishPreparation', 'cancelPreparation', 'start', 'finishLookupKeys'];
/** Versions before 1.4.0 cannot read the new storage. */
export const isOlder = version => { const [major = 0, minor = 0] = String(version ?? '').split('.').map(Number); return major < 1 || major === 1 && minor < 4; };

let current = null;
/**
 * Personal changes go to the library that is current when they are made: the new storage after the move,
 * the existing operations before it. All other operations stay with the existing storage.
 */
export function routePersonalChanges(writer) {
  const target = async () => { await current?.started; return (await current?.life.personalChanges()) ?? null; };
  const routed = async (operation, args, timing, options) => {
    const changes = await target(); if (changes) return changes.execute(operation, args);
    try { return await writer.execute(operation, args, timing, options); }
    // The library moved while this change waited in the queue. The existing storage refused it, so nothing was saved.
    catch (error) { const moved = await target().catch(() => null); if (!moved) throw error; return moved.execute(operation, args); }
  };
  return { ...writer, execute: (operation, args = [], timing = null, options = {}) => (PERSONAL_CHANGES.includes(operation) ? routed(operation, args, timing, options) : writer.execute(operation, args, timing, options)) };
}

export function registerDevelopmentStorage({ writer, area, ready, onPurchaseSyncInvalidated }) {
  const { runtime } = chrome, announce = ({ revision, changed }) => { if (changed.length) runtime.sendMessage({ type: LIBRARY_CHANGED_MESSAGE, revision, changed: changed.length > MAX_NAMED_CHANGES ? null : changed }).catch(() => { /* no page is open */ }); };
  const life = createLibraryLifecycle({ area, writer, onPurchaseSyncInvalidated, onChanged: announce, appVersion: () => runtime.getManifest().version, keepAlive: () => { void runtime.getPlatformInfo(); } });
  // The browser reports an update shortly after the start. Both lead to the same steps, one after the other.
  let steps = Promise.resolve(ready).then(() => life.start()); current = { life, started: steps.catch(() => {}) };
  const move = () => { steps = steps.catch(() => {}).then(() => life.migrate({ automatic: true })).catch(() => { /* kept in the state and shown there */ });
    // Nothing waits for the lookup keys except the changes that need them.
    void steps.then(() => life.finishLookupKeys()).catch(() => { /* continued by the next change that needs them, or the next start */ }); return steps; };
  runtime.onInstalled.addListener(({ reason, previousVersion }) => { if (reason === 'update' && isOlder(previousVersion)) { steps = steps.catch(() => {}).then(() => life.olderVersionRan()); void move(); } });
  void move();
  runtime.onMessage.addListener((request, sender, respond) => {
    if (request?.type !== DEVELOPMENT_STORAGE_MESSAGE) return undefined;
    if (sender.id !== runtime.id || !sender.url?.startsWith(runtime.getURL(DEVELOPMENT_PAGE)) || !OPERATIONS.includes(request.operation)) { respond({ ok: false, error: { code: 'refused', message: 'Not allowed.' } }); return undefined; }
    // The state must also be visible while an operation runs.
    Promise.resolve(request.operation === 'state' ? undefined : steps.catch(() => {})).then(() => life[request.operation](...(request.args ?? []))).then(value => respond({ ok: true, value: value ?? null }), error => respond({ ok: false, error: { code: error.code ?? 'failed', message: error.message } }));
    return true;
  });
  return life;
}
