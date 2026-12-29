// Installed-extension UI parity check across all 15 providers (Chrome & Firefox).
// Run: node tests/provider-parity-browser.mjs [--firefox]
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { access, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep, dirname } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { chromePipe, freePort, firefoxMarionette } from './native-protocol.mjs';
import { PROVIDERS } from '../src/lib/constants.js';
import { createRelease, runtimeZip } from '../scripts/release.mjs';

const firefox = process.argv.includes('--firefox');
const browserName = firefox ? 'Firefox' : 'Chrome';
const release = await createRelease(undefined, undefined, firefox ? 'firefox' : 'chrome');
const files = new Map(release.files);

const temporary = await mkdtemp(join(tmpdir(), 'gl-provider-parity-'));
let child, driver, session, exited;
try {
  const profile = join(temporary, 'profile');
  const stage = join(temporary, 'extension');
  await mkdir(profile);
  await mkdir(stage);
  for (const [name, bytes] of files) {
    const target = join(stage, name);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }
  const candidates = firefox
    ? [process.env.FIREFOX_BIN, 'C:/Program Files/Mozilla Firefox/firefox.exe']
    : [process.env.CHROME_BIN, 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
  if (firefox && process.platform === 'win32') {
    const location = execFileSync('powershell.exe', ['-NoProfile', '-Command', '(Get-AppxPackage -Name Mozilla.Firefox).InstallLocation'], { windowsHide: true, encoding: 'utf8' }).trim();
    if (location) candidates.push(join(location, 'VFS/ProgramFiles/Firefox Package Root/firefox.exe'));
  }
  let binary;
  for (const path of candidates.filter(Boolean)) {
    try { await access(path); binary = path; break; } catch {}
  }
  if (!binary) throw Error('Set CHROME_BIN or FIREFOX_BIN.');

  const port = firefox ? await freePort() : 0;
  if (firefox) {
    await writeFile(join(profile, 'user.js'), `user_pref("marionette.port",${port});\nuser_pref("extensions.update.enabled",false);\nuser_pref("toolkit.telemetry.enabled",false);\nuser_pref("network.captive-portal-service.enabled",false);\n`);
  }
  child = spawn(binary, firefox
    ? ['--headless', '--no-remote', '--profile', profile, '--marionette', '--remote-allow-system-access', 'about:blank']
    : ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--enable-unsafe-extension-debugging', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'],
  { windowsHide: true, env: { ...process.env, ...(firefox ? { MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' } : {}) }, stdio: firefox ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'] });
  exited = new Promise(done => child.once('exit', done));
  child.on('error', () => {});
  driver = firefox ? await firefoxMarionette(port) : chromePipe(child);

  let baseUrl;
  if (firefox) {
    await driver.send('WebDriver:NewSession', { capabilities: { alwaysMatch: { browserName: 'firefox' } } });
    const archive = join(temporary, 'extension.zip');
    await writeFile(archive, runtimeZip(files));
    await driver.send('Addon:Install', { path: archive, temporary: true });
    await driver.send('Marionette:SetContext', { value: 'chrome' });
    const uuid = await driver.send('WebDriver:ExecuteScript', {
      script: 'return WebExtensionPolicy.getByID("galactic-library@galactichamster.com").extension.uuid;',
      args: [],
      newSandbox: true
    });
    baseUrl = `moz-extension://${uuid.value ?? uuid}/`;
    await driver.send('Marionette:SetContext', { value: 'content' });
  } else {
    const installed = await driver.send('Extensions.loadUnpacked', { path: stage });
    baseUrl = `chrome-extension://${installed.id}/`;
  }

  async function openOptions(hash = '#library') {
    const url = baseUrl + 'options.html' + hash;
    if (firefox) {
      await driver.send('WebDriver:Navigate', { url });
    } else if (!session) {
      const target = await driver.send('Target.createTarget', { url });
      session = (await driver.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })).sessionId;
      await driver.send('Runtime.enable', {}, session);
    } else {
      await driver.send('Page.navigate', { url }, session);
    }
  }

  async function evaluate(script) {
    if (firefox) {
      const r = await driver.send('WebDriver:ExecuteAsyncScript', {
        script: '(async()=>{' + script + '})().then(arguments[arguments.length-1],e=>arguments[arguments.length-1]({__error:String(e)}));',
        args: [],
        newSandbox: false
      });
      const value = Object.hasOwn(r, 'value') ? r.value : r;
      assert(!value?.__error, value?.__error);
      return value;
    }
    const r = await driver.send('Runtime.evaluate', {
      expression: '(async()=>{' + script + '})()',
      awaitPromise: true,
      returnByValue: true
    }, session);
    assert(!r.exceptionDetails, JSON.stringify(r.exceptionDetails));
    return r.result.value;
  }

  async function waitFor(script, message) {
    for (let i = 0; i < 150; i++) {
      const value = await evaluate(script);
      if (value) return value;
      await pause(100);
    }
    throw Error(message);
  }

  const providerCount = PROVIDERS.length;
  const checks = [];
  await openOptions('#library');
  await waitFor(`return document.querySelector("#provider-filter")?.options?.length === ${providerCount + 1};`, `Provider filter did not populate all ${providerCount} providers on empty library`);

  const emptyOptions = await evaluate(`
    return [...document.querySelector('#provider-filter').options].map(o => [o.value, o.textContent]);
  `);
  assert.equal(emptyOptions[0][0], 'all');
  assert.deepEqual(emptyOptions.find(([v]) => v === 'manning'), ['manning', 'Manning']);
  assert.deepEqual(emptyOptions.find(([v]) => v === 'libro-fm'), ['libro-fm', 'Libro.fm']);
  assert.deepEqual(emptyOptions.find(([v]) => v === 'storybundle'), ['storybundle', 'StoryBundle']);
  assert.deepEqual(emptyOptions.find(([v]) => v === 'neon-ichiban'), ['neon-ichiban', 'Neon Ichiban']);
  assert.deepEqual(emptyOptions.find(([v]) => v === 'izneo'), ['izneo', 'Izneo']);
  assert.deepEqual(emptyOptions.find(([v]) => v === 'fandango-at-home'), ['fandango-at-home', 'Fandango at Home']);
  assert.deepEqual(emptyOptions.find(([v]) => v === 'playstation'), ['playstation', 'PlayStation']);
  checks.push(`empty library #provider-filter shows all ${providerCount} canonical providers including StoryBundle, Neon Ichiban and Libro.fm`);

  // Populate one distinct record per provider (including Manning & other book providers).
  const seeded = await evaluate(`
    const { PROVIDERS } = await import('./src/lib/constants.js');
    const { createStorageClient } = await import('./src/lib/storage.js');
    const client = createStorageClient(r => chrome.runtime.sendMessage(r));
    const mediaByProvider = {
      audible: 'audiobook',
      'libro-fm': 'audiobook',
      kindle: 'book',
      kobo: 'book',
      manning: 'book',
      storybundle: 'book',
      'neon-ichiban': 'book',
      izneo: 'book',
      humble: 'book',
      fanatical: 'book',
      'amazon-video': 'movie',
      'fandango-at-home': 'movie'
    };
    const now = new Date().toISOString();
    for (const provider of PROVIDERS) {
      const title = 'ParityFixture ' + provider + ' Item';
      await client.mergeProviderItems(provider, [{
        providerItemId: 'parity-' + provider + '-1',
        title,
        mediaType: mediaByProvider[provider] ?? 'game',
        ownership: 'owned',
        metadata: provider === 'manning' ? { source: 'manning-dashboard', formats: ['epub'], detailUrl: 'https://www.manning.com/books/parity-manning-1' } : {}
      }], { profileLabel: 'Parity', fullSyncAt: now });
    }
    return PROVIDERS.length;
  `);
  assert.equal(seeded, providerCount);

  await openOptions('#library');
  await waitFor(`return document.querySelectorAll("#library-items > li").length === ${providerCount};`, `Library did not render all ${providerCount} seeded providers`);

  // Exercise the actual #provider-filter dropdown for every single provider.
  const filterResults = await evaluate(`
    const { PROVIDERS } = await import('./src/lib/constants.js');
    const { providerLabel } = await import('./src/ui/formatters.js');
    const select = document.querySelector('#provider-filter');
    const out = [];
    for (const id of PROVIDERS) {
      select.value = id;
      select.dispatchEvent(new Event('change'));
      const titles = [...document.querySelectorAll('#library-items > li')].map(li => li.textContent);
      out.push({ id, label: providerLabel(id), selectedOption: select.selectedOptions[0]?.textContent, count: titles.length, text: titles[0] ?? '' });
    }
    select.value = 'manning';
    select.dispatchEvent(new Event('change'));
    return out;
  `);
  assert.equal(filterResults.length, providerCount);
  for (const row of filterResults) {
    assert.equal(row.selectedOption, row.label, `Dropdown label mismatch for ${row.id}`);
    assert.equal(row.count, 1, `Expected 1 result for ${row.id}, got ${row.count}`);
    assert.ok(row.text.includes(`ParityFixture ${row.id} Item`), `Filtered result missing title for ${row.id}`);
  }
  checks.push(`#provider-filter accurately filters and labels all ${providerCount} providers`);

  // Switch to Contents with provider=manning still selected; verify retention and label capitalization.
  await evaluate(`document.querySelector('#workspace-navigation [data-workspace="contents"]').click(); return true;`);
  const contentsCheck = await waitFor(`
    const select = document.querySelector('#contents-provider');
    const cards = [...document.querySelectorAll('#contents-collection-list > li')];
    if (!select || select.options.length !== ${providerCount + 1} || !cards.length) return null;
    return {
      value: select.value,
      optionLabels: [...select.options].map(o => [o.value, o.textContent]),
      cardAccounts: cards.map(c => c.querySelector('.contents-card-account')?.textContent ?? '')
    };
  `, 'Contents provider dropdown or Manning card did not render');
  assert.equal(contentsCheck.value, 'manning', 'Shared Library->Contents filter lost manning selection');
  assert.deepEqual(contentsCheck.optionLabels.find(([v]) => v === 'manning'), ['manning', 'Manning']);
  assert.ok(contentsCheck.cardAccounts.length === 1 && contentsCheck.cardAccounts[0].startsWith('Manning —'), `Expected Manning label, got ${JSON.stringify(contentsCheck.cardAccounts)}`);
  checks.push(`#contents-provider lists all ${providerCount} providers, retains shared manning filter, and renders Manning label`);

  // Check Providers workspace cards, verified 64x64 local logos, Quick Import parity & Humble paused-direct-import scope copy.
  await evaluate(`document.querySelector('#workspace-navigation [data-workspace="providers"]').click(); return true;`);
  const providersCheck = await waitFor(`
    const cards = [...document.querySelectorAll('.provider-card')];
    if (cards.length !== ${providerCount}) return null;
    const imgs = cards.flatMap(c => [...c.querySelectorAll('.provider-logo img')]);
    if (imgs.length < ${providerCount} || imgs.some(img => !img.complete)) return null;
    const humbleCard = document.querySelector('.provider-card[data-provider="humble"]');
    const actionsByProvider = Object.fromEntries(cards.map(c => [
      c.dataset.provider,
      [...c.querySelectorAll('.saved-account .actions button')].map(b => b.textContent)
    ]));
    return {
      ids: cards.map(c => c.dataset.provider),
      logosLoaded: cards.every(c => {
        const cardImgs = [...c.querySelectorAll('.provider-logo img')];
        return cardImgs.length > 0 && cardImgs.every(img => img.complete && img.naturalWidth === 64 && img.naturalHeight === 64);
      }),
      humbleText: humbleCard?.textContent ?? '',
      actionsByProvider
    };
  `, `Providers workspace did not render all ${providerCount} cards with 64x64 logos`);
  assert.equal(providersCheck.ids.length, providerCount);
  assert.ok(providersCheck.logosLoaded, 'One or more provider cards lacked a loaded 64x64 logo');
  assert.match(providersCheck.humbleText, /paused/i);
  assert.match(providersCheck.humbleText, /Humble Library/i);
  for (const provider of ['storybundle', 'neon-ichiban', 'izneo', 'libro-fm']) {
    const labels = providersCheck.actionsByProvider[provider] ?? [];
    assert.ok(labels.includes('Quick update'), `${provider} card missing Quick update button: ${JSON.stringify(labels)}`);
    assert.ok(labels.includes('Full rescan'), `${provider} card missing Full rescan button: ${JSON.stringify(labels)}`);
  }
  for (const provider of ['epic', 'manning']) {
    const labels = providersCheck.actionsByProvider[provider] ?? [];
    assert.ok(!labels.includes('Quick update'), `${provider} single-action card should not show Quick update`);
  }
  checks.push(`Providers workspace renders all ${providerCount} cards with loaded 64x64 local logos, Quick update parity for Milestone B/C providers, and Humble paused-API companion guidance`);

  for (const check of checks) console.log(`PASS installed ${browserName} parity: ${check}`);
  console.log(`${checks.length} installed ${browserName} provider parity checks passed.`);
} finally {
  if (firefox && driver) try { await driver.send('Marionette:Quit', { flags: ['eForceQuit'] }); } catch {}
  child?.kill();
  driver?.close?.();
  if (exited) await exited;
  const target = resolve(temporary), base = resolve(tmpdir());
  if (target.startsWith(base + sep) && target.slice(base.length + 1).startsWith('gl-provider-parity-')) {
    await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
