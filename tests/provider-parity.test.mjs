import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, access } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROVIDERS } from '../src/lib/constants.js';
import { PROVIDER_SITES, providerSite, updateEligibility } from '../src/ui/provider-accounts.js';
import { providerLabel } from '../src/ui/formatters.js';
import { PROVIDER_SYNC_URLS, safeProviderUrl } from '../src/ui/sync-health.js';
import { PROVIDER_SOURCES, validateMetadata } from '../src/lib/metadata-validation.js';
import { OBSERVATION_LIMITS } from '../src/lib/observation-overlays.js';
import '../src/lib/contents-performance.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFile(join(ROOT, rel), 'utf8');

test('canonical provider entries are unique and match PROVIDER_SITES and providerLabel', () => {
  for (const id of ['libro-fm', 'storybundle', 'neon-ichiban', 'izneo']) assert.ok(PROVIDERS.includes(id));
  assert.equal(new Set(PROVIDERS).size, PROVIDERS.length);
  assert.equal(PROVIDER_SITES.length, PROVIDERS.length);
  const siteIds = new Set(PROVIDER_SITES.map(site => site.provider));
  assert.equal(siteIds.size, PROVIDERS.length);
  for (const id of PROVIDERS) {
    assert.ok(siteIds.has(id), `PROVIDER_SITES missing ${id}`);
    const site = providerSite(id);
    assert.ok(site.name && site.name !== id, `PROVIDER_SITES missing display name for ${id}`);
    assert.equal(providerLabel(id), site.name, `providerLabel mismatch for ${id}`);
    assert.match(site.url, /^https:\/\//u, `PROVIDER_SITES url must be HTTPS for ${id}`);
    assert.equal(PROVIDER_SYNC_URLS[id], site.url, `PROVIDER_SYNC_URLS must derive from PROVIDER_SITES for ${id}`);
    assert.equal(safeProviderUrl(id), site.url, `safeProviderUrl mismatch for ${id}`);
  }
});

test('metadata validation sources, host allowlists, and companion response sources cover all 15 providers', async () => {
  const companion = await read('src/lib/companion-response.js');
  for (const id of PROVIDERS) {
    const source = PROVIDER_SOURCES[id];
    assert.ok(source, `PROVIDER_SOURCES missing ${id}`);
    assert.ok(companion.includes(`'${source}'`), `companion-response SOURCES missing ${source} (${id})`);
  }
  const metaSrc = await read('src/lib/metadata-validation.js');
  const hostsMatch = /const HOSTS = (\{[^\n]+\});/u.exec(metaSrc);
  assert.ok(hostsMatch, 'HOSTS map not found in metadata-validation.js');
  for (const id of PROVIDERS) {
    assert.ok(hostsMatch[1].includes(id), `HOSTS missing ${id}`);
  }
  // Console providers must reject foreign detailUrl hosts rather than running unbounded.
  assert.equal(validateMetadata('nintendo', { detailUrl: 'https://evil.example/game' }).detailUrl, '');
  assert.equal(validateMetadata('playstation', { detailUrl: 'https://evil.example/game' }).detailUrl, '');
  assert.equal(validateMetadata('xbox', { detailUrl: 'https://evil.example/game' }).detailUrl, '');
  assert.equal(validateMetadata('xbox', { detailUrl: 'https://play.xbox.com/library' }).detailUrl, 'https://play.xbox.com/library');
});

test('provider logo assets are present for all registered providers', async () => {
  const logoSrc = await read('src/ui/provider-logo.js');
  const mapMatch = /const providerArtwork=(\{[^\n]+\});/u.exec(logoSrc);
  assert.ok(mapMatch, 'providerArtwork map not found');
  const artwork = Function(`return (${mapMatch[1]});`)();
  for (const id of PROVIDERS) {
    assert.ok(artwork[id], `providerArtwork missing ${id}`);
    if (id === 'epic') {
      await access(join(ROOT, `icons/provider-icons/${artwork[id]}-light-64.png`));
      await access(join(ROOT, `icons/provider-icons/${artwork[id]}-dark-64.png`));
    } else {
      await access(join(ROOT, `icons/provider-icons/${artwork[id]}-64.png`));
    }
  }
});

test('observation overlay cap and contents performance allowlist cover all 15 providers', () => {
  assert.ok(OBSERVATION_LIMITS.providers >= PROVIDERS.length, `OBSERVATION_LIMITS.providers (${OBSERVATION_LIMITS.providers}) < ${PROVIDERS.length}`);
  const perf = globalThis.GalacticContentsPerformance;
  for (const id of PROVIDERS) {
    const cleaned = perf.clean({ id: 'lookup-0123456789ab-001', kind: 'provider', provider: id, events: [] });
    assert.equal(cleaned?.provider, id, `contents-performance rejected provider ${id}`);
  }
});

test('floating panel copy and service worker import-page guard cover all 15 providers', async () => {
  const panel = await read('src/providers/floating-panel.js');
  const worker = await read('src/background/service-worker.js');
  for (const id of PROVIDERS) {
    const key = id.includes('-') ? `'${id}':` : `${id}:`;
    const namesBlock = /const names=(\{[^\n]+\});/u.exec(panel)?.[1] ?? '';
    const introBlock = /const introductions=\{([\s\S]*?)\};/u.exec(panel)?.[1] ?? '';
    const helpBlock = /const importHelp=\{([\s\S]*?)\};/u.exec(panel)?.[1] ?? '';
    assert.ok(namesBlock.includes(key), `floating-panel names missing ${id}`);
    assert.ok(introBlock.includes(key), `floating-panel introductions missing ${id}`);
    assert.ok(helpBlock.includes(key), `floating-panel importHelp missing ${id}`);
    assert.ok(worker.includes(`provider === '${id}'`), `service-worker isProviderImportPage missing ${id}`);
  }
});

test('Library and Contents provider filters derive from PROVIDERS and avoid hard-coded label maps', async () => {
  const options = await read('src/ui/options.js');
  const contents = await read('src/ui/contents-workspace.js');
  assert.match(options, /function populateProviderFilter\(\)[\s\S]{0,220}PROVIDERS\.map/u);
  assert.match(contents, /const providerName=providerLabel;/u);
  assert.doesNotMatch(contents, /\{kindle:'Kindle'/u);
  assert.match(contents, /'provider',PROVIDERS\.map/u);
});

test('retired Humble /api/v1 endpoints are unreachable from production code paths', async () => {
  const humbleContent = await read('src/providers/humble-content.js');
  assert.doesNotMatch(humbleContent, /fetchHumblePurchases|fetchOrderDetail|readHumble|\/api\/v1\//u);
  assert.match(humbleContent, /retired/iu);
  assert.match(humbleContent, /Humble Library/u);

  const srcFiles = [];
  async function walk(dir) {
    for (const entry of await readdir(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) await walk(rel);
      else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) srcFiles.push(rel);
    }
  }
  await walk('src');
  for (const file of srcFiles) {
    if (file === 'src/providers/humble.js') continue;
    const text = await read(file);
    assert.doesNotMatch(text, /fetchHumblePurchases|fetchOrderDetail|readHumble|\/api\/v1\/user\/order|\/api\/v1\/order\//u, `${file} references retired Humble fetch API`);
  }

  const panel = await read('src/providers/floating-panel.js');
  const humbleIntro = /const introductions=\{[\s\S]*?humble:'([^']+)'/u.exec(panel)?.[1] ?? '';
  const humbleHelp = /const importHelp=\{[\s\S]*?humble:'([^']+)'/u.exec(panel)?.[1] ?? '';
  assert.match(humbleIntro, /paused|retired/iu);
  assert.match(humbleIntro, /Humble Library/u);
  assert.match(humbleHelp, /paused|retired|no longer requests/iu);
  assert.match(humbleHelp, /Humble Library/u);
  assert.doesNotMatch(humbleHelp, /Quick update checks new purchases/iu);
  assert.match(providerSite('humble').scope, /paused|retired/iu);
  assert.match(providerSite('humble').scope, /Humble Library/u);
});

test('Quick Import capability, floating-panel actions, service worker, and content-script attach calls stay in parity across all providers', async () => {
  const panel = await read('src/providers/floating-panel.js');
  const worker = await read('src/background/service-worker.js');
  const singleMatch = /const singleActions=(\{[^\n]+\});/u.exec(panel);
  assert.ok(singleMatch, 'floating-panel singleActions map not found');
  const singleActions = Function(`return (${singleMatch[1]});`)();

  const incMatch = /const incrementalProvider = request\.mode === 'incremental' && \[([^\]]+)\]\.includes\(request\.provider\);/u.exec(worker);
  assert.ok(incMatch, 'service-worker incrementalProvider list not found');
  const incrementalList = Function(`return ([${incMatch[1]}]);`)();
  const incrementalSet = new Set(incrementalList);

  const expectedSingle = new Set(['epic', 'manning']);
  for (const id of PROVIDERS) {
    const site = providerSite(id);
    const eligibility = updateEligibility({ provider: id, active: true }, { fullSyncAt: '2026-10-01T00:00:00.000Z' });
    const isSingle = expectedSingle.has(id);
    assert.equal(Object.hasOwn(singleActions, id), isSingle, `floating-panel singleActions mismatch for ${id}`);
    assert.equal(site.quickLabel === null, isSingle, `PROVIDER_SITES quickLabel mismatch for ${id}`);
    assert.equal(eligibility.quick, !isSingle, `updateEligibility.quick mismatch for ${id}`);
    assert.equal(incrementalSet.has(id), !isSingle, `service-worker incrementalProvider mismatch for ${id}`);
  }

  // Every provider content script calling attach(shadow, ...) must pass a provider argument
  // (excluding Audible's diagnostic-only purchase-history subpage panel).
  const contentFiles = (await readdir(join(ROOT, 'src/providers'))).filter(name => name.endsWith('-content.js'));
  for (const file of contentFiles) {
    const text = await read(`src/providers/${file}`);
    const calls = [...text.matchAll(/GalacticFloatingPanel\??\.attach\(([^)]*)\)/gu)].map(m => m[1].trim());
    if (!calls.length) continue;
    if (file === 'audible-content.js') {
      assert.ok(calls.some(args => args.includes("'audible'")), `${file} main attach call missing provider id`);
    } else {
      for (const args of calls) {
        assert.ok(args.includes(','), `${file} called GalacticFloatingPanel.attach(${args}) without provider id`);
      }
    }
  }
});
