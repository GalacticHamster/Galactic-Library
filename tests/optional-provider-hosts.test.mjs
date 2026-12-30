import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRelease, validateRuntime } from '../scripts/release.mjs';
import { withWorker } from './storage.js';
import {
  OPTIONAL_PROVIDER_TARGETS,
  OPTIONAL_SCRIPT_PREFIX,
  contentScriptDefinition,
  createOptionalHostCoordinator,
  declaredOptionalOrigins,
  getOptionalTarget,
  getOptionalTargetByOrigin,
  getOptionalTargetsStatus,
  hasOptionalHostPermission,
  injectIntoOpenTabs,
  isGrantedOptionalProviderOrigin,
  isOptionalHostPattern,
  isTargetDeclaredInManifest,
  listOptionalTargets,
  reconcileOptionalContentScripts,
  requestOptionalHostPermission,
  revokeOptionalHostPermission
} from '../src/lib/optional-provider-hosts.js';

function createMockBrowser({ manifest, grantedOrigins = [], registeredScripts = [], openTabs = [], requestResult = true, throwOnRequest = null, throwOnRegister = null, throwOnExecuteTabIds = [] } = {}) {
  const granted = new Set(grantedOrigins);
  const scripts = new Map(registeredScripts.map((entry) => [entry.id, structuredClone(entry)]));
  const calls = { request: [], remove: [], register: [], update: [], unregister: [], insertCSS: [], executeScript: [] };

  const browser = {
    runtime: {
      getManifest: () => manifest
    },
    permissions: {
      contains: async ({ origins = [] }) => origins.every((origin) => granted.has(origin)),
      request: async ({ origins = [] }) => {
        calls.request.push([...origins]);
        if (throwOnRequest) throw throwOnRequest;
        const ok = typeof requestResult === 'function' ? Boolean(await requestResult(origins)) : Boolean(requestResult);
        if (ok) for (const origin of origins) granted.add(origin);
        return ok;
      },
      remove: async ({ origins = [] }) => {
        calls.remove.push([...origins]);
        let removed = false;
        for (const origin of origins) {
          if (granted.delete(origin)) removed = true;
        }
        return removed;
      }
    },
    scripting: {
      getRegisteredContentScripts: async () => [...scripts.values()].map((entry) => structuredClone(entry)),
      registerContentScripts: async (definitions) => {
        calls.register.push(structuredClone(definitions));
        if (throwOnRegister) throw throwOnRegister;
        for (const def of definitions) {
          if (scripts.has(def.id)) throw new Error(`Duplicate script ID '${def.id}'`);
          scripts.set(def.id, structuredClone(def));
        }
      },
      updateContentScripts: async (definitions) => {
        calls.update.push(structuredClone(definitions));
        for (const def of definitions) {
          if (!scripts.has(def.id)) throw new Error(`Nonexistent script ID '${def.id}'`);
          scripts.set(def.id, structuredClone(def));
        }
      },
      unregisterContentScripts: async ({ ids = [] }) => {
        calls.unregister.push([...ids]);
        for (const id of ids) scripts.delete(id);
      },
      insertCSS: async (options) => {
        calls.insertCSS.push(structuredClone(options));
      },
      executeScript: async (options) => {
        calls.executeScript.push(structuredClone(options));
        if (throwOnExecuteTabIds.includes(options.target.tabId)) {
          throw new Error(`Cannot access tab ${options.target.tabId}`);
        }
        return [{ result: true }];
      }
    },
    tabs: {
      query: async ({ url = [] }) => {
        const patterns = Array.isArray(url) ? url : [url];
        return openTabs.filter((tab) => patterns.some((pattern) => {
          const prefix = pattern.replace(/\*$/u, '');
          return typeof tab.url === 'string' && tab.url.startsWith(prefix);
        }));
      }
    }
  };

  return { browser, granted, scripts, calls };
}

