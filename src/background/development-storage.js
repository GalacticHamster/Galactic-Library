// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Galactic Hamster
/**
 * Connects the new library storage to the background of a development build
 * (scripts/package-development.mjs). The packaged extension contains no part of it.
 */
import { createLibraryLifecycle } from './library-lifecycle.js';

export const DEVELOPMENT_STORAGE_MESSAGE = 'GL_DEVELOPMENT_STORAGE', DEVELOPMENT_PAGE = 'library-storage.html';
const OPERATIONS = ['state', 'migrate', 'beginRestore', 'appendRestore', 'checkRestore', 'restore', 'currentToken', 'clear', 'deletePrevious', 'restorePrevious', 'restoreLeftover', 'deleteLeftover', 'previewRepair', 'repair', 'prepareForOlderVersion', 'finishPreparation', 'cancelPreparation', 'start', 'finishLookupKeys'];
/** Versions before 1.4.0 cannot read the new storage. */
export const isOlder = version => { const [major = 0, minor = 0] = String(version ?? '').split('.').map(Number); return major < 1 || major === 1 && minor < 4; };

export function registerDevelopmentStorage({ writer, area, ready, onPurchaseSyncInvalidated }) {
  const { runtime } = chrome, life = createLibraryLifecycle({ area, writer, onPurchaseSyncInvalidated, appVersion: () => runtime.getManifest().version, keepAlive: () => { void runtime.getPlatformInfo(); } });
  // The browser reports an update shortly after the start. Both lead to the same steps, one after the other.
  let steps = Promise.resolve(ready).then(() => life.start());
  const move = () => { steps = steps.catch(() => {}).then(() => life.migrate({ automatic: true })).then(() => life.finishLookupKeys()).catch(() => { /* kept in the state and shown there */ }); return steps; };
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