test('Chrome and Firefox manifests declare optional_host_permissions without adding mandatory host permissions', async () => {
  const chromeRelease = await createRelease(undefined, undefined, 'chrome');
  const firefoxRelease = await createRelease(undefined, undefined, 'firefox');
  const chromeManifest = JSON.parse(chromeRelease.files.get('manifest.json').toString('utf8'));
  const firefoxManifest = JSON.parse(firefoxRelease.files.get('manifest.json').toString('utf8'));

  const expectedMandatoryHosts = [
    'https://api.steampowered.com/*',
    'https://openlibrary.org/*',
    'https://www.googleapis.com/*',
    'https://www.fanatical.com/*'
  ];
  assert.deepEqual(chromeManifest.host_permissions, expectedMandatoryHosts);
  assert.deepEqual(firefoxManifest.host_permissions, expectedMandatoryHosts);
  assert.deepEqual(chromeManifest.permissions, ['storage', 'unlimitedStorage', 'scripting', 'alarms']);
  assert.deepEqual(firefoxManifest.permissions, ['storage', 'unlimitedStorage', 'scripting', 'alarms']);
  assert.deepEqual(chromeManifest.optional_permissions, ['notifications']);
  assert.deepEqual(firefoxManifest.optional_permissions, ['notifications']);

  // Every registered optional target is declared in both Chrome and Firefox manifests.
  assert.equal(OPTIONAL_PROVIDER_TARGETS.length, 15);
  for (const manifest of [chromeManifest, firefoxManifest]) {
    assert.equal(declaredOptionalOrigins(manifest).length, 15);
    for (const target of OPTIONAL_PROVIDER_TARGETS) {
      assert.equal(isTargetDeclaredInManifest(target, manifest), true, `${target.id} must be declared`);
      for (const file of [...target.js, ...target.css]) {
        assert.equal(chromeRelease.files.has(file), true, `Missing runtime asset ${file}`);
      }
    }
  }
  assert.equal(chromeManifest.optional_host_permissions.includes('https://steamcommunity.com/*'), true);
  assert.equal(firefoxManifest.optional_host_permissions.includes('https://steamcommunity.com/*'), true);
  assert.equal(chromeManifest.host_permissions.includes('https://steamcommunity.com/*'), false);
  assert.equal(firefoxManifest.host_permissions.includes('https://steamcommunity.com/*'), false);
});

test('fetch-only optional target gl-opt-steam-community registers zero content scripts and never injects into tabs', async () => {
  const release = await createRelease(undefined, undefined, 'chrome');
  const manifest = JSON.parse(release.files.get('manifest.json').toString('utf8'));
  const target = getOptionalTarget('gl-opt-steam-community');
  assert.ok(target);
  assert.deepEqual(target.origins, ['https://steamcommunity.com/*']);
  assert.deepEqual(target.matches, []);
  assert.deepEqual(target.js, []);
  assert.deepEqual(target.css, []);
  const mock = createMockBrowser({
    manifest,
    grantedOrigins: ['https://steamcommunity.com/*'],
    openTabs: [{ id: 99, url: 'https://steamcommunity.com/my/games/?tab=all' }]
  });
  const reconciled = await reconcileOptionalContentScripts(mock.browser);
  assert.equal(reconciled.registered.length, 0);
  assert.equal(mock.calls.register.length, 0);
  const inject = await injectIntoOpenTabs('gl-opt-steam-community', mock.browser);
  assert.equal(inject.injectedTabs.length, 0);
  assert.equal(inject.reason, 'no-content-script');
  assert.equal(mock.calls.executeScript.length, 0);
});

test('an already-injected provider tab loses scan and commit authority after revocation', () => withWorker(async ({dispatch, memory}) => {
  for (const [provider,url] of [['libro-fm','https://libro.fm/user/library'], ['audible','https://www.audible.fr/library/titles'], ['storybundle','https://storybundle.com/users/42'], ['neon-ichiban','https://neonichiban.com/mycollection'], ['izneo','https://www.izneo.com/fr/bibliotheque']]) {
    let granted = true;
    globalThis.chrome.permissions = { contains: async () => granted };
    const sender={id:chrome.runtime.id,url,tab:{id:52}};
    const call=(type, fields={})=>dispatch({type,provider,...fields},sender);
    assert.equal((await call('CHECK_PROVIDER_SITE_ACCESS')).ok, true);
    const start = await call('GET_PROVIDER_SYNC_STATE',{beginScan:true,mode:'full',confirmed:true,profileLabel:'Synthetic account'});
    assert.equal(start.ok,true,start.error);
    const before = structuredClone(memory.values);
    granted = false;
    for (const [type, fields] of [['CHECK_PROVIDER_SITE_ACCESS', {}],
      ['GET_PROVIDER_SYNC_STATE',{beginScan:true,mode:'full',confirmed:true,profileLabel:'Synthetic account'}],
      ['COMMIT_PROVIDER_SCAN',{mode:'full',items:[{provider,providerItemId:provider==='neon-ichiban'?'11111111-aaaa-4444-9999-111111111111':'42',title:'Synthetic book',mediaType:'book',ownership:'owned',metadata:{source:provider==='izneo'?'izneo-library':undefined,storyBundleOrigins:[{title:'Synthetic bundle'}]}}],scanToken:start.scanToken}]]) {
      const denied = await call(type, fields);
      assert.equal(denied.ok,false);
      assert.match(denied.error,/Site access is disabled/);
    }
    assert.deepEqual(memory.values, before);
  }
}));

test('validateRuntime rejects unsafe or duplicate optional_host_permissions patterns', async () => {
  const release = await createRelease();
  const baseManifest = JSON.parse(release.files.get('manifest.json').toString('utf8'));
  for (const invalid of [
    ['<all_urls>'],
    ['*://*/*'],
    ['http://www.audible.fr/*'],
    ['https://www.audible.fr/*', 'https://www.audible.fr/*'],
    ['https://www.fanatical.com/*']
  ]) {
    const mutated = new Map(release.files);
    mutated.set('manifest.json', Buffer.from(JSON.stringify({ ...baseManifest, optional_host_permissions: invalid })));
    assert.throws(() => validateRuntime(mutated), /optional/i);
  }
  assert.equal(isOptionalHostPattern('https://www.audible.fr/*'), true);
  assert.equal(isOptionalHostPattern('http://www.audible.fr/*'), false);
  assert.equal(isOptionalHostPattern('<all_urls>'), false);
});

test('requestOptionalHostPermission handles grant, user denial, undeclared origin, and API error cleanly', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  const targetId = 'gl-opt-audible-fr';

  const deniedMock = createMockBrowser({ manifest, requestResult: false });
  const denied = await requestOptionalHostPermission(targetId, deniedMock.browser);
  assert.equal(denied.granted, false);
  assert.equal(denied.denied, true);
  assert.equal(denied.reason, 'permission-denied');

  const grantedMock = createMockBrowser({ manifest, requestResult: true });
  const granted = await requestOptionalHostPermission(targetId, grantedMock.browser);
  assert.equal(granted.granted, true);
  assert.equal(granted.denied, false);
  assert.equal((await hasOptionalHostPermission(targetId, grantedMock.browser)).granted, true);

  const undeclaredMock = createMockBrowser({ manifest: { ...manifest, optional_host_permissions: [] }, requestResult: true });
  const undeclared = await requestOptionalHostPermission(targetId, undeclaredMock.browser);
  assert.equal(undeclared.granted, false);
  assert.equal(undeclared.reason, 'origin-not-declared');
  assert.equal(undeclaredMock.calls.request.length, 0);

  const errorMock = createMockBrowser({ manifest, throwOnRequest: new Error('permissions.request may only be called from a user input handler') });
  const errored = await requestOptionalHostPermission(targetId, errorMock.browser);
  assert.equal(errored.granted, false);
  assert.equal(errored.denied, false);
  assert.equal(errored.reason, 'permission-request-failed');
});

test('reconcileOptionalContentScripts persists, updates on drift, unregisters on revocation, and cleans orphans', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  const fr = getOptionalTarget('gl-opt-audible-fr');
  const de = getOptionalTarget('gl-opt-audible-de');
  const unrelatedScript = { id: 'other-extension-script', matches: ['https://example.com/*'], js: ['other.js'], persistAcrossSessions: true };
  const orphanedGlScript = { id: `${OPTIONAL_SCRIPT_PREFIX}removed-provider`, matches: ['https://old.example.com/*'], js: ['old.js'], persistAcrossSessions: true };
  const driftedDeScript = { ...contentScriptDefinition(de), js: ['src/providers/audible.js'] };

  const mock = createMockBrowser({
    manifest,
    grantedOrigins: [...fr.origins, ...de.origins],
    registeredScripts: [unrelatedScript, orphanedGlScript, driftedDeScript]
  });

  // First reconcile: registers fr, updates drifted de, unregisters orphanedGlScript, leaves unrelatedScript alone.
  const first = await reconcileOptionalContentScripts(mock.browser);
  assert.deepEqual(first.registered, [fr.id]);
  assert.deepEqual(first.updated, [de.id]);
  assert.deepEqual(first.unregistered, [orphanedGlScript.id]);
  assert.equal(first.errors.length, 0);
  assert.equal(mock.scripts.get(fr.id).persistAcrossSessions, true);
  assert.equal(mock.scripts.has(unrelatedScript.id), true);
  assert.equal(mock.scripts.has(orphanedGlScript.id), false);

  // Second reconcile (e.g. browser restart): idempotent, keeps both fr and de.
  const second = await reconcileOptionalContentScripts(mock.browser);
  assert.deepEqual(second.registered, []);
  assert.deepEqual(second.updated, []);
  assert.deepEqual(second.unregistered, []);
  assert.deepEqual(second.kept.sort(), [de.id, fr.id]);

  // Revocation: remove de origin and reconcile -> de script unregistered immediately.
  mock.granted.delete(de.origins[0]);
  const afterRevoke = await reconcileOptionalContentScripts(mock.browser);
  assert.deepEqual(afterRevoke.unregistered, [de.id]);
  assert.deepEqual(afterRevoke.kept, [fr.id]);
  assert.equal(mock.scripts.has(de.id), false);
});

test('revokeOptionalHostPermission unregisters script and removes host permission cleanly', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  const fr = getOptionalTarget('gl-opt-audible-fr');
  const mock = createMockBrowser({
    manifest,
    grantedOrigins: [...fr.origins],
    registeredScripts: [contentScriptDefinition(fr)]
  });

  const result = await revokeOptionalHostPermission(fr.id, mock.browser);
  assert.equal(result.removed, true);
  assert.equal(result.unregistered, true);
  assert.equal(mock.scripts.has(fr.id), false);
  assert.equal((await hasOptionalHostPermission(fr.id, mock.browser)).granted, false);
});

test('revoke reports access still granted when the browser retains effective host access', async () => {
  const fr = getOptionalTarget('gl-opt-audible-fr');
  const mock = createMockBrowser({ grantedOrigins: [...fr.origins], registeredScripts: [contentScriptDefinition(fr)] });
  mock.browser.permissions.remove = async () => true;

  const result = await revokeOptionalHostPermission(fr.id, mock.browser);
  assert.equal(result.removed, false);
  assert.equal(result.reason, 'access-still-granted');
  assert.equal(mock.scripts.has(fr.id), true);
});

test('injectIntoOpenTabs injects into active matching tabs, skips discarded tabs, and isolates per-tab errors', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  const fr = getOptionalTarget('gl-opt-audible-fr');
  const mock = createMockBrowser({
    manifest,
    grantedOrigins: [...fr.origins],
    openTabs: [
      { id: 10, url: 'https://www.audible.fr/library/titles', discarded: false },
      { id: 11, url: 'https://www.audible.fr/account/purchase-history', discarded: true },
      { id: 12, url: 'https://www.audible.fr/pd/B000123456', discarded: false },
      { id: 13, url: 'https://www.audible.com/library/titles', discarded: false }
    ],
    throwOnExecuteTabIds: [12]
  });

  const result = await injectIntoOpenTabs(fr.id, mock.browser);
  assert.equal(result.matchedTabs, 3);
  assert.deepEqual(result.injectedTabs, [10]);
  assert.deepEqual(result.skippedTabs, [11]);
  assert.equal(result.failedTabs.length, 1);
  assert.equal(result.failedTabs[0].tabId, 12);
  assert.equal(mock.calls.insertCSS.length, 2);

  // Refuses injection when permission is not granted.
  mock.granted.clear();
  const blocked = await injectIntoOpenTabs(fr.id, mock.browser);
  assert.equal(blocked.reason, 'not-granted');
  assert.equal(blocked.matchedTabs, 0);
});

test('coordinator serializes overlapping reconciles and exposes accurate status and origin checks', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  const fr = getOptionalTargetByOrigin('https://www.audible.fr/library/titles');
  assert.equal(fr?.id, 'gl-opt-audible-fr');
  assert.equal(listOptionalTargets({ provider: 'audible' }).length, 10);

  const mock = createMockBrowser({
    manifest,
    grantedOrigins: [...fr.origins],
    openTabs: [{ id: 42, url: 'https://www.audible.fr/library/titles' }]
  });
  const coordinator = createOptionalHostCoordinator(mock.browser);

  const [r1, r2] = await Promise.all([coordinator.reconcile(), coordinator.reconcile()]);
  assert.equal(r1.errors.length, 0);
  assert.equal(r2.errors.length, 0);
  assert.equal(mock.scripts.has(fr.id), true);

  const synced = await coordinator.syncTarget(fr.id, { injectOpenTabs: true });
  assert.equal(synced.ok, true);
  assert.equal(synced.granted, true);
  assert.deepEqual(synced.tabs.injectedTabs, [42]);

  const statuses = await coordinator.status('audible');
  const frStatus = statuses.find((entry) => entry.id === fr.id);
  assert.equal(frStatus.granted, true);
  assert.equal(frStatus.registered, true);
  assert.equal(frStatus.validationLevel, 'synthetic-validated');

  assert.equal(await isGrantedOptionalProviderOrigin('audible', 'https://www.audible.fr/library/titles', mock.browser), true);
  assert.equal(await isGrantedOptionalProviderOrigin('audible', 'https://www.audible.de/library/titles', mock.browser), false);
  assert.equal(await isGrantedOptionalProviderOrigin('kindle', 'https://www.audible.fr/library/titles', mock.browser), false);
});
